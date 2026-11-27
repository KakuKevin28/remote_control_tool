# Build the Android WebView shell (PalmConsole.apk) with portable JDK + Android build-tools.
# No Gradle: aapt2 link -> javac -> d8 -> zip classes.dex -> zipalign -> apksigner.
# Everything is staged into an ASCII temp dir first: aapt2 (native) cannot open paths
# containing non-ASCII characters, and this project lives under one (Desktop\\远程控制).
param(
  [string]$Out = ''
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Jdk = Join-Path $Root 'tools\jdk'
$Sdk = Join-Path $Root 'tools\android-sdk'
$Module = Join-Path $Root 'native\android'
$Build = Join-Path $env:TEMP 'palm-console-android'
$Stage = Join-Path $Build 'stage'
$Dist = Join-Path $Root 'native\dist'

$Java = Join-Path $Jdk 'bin\java.exe'
$Javac = Join-Path $Jdk 'bin\javac.exe'
$Jar = Join-Path $Jdk 'bin\jar.exe'
$Keytool = Join-Path $Jdk 'bin\keytool.exe'
$BuildTools = Join-Path $Sdk 'build-tools\34.0.0'
$Aapt2 = Join-Path $BuildTools 'aapt2.exe'
$ZipAlign = Join-Path $BuildTools 'zipalign.exe'
$ApkSigner = Join-Path $BuildTools 'apksigner.bat'
$AndroidJar = Join-Path $Sdk 'platforms\android-34\android.jar'
# build-tools 34 ships d8 8.2.2, which hits an internal NPE on this module's anonymous
# WebViewClient; a current r8 jar (same d8 CLI) compiles it fine.
$R8 = Join-Path $Root 'tools\r8.jar'

$need = @($Java, $Javac, $Jar, $Keytool, $Aapt2, $R8, $ZipAlign, $ApkSigner, $AndroidJar)
$missing = @($need | Where-Object { -not (Test-Path $_) })
if ($missing.Count -gt 0) {
  Write-Output ('MISSING_TOOLCHAIN: ' + ($missing -join '; '))
  Write-Output 'run scripts\fetch-android-tools.ps1 first (needs network, ~310MB)'
  exit 2
}

$env:JAVA_HOME = $Jdk
$env:PATH = (Join-Path $Jdk 'bin') + ';' + $env:PATH

if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
New-Item -ItemType Directory -Path $Stage, (Join-Path $Stage 'gen'), (Join-Path $Stage 'classes'), (Join-Path $Stage 'dex') -Force | Out-Null
New-Item -ItemType Directory -Path $Dist -Force | Out-Null
Copy-Item (Join-Path $Module 'res') (Join-Path $Stage 'res') -Recurse
Copy-Item (Join-Path $Module 'java') (Join-Path $Stage 'java') -Recurse
Copy-Item (Join-Path $Module 'AndroidManifest.xml') (Join-Path $Stage 'AndroidManifest.xml') -Force

# android.jar is ~57MB; keep one ASCII copy instead of re-copying on every build.
$AsciiJar = Join-Path $Build 'android.jar'
$srcJar = Get-Item $AndroidJar
if (-not (Test-Path $AsciiJar) -or (Get-Item $AsciiJar).Length -ne $srcJar.Length) {
  Copy-Item $AndroidJar $AsciiJar -Force
}

Write-Output '[1/6] aapt2 compile + link'
& $Aapt2 compile --dir (Join-Path $Stage 'res') -o (Join-Path $Stage 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }

$baseApk = Join-Path $Stage 'base.apk'
& $Aapt2 link -o $baseApk -I $AsciiJar --manifest (Join-Path $Stage 'AndroidManifest.xml') (Join-Path $Stage 'res.zip') --java (Join-Path $Stage 'gen') --min-sdk-version 26 --target-sdk-version 34 --version-code 1 --version-name '1.0.0'
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

Write-Output '[2/6] javac'
$sources = @(Get-ChildItem -Recurse -Filter *.java -Path (Join-Path $Stage 'java'), (Join-Path $Stage 'gen') | ForEach-Object { $_.FullName })
# Not "@argfile": PowerShell 5.1 writes a UTF-8 BOM there and javac reads it as part of the first path.
& $Javac -encoding UTF-8 -source 17 -target 17 -nowarn -classpath $AsciiJar -d (Join-Path $Stage 'classes') $sources
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

Write-Output '[3/6] jar + d8'
$classesJar = Join-Path $Stage 'classes.jar'
& $Jar --create --file $classesJar -C (Join-Path $Stage 'classes') .
if ($LASTEXITCODE -ne 0) { throw 'jar failed' }
& $Java -cp $R8 com.android.tools.r8.D8 --release --lib $AsciiJar --min-api 26 --output (Join-Path $Stage 'dex') $classesJar
if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }

Write-Output '[4/6] add classes.dex into apk'
$dex = Join-Path $Stage 'dex\classes.dex'
# ZipArchiveMode lives in System.IO.Compression, which Windows PowerShell 5.1 does not
# load on its own.
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$withDex = Join-Path $Stage 'with-dex.apk'
Copy-Item $baseApk $withDex -Force
$zip = [System.IO.Compression.ZipFile]::Open($withDex, [System.IO.Compression.ZipArchiveMode]::Update)
$entry = $zip.CreateEntry('classes.dex', [System.IO.Compression.CompressionLevel]::Optimal)
# Write the bytes directly: CopyTo on these streams is unreliable under Windows
# PowerShell 5.1's method binder.
$bytes = [System.IO.File]::ReadAllBytes($dex)
$stream = $entry.Open()
$stream.Write($bytes, 0, $bytes.Length)
$stream.Dispose(); $zip.Dispose()

Write-Output '[5/6] zipalign'
$aligned = Join-Path $Stage 'aligned.apk'
& $ZipAlign -f 4 $withDex $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

Write-Output '[6/6] sign'
# The signing key must stay stable: an APK signed by a new key cannot install over an
# existing one. It used to live only under %TEMP% and was regenerated (silently changing
# the signature) whenever TEMP was cleaned, so prefer the copy kept in the repo.
$repoKs = Join-Path $Module 'palm.keystore'
$tempKs = Join-Path $Build 'palm.keystore'
$ks = if (Test-Path $repoKs) { $repoKs } elseif (Test-Path $tempKs) { $tempKs } else { $repoKs }
if (-not (Test-Path $ks)) {
  New-Item -ItemType Directory -Path (Split-Path -Parent $ks) -Force | Out-Null
  & $Keytool -genkeypair -keystore $ks -alias palm -storepass palmconsole -keypass palmconsole -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Palm Console, O=Palm, C=CN' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
}
$apk = if ($Out) { $Out } else { Join-Path $Dist 'PalmConsole.apk' }
& $ApkSigner sign --ks $ks --ks-pass 'pass:palmconsole' --key-pass 'pass:palmconsole' --out $apk $aligned
if ($LASTEXITCODE -ne 0) { throw 'apksigner failed' }
& $ApkSigner verify --print-certs $apk | Select-Object -First 3

$info = Get-Item $apk
Write-Output ('APK_OK ' + $info.FullName + ' ' + $info.Length + ' bytes')
