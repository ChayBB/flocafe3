param(
    [Parameter(Mandatory)][string]$RunId,
    [ValidateSet('PlanOnly','Approved')][string]$Mode='PlanOnly',
    [string]$Approval
)
. "$PSScriptRoot/common.ps1"
$run = Get-Run $RunId
Verify-Original $run
if ($Mode -eq 'PlanOnly') {
    [pscustomobject]@{ mode=$Mode; run_id=$RunId; local_sha=$run.baseline.head; upstream_sha=$run.upstream; workspace=(Workspace $RunId) }
    return
}
$dir = Run-Path $RunId
$repo = Assert-Workspace $run
Verify-Backup $run | Out-Null
$evidence = Fingerprint @((Hash (Child-Path $dir backup.json)),(Hash (Child-Path $dir workspace.json)))
Require-Approval $run $Approval C integrate $evidence
try {
    Git $repo @('-c','merge.autostash=false','-c','user.name=FloCafe Integration','-c','user.email=integration@localhost','-c','rerere.enabled=false','merge','--no-commit','--no-ff','--no-edit',$run.upstream)
} catch {
    $conflicts = @(Git $repo @('diff','--name-only','--diff-filter=U'))
    if ($conflicts.Count) {
        Write-Json ([ordered]@{ upstream=$run.upstream; unresolved=$conflicts }) (Child-Path $dir conflicts.json)
        throw 'Merge conflicts recorded. Stop for Gate D.'
    }
    throw
}
$mergeHead = Join-Path $repo '.git/MERGE_HEAD'
if (!(Test-Path -LiteralPath $mergeHead -PathType Leaf)) {
    'Approved upstream is already integrated. No candidate merge was created.'
    return
}
Assert-Workspace $run -AllowMerge
Verify-Original $run
