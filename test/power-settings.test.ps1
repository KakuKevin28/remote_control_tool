$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/power-settings.ps1')

$originalScheme = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
$script:activeScheme = $originalScheme
$script:changes = @()
$script:allowActivation = $true
$script:writeFailure = $false

function powercfg($action, $scheme, $subgroup, $setting, $value) {
  $global:LASTEXITCODE = 0
  switch ($action) {
    '/getactivescheme' { "Power Scheme GUID: $script:activeScheme (Test)" }
    '/qh' {
      $powerSetting = $PalmPowerSettings | Where-Object Setting -EQ $setting
      if ($powerSetting.Optional -and -not $script:allowActivation) { return "Power Scheme GUID: $scheme" }
      "Power Setting GUID: $setting"
      '    Minimum Possible Setting: 0x00000000'
      '    Maximum Possible Setting: 0xffffffff'
      '    Possible Settings increment: 0x00000001'
      '    Current AC Power Setting Index: 0x000004b0'
      '    Current DC Power Setting Index: 0x0000003c'
    }
    '/setacvalueindex' {
      $script:changes += [PSCustomObject]@{ Scheme = $scheme; Setting = $setting; Value = $value }
      if ($script:writeFailure) { $global:LASTEXITCODE = 1 }
    }
    '/setactive' { $script:changes += [PSCustomObject]@{ Scheme = $scheme; Setting = 'active' } }
    default { throw "Unexpected powercfg action: $action" }
  }
}

$scheme = Get-PalmActiveScheme
if ($scheme -ne $originalScheme) { throw 'Could not identify the active scheme.' }
foreach ($powerSetting in $PalmPowerSettings) {
  if ((Get-PalmPowerAcIndex $scheme $powerSetting) -ne 1200) { throw 'Did not read the current AC index.' }
}
$state = [PSCustomObject]@{ powerScheme = $scheme; standbyAc = 1200; hibernateAc = 1800; lidAc = 1 }
Set-PalmPowerSettings $state
if ($script:changes.Count -ne 4 -or $script:changes[-1].Setting -ne 'active' -or
    @($script:changes[0..2] | Where-Object Value -NE 0).Count -ne 0) { throw 'Applying settings failed.' }

$script:changes = @()
$script:activeScheme = '11111111-2222-3333-4444-555555555555'
Set-PalmPowerSettings $state -Restore
if ($script:changes.Count -ne 3 -or @($script:changes | Where-Object Scheme -NE $originalScheme).Count -ne 0 -or
    ($script:changes.Value -join ',') -ne '1200,1800,1') { throw 'Restoring the original plan failed.' }

$script:allowActivation = $false
if ($null -ne (Get-PalmPowerAcIndex $scheme $PalmPowerSettings[2])) { throw 'Absent lid settings should be optional.' }

$script:writeFailure = $true
$reported = $false
try { Set-PalmPowerSettings $state -Restore } catch { $reported = $true }
if (-not $reported) { throw 'A failed restore should be reported.' }
'Power settings regression checks passed.'
