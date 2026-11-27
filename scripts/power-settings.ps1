# 安装与卸载都按记录中的方案 GUID 操作，用户期间切换方案也能原地还原。
$PalmPowerSettings = @(
  @{ Name = 'standbyAc'; Subgroup = '238C9FA8-0AAD-41ED-83F4-97BE242C8F20'; Setting = '29F6C1DB-86DA-48C5-9FDB-F2B67B1F44DA' },
  @{ Name = 'hibernateAc'; Subgroup = '238C9FA8-0AAD-41ED-83F4-97BE242C8F20'; Setting = '9D7815A6-7EE4-497E-8888-515A05F02364' },
  @{ Name = 'lidAc'; Subgroup = '4F971E89-EEBD-4455-A8DE-9E59040E7347'; Setting = '5CA83367-6E45-459F-A27B-476B1D01C936'; Optional = $true }
)

function Get-PalmActiveScheme {
  $output = powercfg /getactivescheme
  if ($LASTEXITCODE -ne 0 -or ($output -join ' ') -notmatch '\b([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})\b') {
    throw '无法读取当前电源方案'
  }
  $Matches[1]
}

function Get-PalmPowerAcIndex([string]$scheme, [hashtable]$setting) {
  # /qh 能读隐藏设置，休眠超时在一些电源方案中是隐藏的。
  $lines = powercfg /qh $scheme $setting.Subgroup $setting.Setting
  if ($LASTEXITCODE -ne 0) { throw ('无法读取电源设置 ' + $setting.Name) }

  if (-not ($lines -match [regex]::Escape($setting.Setting))) {
    if ($setting.Optional) { return $null }
    throw ('当前方案缺少电源设置 ' + $setting.Name)
  }

  # powercfg 先列元数据，再列当前 AC、DC 索引。取最后两个非空行以兼容不同界面语言。
  $indices = @($lines | Where-Object { $_ -match '\S' } | Select-Object -Last 2)
  if ($indices.Count -ne 2 -or $indices[1] -notmatch ':\s*0x[0-9a-fA-F]{8}\s*$' -or
      $indices[0] -notmatch ':\s*0x([0-9a-fA-F]{8})\s*$') {
    throw ('无法解析电源设置 ' + $setting.Name)
  }
  [Convert]::ToUInt32($Matches[1], 16)
}

function Set-PalmPowerSettings($state, [switch]$Restore) {
  $scheme = [guid]::Parse($state.powerScheme).ToString()
  $errors = @()
  foreach ($setting in $PalmPowerSettings) {
    $original = $state.($setting.Name)
    if ($null -eq $original) {
      if ($setting.Optional) { continue }
      throw ('安装记录缺少电源设置 ' + $setting.Name)
    }

    $value = if ($Restore) { [uint32]$original } else { 0 }
    powercfg /setacvalueindex $scheme $setting.Subgroup $setting.Setting $value | Out-Null
    if ($LASTEXITCODE -ne 0) { $errors += $setting.Name }
  }

  # 重新应用当前活动方案才会立即生效，同时保留安装后由用户切换到的方案。
  if ((Get-PalmActiveScheme) -eq $scheme) {
    powercfg /setactive $scheme | Out-Null
    if ($LASTEXITCODE -ne 0) { $errors += 'setactive' }
  }
  if ($errors.Count) { throw ('电源设置写入失败：' + ($errors -join '、')) }
}
