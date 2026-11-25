# 掌上控制台安装脚本：生成配置 → 编译助手 → 注册登录计划任务 → 放行防火墙 → 修正电源策略。
# 每一步改动的原始状态都先写进 scripts\.install-state.json，卸载脚本靠它还原。
# 计划任务必须是「登录时触发 + 最高权限 + 仅用户登录时运行」，否则进程会落到 session 0 截出黑屏。
[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$SkipPower,
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$statePath = Join-Path $PSScriptRoot '.install-state.json'
$configPath = Join-Path $root 'config.json'
$taskName = 'PalmConsole'
$firewallName = 'Palm Console 8787'
$subSleep = '238C9FA8-0AAD-41ED-83F4-97BE242C8F20'
$standbyIdle = '29F6C1DB-86DA-48C5-9FDB-F2B67B1F44DA'
$subButtons = '4F971E89-EEBD-4455-A8DE-9E59040E7347'
$lidAction = '5CA83367-6E45-459F-A27B-476B1D01C936'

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

# 旧值放在改动之前读，卸载脚本据此原样还原。
function Get-PowerAcIndex([string]$sub, [string]$setting) {
  $lines = & powercfg /query SCHEME_CURRENT $sub $setting 2>$null
  if ($LASTEXITCODE -ne 0) { return $null }
  $values = @()
  foreach ($line in $lines) {
    if ($line -match '0x([0-9a-fA-F]{8})') { $values += $matches[1] }
  }
  # powercfg 输出顺序固定：先交流(AC)后直流(DC)
  if ($values.Count -lt 1) { return $null }
  return [Convert]::ToInt32($values[0], 16)
}

Assert-Admin

Write-Step '1/6 生成配置'
if (-not (Test-Path $configPath)) {
  $config = [ordered]@{
    port = 8787
    bindHost = '0.0.0.0'
    passwordHash = ''
    helper = [ordered]@{ exePath = 'native/dist/PalmHost.exe'; port = 8731 }
    capture = [ordered]@{ width = 1280; quality = 55; fps = 3 }
  }
  $json = $config | ConvertTo-Json -Depth 5
  # 不带 BOM：服务端用 JSON.parse 读它
  [System.IO.File]::WriteAllText($configPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host ('已生成 ' + $configPath)
} else {
  Write-Host ('沿用已有 ' + $configPath)
}
$config = Get-Content $configPath -Raw | ConvertFrom-Json
$port = [int]$config.port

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
$action = New-ScheduledTaskAction -Execute $nodeCommand.Source -Argument 'server\server.js' -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
# Interactive = 仅在用户登录时运行，这样进程在用户会话里，截图才不是黑屏
$principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description '掌上控制台后端：用户登录后自动启动，仅供局域网访问' -Force | Out-Null
Write-Host ('计划任务已就绪: ' + $taskName)

Write-Step '4/6 防火墙规则'
Get-NetFirewallRule -DisplayName $firewallName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $firewallName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -Profile Private -Description '掌上控制台（仅专用网络）' | Out-Null
Write-Host ('已放行 TCP ' + $port + '，仅专用网络')

$state = [ordered]@{
  installedAt = (Get-Date).ToString('o')
  taskName = $taskName
  firewallName = $firewallName
  powerChanged = $false
  standbyAc = $null
  lidAc = $null
}
if (Test-Path $statePath) {
  $oldState = Get-Content $statePath -Raw | ConvertFrom-Json
  if ($oldState -and $oldState.powerChanged) {
    $state.standbyAc = $oldState.standbyAc
    $state.lidAc = $oldState.lidAc
    $state.powerChanged = $true
  }
}

Write-Step '5/6 电源策略（交流电不睡眠、合盖不休眠）'
if ($SkipPower) {
  Write-Host '已跳过（-SkipPower）'
} else {
  if (-not $state.powerChanged) {
    $state.standbyAc = Get-PowerAcIndex $subSleep $standbyIdle
    $state.lidAc = Get-PowerAcIndex $subButtons $lidAction
    $state.powerChanged = $true
    $stateJson = $state | ConvertTo-Json -Depth 5
    [System.IO.File]::WriteAllText($statePath, $stateJson, (New-Object System.Text.UTF8Encoding($false)))
  }
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  # 台式机没有合盖设置，失败不影响其余步骤
  powercfg /setacvalueindex SCHEME_CURRENT $subButtons $lidAction 0 2>$null | Out-Null
  powercfg /setactive SCHEME_CURRENT | Out-Null
  Write-Host ('交流电待机超时 = 永不（原值: ' + $state.standbyAc + '）')
}

if (-not (Test-Path $statePath)) {
  $stateJson = $state | ConvertTo-Json -Depth 5
  [System.IO.File]::WriteAllText($statePath, $stateJson, (New-Object System.Text.UTF8Encoding($false)))
}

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
