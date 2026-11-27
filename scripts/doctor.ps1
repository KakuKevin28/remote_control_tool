# 掌上控制台连接诊断：查后端服务、防火墙规则、网络分类和可用地址，直接给出平板该填的地址。
# 只读脚本，不改任何系统设置。用法：powershell -ExecutionPolicy Bypass -File scripts\doctor.ps1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $root 'config.json'
$firewallName = 'Palm Console 8787'
$issues = New-Object System.Collections.ArrayList
$entries = New-Object System.Collections.ArrayList

function Write-Head([string]$text) {
  Write-Host ''
  Write-Host ('== ' + $text) -ForegroundColor Cyan
}
function Write-Ok([string]$text) { Write-Host ('  [OK]   ' + $text) -ForegroundColor Green }
function Write-Bad([string]$text) { Write-Host ('  [问题] ' + $text) -ForegroundColor Red }
function Write-Warn([string]$text) { Write-Host ('  [注意] ' + $text) -ForegroundColor Yellow }
function Write-Info([string]$text) { Write-Host ('  ' + $text) }
function Add-Issue([string]$text) { [void]$issues.Add($text) }

$port = 8787
if (Test-Path $configPath) {
  try {
    $config = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($config.port) { $port = [int]$config.port }
  } catch {
    Write-Bad ('config.json 解析失败：' + $_.Exception.Message)
    Add-Issue 'config.json 无法解析'
  }
} else {
  Write-Bad ('找不到 ' + $configPath)
  Add-Issue 'config.json 缺失'
}

Write-Head ('1/5 后端服务（端口 ' + $port + '）')
$listen = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($listen) {
  foreach ($ownerPid in @($listen | Select-Object -ExpandProperty OwningProcess -Unique)) {
    $proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
    if ($proc) { Write-Ok ('监听中：' + $proc.ProcessName + '（PID ' + $ownerPid + '）') }
    else { Write-Info ('监听中：PID ' + $ownerPid) }
  }
  $allBind = @($listen | Where-Object { $_.LocalAddress -eq '0.0.0.0' -or $_.LocalAddress -eq '::' })
  if ($allBind.Count -gt 0) {
    Write-Ok '绑定 0.0.0.0，其他设备可访问'
  } else {
    Write-Bad ('只绑定了 ' + (@($listen | Select-Object -ExpandProperty LocalAddress -Unique) -join ', ') + '，平板连不进来')
    Add-Issue '后端只监听本机回环地址'
  }
} else {
  Write-Bad ('端口 ' + $port + ' 没有监听：后端没起来')
  Add-Issue '后端未运行'
}

$udpListen = Get-NetUDPEndpoint -LocalPort 8788 -ErrorAction SilentlyContinue
if ($udpListen) {
  Write-Ok ('自动发现监听中：UDP 8788（PID ' + (@($udpListen | Select-Object -ExpandProperty OwningProcess -Unique) -join ',') + '）')
} else {
  Write-Bad 'UDP 8788 没人监听：后端是自动发现之前的旧版本（重启后端），平板无法自动找地址'
  Add-Issue '自动发现端口未监听(UDP 8788)'
}

try {
  $resp = Invoke-WebRequest ('http://127.0.0.1:' + $port + '/healthz') -UseBasicParsing -TimeoutSec 5
  Write-Ok ('本机 /healthz 返回 ' + $resp.StatusCode + ' ' + $resp.Content)
} catch {
  Write-Bad ('本机 /healthz 访问失败：' + $_.Exception.Message)
  Add-Issue '本机 /healthz 不通'
}

$nodeProcs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -match 'server[\\/]server\.js' })
if ($nodeProcs.Count -gt 1) {
  Write-Bad ('同时有 ' + $nodeProcs.Count + ' 个后端进程（PID ' + (@($nodeProcs | Select-Object -ExpandProperty ProcessId) -join ',') + '）：多余的实例会抢 UDP 8788 的应答，把平板带到错误端口')
  Add-Issue '存在多个后端实例'
} elseif ($nodeProcs.Count -eq 1) {
  Write-Ok ('只有一个后端实例（PID ' + $nodeProcs[0].ProcessId + '）')
} else {
  Write-Warn '没找到 node 后端进程（可能由 PalmHost 外壳启动，进程名不同）'
}

