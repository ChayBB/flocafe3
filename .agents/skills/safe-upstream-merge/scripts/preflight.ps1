param([string]$RunId = '', [string]$UpstreamSha = '', [string[]]$IncludeIgnored = @(), [string[]]$BackupOnly = @(), [switch]$RuntimePreflight)
. "$PSScriptRoot/common.ps1"
Assert-Repository $source
Assert-NoOperation $source
foreach ($command in 'git.exe','Get-FileHash') { Get-Command $command -ErrorAction Stop | Out-Null }
if ($RuntimePreflight) {
    . "$PSScriptRoot/isolation-providers.ps1"
    if ($RunId) { $run = Get-Run $RunId; Verify-Original $run }
    Get-NativePreflight $RunId | ConvertTo-Json -Depth 8
    return
}
$head = [string](Git $source @('rev-parse','HEAD'))
$disk = foreach ($root in $roots) {
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))
    if ($drive.AvailableFreeSpace -le 0) { throw "No free space: $root" }
    [ordered]@{ path=$root; exists=(Test-Path -LiteralPath $root); free_bytes=$drive.AvailableFreeSpace }
}
foreach ($name in $IncludeIgnored) {
    Child-Path $source $name | Out-Null
    if ($name -match '(?i)\.(db|sqlite3?)(-(wal|shm|journal))?$') { throw 'Back up live databases using the database procedure' }
    Git $source @('check-ignore','--',$name) | Out-Null
}
if (!$RunId) {
    [ordered]@{
        source=$source; head=$head; branch=(Git $source @('symbolic-ref','--short','HEAD'))
        status=@(Git $source @('status','--short','--untracked-files=all'))
        worktrees=@(Git $source @('worktree','list','--porcelain'))
        remotes=@(Git $source @('remote')); upstream=$policy.upstream_repository
        integrations=if (Test-Path -LiteralPath $integration) { @(Get-ChildItem -Name -LiteralPath $integration) } else { @() }
        roots=@($disk)
    } | ConvertTo-Json -Depth 8
    return
}
if ($UpstreamSha -cnotmatch '^[0-9a-f]{40}$') { throw 'Supply the assessed full upstream SHA' }
if ((Test-Path -LiteralPath (Run-Path $RunId)) -or (Test-Path -LiteralPath (Workspace $RunId))) { throw 'Run already exists' }
$baseline = Capture $source $IncludeIgnored
foreach ($name in $BackupOnly) {
    if (!$baseline.files.Contains($name)) { throw "Backup-only file not in baseline: $name" }
}
[ordered]@{
    run_id=$RunId; upstream=$UpstreamSha; policy_hash=(Hash $policyPath)
    ignored=@($IncludeIgnored); backup_only=@($BackupOnly); baseline=$baseline; baseline_fingerprint=(Fingerprint $baseline)
} | ConvertTo-Json -Depth 30
