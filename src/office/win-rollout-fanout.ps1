param(
  [Parameter(Mandatory = $true)][string]$InstallerPath,
  [Parameter(Mandatory = $true)][string]$ExpectedSha256,
  [Parameter(Mandatory = $true)][string]$ExpectedPublisher,
  [Parameter(Mandatory = $true)][string]$ExpectedVersion,
  [ValidateSet('https', 'kerberos')][string]$Transport = 'kerberos',
  [string]$ConfigurationName = '',
  [int]$ThrottleLimit = 8,
  [int]$Port = 0,
  [int]$OperationTimeoutMs = 120000
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if (-not $env:ELANOUS_ROLLOUT_TARGETS) {
  throw 'ELANOUS_ROLLOUT_TARGETS is required.'
}
$targets = @($env:ELANOUS_ROLLOUT_TARGETS | ConvertFrom-Json)
if ($targets.Count -eq 0) {
  throw 'At least one rollout target is required.'
}

if (-not (Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {
  throw 'Staged installer is missing.'
}
$localHash = (Get-FileHash -LiteralPath $InstallerPath -Algorithm SHA256).Hash
if ($localHash -ine $ExpectedSha256) {
  throw 'Staged installer SHA-256 mismatch.'
}
$localSig = Get-AuthenticodeSignature -LiteralPath $InstallerPath
$localSigner = if ($localSig.SignerCertificate) {
  $localSig.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
} else { '' }
if ($localSig.Status -ne 'Valid' -or $null -eq $localSig.TimeStamperCertificate -or $localSigner -cne $ExpectedPublisher) {
  throw 'Staged installer Authenticode signature verification failed.'
}

$sessionOption = New-PSSessionOption -OperationTimeout $OperationTimeoutMs -OpenTimeout $OperationTimeoutMs
$installerLeaf = [System.IO.Path]::GetFileName($InstallerPath)
$remoteStageSubdir = 'ElanousRollout-' + [guid]::NewGuid().ToString('N')
$batchSize = [Math]::Max(1, $ThrottleLimit)

$remoteInstallScript = {
  param(
    [string]$StageSubdir,
    [string]$InstallerName,
    [string]$Sha256,
    [string]$Publisher,
    [string]$Version
  )
  $ErrorActionPreference = 'Stop'
  $remoteDir = Join-Path $env:LOCALAPPDATA (Join-Path 'Temp' $StageSubdir)
  $remoteInstaller = Join-Path $remoteDir $InstallerName
  try {
    if (-not (Test-Path -LiteralPath $remoteInstaller -PathType Leaf)) {
      return [ordered]@{ status = 'failed'; stage = 'verify'; reason = 'installer-missing'; exitCode = $null; verifiedBeforeExecution = $false }
    }
    $hash = (Get-FileHash -LiteralPath $remoteInstaller -Algorithm SHA256).Hash
    if ($hash -ine $Sha256) {
      return [ordered]@{ status = 'failed'; stage = 'verify'; reason = 'hash-mismatch'; exitCode = $null; verifiedBeforeExecution = $false }
    }
    $sig = Get-AuthenticodeSignature -LiteralPath $remoteInstaller
    $signer = if ($sig.SignerCertificate) {
      $sig.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    } else { '' }
    if ($sig.Status -ne 'Valid' -or $null -eq $sig.TimeStamperCertificate -or $signer -cne $Publisher) {
      return [ordered]@{ status = 'failed'; stage = 'verify'; reason = 'signature-invalid'; exitCode = $null; verifiedBeforeExecution = $false }
    }
    $proc = Start-Process -FilePath $remoteInstaller -ArgumentList '/S' -Wait -PassThru
    if ($proc.ExitCode -ne 0) {
      return [ordered]@{ status = 'failed'; stage = 'install'; reason = 'installer-exit-nonzero'; exitCode = [int]$proc.ExitCode; verifiedBeforeExecution = $true }
    }
    return [ordered]@{ status = 'succeeded'; stage = 'complete'; reason = 'installed'; exitCode = 0; verifiedBeforeExecution = $true; version = $Version }
  } finally {
    if (Test-Path -LiteralPath $remoteDir) {
      Remove-Item -LiteralPath $remoteDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

for ($offset = 0; $offset -lt $targets.Count; $offset += $batchSize) {
  $end = [Math]::Min($targets.Count - 1, $offset + $batchSize - 1)
  $batch = @($targets[$offset..$end])
  $connected = @()
  $ready = @()

  try {
    foreach ($t in $batch) {
      $sessParams = @{
        ComputerName  = [string]$t.host
        SessionOption = $sessionOption
        ErrorAction   = 'Stop'
      }
      if ($Transport -eq 'https') { $sessParams.UseSSL = $true } else { $sessParams.Authentication = 'Kerberos' }
      if ($ConfigurationName) { $sessParams.ConfigurationName = $ConfigurationName }
      if ($Port -gt 0) { $sessParams.Port = $Port }

      try {
        $session = New-PSSession @sessParams
        $connected += [pscustomobject]@{ target = $t; session = $session }
      } catch {
        [ordered]@{
          targetId                = [string]$t.id
          host                    = [string]$t.host
          status                  = 'unreachable'
          stage                   = 'connect'
          reason                  = 'winrm-unreachable'
          exitCode                = $null
          verifiedBeforeExecution = $false
        } | ConvertTo-Json -Compress
      }
    }

    foreach ($entry in $connected) {
      $t = $entry.target
      $session = $entry.session
      try {
        $remoteDir = Invoke-Command -Session $session -ScriptBlock {
          param([string]$Subdir)
          $dir = Join-Path $env:LOCALAPPDATA (Join-Path 'Temp' $Subdir)
          New-Item -ItemType Directory -Path $dir -Force | Out-Null
          $dir
        } -ArgumentList $remoteStageSubdir
        $remoteInstaller = Join-Path ([string]$remoteDir) $installerLeaf
        Copy-Item -LiteralPath $InstallerPath -Destination $remoteInstaller -ToSession $session -Force
        $ready += $entry
      } catch {
        [ordered]@{
          targetId                = [string]$t.id
          host                    = [string]$t.host
          status                  = 'failed'
          stage                   = 'stage'
          reason                  = 'copy-failed'
          exitCode                = $null
          verifiedBeforeExecution = $false
        } | ConvertTo-Json -Compress
      }
    }

    if ($ready.Count -gt 0) {
      $targetByRunspace = @{}
      $readySessions = @()
      foreach ($entry in $ready) {
        $targetByRunspace[$entry.session.InstanceId.Guid] = $entry.target
        $readySessions += $entry.session
      }
      $reported = @{}
      $invokeErrors = $null
      $results = Invoke-Command -Session $readySessions -ThrottleLimit $ThrottleLimit -ScriptBlock $remoteInstallScript -ArgumentList $remoteStageSubdir, $installerLeaf, $ExpectedSha256, $ExpectedPublisher, $ExpectedVersion -ErrorAction SilentlyContinue -ErrorVariable invokeErrors
      foreach ($res in @($results)) {
        if ($null -eq $res) { continue }
        $t = $targetByRunspace[$res.RunspaceId.Guid]
        if ($null -eq $t) {
          $t = ($ready | Where-Object { $_.target.host -ieq [string]$res.PSComputerName } | Select-Object -First 1).target
        }
        if ($null -eq $t) { continue }
        $reported[[string]$t.id] = $true
        [ordered]@{
          targetId                = [string]$t.id
          host                    = [string]$t.host
          status                  = [string]$res.status
          stage                   = [string]$res.stage
          reason                  = [string]$res.reason
          exitCode                = $res.exitCode
          verifiedBeforeExecution = [bool]$res.verifiedBeforeExecution
          version                 = $res.version
        } | ConvertTo-Json -Compress
      }
      foreach ($entry in $ready) {
        $t = $entry.target
        if (-not $reported.ContainsKey([string]$t.id)) {
          [ordered]@{
            targetId                = [string]$t.id
            host                    = [string]$t.host
            status                  = 'failed'
            stage                   = 'install'
            reason                  = 'remote-execution-failed'
            exitCode                = $null
            verifiedBeforeExecution = $false
          } | ConvertTo-Json -Compress
        }
      }
    }
  } finally {
    if ($connected.Count -gt 0) {
      $sessions = @($connected | ForEach-Object { $_.session })
      Remove-PSSession -Session $sessions -ErrorAction SilentlyContinue
    }
  }
}
