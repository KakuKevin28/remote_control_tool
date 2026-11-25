
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$pr = Get-Process powershell | Where-Object { $_.MainWindowTitle -eq 'click probe' } | Select-Object -First 1
if (-not $pr) { Write-Output 'no probe'; exit }
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $pr.Id)
$win = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
$all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
Write-Output ("win=" + $win.Current.Name + " children=" + $all.Count)
foreach ($e in $all) { Write-Output ("  " + $e.Current.ControlType.ProgrammaticName + " | " + $e.Current.Name) }
