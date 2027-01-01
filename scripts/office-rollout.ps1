# Administrative HTTPS/Kerberos lane. Never bypass UAC or emit remote error details.
$ErrorActionPreference = 'Stop'
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
try {
    # Compare the target clock to the controller before using its certificate validation.
    $referenceUtc = [DateTime]::UtcNow.ToString('o')
    $result = Invoke-Command -ComputerName $request.target.host -UseSSL -Authentication Kerberos -ConfigurationName $request.configurationName -ArgumentList $request, $referenceUtc -ScriptBlock {
        param($r, $referenceUtc)
        $ErrorActionPreference = 'Stop'
        try {
            $reference = [DateTimeOffset]::ParseExact($referenceUtc, 'o', [Globalization.CultureInfo]::InvariantCulture)
            if ([Math]::Abs(([DateTimeOffset]::UtcNow - $reference).TotalSeconds) -gt 300) {
                return @{ status = 'needs-human'; reason = 'clock-skew' }
            }
        } catch { return @{ status = 'needs-human'; reason = 'clock-skew' } }
        $status = 'failed'; $reason = 'install-failed'; $scratch = $null
        try {
            $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
            $principal = New-Object Security.Principal.WindowsPrincipal($identity)
            if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
                return @{ status = 'needs-human'; reason = 'uac-required' }
            }
            if ($r.stage -eq 'install') {
            $scratch = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
            New-Item -ItemType Directory -Path $scratch | Out-Null
            $setup = Join-Path $scratch 'setup.exe'
            # Refuse redirects: a permitted feed must not redirect the installer to another origin.
            Invoke-WebRequest -UseBasicParsing -Uri $r.artifact.url -MaximumRedirection 0 -OutFile $setup | Out-Null
            $reason = 'signature-refused'
            $hash = [Security.Cryptography.SHA512]::Create()
            try { $digest = [Convert]::ToBase64String($hash.ComputeHash([IO.File]::ReadAllBytes($setup))) } finally { $hash.Dispose() }
            $signature = Get-AuthenticodeSignature -FilePath $setup
            if ($digest -cne $r.artifact.sha512 -or $signature.Status -ne 'Valid' -or
                $null -eq $signature.TimeStamperCertificate -or
                $signature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -cne $r.publisher) {
                return @{ status = 'failed'; reason = $reason }
            }
            $reason = 'install-failed'
            $process = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
            if ($process.ExitCode -ne 0) { return @{ status = 'failed'; reason = $reason } }
            } elseif ($r.stage -ne 'doctor') { return @{ status = 'needs-human'; reason = 'remote-outcome-unknown' } }
            $reason = 'doctor-unavailable'
            $doctor = Get-Command eln -ErrorAction SilentlyContinue
            if (-not $doctor) { return @{ status = 'needs-human'; reason = $reason } }
            $reason = 'doctor-failed'
            & $doctor.Source doctor --onboarding --fix --yes *> $null
            if ($LASTEXITCODE -ne 0) { return @{ status = 'failed'; reason = $reason } }
            $status = 'installed'; $reason = 'installed'
        } catch {
            # Only transport native setup errors. Never forward exception text or paths.
            if ($reason -eq 'install-failed') {
                for ($ex = $_.Exception; $null -ne $ex; $ex = $ex.InnerException) {
                    if ($ex -is [ComponentModel.Win32Exception]) {
                        return @{ status = 'failed'; reason = $reason; win32 = $ex.NativeErrorCode }
                    }
                    if (($ex.HResult -band 0xffff0000) -eq 0x80070000) {
                        return @{ status = 'failed'; reason = $reason; win32 = ($ex.HResult -band 0xffff) }
                    }
                }
            }
        } finally {
            if ($scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue }
        }
        @{ status = $status; reason = $reason }
    }
    @{ status = $result.status; reason = $result.reason; win32 = $result.win32 } | ConvertTo-Json -Compress
} catch {
    # A disconnected remoting call may still be running. Inspect it before retrying.
    @{ status = 'needs-human'; reason = 'remote-outcome-unknown' } | ConvertTo-Json -Compress
}
