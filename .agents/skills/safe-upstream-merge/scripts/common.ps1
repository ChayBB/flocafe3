$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
function Read-Json($Path) { Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json }
function Write-Json($Value, $Path) {
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 30), [Text.UTF8Encoding]::new($false))
}
function Hash($Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
function Safe-Path([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:[\\/]' -or $Path.Substring(2).Contains(':')) { throw "Expected local drive path: $Path" }
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($full -ne $Path.Replace('/','\').TrimEnd('\') -or $full.Length -le 3) { throw "Ambiguous path: $Path" }
    for ($entry = $full; $entry; $entry = [IO.Path]::GetDirectoryName($entry)) {
        $item = Get-Item -LiteralPath $entry -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Reparse point: $entry" }
    }
    $full
}
function Within($Child, $Parent) {
    $Child.Equals($Parent,[StringComparison]::OrdinalIgnoreCase) -or
        $Child.StartsWith($Parent + '\',[StringComparison]::OrdinalIgnoreCase)
}
function Child-Path($Root, $Relative) {
    if ($Relative -match '(^|[\\/])(\.{1,2}|\.git)([\\/]|$)|[:*?"<>|]' -or $Relative -match '^[\\/]') { throw "Unsafe relative path: $Relative" }
    if ($Relative -match '(?i)(^|[\\/])(?:CON|AUX|PRN|NUL|COM[1-9]|LPT[1-9])(?:\.|[\\/]|$)|[. ](?:[\\/]|$)') { throw 'Unsafe Windows path component' }
    $child = Safe-Path (Join-Path $Root $Relative)
    if ($child -eq $Root -or !(Within $child $Root)) { throw "Path escaped root: $Relative" }
    $child
}
$policyPath = Join-Path (Split-Path $PSScriptRoot) policy.json
$policy = Read-Json $policyPath
$providers = @('native-isolated-qa','windows-sandbox','virtual-machine')
$isolation = $policy.PSObject.Properties['isolation']
$native = if ($isolation) { $isolation.Value.native.PSObject.Properties | Out-Null; $isolation.Value.PSObject.Properties['native'] } else { $null }
$qaPorts = if ($native) { @($native.Value.ports.PSObject.Properties | ForEach-Object { [int]$_.Value }) } else { @() }
$productionPorts = if ($isolation) { @($isolation.Value.production_ports | ForEach-Object { [int]$_ }) } else { @() }
if ($policy.protocol_version -cne '1.1' -or $policy.default_mode -ne 'plan-only' -or
    $policy.production_deployment_allowed -isnot [bool] -or $policy.production_deployment_allowed -or
    $policy.upstream_repository -cne 'https://github.com/FreeOpenSourcePOS/FloCafe.git' -or
    @($policy.required_approval_gates.PSObject.Properties.Name).Count -ne 6 -or
    !$policy.critical_tests -or !$policy.protected_features -or !$policy.forbidden_operations -or
    !$isolation -or !$native -or @(Compare-Object @($isolation.Value.providers) $providers).Count -or
    $isolation.Value.default_provider -cnotin $providers -or $qaPorts.Count -ne 4 -or
    @($qaPorts | Sort-Object -Unique).Count -ne 4 -or @($qaPorts | Where-Object { $_ -lt 1024 -or $_ -gt 65535 -or $_ -in $productionPorts }).Count -or
    [string]::IsNullOrWhiteSpace($native.Value.account) -or !$native.Value.required_env -or
    !$native.Value.supported_env -or !$native.Value.privileged_groups -or !$native.Value.forbidden_hosts -or
    !$native.Value.forbidden_commands) { throw 'Invalid safety policy' }
$source = Safe-Path $policy.protected_repository
$integration = Safe-Path $policy.allowed_integration_root
$backups = Safe-Path $policy.backup_root
$testData = Safe-Path $policy.test_data_root
$qa = Safe-Path $policy.qa_root
$roots = @($source,$integration,$backups,$testData,$qa)
for ($i=0; $i -lt $roots.Count; $i++) {
    for ($j=$i+1; $j -lt $roots.Count; $j++) {
        if ((Within $roots[$i] $roots[$j]) -or (Within $roots[$j] $roots[$i])) { throw 'Policy roots overlap' }
    }
}
if (Get-ChildItem Env: | Where-Object Name -Match '^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*|EXEC_PATH|NAMESPACE|SSH.*|PROXY_COMMAND|TRACE.*)$') {
    throw 'Remove Git environment overrides before using this protocol'
}
$env:GIT_OPTIONAL_LOCKS = '0'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GIT_NO_LAZY_FETCH = '1'
$env:GIT_NO_REPLACE_OBJECTS = '1'
$env:GIT_CONFIG_GLOBAL = 'NUL'
$env:GIT_CONFIG_NOSYSTEM = '1'
function Git($Repo, [string[]]$Arguments) {
    & git.exe --no-pager -c core.hooksPath=NUL -c core.fsmonitor=false -c core.quotePath=false -c protocol.ext.allow=never -C $Repo @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Git failed ($LASTEXITCODE): $($Arguments[0])" }
}
function Assert-Repository($Repo) {
    $top = Safe-Path ([string](Git $Repo @('rev-parse','--show-toplevel')))
    if ($top -ne $Repo) { throw 'Repository root mismatch' }
    $gitDir = Safe-Path ([string](Git $Repo @('rev-parse','--absolute-git-dir')))
    if ($gitDir -ne (Join-Path $Repo '.git')) { throw 'Expected independent checkout' }
}
function Assert-NoOperation($Repo) {
    foreach ($name in 'MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_START','index.lock') {
        if (Test-Path -LiteralPath (Join-Path "$Repo\.git" $name)) { throw "Pending Git operation: $name" }
    }
}
function Get-Names($Repo, [string[]]$Options) {
    # Reject filenames Git must C-quote, including names with tabs or line breaks.
    @(Git $Repo (@('ls-files') + $Options)) | ForEach-Object {
        if ($_ -match '^"|[\x00-\x1f]') { throw 'Unsupported Git filename' }
        $_
    }
}
function Capture($Repo, [string[]]$Ignored = @(), [string[]]$Exclude = @()) {
    Assert-Repository $Repo
    Assert-NoOperation $Repo
    $rows = [ordered]@{}
    $staged = @(Git $Repo @('ls-files','--stage'))
    if ($staged -match '^160000 |^120000 |^[0-9]+ [0-9a-f]+ [1-3]\s') { throw 'Submodule, Git symlink or unresolved index' }
    $names = @(Get-Names $Repo @('--cached','--others','--exclude-standard')) + $Ignored
    foreach ($name in ($names | Sort-Object -Unique)) {
        if ($name -in $Exclude) { continue }
        $path = Child-Path $Repo $name
        if (Test-Path -LiteralPath $path -PathType Container) { throw "Expected file: $name" }
        $rows[$name] = if (Test-Path -LiteralPath $path -PathType Leaf) { Hash $path } else { $null }
    }
    $index = Join-Path $Repo '.git/index'
    [ordered]@{
        branch = [string](Git $Repo @('symbolic-ref','HEAD'))
        head = [string](Git $Repo @('rev-parse','HEAD'))
        index = if (Test-Path -LiteralPath $index -PathType Leaf) { Hash $index } else { $null }
        staged = $staged
        staged_delta = @(Git $Repo @('diff','--cached','--name-only','--no-renames'))
        status = @(Git $Repo @('status','--porcelain=v1','--untracked-files=all'))
        files = $rows
    }
}
function Fingerprint($Value) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 30 -Compress))
    $sha = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') } finally { $sha.Dispose() }
}
function Run-Path($RunId) {
    if ($RunId -cnotmatch '^[a-z0-9][a-z0-9-]{7,63}$') { throw 'Invalid run id' }
    Child-Path $backups $RunId
}
function Test-Same($Left, $Right) {
    $a = @($Left); $b = @($Right)
    if ($a.Count -ne $b.Count) { return $false }
    for ($i = 0; $i -lt $a.Count; $i++) { if ("$($a[$i])" -cne "$($b[$i])") { return $false } }
    $true
}
function Test-FileMap($Current, $Baseline) {
    # Compares by name and hash so the result does not depend on engine-specific ordering.
    $names = @($Current.Keys)
    $entries = @($Baseline.PSObject.Properties)
    if ($names.Count -ne $entries.Count) { return $false }
    foreach ($name in $names) {
        $entry = $Baseline.PSObject.Properties[$name]
        if (!$entry -or $entry.Name -cne $name -or "$($Current[$name])" -cne "$($entry.Value)") { return $false }
    }
    $true
}
function Get-Amendment($Plan) {
    # A protocol amendment lets an active run continue after its own protocol files changed.
    $path = Child-Path (Run-Path $Plan.run_id) protocol-amendment.json
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    $record = Read-Json $path
    $files = @($record.files.PSObject.Properties)
    if ($record.run_id -cne $Plan.run_id -or $record.plan_hash -cne (Hash (Child-Path (Run-Path $Plan.run_id) plan.json)) -or
        $record.prior_policy_hash -cne $Plan.policy_hash -or $record.policy_hash -cne (Hash $policyPath) -or
        [string]::IsNullOrWhiteSpace($record.user_reference) -or !$files.Count) { throw 'Invalid protocol amendment' }
    foreach ($file in $files) {
        if ($file.Name -cnotmatch '^(AGENTS\.md|\.agents/skills/safe-upstream-merge/[A-Za-z0-9._/-]+|docs/protocols/[A-Za-z0-9._-]+\.md)$' -or
            $file.Value -cnotmatch '^[0-9A-F]{64}$') { throw 'Protocol amendment may only cover protocol files' }
    }
    $record
}
function Get-Run($RunId) {
    $dir = Run-Path $RunId
    $plan = Read-Json (Child-Path $dir plan.json)
    if ($plan.run_id -cne $RunId -or $plan.upstream -cnotmatch '^[0-9a-f]{40}$' -or $plan.baseline.head -cnotmatch '^[0-9a-f]{40}$') { throw 'Invalid run' }
    if ((Hash $policyPath) -cne $plan.policy_hash -and !(Get-Amendment $plan)) { throw 'Stale run: policy changed without a protocol amendment' }
    $plan
}
function Require-Approval($Run, $Path, $Gate, $Scope, $EvidenceHash = '') {
    if ([string]::IsNullOrWhiteSpace($Path)) { throw "Missing approval for $Scope" }
    $approval = Read-Json (Safe-Path $Path)
    if ($approval.gate -cne $Gate -or $approval.scope -cne $Scope -or $approval.run_id -cne $Run.run_id -or
        $approval.local_sha -cne $Run.baseline.head -or $approval.upstream_sha -cne $Run.upstream -or
        $approval.plan_hash -cne (Hash (Child-Path (Run-Path $Run.run_id) plan.json)) -or
        $approval.evidence_hash -cne $EvidenceHash -or [string]::IsNullOrWhiteSpace($approval.user_reference)) {
        throw "Missing, mismatched or stale approval for $Scope"
    }
}
function Verify-Original($Run) {
    $current = Capture $source @($Run.ignored)
    foreach ($field in 'branch','head','index','staged','staged_delta') {
        if (!(Test-Same $current[$field] $Run.baseline.$field)) { throw "Protected checkout differs from approved baseline: $field" }
    }
    # Only files listed in a valid amendment may differ, and only by their approved hash.
    $amended = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $amendment = Get-Amendment $Run
    $approvedFiles = if ($amendment) { @($amendment.files.PSObject.Properties) } else { @() }
    foreach ($file in $approvedFiles) {
        if (!$current.files.Contains($file.Name) -or $current.files[$file.Name] -cne $file.Value) { throw "Amended protocol file changed: $($file.Name)" }
        [void]$amended.Add($file.Name)
    }
    foreach ($name in $amended) {
        $original = $Run.baseline.files.PSObject.Properties[$name]
        if ($original) { $current.files[$name] = $original.Value } else { $current.files.Remove($name) }
    }
    if (!(Test-FileMap $current.files $Run.baseline.files)) { throw 'Protected checkout differs from approved baseline: files' }
    if (!(Test-Same @($current.status | Where-Object { !$amended.Contains($_.Substring(3)) }) @($Run.baseline.status | Where-Object { !$amended.Contains($_.Substring(3)) }))) {
        throw 'Protected checkout differs from approved baseline: status'
    }
}
function Verify-Backup($Run) {
    $dir = Run-Path $Run.run_id
    $state = Read-Json (Child-Path $dir backup.json)
    foreach ($required in 'history.bundle','database-evidence.json') {
        if (!$state.artifacts.PSObject.Properties[$required]) { throw 'Incomplete backup artifact inventory' }
    }
    if ($Run.baseline.index -and !$state.artifacts.PSObject.Properties['git-index']) { throw 'Missing index backup' }
    if ($state.plan_hash -cne (Hash (Child-Path $dir plan.json))) { throw 'Backup belongs to another plan' }
    foreach ($entry in $state.artifacts.PSObject.Properties) {
        if ((Hash (Child-Path $dir $entry.Name)) -cne $entry.Value) { throw "Backup verification failed: $($entry.Name)" }
    }
    $db = Read-Json (Child-Path $dir database-evidence.json)
    if ($db.scope -cne 'none') {
        foreach ($artifact in $db.artifacts.PSObject.Properties) {
            if ((Hash (Child-Path $backups $artifact.Name)) -cne $artifact.Value) { throw 'Database dump verification failed' }
        }
    }
    foreach ($entry in $Run.baseline.files.PSObject.Properties) {
        if ($null -eq $entry.Value) { continue }
        if ((Hash (Child-Path (Child-Path $dir files) $entry.Name)) -cne $entry.Value) { throw "Backup file mismatch: $($entry.Name)" }
    }
    $state
}
function Workspace($RunId) { Child-Path $integration $RunId }
function Assert-Workspace($Run, [switch]$AllowMerge) {
    $repo = Workspace $Run.run_id
    $dir = Run-Path $Run.run_id
    $state = Read-Json (Child-Path $dir workspace.json)
    Assert-Repository $repo
    if ($state.plan_hash -cne (Hash (Child-Path $dir plan.json)) -or
        (Git $repo @('rev-parse','HEAD')) -cne $state.integration_head -or
        (Git $repo @('symbolic-ref','--short','HEAD')) -cne "codex/upstream-$($Run.run_id)" -or
        (Git $repo @('rev-parse',"$($Run.upstream)^{commit}")) -cne $Run.upstream -or
        (Test-Path -LiteralPath (Join-Path $repo '.git/objects/info/alternates'))) { throw 'Workspace identity or pinned commit mismatch' }
    if (!$AllowMerge) {
        Assert-NoOperation $repo
        if (@(Git $repo @('status','--porcelain','--untracked-files=all')).Count) { throw 'Workspace must be clean before merging' }
    } elseif ((Git $repo @('rev-parse','MERGE_HEAD')) -cne $Run.upstream) { throw 'Merge candidate is not pinned upstream' }
    $repo
}
