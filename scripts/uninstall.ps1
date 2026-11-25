# 掌上控制台卸载脚本：删计划任务、删防火墙规则、还原电源策略、停进程。
# 按安装时记下的 .install-state.json 还原；不删 config.json 和日志。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$statePath = Join-Path $PSScriptRoot '.install-state.json'
$taskName = 'PalmConsole'
$firewallName = 'Palm Console 8787'

function Write-Step([string]$text) {
  Write-Host ''
  Write-Host ('== ' + $text) -ForegroundColor Cyan
}

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($id)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '需要管理员权限，请用管理员 PowerShell 运行本脚本。' -ForegroundColor Red
  exit 1
}

$state = $null
if (Test-Path $statePath) {
  $state = Get-Content $statePath -Raw | ConvertFrom-Json
}

Write-Step '1/4 停止并删除计划任务'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Write-Host ('已删除 ' + $taskName)
} else {
  Write-Host '计划任务不存在，跳过'
}

# 计划任务停掉后，助手进程可能还在（手动启动过的情况）
$helpers = Get-CimInstance Win32_Process -Filter "Name = 'PalmHost.exe'" -ErrorAction SilentlyContinue
foreach ($helper in $helpers) {
  if ($helper.ExecutablePath -and $helper.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
    Stop-Process -Id $helper.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host ('已结束助手进程 ' + $helper.ProcessId)
  }
}

Write-Step '2/4 删除防火墙规则'
$ruleName = $firewallName
if ($state -and $state.firewallName) { $ruleName = $state.firewallName }
$rules = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if ($rules) {
  $rules | Remove-NetFirewallRule
  Write-Host ('已删除规则 ' + $ruleName)
} else {
  Write-Host '防火墙规则不存在，跳过'
}

Write-Step '3/4 还原电源策略'
$subSleep = '238C9FA8-0AAD-41ED-83F4-97BE242C8F20'
$standbyIdle = '29F6C1DB-86DA-48C5-9FDB-F2B67B1F44DA'
$subButtons = '4F971E89-EEBD-4455-A8DE-9E59040E7347'
$lidAction = '5CA83367-6E45-459F-A27B-476B1D01C936'
if ($state -and $state.powerChanged) {
  if ($null -ne $state.standbyAc) {
    powercfg /setacvalueindex SCHEME_CURRENT $subSleep $standbyIdle ([int]$state.standbyAc) | Out-Null
    Write-Host ('交流电待机超时已还原为 ' + $state.standbyAc)
  }
  if ($null -ne $state.lidAc) {
    powercfg /setacvalueindex SCHEME_CURRENT $subButtons $lidAction ([int]$state.lidAc) 2>$null | Out-Null
    Write-Host ('合盖动作已还原为 ' + $state.lidAc)
  }
  powercfg /setactive SCHEME_CURRENT | Out-Null
} else {
  Write-Host '没有记录电源策略改动，跳过'
}

Write-Step '4/4 清理安装状态'
if (Test-Path $statePath) {
  Remove-Item $statePath -Force
  Write-Host '已删除 .install-state.json'
}
Write-Host ''
Write-Host 'config.json 和日志已保留（里面有口令哈希，如需彻底清除请手动删除）。'
