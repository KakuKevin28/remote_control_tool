# 在交互式管理员 PowerShell 中输入新口令，终端不回显。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw '请从管理员 PowerShell 运行这个脚本。'
}

$root = Split-Path -Parent $PSScriptRoot
$taskName = 'PalmConsole'
$task = Get-ScheduledTask -TaskName $taskName
if ($task.Actions.WorkingDirectory -ne $root) { throw '当前 PalmConsole 计划任务指向另一个项目。' }
$node = (Get-Command node.exe).Source
$configPath = Join-Path $root 'config.json'
$previousConfig = $env:PALM_CONFIG
$config = Get-Content -LiteralPath $configPath -Encoding UTF8 -Raw | ConvertFrom-Json

$first = $null
$second = $null
$secret = $null
$confirmation = $null
$encoded = $null
$changed = $false
try {
  Write-Host '重设口令会短暂重启 PalmConsole，旧会话会失效。'
  $first = Read-Host '输入新访问口令' -AsSecureString
  $second = Read-Host '再次输入新访问口令' -AsSecureString
  $secret = [pscredential]::new('PalmConsole', $first).GetNetworkCredential().Password
  $confirmation = [pscredential]::new('PalmConsole', $second).GetNetworkCredential().Password
  if ([string]::IsNullOrEmpty($secret)) { throw '口令不能为空。' }
  if (-not [string]::Equals($secret, $confirmation, [StringComparison]::Ordinal)) { throw '两次口令不一致。' }
  if ((Read-Host '输入 Y 确认重设，按 Enter 取消') -ne 'Y') { return }

  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($secret))
  $env:PALM_CONFIG = $configPath
  $encoded | & $node (Join-Path $PSScriptRoot 'set-password.js') --stdin-base64
  if ($LASTEXITCODE -ne 0) { throw '未能写入新口令。' }
  $changed = $true

  if ((Get-ScheduledTask -TaskName $taskName).State -in @('Running','Queued')) {
    Stop-ScheduledTask -TaskName $taskName
  }
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  while ((Get-ScheduledTask -TaskName $taskName).State -in @('Running','Queued')) {
    if ([DateTime]::UtcNow -ge $deadline) { throw '等待原服务停止超时。' }
    Start-Sleep -Milliseconds 200
  }
  Start-ScheduledTask -TaskName $taskName

  $port = if ($config.port) { [int]$config.port } else { 8787 }
  if ($null -eq $config.tls -and $config.bindHost -in @($null, '0.0.0.0', '127.0.0.1')) {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
      try {
        $health = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $port + '/healthz') -TimeoutSec 2
        if ($health.ok) {
          Write-Host 'PalmConsole 已重新在线。请用新口令登录。' -ForegroundColor Green
          return
        }
      } catch {}
      Start-Sleep -Milliseconds 300
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '本机健康检查超时。'
  }
  Write-Host '已请求重启 PalmConsole。请在原访问地址用新口令登录。'
} catch {
  if ($changed) { throw ('口令已保存，但重启未验证成功。' + $_.Exception.Message) }
  throw
} finally {
  $env:PALM_CONFIG = $previousConfig
  if ($first) { $first.Dispose() }
  if ($second) { $second.Dispose() }
  $secret = $null
  $confirmation = $null
  $encoded = $null
}
