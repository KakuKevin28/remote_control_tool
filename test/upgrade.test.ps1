$ErrorActionPreference = 'Stop'
$path = Join-Path $PSScriptRoot '../scripts/upgrade.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }

# Only load the transaction function. Production scheduled-task commands are unreachable.
$definition = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-PalmReleaseSwitch'
}, $false)
if (-not $definition) { throw 'Upgrade transaction was not found.' }
. ([scriptblock]::Create($definition.Extent.Text))

$events = [System.Collections.Generic.List[string]]::new()
$stop = { param($release) $events.Add('stop-' + $release) }
$activate = { param($release) $events.Add('start-' + $release) }
$verify = { param($release) $events.Add('check-' + $release) }
$commit = { param($previous,$current) $events.Add('commit-' + $previous + '-' + $current) }
$restore = { $events.Add('restore-record') }
Invoke-PalmReleaseSwitch 'old' 'new' $stop $activate $verify $commit $restore
if (($events -join ',') -ne 'stop-old,start-new,check-new,commit-old-new') { throw 'Unexpected upgrade operation order.' }

$events.Clear()
$verify = {
  param($release)
  $events.Add('check-' + $release)
  if ($release -eq 'new') { throw 'capture failed' }
}
$failed = $false
try { Invoke-PalmReleaseSwitch 'old' 'new' $stop $activate $verify $commit $restore } catch { $failed = $true }
if (-not $failed -or ($events -join ',') -ne 'stop-old,start-new,check-new,stop-new,start-old,check-old,restore-record') {
  throw 'Verification failure should restore the old release.'
}
'Upgrade transaction checks passed.'
