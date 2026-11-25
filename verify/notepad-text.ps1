
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$procs = Get-Process notepad -ErrorAction SilentlyContinue
foreach ($pr in $procs) {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $pr.Id)
  $win = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
  if ($win -eq $null) { Write-Output ("pid " + $pr.Id + " no window"); continue }
  Write-Output ("pid " + $pr.Id + " win=" + $win.Current.Name)
  $editCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $ed = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  if ($ed -eq $null) { Write-Output "no edit"; continue }
  try { $vp = $ed.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); Write-Output ("TEXT=[" + $vp.Current.Value + "]") } catch { Write-Output ("err " + $_.Exception.Message) }
}
