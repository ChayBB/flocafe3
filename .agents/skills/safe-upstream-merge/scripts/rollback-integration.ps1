param([Parameter(Mandatory)][string]$RunId,[switch]$Apply,[string]$Approval)
. "$PSScriptRoot/common.ps1"
$run = Get-Run $RunId
$dir = Run-Path $RunId
$repo = Workspace $RunId
Assert-Repository $repo
$state = Read-Json (Child-Path $dir workspace.json)
if ($state.plan_hash -cne (Hash (Child-Path $dir plan.json)) -or
    (Git $repo @('symbolic-ref','--short','HEAD')) -cne "codex/upstream-$RunId" -or
    (Git $repo @('rev-parse','HEAD')) -cne $state.integration_head) { throw 'Workspace identity mismatch' }
$name = "$RunId-quarantine"
$target = Child-Path $integration $name
if (Test-Path -LiteralPath $target) { throw 'Quarantine target already exists' }
if (!$Apply) { "Dry run: move $repo to $target"; return }
Require-Approval $run $Approval ROLLBACK quarantine (Hash (Child-Path $dir workspace.json))
Rename-Item -LiteralPath $repo -NewName $name
"Quarantined $target"
