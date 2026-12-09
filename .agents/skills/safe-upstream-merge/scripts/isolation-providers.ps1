function Get-QaAccountSids([string]$Account) {
    $sid = ([Security.Principal.NTAccount]::new($env:COMPUTERNAME,$Account)).Translate([Security.Principal.SecurityIdentifier]).Value
    $sids = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    [void]$sids.Add($sid); [void]$sids.Add('S-1-1-0'); [void]$sids.Add('S-1-5-11')
    [void]$sids.Add('S-1-5-113'); [void]$sids.Add('S-1-2-0'); [void]$sids.Add('S-1-5-32-545')
    foreach ($group in (Get-LocalGroup)) {
        foreach ($member in @(Get-LocalGroupMember -Group $group.Name -ErrorAction SilentlyContinue)) {
            if ($member.SID -and $member.SID.Value -ceq $sid) { [void]$sids.Add($group.SID.Value) }
        }
    }
    $sids
}

function Get-EffectiveAccessMask($Sids, [string]$Path) {
    # Canonical order: explicit deny, explicit allow, inherited deny, inherited allow.
    $acl = Get-Acl -LiteralPath $Path
    $granted = 0; $pending = 0x1F01FF
    $ordered = @($acl.Access |
        Where-Object { $_.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::InheritOnly } |
        Sort-Object -Property @{Expression={$_.IsInherited}},
            @{Expression={$_.AccessControlType.ToString() -eq 'Deny'};Descending=$true})
    foreach ($rule in $ordered) {
        try { $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { continue }
        if (!$Sids.Contains($sid)) { continue }
        $mask = [int]$rule.FileSystemRights -band 0x1F01FF
        if ($rule.AccessControlType.ToString() -eq 'Deny') {
            $pending = $pending -band (-bnot $mask)
            $granted = $granted -band (-bnot $mask)
        } else {
            $granted = $granted -bor ($mask -band $pending)
        }
    }
    $granted
}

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
    $effective = [ordered]@{}
    $qaSids = $null
    if ($account) { $qaSids = try { Get-QaAccountSids $profile.account } catch { $null } }
    if ($qaSids) {
        # Evaluate the QA account's effective access on protected production paths.
        $protected = @([ordered]@{ name='checkout'; path=$source })
        foreach ($db in 'flo.db','flo.db-wal','flo.db-shm') {
            $p = Join-Path $source $db
            if (Test-Path -LiteralPath $p -PathType Leaf) { $protected += [ordered]@{ name=$db; path=$p } }
        }
        foreach ($entry in @(@{name='checkout_backups'; path=(Join-Path $source 'backups')},
                @{name='connector_env'; path=(Join-Path $source 'qr-ordering-server\.env')},
                @{name='backup_vault'; path=$backups})) {
            if (Test-Path -LiteralPath $entry.path) { $protected += $entry }
        }
        $profilePath = Join-Path $env:USERPROFILE 'AppData\Roaming\flo-desktop'
        if (Test-Path -LiteralPath $profilePath) { $protected += [ordered]@{ name='electron_profile'; path=$profilePath } }
        $violations = @()
        foreach ($entry in $protected) {
            $mask = Get-EffectiveAccessMask $qaSids $entry.path
            $effective[$entry.name] = '0x{0:X6}' -f $mask
            if ($mask -ne 0) { $violations += "$($entry.name) granted=0x{0:X6}" -f $mask }
        }
        if ($violations.Count) {
            $accessStatus = "BLOCKED: $($profile.account) holds effective access on protected paths"
        } else {
            $accessStatus = "PASS: effective denial verified for $($profile.account) on $($protected.Count) protected paths"
        }
    }
    try {
        $access = Get-Acl -LiteralPath $source
        $broad = @('S-1-1-0','S-1-5-11','S-1-5-32-545')
        $broadAllow = @($access.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) |
            Where-Object { $_.IdentityReference.Value -in $broad -and $_.AccessControlType -eq 'Allow' -and
                ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) } |
            ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
        if (!$qaSids -and $broadAllow.Count) { $accessStatus = 'BLOCKED: protected checkout has broad read grants' }
    } catch { if (!$qaSids) { $accessStatus = 'BLOCKED: protected checkout ACL unavailable' } }
    [ordered]@{
        provider='native-isolated-qa'; qa_root=$qaPath; qa_root_exists=(Test-Path -LiteralPath $qaPath -PathType Container)
        test_data=$fixture; test_data_exists=(Test-Path -LiteralPath $fixture -PathType Container)
        account=$profile.account; account_sid=$account; ports=$ports; filesystem=$accessStatus
        effective_access=$effective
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
            [string]$preflight.filesystem -cnotlike 'PASS:*' -or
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
