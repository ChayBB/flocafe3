param([Parameter(Mandatory)][string]$RunId,[string]$Evidence,[string]$Approval,[ValidateSet('native-isolated-qa','windows-sandbox','virtual-machine')][string]$Provider)
. "$PSScriptRoot/common.ps1"
$run = Get-Run $RunId
if (!$Provider) { $Provider = $policy.isolation.default_provider }
$status = [ordered]@{
    isolation_provider=$Provider; native_preflight=$null
    local_baseline=$run.baseline.head; upstream_commit=$run.upstream
    original_integrity='NOT TESTED'; backup_verification='NOT TESTED'; conflict_summary=@()
    checks=[ordered]@{}; remaining_blockers=@(); release_readiness='BLOCKED'
}
if ($Provider -eq 'native-isolated-qa') {
    . "$PSScriptRoot/isolation-providers.ps1"
    $status.native_preflight = Get-NativePreflight $RunId
}
try { Verify-Original $run; $status.original_integrity='PASS' } catch {
    $status.original_integrity='FAIL'; $status.remaining_blockers+= $_.Exception.Message
}
try { Verify-Backup $run | Out-Null; $status.backup_verification='PASS' } catch {
    $status.backup_verification='BLOCKED'; $status.remaining_blockers+= $_.Exception.Message
}
$repo = $null
try {
    $repo = Assert-Workspace $run -AllowMerge
    $status.conflict_summary = @(Git $repo @('diff','--name-only','--diff-filter=U'))
    if ($status.conflict_summary.Count) { $status.remaining_blockers+='Unresolved conflicts' }
} catch { $status.remaining_blockers+= $_.Exception.Message }
$checks = @('protected-features','database-assessment','database-access-audit','production-config','runtime-isolation','build','rollback-plan') + @($policy.critical_tests)
if ($Evidence) {
    $path = Safe-Path $Evidence
    $record = Read-Json $path
    if ($record.isolation_provider -cne $Provider -or $record.run_id -cne $RunId -or $record.upstream_sha -cne $run.upstream -or
        $record.local_sha -cne $run.baseline.head -or !$repo -or $record.integration_tree -cne (Git $repo @('write-tree'))) {
        throw 'QA evidence belongs to another candidate'
    }
}
foreach ($check in $checks) {
    $result = 'NOT TESTED'
    if ($Evidence) {
        $entry = $record.checks.PSObject.Properties[$check]
        if ($entry -and $entry.Value.status -cin @('PASS','FAIL','BLOCKED','NOT TESTED') -and $entry.Value.evidence) {
            $result = $entry.Value.status
        }
    }
    $status.checks[$check]=$result
    if ($result -cne 'PASS') { $status.remaining_blockers+= "$check ($result)" }
}
if (!$status.remaining_blockers.Count) {
    $status.release_readiness='Awaiting Gate E'
    if ($Approval) {
        Require-Approval $run $Approval E release-candidate (Hash $path)
        $status.release_readiness='PASS'
    }
}
$status | ConvertTo-Json -Depth 10
