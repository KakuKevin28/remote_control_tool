# 掌上控制台安装脚本：生成配置 → 编译助手 → 注册登录计划任务 → 放行防火墙 → 修正电源策略。
# 每一步改动的原始状态都先写进 scripts\.install-state.json，卸载脚本靠它还原。
# 计划任务必须是「登录时触发 + 最高权限 + 仅用户登录时运行」，否则进程会落到 session 0 截出黑屏。
[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$SkipPower,
  [switch]$NoStart,
  # 家 Wi-Fi 常被 Windows 判为「公用网络」，只放行 Private 会导致平板连不上；因此规则固定 -Profile Any。
  # LocalSubnet 覆盖局域网（含公用网络下的同网段），100.64.0.0/10 覆盖 Tailscale 的 CGNAT 段。
  [string[]]$RemoteAddress = @('LocalSubnet', '100.64.0.0/10')
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$statePath = Join-Path $PSScriptRoot '.install-state.json'
$configPath = Join-Path $root 'config.json'
$taskName = 'PalmConsole'
$firewallName = 'Palm Console 8787'
. (Join-Path $PSScriptRoot 'power-settings.ps1')

function Write-Step([string]$text) {
  Write-Host ''
  Write-Host ('== ' + $text) -ForegroundColor Cyan
}

function Assert-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($id)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host '需要管理员权限。请右键 PowerShell 选「以管理员身份运行」，再执行：' -ForegroundColor Red
    Write-Host '  powershell -ExecutionPolicy Bypass -File scripts\install.ps1'
    exit 1
  }
}

function Save-InstallState($state) {
  $temporary = $statePath + '.tmp'
  $json = $state | ConvertTo-Json -Depth 5
  [System.IO.File]::WriteAllText($temporary, $json, (New-Object System.Text.UTF8Encoding($false)))
  if ([System.IO.File]::Exists($statePath)) {
    [System.IO.File]::Replace($temporary, $statePath, [NullString]::Value)
  } else {
    [System.IO.File]::Move($temporary, $statePath)
  }
}

Assert-Admin

Write-Step '1/6 生成配置'
if (-not (Test-Path $configPath)) {
  $config = Get-Content (Join-Path $root 'config.example.json') -Encoding UTF8 -Raw | ConvertFrom-Json
  $config.passwordHash = ''
  $json = $config | ConvertTo-Json -Depth 5
  # 不带 BOM：服务端用 JSON.parse 读它
  [System.IO.File]::WriteAllText($configPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host ('已生成 ' + $configPath)
} else {
  Write-Host ('沿用已有 ' + $configPath)
}
$config = Get-Content $configPath -Encoding UTF8 -Raw | ConvertFrom-Json
$port = [int]$config.port
$state = if (Test-Path -LiteralPath $statePath) {
  Get-Content $statePath -Encoding UTF8 -Raw | ConvertFrom-Json
} else {
  [PSCustomObject]@{
    installedAt = (Get-Date).ToString('o')
    taskName = $taskName
    firewallName = $firewallName
    powerChanged = $false
  }
}

if (-not $SkipPower -and $state.powerChanged -and -not $state.powerScheme) {
  throw '旧安装记录缺少原电源方案与休眠超时。请先手动核对电源设置，或用 -SkipPower 安装。'
}

if ([string]::IsNullOrWhiteSpace($config.passwordHash) -or $config.passwordHash -like '*<*') {
  Write-Host '还没设置登录口令，装完请执行：' -ForegroundColor Yellow
  Write-Host '  node scripts\set-password.js 你的口令'
}

Write-Step '2/6 编译原生助手'
$helperExe = Join-Path $root 'native\dist\PalmHost.exe'
if ($SkipBuild) {
  Write-Host '已跳过（-SkipBuild）'
} else {
  $project = Join-Path $root 'native\PalmHost\PalmHost.csproj'
  & dotnet publish $project -c Release -o (Join-Path $root 'native\dist') --nologo
  if ($LASTEXITCODE -ne 0) { throw 'dotnet publish 失败，先看上面的报错' }
  Write-Host ('助手已编译: ' + $helperExe)
}

Write-Step '3/6 注册计划任务'
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) { throw '找不到 node，请先安装 Node.js 24 并确认在 PATH 里' }
$userName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $helperExe -Argument ('--backend "' + $nodeCommand.Source + '" server\server.js') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
# 曾经这里还有一个「每 5 分钟重复触发」的补救触发器，本意是万一后端起不来就再拉一次。
# 实际后果：PalmHost 意外退出后 node 变成孤儿进程继续占着端口，5 分钟后触发器又拉起一套
# PalmHost+node，于是同时跑着两个实例（多出来的那套会抢 UDP 8788 发现端口，把平板带偏）。
# 现在靠 RestartOnFailure 兜崩溃、靠 server.js 的单实例保护兜重复，不再需要重复触发。
# Interactive = 仅在用户登录时运行，这样进程在用户会话里，截图才不是黑屏
$principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($trigger) -Principal $principal -Settings $settings -Description '掌上控制台后端：用户登录后自动启动，仅供局域网访问' -Force | Out-Null
Write-Host ('计划任务已就绪: ' + $taskName)

