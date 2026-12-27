# NETWORK-PREFLIGHT-CHECK - standalone network preflight for the Elanous desktop app (Windows PowerShell 5.1 and 7).
# Run it ahead of time (your IT can run it too):  powershell -NoProfile -ExecutionPolicy Bypass -File network-preflight.ps1
# It checks each place the Elanous app reaches (HTTPS 443): pass / blocked / slow, the proxy in the way, the automatic
# alternative the app has, and one allow-list request to copy to IT. It writes network-preflight.txt (Korean summary) and
# network-preflight.json next to itself (or -OutDir). It sends nothing anywhere. No administrator needed.
# The target list is generated from graphs/policies/network-preflight.yaml (scripts/network-preflight-embed.ts) - edit the YAML.
param([string] $OutDir = '')
$ErrorActionPreference = 'Continue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

# PowerShell 5.1 parses BOM-less scripts as ANSI: Korean stays \u-escaped in source and is decoded at runtime.
function K([string] $Escaped) { return [regex]::Unescape($Escaped) }

# BEGIN-TARGETS (generated - do not edit by hand)
$policyJson = '{"timeout_ms":8000,"slow_ms":2500,"kit_alternative":{"ko":"\uc624\ud504\ub77c\uc778 \uc218\ub9ac \ud0a4\ud2b8 \ud30c\uc77c(.elanous-kit) \u2014 \uc124\uce58 \ud30c\uc77c\uc744 \ubc1b\uc740 \uacbd\ub85c(\uc608: Google Drive)\ub85c \ubc1b\uc544 \uc571\uc758 \u00ab\uc218\ub9ac \ud0a4\ud2b8 \ud30c\uc77c\ub85c \uc124\uce58\u00bb\ub85c \uac00\uc838\uc624\uae30","en":"Offline repair kit file (.elanous-kit) \u2014 get it the way the installer arrived (e.g. Google Drive) and import it with \u00abInstall from a repair kit file\u00bb"},"targets":[{"id":"updates-cdn","host":"updates.elanous.ai","url":"https://updates.elanous.ai/feed/pointer.json","port":443,"purpose":{"ko":"\ub370\uc2a4\ud06c\ud1b1 \uc5c5\ub370\uc774\ud2b8 \u00b7 \uc218\ub9ac \ubd80\ud488(\uc8fc \ubbf8\ub7ec)","en":"Desktop updates \u00b7 repair parts (primary mirror)"},"required":true,"alternatives":["github-mirror","kit"]},{"id":"github-mirror","host":"github.com","url":"https://github.com/ElanvitalAI/elanous/releases/download/doctor-remedy/manifest.json","port":443,"purpose":{"ko":"doctor-remedy \uc218\ub9ac \ubd80\ud488 \ubcf4\uc870 \ubbf8\ub7ec(GitHub Releases) \u00b7 bun \ub7f0\ud0c0\uc784 \ub0b4\ub824\ubc1b\uae30","en":"Repair parts secondary mirror (GitHub Releases) \u00b7 bun runtime download"},"required":false,"alternatives":["updates-cdn","kit"]},{"id":"github-assets","host":"release-assets.githubusercontent.com","url":"https://release-assets.githubusercontent.com/","port":443,"purpose":{"ko":"GitHub Releases \ud30c\uc77c \ub0b4\ub824\ubc1b\uae30(\ub9ac\ub2e4\uc774\ub809\ud2b8 \ub300\uc0c1)","en":"GitHub Releases file downloads (redirect target)"},"required":false,"alternatives":["updates-cdn","kit"]},{"id":"github-objects","host":"objects.githubusercontent.com","url":"https://objects.githubusercontent.com/","port":443,"purpose":{"ko":"GitHub \ud30c\uc77c \ub0b4\ub824\ubc1b\uae30(\uc61b \ub9ac\ub2e4\uc774\ub809\ud2b8 \ub300\uc0c1)","en":"GitHub file downloads (legacy redirect target)"},"required":false,"alternatives":["updates-cdn","kit"]},{"id":"npm-registry","host":"registry.npmjs.org","url":"https://registry.npmjs.org/elanous","port":443,"purpose":{"ko":"CLI \uc758\uc874\uc131 \ub0b4\ub824\ubc1b\uae30(npm \ub808\uc9c0\uc2a4\ud2b8\ub9ac \u00b7 \uc218\ub9ac \ubd80\ud488\uc774 \uc5c6\uc744 \ub54c\uc758 \ub9c8\uc9c0\ub9c9 \uacbd\ub85c)","en":"CLI dependency download (npm registry \u00b7 last road when no repair part)"},"required":false,"alternatives":["updates-cdn","github-mirror","kit"]},{"id":"grant-relay","host":"grant.elanous.ai","url":"https://grant.elanous.ai/","port":443,"purpose":{"ko":"Codex \uccb4\ud5d8 \uc88c\uc11d\u00b7\ucf54\ub4dc \uc911\uacc4","en":"Codex trial seats \u00b7 codes relay"},"required":true,"alternatives":["chatgpt","openai-api","kit"]},{"id":"chatgpt","host":"chatgpt.com","url":"https://chatgpt.com/","port":443,"purpose":{"ko":"ChatGPT \uc571\u00b7Codex \ub85c\uadf8\uc778","en":"ChatGPT app \u00b7 Codex sign-in"},"required":true,"alternatives":["openai-api","grant-relay"]},{"id":"openai-auth","host":"auth.openai.com","url":"https://auth.openai.com/","port":443,"purpose":{"ko":"OpenAI \uacc4\uc815 \ub85c\uadf8\uc778","en":"OpenAI account sign-in"},"required":true,"alternatives":["openai-api","grant-relay"]},{"id":"openai-api","host":"api.openai.com","url":"https://api.openai.com/v1/models","port":443,"purpose":{"ko":"OpenAI API(Codex \uc2e4\ud589)","en":"OpenAI API (Codex runs)"},"required":true,"alternatives":["chatgpt","grant-relay"]}]}'
# END-TARGETS
$policy = $policyJson | ConvertFrom-Json

