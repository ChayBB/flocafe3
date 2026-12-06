param([Parameter(Mandatory)][string]$RunId)
. "$PSScriptRoot/common.ps1"
$run = Get-Run $RunId
Verify-Original $run
'PASS: protected checkout matches approved branch, HEAD, index, status and file hashes. Database access requires separate audit evidence.'
