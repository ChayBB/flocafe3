param([Parameter(Mandatory)][string]$RunId,[Parameter(Mandatory)][string]$Approval)
. "$PSScriptRoot/common.ps1"
$run = Get-Run $RunId
$dir = Run-Path $RunId
$repo = Workspace $RunId
Verify-Original $run
Verify-Backup $run | Out-Null
Require-Approval $run $Approval B prepare (Hash (Child-Path $dir backup.json))
if ((Test-Path -LiteralPath $repo) -or !(Test-Path -LiteralPath $integration -PathType Container)) { throw 'Expected an unused workspace under a provisioned integration root' }
Git $integration @('clone','--no-checkout','--no-local','--',(Child-Path $dir history.bundle),$repo) | Out-Null
Assert-Repository $repo
Git $repo @('switch','--no-recurse-submodules','-c',"codex/upstream-$RunId",$run.baseline.head)
$baseFiles = @(Get-Names $repo @('--cached'))
$backupOnly = @($run.ignored) + @($run.backup_only)
foreach ($file in $run.baseline.files.PSObject.Properties) {
    if ($file.Name -in $backupOnly -or $null -eq $file.Value) { continue }
    if ($file.Name -match '(?i)(^|/)(?:\.env(?:\.(?!example$)[^/]+)?|.*\.(?:pem|pfx|key|db|sqlite3?|dump|log))(?:$|/)') { throw "Potential runtime data or secret in integration overlay: $($file.Name)" }
}
foreach ($file in $run.baseline.files.PSObject.Properties) {
    if ($file.Name -in $backupOnly) { continue }
    $target = Child-Path $repo $file.Name
    if ($null -eq $file.Value) { continue }
    [IO.Directory]::CreateDirectory((Split-Path -Parent $target)) | Out-Null
    Copy-Item -LiteralPath (Child-Path (Child-Path $dir files) $file.Name) -Destination $target -Force
    if ((Hash $target) -cne $file.Value) { throw "Integration baseline differs: $($file.Name)" }
    Git $repo @('--literal-pathspecs','add','-f','--',$file.Name)
}
foreach ($name in $baseFiles) {
    if ($name -in $backupOnly) { continue }
    $entry = $run.baseline.files.PSObject.Properties[$name]
    if ($entry -and $null -ne $entry.Value) { continue }
    Child-Path $repo $name | Out-Null
    Git $repo @('--literal-pathspecs','rm','-f','--',$name) | Out-Null
}
if (@(Git $repo @('diff','--cached','--name-only')).Count) {
    # Gate B authorizes an isolated snapshot commit of the reviewed local overlay.
    Git $repo @('-c','user.name=FloCafe Integration','-c','user.email=integration@localhost','-c','commit.gpgSign=false','commit','-m','chore: snapshot approved local integration baseline')
}
Git $repo @('fetch','--no-tags','--no-recurse-submodules','--',$policy.upstream_repository,$run.upstream)
Git $repo @('merge-base','HEAD',$run.upstream)
Verify-Original $run
Write-Json ([ordered]@{
    plan_hash=(Hash (Child-Path $dir plan.json))
    integration_head=[string](Git $repo @('rev-parse','HEAD'))
}) (Child-Path $dir workspace.json)
Assert-Workspace $run