function Test-Target($t) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $status = $null; $err = $null
  try {
    $req = [Net.HttpWebRequest]::Create($t.url)
    $req.Method = 'HEAD'
    $req.Timeout = [int]$policy.timeout_ms
    $req.ReadWriteTimeout = [int]$policy.timeout_ms
    $req.AllowAutoRedirect = $false
    $req.UserAgent = 'elanous-network-preflight/1'
    $res = $req.GetResponse()
    $status = [int]$res.StatusCode
    $res.Close()
  } catch [Net.WebException] {
    $we = $_.Exception
    if ($we.Response) { $status = [int]$we.Response.StatusCode; $we.Response.Close() }
    elseif ($we.Status -eq [Net.WebExceptionStatus]::Timeout) { $err = '' }
    else { $err = [string]$we.Status + ' ' + $we.Message }
  } catch { $err = $_.Exception.Message }
  $sw.Stop()
  $ms = [int]$sw.ElapsedMilliseconds
  $tls = $false; $reason = $null
  if ($null -ne $err -and $err -ne '') { $state = 'blocked'; $reason = $err; $tls = ($err -match 'TrustFailure|SecureChannelFailure|certificate') }
  elseif ($null -ne $err) { $state = 'blocked'; $reason = 'no answer in ' + $policy.timeout_ms + ' ms'; $ms = [Math]::Max($ms, [int]$policy.timeout_ms) }
  elseif ($status -eq 407) { $state = 'blocked'; $reason = 'HTTP 407 (proxy sign-in required)' }
  elseif ($ms -ge [int]$policy.timeout_ms) { $state = 'blocked'; $reason = 'no answer in ' + $policy.timeout_ms + ' ms' }
  elseif ($ms -ge [int]$policy.slow_ms) { $state = 'slow'; $reason = 'answered after ' + $ms + ' ms' }
  else { $state = 'pass' }
  return [ordered]@{ id = $t.id; host = $t.host; port = [int]$t.port; required = [bool]$t.required; status = $state
    ms = $(if ($err) { $null } else { $ms }); httpStatus = $status; reason = $reason; tlsInterception = $tls
    purpose = [ordered]@{ ko = $t.purpose.ko; en = $t.purpose.en } }
}