Write-Head '2/5 防火墙'
$rules = Get-NetFirewallRule -DisplayName $firewallName -ErrorAction SilentlyContinue
if (-not $rules) {
  Write-Bad ('找不到入站规则 ' + [char]34 + $firewallName + [char]34 + '，Windows 默认拦截平板')
  Add-Issue '缺少防火墙放行规则'
} else {
  foreach ($rule in @($rules)) {
    $pf = $rule | Get-NetFirewallPortFilter
    $af = $rule | Get-NetFirewallAddressFilter
    Write-Info ('规则 ' + [char]34 + $rule.DisplayName + [char]34 + '：启用=' + $rule.Enabled + ' 方向=' + $rule.Direction + ' 动作=' + $rule.Action + ' 网络类型=' + $rule.Profile)
    Write-Info ('  端口=' + (@($pf.LocalPort) -join ',') + '  来源=' + (@($af.RemoteAddress) -join ', '))
    if ($rule.Action -ne 'Allow') {
      Write-Bad '规则动作不是 Allow，等于没放行'
      Add-Issue '防火墙规则动作不是放行'
    }
    if ($rule.Profile -eq 'Any' -or (($rule.Profile -split '\s*,\s*') -contains 'Public')) {
      Write-Ok '覆盖公用网络：Wi-Fi 被判成「公用」时也能连'
    } else {
      Write-Bad ('只覆盖 ' + $rule.Profile + '：Wi-Fi 一被判成「公用网络」就断，平板连不上')
      Add-Issue '防火墙规则未覆盖公用网络'
    }
  }
}

$blockCount = 0
foreach ($blockRule in @(Get-NetFirewallRule -Enabled True -Action Block -Direction Inbound -ErrorAction SilentlyContinue)) {
  $bp = $blockRule | Get-NetFirewallPortFilter
  if (@($bp.LocalPort) -contains $port) {
    $blockCount++
    Write-Bad ('存在拦截规则 ' + [char]34 + $blockRule.DisplayName + [char]34 + '，优先级高于放行')
  }
}
if ($blockCount -eq 0) { Write-Ok '没有针对该端口的拦截规则' }
else { Add-Issue '存在针对该端口的拦截规则' }

$udpName = 'Palm Console 8788'
$udpRules = @(Get-NetFirewallRule -DisplayName $udpName -ErrorAction SilentlyContinue)
if ($udpRules.Count -eq 0) {
  Write-Bad ('找不到自动发现规则 ' + [char]34 + $udpName + [char]34 + '：平板点「自动发现」收不到回包（重跑 scripts\install.ps1）')
  Add-Issue '缺少自动发现防火墙规则(UDP 8788)'
} else {
  $udpProfileOk = $false
  foreach ($rule in $udpRules) {
    $uf = $rule | Get-NetFirewallPortFilter
    Write-Info ('自动发现规则 ' + [char]34 + $rule.DisplayName + [char]34 + '：启用=' + $rule.Enabled + ' 动作=' + $rule.Action + ' 网络类型=' + $rule.Profile + ' 端口=' + (@($uf.LocalPort) -join ','))
    if ($rule.Enabled -eq 'True' -and $rule.Action -eq 'Allow' -and ($rule.Profile -eq 'Any' -or (($rule.Profile -split '\s*,\s*') -contains 'Public'))) { $udpProfileOk = $true }
  }
  if ($udpProfileOk) { Write-Ok '自动发现已放行，且覆盖公用网络' }
  else { Write-Bad '自动发现规则没启用/没覆盖公用网络，Wi-Fi 被判成「公用」时发现失效'; Add-Issue '自动发现规则未覆盖公用网络' }
}

Write-Head '3/5 网络接口与网络类型'
$netProfiles = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue)
foreach ($ip in @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue)) {
  if ($ip.IPAddress -like '127.*' -or $ip.IPAddress -like '169.254.*') { continue }
  $adapter = Get-NetAdapter -InterfaceIndex $ip.InterfaceIndex -ErrorAction SilentlyContinue
  $cp = $netProfiles | Where-Object { $_.InterfaceIndex -eq $ip.InterfaceIndex } | Select-Object -First 1
  $category = '未识别'
  if ($cp) { $category = $cp.NetworkCategory }
  $status = '?'
  $physical = $false
  if ($adapter) { $status = $adapter.Status; $physical = -not [bool]$adapter.Virtual }
  $isTail = $false
  $octets = $ip.IPAddress -split '\.'
  if ([int]$octets[0] -eq 100 -and [int]$octets[1] -ge 64 -and [int]$octets[1] -le 127) { $isTail = $true }
  $kind = '局域网'
  if ($isTail) { $kind = 'Tailscale' }
  if ($ip.InterfaceAlias -like '*Loopback*') { continue }
  $kindText = $kind
  if (-not $physical -and -not $isTail) { $kindText = '虚拟网卡' }
  Write-Info ($ip.InterfaceAlias + '（' + $kindText + '）：' + $ip.IPAddress + '/' + $ip.PrefixLength + '  状态=' + $status + '  网络类型=' + $category)
  if ($status -eq 'Up') {
    [void]$entries.Add([PSCustomObject]@{ Alias = $ip.InterfaceAlias; Address = $ip.IPAddress; Category = $category; IsTailscale = $isTail; Physical = $physical })
  }
}

