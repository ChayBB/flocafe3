param(
    [Parameter(Mandatory)][string]$RunId,
    [string]$SandboxConfig,
    [ValidateSet('native-isolated-qa','windows-sandbox','virtual-machine')][string]$Provider,
    [string]$ProviderEvidence,
    [string]$Approval, [switch]$PlanOnly
)
. "$PSScriptRoot/common.ps1"
$run = Get-Run $RunId
$repo = Assert-Workspace $run -AllowMerge
Verify-Original $run
if (@(Git $repo @('diff','--name-only','--diff-filter=U')).Count) { throw 'Resolve conflicts individually after Gate D review' }
if (!$Provider) { $Provider = if ($SandboxConfig) { 'windows-sandbox' } else { $policy.isolation.default_provider } }
if ($Provider -ne 'windows-sandbox') {
    if (@(Git $repo @('diff','--name-only')).Count -or @(Get-Names $repo @('--others','--exclude-standard')).Count) { throw 'Stage reviewed changes before verification' }
    . "$PSScriptRoot/isolation-providers.ps1"
    $tree = [string](Git $repo @('write-tree'))
    $evidence = Get-ReviewedProviderEvidence $run $tree $Provider $ProviderEvidence
    $proof = Fingerprint @($tree,$Provider,$evidence)
    if ($PlanOnly) { [pscustomobject]@{ provider=$Provider; candidate_tree=$tree; evidence_hash=$proof }; return }
    Require-Approval $run $Approval D conflicts-and-migrations $proof
    [pscustomobject]@{ provider=$Provider; result='PASS'; candidate_tree=$tree; evidence_hash=$proof }
    return
}
$fixture = Child-Path $testData $RunId
$config = Safe-Path $SandboxConfig
if (!(Within $config $fixture) -or [IO.Path]::GetExtension($config) -ine '.wsb') { throw 'Sandbox config must be inside this run test-data root' }
$settings = [Xml.XmlReaderSettings]::new()
$settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
$xml = [Xml.XmlDocument]::new()
$reader = [Xml.XmlReader]::Create($config,$settings)
try { $xml.Load($reader) } finally { $reader.Dispose() }
$expected = [ordered]@{
    Networking='Disable'; VGpu='Disable'; AudioInput='Disable'; VideoInput='Disable'
    PrinterRedirection='Disable'; ClipboardRedirection='Disable'; ProtectedClient='Enable'
}
$root = $xml.DocumentElement
if ($root.Name -cne 'Configuration' -or $root.Attributes.Count -or $root.SelectNodes('*').Count -ne ($expected.Count + 1)) { throw 'Unexpected sandbox options' }
foreach ($key in $expected.Keys) {
    $node = $root.SelectNodes($key)
    if ($node.Count -ne 1 -or $node[0].InnerText -cne $expected[$key] -or $node[0].Attributes.Count -or $node[0].SelectNodes('*').Count) { throw "Unsafe sandbox setting: $key" }
}
$map = $root.SelectNodes('MappedFolders/MappedFolder')
$maps = $root.SelectNodes('MappedFolders')
if ($maps.Count -ne 1 -or $maps[0].Attributes.Count -or $maps[0].SelectNodes('*').Count -ne 1 -or $map.Count -ne 1 -or
    $map[0].Attributes.Count -or $map[0].SelectNodes('*').Count -ne 3) { throw 'Expected one read-only test input mapping' }
$inputRoot = Child-Path $fixture input
foreach ($item in @{HostFolder=$inputRoot; SandboxFolder='C:\FloCafeInputs'; ReadOnly='true'}.GetEnumerator()) {
    $node = $map[0].SelectNodes($item.Key)
    if ($node.Count -ne 1 -or $node[0].InnerText -cne $item.Value -or $node[0].Attributes.Count -or $node[0].SelectNodes('*').Count) { throw 'Unsafe sandbox mount' }
}
# Traverse without following directory reparse points. Bind reviewed inputs to approval.
$queue = [Collections.Generic.Queue[string]]::new()
$queue.Enqueue($inputRoot)
$inputs = [ordered]@{}
while ($queue.Count) {
    foreach ($entry in (Get-ChildItem -Force -LiteralPath $queue.Dequeue() | Sort-Object FullName)) {
        Safe-Path $entry.FullName | Out-Null
        if ($entry.PSIsContainer) { $queue.Enqueue($entry.FullName); continue }
        $inputs[$entry.FullName.Substring($inputRoot.Length + 1)] = Hash $entry.FullName
    }
}
if (!$inputs.Count) { throw 'Missing reviewed candidate and fixtures' }
if (@(Git $repo @('diff','--name-only')).Count -or @(Get-Names $repo @('--others','--exclude-standard')).Count) { throw 'Stage reviewed changes and remove unreviewed workspace files before verification' }
$tree = [string](Git $repo @('write-tree'))
$proof = Fingerprint @($tree,(Hash $config),$inputs)
Get-Command WindowsSandbox.exe -ErrorAction Stop | Out-Null
if ($PlanOnly) { [pscustomobject]@{ candidate_tree=$tree; evidence_hash=$proof; reviewed_inputs=$inputs }; return }
Require-Approval $run $Approval D conflicts-and-migrations $proof
'PASS: offline sandbox configuration and reviewed input hashes match Gate D. Launch only this configuration and run inside its guest.'