$results = @(); foreach ($t in $policy.targets) { $results += ,(Test-Target $t) }
$byId = @{}; foreach ($r in $results) { $byId[$r.id] = $r.status }
foreach ($r in $results) {
  $t = $policy.targets | Where-Object { $_.id -eq $r.id } | Select-Object -First 1
  $alts = @()
  if ($r.status -ne 'pass') {
    foreach ($a in @($t.alternatives)) {
      if ($a -eq 'kit') { $alts += ,([ordered]@{ id = 'kit'; ko = $policy.kit_alternative.ko; en = $policy.kit_alternative.en; available = $true }) }
      else {
        $o = $policy.targets | Where-Object { $_.id -eq $a } | Select-Object -First 1
        $alts += ,([ordered]@{ id = $a; ko = $o.host + ' - ' + $o.purpose.ko; en = $o.host + ' - ' + $o.purpose.en; available = ($byId[$a] -ne 'blocked') })
      }
    }
  }
  $r.alternatives = $alts
}

# proxy: environment, WinHTTP, the user's proxy settings (no credentials are printed)
$proxyEnv = @(); foreach ($k in 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY') { $v = [Environment]::GetEnvironmentVariable($k); if ($v) { $proxyEnv += ($k + '=' + ($v -replace '//[^@/]*@', '//')) } }
$winhttp = $null
# WinHTTP default proxy from the registry blob, never netsh prose (localized output): DWORD size, counter, flags (bit 2 = proxy),
# DWORD n + n bytes proxy, DWORD m + m bytes bypass.
try {
  $blob = [byte[]](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\Connections' -Name WinHttpSettings -ErrorAction Stop).WinHttpSettings
  if ($blob.Length -ge 16) {
    $flags = [BitConverter]::ToUInt32($blob, 8); $n = [BitConverter]::ToUInt32($blob, 12)
    if (($flags -band 2) -and $n -gt 0 -and (16 + $n) -le $blob.Length) { $winhttp = [Text.Encoding]::ASCII.GetString($blob, 16, $n) }
  }
} catch { }
$userProxy = $null
try {
  $is = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop
  if ($is.ProxyEnable -eq 1) { $userProxy = $(if ($is.ProxyServer) { [string]$is.ProxyServer } else { 'enabled' }) }
  elseif ($is.AutoConfigURL) { $userProxy = 'PAC ' + $is.AutoConfigURL }
} catch { }
$proxy = [ordered]@{ env = $proxyEnv; winhttp = $winhttp; userProxy = $userProxy; detected = ($proxyEnv.Count -gt 0 -or $winhttp -or $userProxy) }

$need = @($results | Where-Object { $_.status -ne 'pass' })
$it = $null
if ($need.Count) {
  $hosts = @($need | ForEach-Object { $_.host } | Select-Object -Unique) -join ', '
  $ko = @((K '[\ud5c8\uc6a9 \uc694\uccad] Elanous \ub370\uc2a4\ud06c\ud1b1 \ud658\uacbd'), (K '\uc544\ub798 \ub3c4\uba54\uc778\uc73c\ub85c \ub098\uac00\ub294 HTTPS(443) \uc5f0\uacb0 \ud5c8\uc6a9\uc744 \ubd80\ud0c1\ub4dc\ub9bd\ub2c8\ub2e4.'))
  $en = @('[Allow-list request] Elanous desktop environment', 'Please allow outbound HTTPS (443) to the domains below.')
  foreach ($r in $need) {
    $ko += ('- ' + $r.host + ' (TCP ' + $r.port + ', HTTPS) - ' + $r.purpose.ko + $(if ($r.required) { (K ' [\ud544\uc218]') } else { '' }))
    $en += ('- ' + $r.host + ' (TCP ' + $r.port + ', HTTPS) - ' + $r.purpose.en + $(if ($r.required) { ' [required]' } else { '' }))
  }
  $ko += (K '\ubcf4\uc548 \uc124\uba85: \ub0b4\ub824\ubc1b\ub294 \uc218\ub9ac \ubd80\ud488\uc740 \ub0b4\uc6a9 \ud574\uc2dc(sha256)\ub85c \uc8fc\uc18c\uac00 \uc815\ud574\uc9c0\uace0 Elanous \uc11c\uba85(Ed25519)\uc774 \uac80\uc99d\ub41c \uac83\ub9cc \uc124\uce58\ub429\ub2c8\ub2e4. \uace0\uac1d \ub370\uc774\ud130\ub294 \uc804\uc1a1\ud558\uc9c0 \uc54a\uc2b5\ub2c8\ub2e4(\uc810\uac80 \uacb0\uacfc\ub3c4 \uc0ac\uc6a9\uc790\uac00 \ub3d9\uc758\ud574 \ubcf4\ub0bc \ub54c\ub9cc).')
  $ko += ((K '\ud5c8\uc6a9 \ub300\uc0c1 \ub3c4\uba54\uc778: ') + $hosts)
  $en += 'Security note: repair parts are content-addressed (sha256) and installed only after the Elanous signature (Ed25519) verifies. No customer data is sent (this report too only when the user chooses to send it).'
  $en += ('Domains: ' + $hosts)
  $it = [ordered]@{ ko = ($ko -join "`n"); en = ($en -join "`n") }
}

$report = [ordered]@{ v = 1; checkedAt = [DateTime]::UtcNow.ToString('o'); platform = 'win32'; proxy = $proxy; results = $results
  blocked = @($results | Where-Object { $_.status -eq 'blocked' } | ForEach-Object { $_.id })
  slow = @($results | Where-Object { $_.status -eq 'slow' } | ForEach-Object { $_.id }); itRequest = $it }

$mark = @{ pass = (K '\ud1b5\uacfc'); slow = (K '\ub290\ub9bc'); blocked = (K '\ucc28\ub2e8') }
$lines = @((K '\ub124\ud2b8\uc6cc\ud06c \uc0ac\uc804 \uc810\uac80 (Elanous)'), ((K '\uc810\uac80 \uc2dc\uac01: ') + $report.checkedAt), '')
foreach ($r in $results) {
  $lines += ($mark[$r.status] + '  ' + $r.host + ':' + $r.port + '  ' + $(if ($null -eq $r.ms) { '-' } else { [string]$r.ms + ' ms' }) + '  ' + $r.purpose.ko + $(if ($r.reason) { '  (' + $r.reason + ')' } else { '' }) + $(if ($r.tlsInterception) { (K '  [\ud68c\uc0ac \ud504\ub85d\uc2dc\uac00 HTTPS \ub97c \uc5ec\ub294 \uac83\uc73c\ub85c \ubcf4\uc784]') } else { '' }))
}
$lines += ''
if ($proxy.detected) { $lines += ((K '\ud504\ub85d\uc2dc: ') + (@($proxyEnv + @($(if ($winhttp) { 'WinHTTP ' + $winhttp }), $(if ($userProxy) { (K '\uc0ac\uc6a9\uc790 ') + $userProxy })) | Where-Object { $_ }) -join ' / ')) }
else { $lines += (K '\ud504\ub85d\uc2dc: \uac10\uc9c0 \uc548 \ub428') }
if (-not $need.Count) { $lines += ''; $lines += (K '\ubaa8\ub4e0 \ub300\uc0c1 \ud1b5\uacfc - \uc870\uce58 \ud544\uc694 \uc5c6\uc74c.') }
else {
  $lines += ''; $lines += (K '\uc790\ub3d9 \ub300\uc548:')
  foreach ($r in $need) {
    $lines += ('- ' + $r.host + ':')
    if (-not $r.alternatives.Count) { $lines += (K '    \ub300\uc548 \uc5c6\uc74c - \ud5c8\uc6a9\uc774 \ud544\uc694\ud569\ub2c8\ub2e4.') }
    foreach ($a in $r.alternatives) { $lines += ('    ' + $(if ($a.available) { (K '\uc0ac\uc6a9 \uac00\ub2a5') } else { (K '\uc774\uac83\ub3c4 \ub9c9\ud798') }) + ' / ' + $a.ko) }
  }
  $lines += ''; $lines += (K '--- \uace0\uac1d IT \uc694\uccad \ubb38\uc548 (\ubcf5\uc0ac\ud574\uc11c \ubcf4\ub0b4\uae30) ---'); $lines += $it.ko; $lines += ''; $lines += $it.en; $lines += (K '--- \ub05d ---')
}
$text = $lines -join "`r`n"

$dir = $(if ($OutDir) { $OutDir } elseif ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path })
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($true)
[IO.File]::WriteAllText((Join-Path $dir 'network-preflight.txt'), $text, $utf8)
[IO.File]::WriteAllText((Join-Path $dir 'network-preflight.json'), ($report | ConvertTo-Json -Depth 8), $utf8)
Write-Output $text
Write-Output ''
Write-Output ('Saved: ' + (Join-Path $dir 'network-preflight.txt') + ' / network-preflight.json (nothing was sent)')
if (@($results | Where-Object { $_.required -and $_.status -eq 'blocked' }).Count) { exit 1 }
