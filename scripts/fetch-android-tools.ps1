# One-time portable toolchain for building the Android shell (no admin, no system install):
#   Microsoft OpenJDK 21     -> tools\jdk
#   Android build-tools 34   -> tools\android-sdk\build-tools\34.0.0
#   Android platform 34      -> tools\android-sdk\platforms\android-34
#   r8 (d8)                  -> tools\r8.jar
# Downloads the official zips directly because sdkmanager is far slower here.
# Delete tools\ to roll back.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root 'tools'
$Jdk = Join-Path $Tools 'jdk'
$Sdk = Join-Path $Tools 'android-sdk'
$Tmp = Join-Path $Tools 'downloads'
New-Item -ItemType Directory -Path $Tools, $Tmp -Force | Out-Null

$ProgressPreference = 'SilentlyContinue'
function Get-Zip([string]$Url, [string]$Dest) {
  if (Test-Path $Dest) { return }
  Write-Output ('downloading ' + (Split-Path -Leaf $Dest) + ' ...')
  curl.exe -s -L --fail --max-time 1800 -o $Dest $Url
  if ($LASTEXITCODE -ne 0) { throw ('download failed: ' + $Url) }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Expand-Zip([string]$Zip, [string]$Dest) {
  if (Test-Path $Dest) { Remove-Item $Dest -Recurse -Force }
  [System.IO.Compression.ZipFile]::ExtractToDirectory($Zip, $Dest)
}

if (-not (Test-Path (Join-Path $Jdk 'bin\javac.exe'))) {
  $jdkZip = Join-Path $Tmp 'jdk21.zip'
  Get-Zip 'https://aka.ms/download-jdk/microsoft-jdk-21-windows-x64.zip' $jdkZip
  $jdkTmp = Join-Path $Tmp 'jdk-expand'
  Expand-Zip $jdkZip $jdkTmp
  $inner = Get-ChildItem $jdkTmp -Directory | Select-Object -First 1
  if (Test-Path $Jdk) { Remove-Item $Jdk -Recurse -Force }
  Move-Item $inner.FullName $Jdk
  Write-Output 'jdk ready'
}

if (-not (Test-Path (Join-Path $Sdk 'build-tools\34.0.0\aapt2.exe'))) {
  $btZip = Join-Path $Tmp 'build-tools-34.zip'
  Get-Zip 'https://dl.google.com/android/repository/build-tools_r34-windows.zip' $btZip
  $btTmp = Join-Path $Tmp 'bt-expand'
  Expand-Zip $btZip $btTmp
  # The zip root is "android-14\"; rename it to the versioned dir AGP/scripts expect.
  New-Item -ItemType Directory -Path (Join-Path $Sdk 'build-tools') -Force | Out-Null
  $target = Join-Path $Sdk 'build-tools\34.0.0'
  if (Test-Path $target) { Remove-Item $target -Recurse -Force }
  Move-Item (Join-Path $btTmp 'android-14') $target
  Write-Output 'build-tools 34.0.0 ready'
}

if (-not (Test-Path (Join-Path $Sdk 'platforms\android-34\android.jar'))) {
  $pfZip = Join-Path $Tmp 'platform-34.zip'
  Get-Zip 'https://dl.google.com/android/repository/platform-34-ext7_r03.zip' $pfZip
  $pfTmp = Join-Path $Tmp 'pf-expand'
  Expand-Zip $pfZip $pfTmp
  New-Item -ItemType Directory -Path (Join-Path $Sdk 'platforms') -Force | Out-Null
  $target = Join-Path $Sdk 'platforms\android-34'
  if (Test-Path $target) { Remove-Item $target -Recurse -Force }
  Move-Item (Join-Path $pfTmp 'android-34') $target
  Write-Output 'platform android-34 ready'
}

$r8 = Join-Path $Tools 'r8.jar'
if (-not (Test-Path $r8)) {
  # build-tools' bundled d8 (8.2.2-dev) crashes on this module's anonymous WebViewClient;
  # a current r8/d8 from Google's maven repo compiles it fine.
  Write-Output 'downloading r8.jar ...'
  curl.exe -s -L --fail --max-time 1800 -o $r8 'https://maven.aliyun.com/repository/google/com/android/tools/r8/8.13.25/r8-8.13.25.jar'
  if ($LASTEXITCODE -ne 0) { throw 'r8 download failed' }
  Write-Output 'r8 ready'
}

Write-Output ('TOOLCHAIN_OK ' + $Jdk + ' | ' + $Sdk + ' | ' + $r8)
