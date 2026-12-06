param(
    [Parameter(Mandatory)][string]$PlanPath,
    [Parameter(Mandatory)][string]$Approval,
    [Parameter(Mandatory)][string]$DatabaseEvidence
)
. "$PSScriptRoot/common.ps1"
$PlanPath = Safe-Path $PlanPath
$run = Read-Json $PlanPath
$dir = Run-Path $run.run_id
if ((Test-Path -LiteralPath $dir) -or $run.policy_hash -cne (Hash $policyPath) -or
    $run.upstream -cnotmatch '^[0-9a-f]{40}$' -or (Fingerprint $run.baseline) -cne $run.baseline_fingerprint) { throw 'Invalid or reused plan' }
$gate = Read-Json (Safe-Path $Approval)
if ($gate.gate -cne 'A' -or $gate.scope -cne 'backup' -or $gate.run_id -cne $run.run_id -or
    $gate.local_sha -cne $run.baseline.head -or $gate.upstream_sha -cne $run.upstream -or
    $gate.plan_hash -cne (Hash $PlanPath) -or $gate.evidence_hash -cne '' -or
    [string]::IsNullOrWhiteSpace($gate.user_reference)) { throw 'Missing or invalid Gate A' }
Verify-Original $run
$db = Read-Json (Safe-Path $DatabaseEvidence)
if ($db.plan_hash -cne (Hash $PlanPath) -or $db.result -cne 'PASS' -or !$db.scope -or !$db.recovery_evidence) { throw 'Verified database backup or documented inapplicability required' }
# Separate backup operator must provision the vault with restricted ACLs first.
if (!(Test-Path -LiteralPath $backups -PathType Container)) { throw 'Provision the restricted backup root first' }
New-Item -ItemType Directory -Path $dir | Out-Null
Copy-Item -LiteralPath $PlanPath -Destination (Child-Path $dir plan.json)
Copy-Item -LiteralPath $DatabaseEvidence -Destination (Child-Path $dir database-evidence.json)
$bundle = Child-Path $dir history.bundle
Git $source @('bundle','create',$bundle,'--all') | Out-Null
$recovery = Child-Path $dir recovery
Git $dir @('clone','--no-checkout','--no-local','--',$bundle,$recovery) | Out-Null
Git $recovery @('bundle','verify',$bundle) | Out-Null
Git $recovery @('fsck','--full','--no-reflogs') | Out-Null
if ((Git $recovery @('rev-parse',"$($run.baseline.head)^{commit}")) -cne $run.baseline.head) { throw 'Backup does not contain baseline commit' }
$artifacts = [ordered]@{'history.bundle'=(Hash $bundle);'database-evidence.json'=(Hash (Child-Path $dir database-evidence.json))}
if ($db.scope -cne 'none') {
    if (!$db.PSObject.Properties['artifacts'] -or !@($db.artifacts.PSObject.Properties).Count) { throw 'Database dump artifact hashes required' }
    foreach ($artifact in $db.artifacts.PSObject.Properties) {
        $dump = Child-Path $backups $artifact.Name
        if ((Hash $dump) -cne $artifact.Value) { throw 'Database dump hash mismatch' }
    }
}
if ($run.baseline.index) {
    $index = Child-Path $dir git-index
    Copy-Item -LiteralPath (Join-Path $source '.git/index') -Destination $index
    if ((Hash $index) -cne $run.baseline.index) { throw 'Index changed during backup' }
    $artifacts['git-index'] = Hash $index
}
$stagedObjects = Child-Path $dir staged-objects
[IO.Directory]::CreateDirectory($stagedObjects) | Out-Null
foreach ($line in $run.baseline.staged) {
    $parts = $line -split "`t", 2
    if ($parts.Count -ne 2 -or $parts[1] -cnotin @($run.baseline.staged_delta)) { continue }
    $oid = ($parts[0] -split ' ')[1]
    if ($oid -notmatch '^[0-9a-f]{40}$') { throw 'Invalid staged object id' }
    $artifact = "staged-objects/$oid"
    if ($artifacts.Contains($artifact)) { continue }
    $blob = Child-Path $dir $artifact
    # Stream Git object bytes without PowerShell text transcoding.
    $process = Start-Process git -ArgumentList '-C', ('"' + $source + '"'), 'cat-file', 'blob', $oid -RedirectStandardOutput $blob -NoNewWindow -Wait -PassThru
    if ($process.ExitCode -ne 0 -or (Git $recovery @('hash-object','--no-filters',$blob)) -cne $oid) { throw 'Staged blob backup mismatch' }
    $artifacts[$artifact] = Hash $blob
}
$files = Child-Path $dir files
[IO.Directory]::CreateDirectory($files) | Out-Null
foreach ($file in $run.baseline.files.PSObject.Properties) {
    if ($null -eq $file.Value) { continue }
    $target = Child-Path $files $file.Name
    [IO.Directory]::CreateDirectory((Split-Path -Parent $target)) | Out-Null
    Copy-Item -LiteralPath (Child-Path $source $file.Name) -Destination $target
}
Verify-Original $run
Write-Json ([ordered]@{ plan_hash=(Hash (Child-Path $dir plan.json)); artifacts=$artifacts }) (Child-Path $dir backup.json)
try { Verify-Backup $run | Out-Null } catch {
    Rename-Item -LiteralPath (Child-Path $dir backup.json) -NewName failed-backup.json
    throw
}
"Verified backup: $dir"
