function Get-NativePreflight($RunId) {
    $profile = $policy.isolation.native
    $qaPath = if ($RunId) { Child-Path $qa $RunId } else { $qa }
    $fixture = if ($RunId) { Child-Path $testData $RunId } else { $testData }
    $listeners = try { @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()) } catch { $null }
    $ports = [ordered]@{}
    foreach ($port in $profile.ports.PSObject.Properties) {
        $ports[$port.Name] = [ordered]@{ port=[int]$port.Value; busy=if ($null -eq $listeners) { $null } else { $port.Value -in @($listeners | ForEach-Object Port) } }
    }
    $account = try {
        ([Security.Principal.NTAccount]::new($env:COMPUTERNAME,[string]$profile.account)).Translate([Security.Principal.SecurityIdentifier]).Value
    } catch { $null }
    $broadAllow = @()
    $accessStatus = 'BLOCKED'
    try {
        $access = Get-Acl -LiteralPath $source
        $broad = @('S-1-1-0','S-1-5-11','S-1-5-32-545')
        $broadAllow = @($access.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) |
            Where-Object { $_.IdentityReference.Value -in $broad -and $_.AccessControlType -eq 'Allow' -and
                ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) } |
            ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
        if ($broadAllow.Count) { $accessStatus = 'BLOCKED: protected checkout has broad read grants' }
    } catch { $accessStatus = 'BLOCKED: protected checkout ACL unavailable' }
    [ordered]@{
        provider='native-isolated-qa'; qa_root=$qaPath; qa_root_exists=(Test-Path -LiteralPath $qaPath -PathType Container)
        test_data=$fixture; test_data_exists=(Test-Path -LiteralPath $fixture -PathType Container)
        account=$profile.account; account_sid=$account; ports=$ports; filesystem=$accessStatus
        protected_checkout_broad_read_grants=$broadAllow
    }
}

function Get-ReviewedProviderEvidence($Run, $Tree, $Provider, $EvidencePath) {
    if (!$EvidencePath) { throw "BLOCKED: $Provider requires independently reviewed isolation evidence" }
    $fixture = Child-Path $testData $Run.run_id
    $path = Safe-Path $EvidencePath
    if (!(Within $path $fixture) -or !(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'Evidence must be inside the run test-data root' }
    $evidence = Read-Json $path
    if ($evidence.provider -cne $Provider -or $evidence.run_id -cne $Run.run_id -or
        $evidence.candidate_tree -cne $Tree -or [string]::IsNullOrWhiteSpace($evidence.reviewer)) { throw 'Wrong provider evidence, run, tree or reviewer' }
    $required = @('workspace','database','user-data','environment','ports','filesystem','network','printer-mock',
        'payment-mock','side-effects','startup-scripts')
    if ($Provider -eq 'native-isolated-qa') {
        $preflight = Get-NativePreflight $Run.run_id
        if (!$preflight.account_sid -or $preflight.account_sid -cne $evidence.account_sid -or
            !$preflight.qa_root_exists -or !$preflight.test_data_exists -or
            $preflight.protected_checkout_broad_read_grants.Count -or
            @($preflight.ports.Values | Where-Object { $_.busy -ne $false }).Count) { throw 'BLOCKED: native account, workspace, ACL or port preflight failed' }
        $required += 'effective-non-admin-account'
    } else { $required += 'offline-guest-no-host-integration' }
    $artifacts = [ordered]@{}
    foreach ($check in $required) {
        $item = $evidence.checks.PSObject.Properties[$check]
        if (!$item -or $item.Value.status -cne 'PASS' -or !$item.Value.artifact -or
            $item.Value.sha256 -cnotmatch '^[0-9A-F]{64}$') { throw "BLOCKED: missing isolation evidence for $check" }
        $artifact = Child-Path $fixture $item.Value.artifact
        if ($artifact -eq $path -or (Hash $artifact) -cne $item.Value.sha256) { throw "Isolation artifact changed: $check" }
        $artifacts[$check] = $item.Value.sha256
    }
    [ordered]@{ record_hash=(Hash $path); artifacts=$artifacts }
}