Write-Step '4/6 防火墙规则'
Get-NetFirewallRule -DisplayName $firewallName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $firewallName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -Profile Any -RemoteAddress $RemoteAddress -Description '掌上控制台（局域网 + Tailscale，所有网络类型）' | Out-Null
Write-Host ('已放行 TCP ' + $port + '，来源: ' + ($RemoteAddress -join ', ') + '，适用所有网络类型')
# 自动发现走 UDP 广播（serverdiscovery.js 里端口固定 8788）：平板广播探测，电脑回包报地址，
# 这样电脑换了 IP 平板也不用改设置。不放行这条，平板就找不到电脑。
$discoveryName = 'Palm Console 8788'
Get-NetFirewallRule -DisplayName $discoveryName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $discoveryName -Direction Inbound -Action Allow -Protocol UDP -LocalPort 8788 -Profile Any -RemoteAddress $RemoteAddress -Description '掌上控制台自动发现（UDP 广播）' | Out-Null
Write-Host '已放行 UDP 8788，平板可自动发现电脑地址'

Write-Step '5/6 电源策略（交流电不睡眠、合盖不休眠）'
if ($SkipPower) {
  Write-Host '已跳过（-SkipPower）'
} else {
  if (-not $state.powerChanged) {
    $scheme = Get-PalmActiveScheme
    $state | Add-Member -NotePropertyName powerScheme -NotePropertyValue $scheme -Force
    foreach ($setting in $PalmPowerSettings) {
      $value = Get-PalmPowerAcIndex $scheme $setting
      $state | Add-Member -NotePropertyName $setting.Name -NotePropertyValue $value -Force
    }
    $state.powerChanged = $true
    Save-InstallState $state
  }
  Set-PalmPowerSettings $state
  Write-Host ('已更新交流电设置，原方案与原值已写入 ' + $statePath)
}

if (-not (Test-Path -LiteralPath $statePath)) { Save-InstallState $state }

Write-Step '6/6 启动并打印地址'
if ($NoStart) {
  Write-Host '已跳过启动（-NoStart）'
} else {
  Start-ScheduledTask -TaskName $taskName
  Start-Sleep -Seconds 3
  $probe = 'http://127.0.0.1:' + $port + '/healthz'
  try {
    $result = Invoke-WebRequest -Uri $probe -UseBasicParsing -TimeoutSec 10
    Write-Host ('后端已响应: ' + $result.StatusCode) -ForegroundColor Green
  } catch {
    Write-Host ('后端还没响应，看日志再试: ' + $probe) -ForegroundColor Yellow
  }
}

Write-Host ''
Write-Host '本机访问: http://127.0.0.1:' + $port
$addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
  Select-Object -ExpandProperty IPAddress
foreach ($address in $addresses) {
  Write-Host ('平板访问: http://' + $address + ':' + $port)
}
Write-Host ''
Write-Host ('卸载：powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1')