Write-Head '4/5 平板该填的地址（浏览器直接输入，不用带参数）'
$lanEntries = @($entries | Where-Object { -not $_.IsTailscale -and $_.Physical })
$tailEntries = @($entries | Where-Object { $_.IsTailscale })
if ($lanEntries.Count -eq 0) {
  Write-Bad '没有可用的局域网 IPv4 地址：电脑没连 Wi-Fi 或没拿到 IP'
  Add-Issue '没有局域网地址'
} else {
  foreach ($entry in $lanEntries) {
    Write-Info ('局域网：http://' + $entry.Address + ':' + $port + '/   （' + $entry.Alias + '，网络类型=' + $entry.Category + '）')
  }
}
$tailExe = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
$magicName = $null
if (Test-Path $tailExe) {
  try {
    $tailJson = & $tailExe status --json 2>$null | ConvertFrom-Json
    if ($tailJson.Self.DNSName) { $magicName = ($tailJson.Self.DNSName -replace '\.$', '') }
    foreach ($peer in @($tailJson.Peer.PSObject.Properties | ForEach-Object { $_.Value })) {
      if ($peer.OS -eq 'android') {
        $peerState = '离线'
        if ($peer.Online) { $peerState = '在线' }
        $peerIp = ''
        if ($peer.TailscaleIPs) { $peerIp = @($peer.TailscaleIPs)[0] }
        Write-Info ('Tailscale 平板端：' + $peer.HostName + '（' + $peerIp + '）' + $peerState)
      }
    }
  } catch {
    Write-Warn ('Tailscale 状态读取失败：' + $_.Exception.Message)
  }
}
foreach ($entry in $tailEntries) {
  Write-Info ('Tailscale：http://' + $entry.Address + ':' + $port + '/   （平板不在同一 Wi-Fi 时用这个，需平板也开 Tailscale）')
}
$serveOk = $false
if ($magicName) {
  Write-Info ('Tailscale 域名：http://' + $magicName + ':' + $port + '/   （地址不会随路由器换网段而变化）')
  try {
    foreach ($serveLine in @(& $tailExe serve status 2>$null)) {
      if ($serveLine -match ('127\.0\.0\.1:' + $port) -or $serveLine -match ('localhost:' + $port)) { $serveOk = $true }
    }
  } catch { }
  if ($serveOk) {
    Write-Ok ('永久地址：https://' + $magicName + '/   （平板首选这个，换网段不用改）')
  } else {
    Write-Warn ('永久地址只能直连端口：http://' + $magicName + ':' + $port + '/   （没检测到 tailscale serve 把 443 反代到 ' + $port + '）')
  }
}
if ($tailEntries.Count -eq 0) { Write-Info 'Tailscale：未连接（异地时没有兜底通道）' }

Write-Head '5/5 结论'
if ($issues.Count -eq 0) {
  Write-Ok '未发现阻断问题：服务在跑、端口放行、地址可用。下面若仍连不上，问题在平板或路由器。'
} else {
  foreach ($issue in $issues) { Write-Bad $issue }
}
Write-Info ''
Write-Info '平板侧还要确认：'
Write-Info '  1. 和电脑连同一个 Wi-Fi（同一 SSID，别用访客网络）'
Write-Info '  2. App 里点「自动发现」，或把「局域网地址」填成上面第 4 节的地址'
Write-Info '  3. 路由器没开「AP 隔离 / 访客网络隔离」'
Write-Info '  4. 地址栏能打开 http://<电脑IP>:<端口>/healthz 并看到 {"ok":true}'
Write-Info '  5. 换网段还连不上时，把第 4 节的「永久地址」填进 App 的「连接地址」（需平板也登录同一个 tailnet）'
