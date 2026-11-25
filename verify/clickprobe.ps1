param([string]$Out = "C:\Users\guoxi\Desktop\远程控制\verify\clicks.txt", [string]$Log = "C:\Users\guoxi\Desktop\远程控制\verify\probe.log")
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
function Note($s) { Add-Content -Path $Log -Value $s -Encoding UTF8 }
Note ("boot " + (Get-Date -Format o))
$form = New-Object System.Windows.Forms.Form
$form.Text = "click probe"
$form.StartPosition = "Manual"
$form.Location = New-Object System.Drawing.Point(300, 300)
$form.Size = New-Object System.Drawing.Size(500, 400)
$form.TopMost = $true
$form.BackColor = [System.Drawing.Color]::FromArgb(24, 90, 160)
$label = New-Object System.Windows.Forms.Label
$label.Text = "等待点击"
$label.ForeColor = [System.Drawing.Color]::White
$label.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 18)
$label.AutoSize = $true
$label.Location = New-Object System.Drawing.Point(40, 60)
$form.Controls.Add($label)
$script:count = 0
$handler = {
  param($s, $e)
  try {
    $script:count++
    $script:last = "$($script:count)|$($e.Button)|$($e.X)|$($e.Y)"
    $label.Text = "第 $($script:count) 次：$($e.Button)"
    Add-Content -Path $Log -Value ("hit " + $script:last) -Encoding UTF8
  } catch {
    Add-Content -Path $Log -Value ("err " + $_.Exception.Message) -Encoding UTF8
  }
}
$form.Add_MouseDown($handler)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.Add_Tick({ Add-Content -Path $Log -Value ("alive " + (Get-Date -Format HH:mm:ss)) -Encoding UTF8 })
$timer.Start()
$form.Show()
[System.Windows.Forms.Application]::Run($form)
