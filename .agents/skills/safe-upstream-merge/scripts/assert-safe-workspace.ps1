param([Parameter(Mandatory)][string]$RunId,[switch]$MergeInProgress,[switch]$ResolveConflicts,[string]$Approval)
. "$PSScriptRoot/common.ps1"
$run = Get-Run $RunId
Verify-Original $run
$repo = Assert-Workspace $run -AllowMerge:($MergeInProgress -or $ResolveConflicts)
if ($ResolveConflicts) {
    $conflicts = Child-Path (Run-Path $RunId) conflicts.json
    Require-Approval $run $Approval D resolve-conflicts (Hash $conflicts)
}
$repo
