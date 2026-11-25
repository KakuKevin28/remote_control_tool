param([string]$Ssid = "TP-LINK_5G_1688")
$ErrorActionPreference = "Stop"
$adb = "C:\Users\guoxi\Desktop\ESP32\tools\platform-tools\adb.exe"
$line = (netsh wlan show profile name="$Ssid" key=clear | Select-String -Pattern "关键内容|Key Content")
if (-not $line) { Write-Output "NO_KEY"; exit 1 }
$pwd = ($line -split ":", 2)[1].Trim()
if (-not $pwd) { Write-Output "EMPTY_KEY"; exit 1 }
$out = & $adb shell cmd wifi connect-network "$Ssid" wpa2 $pwd 2>&1
Write-Output ("adb: " + ($out -join " "))
Remove-Variable pwd -ErrorAction SilentlyContinue
