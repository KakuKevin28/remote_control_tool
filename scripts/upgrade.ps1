# 发布独立版本并切换原计划任务的入口。各版本共用项目的配置和会话。
[CmdletBinding(SupportsShouldProcess)]
param(
  [switch]$Rollback,
  [uri]$ProbeOrigin,
  [securestring]$ProbePassword
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$data = Join-Path $root 'data'
$releases = Join-Path $data 'releases'
$historyPath = Join-Path $data 'release-history.json'
$pendingPath = Join-Path $data 'release-switch.json'
$taskName = 'PalmConsole'

function Invoke-PalmReleaseSwitch($current, $target, [scriptblock]$Stop, [scriptblock]$Activate, [scriptblock]$Verify, [scriptblock]$Commit, [scriptblock]$RestoreRecord) {
  try {
    & $Stop $current
    & $Activate $target
    & $Verify $target
    & $Commit $current $target
  } catch {
    $failed = $_
    try {
      & $Stop $target
      & $Activate $current
      & $Verify $current
      & $RestoreRecord
    } catch {
      throw ('升级失败：' + $failed.Exception.Message + '。恢复旧版也失败：' + $_.Exception.Message)
    }
    throw ('升级失败，已恢复并验证原入口：' + $failed.Exception.Message)
  }
}

function Save-ReleaseRecord([string]$path, $record) {
  $tmp = $path + '.tmp'
  [IO.File]::WriteAllText($tmp, ($record | ConvertTo-Json -Depth 5))
  if ([IO.File]::Exists($path)) {
    [IO.File]::Replace($tmp, $path, [NullString]::Value)
  } else {
    [IO.File]::Move($tmp, $path)
  }
}

function Read-ReleaseRecord([string]$path) {
  if (Test-Path -LiteralPath $path) {
    Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
  }
}

function Get-ActionCommand($action) {
  if ($action.WorkingDirectory -ne $root) { throw '计划任务入口不属于当前项目' }
  $exeName = [IO.Path]::GetFileName($action.Execute)
  if ($exeName -in @('node', 'node.exe')) {
    return [pscustomobject]@{ Node = $action.Execute; Entry = $action.Arguments; NativeLauncher = $false }
  }
  if ($exeName -eq 'PalmHost.exe' -and $action.Arguments -match '^--backend "([^"]+)" (.+)$') {
    $node = $Matches[1]
    $entry = $Matches[2]
    if ([IO.Path]::GetFileName($node) -in @('node', 'node.exe')) {
      return [pscustomobject]@{ Node = $node; Entry = $entry; NativeLauncher = $true }
    }
  }
  throw '无法识别计划任务的启动命令'
}

function Get-ActionRoot($action) {
  $command = Get-ActionCommand $action
  $actionRoot = $root
  if ($command.Entry -match '^scripts\\run-release\.js ([a-f0-9]{32})$') {
    $actionRoot = Join-Path $releases $Matches[1]
  } elseif ($command.Entry -ne 'server\server.js') {
    throw '无法识别计划任务的参数'
  }
  if ($command.NativeLauncher -and $action.Execute -ne (Join-Path $actionRoot 'native\dist\PalmHost.exe')) {
    throw '计划任务使用了意外的启动器路径'
  }
  $actionRoot
}

function Stop-Release($action) {
  $actionRoot = Get-ActionRoot $action
  Stop-ScheduledTask -TaskName $taskName
  $deadline = [datetime]::UtcNow.AddSeconds(8)
  while ((Get-ScheduledTask -TaskName $taskName).State -in @('Running','Queued')) {
    if ([datetime]::UtcNow -ge $deadline) { throw '等待计划任务停止超时' }
    Start-Sleep -Milliseconds 150
  }

  # 计划任务停止后可能留下原生助手。只结束该版本、该端口的助手。
  $exe = Join-Path $actionRoot 'native\dist\PalmHost.exe'
  $portArg = '\s--port\s+"?' + [regex]::Escape([string]$helperPort) + '"?(?:\s|$)'
  $processes = Get-CimInstance Win32_Process -Filter "Name = 'PalmHost.exe'" |
    Where-Object { $_.ExecutablePath -eq $exe -and $_.CommandLine -match $portArg }
  foreach ($process in $processes) {
    Stop-Process -Id $process.ProcessId -Force
    Wait-Process -Id $process.ProcessId -Timeout 5 -ErrorAction SilentlyContinue
  }
}

function Start-Release($action) {
  $null = Get-ActionRoot $action
  $schedulerAction = New-ScheduledTaskAction -Execute $action.Execute -Argument $action.Arguments -WorkingDirectory $action.WorkingDirectory
  Set-ScheduledTask -TaskName $taskName -Action $schedulerAction | Out-Null
  Start-ScheduledTask -TaskName $taskName
}

function Test-Release {
  $deadline = [datetime]::UtcNow.AddSeconds(40)
  $api = $null
  $health = [uri]::new($origin, '/healthz')
  do {
    try {
      $result = Invoke-WebRequest -Uri $health -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 2
      if ($result.StatusCode -eq 200) { break }
    } catch {}
    Start-Sleep -Milliseconds 400
  } while ([datetime]::UtcNow -lt $deadline)
  if (-not $result -or $result.StatusCode -ne 200) { throw '后端探活超时' }

  # 探活只能证明 Node 已启动。用短会话拉一张图，确认助手和代理均可用。
  $password = [pscredential]::new('probe', $ProbePassword).GetNetworkCredential().Password
  try {
    $payload = @{ password = $password; remember = $false } | ConvertTo-Json -Compress
    $null = Invoke-WebRequest -Uri ([uri]::new($origin,'/api/login')) -Method POST -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($payload)) -SessionVariable api -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 5
    $deadline = [datetime]::UtcNow.AddSeconds(30)
    do {
      try {
        $frame = Invoke-WebRequest -Uri ([uri]::new($origin,'/api/screen.jpg?w=640&q=50')) -WebSession $api -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 5
        if ($frame.RawContentLength -gt 2 -and $frame.Headers['Content-Type'] -like 'image/jpeg*') { return }
      } catch {}
      Start-Sleep -Milliseconds 400
    } while ([datetime]::UtcNow -lt $deadline)
    throw '后端已启动，但助手未能提供画面'
  } finally {
    Remove-Variable password,payload -ErrorAction SilentlyContinue
    if ($api) {
      try {
        $null = Invoke-WebRequest -Uri ([uri]::new($origin,'/api/logout')) -Method POST -WebSession $api -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 3
      } catch {}
    }
  }
}

$operation = if ($Rollback) { '恢复上一个版本并检查画面' } else { '构建并切换到新版，失败则恢复原入口' }
if (-not $PSCmdlet.ShouldProcess($taskName, $operation)) { return }

$configFile = Join-Path $root 'config.json'
$config = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
$helperPort = if ($config.helper.port) { [int]$config.helper.port } else { 8731 }
$port = if ($config.port) { [int]$config.port } else { 8787 }
if ($config.helper.exePath -and $config.helper.exePath.Replace('/','\') -ne 'native\dist\PalmHost.exe') {
  throw '升级命令需要默认的助手路径 native/dist/PalmHost.exe'
}
$scheme = if ($null -ne $config.tls) { 'https' } else { 'http' }
if ($ProbeOrigin) {
  $origin = $ProbeOrigin
} elseif ($scheme -eq 'https') {
  throw 'HTTPS 升级需要 -ProbeOrigin，使用与证书匹配的本机诊断地址'
} else {
  $listenAddress = if ($config.bindHost -and $config.bindHost -notin @('0.0.0.0','::')) { $config.bindHost } elseif ($config.bindHost -eq '::') { '::1' } else { '127.0.0.1' }
  $origin = [uriBuilder]::new('http', $listenAddress, $port).Uri
}
if (-not $origin.IsAbsoluteUri -or $origin.Scheme -ne $scheme -or $origin.Port -ne $port -or
    $origin.UserInfo -or $origin.AbsolutePath -ne '/' -or $origin.Query -or $origin.Fragment) {
  throw '诊断地址必须使用服务配置的协议和端口，且只能填写源地址'
}
$localIps = @(Get-NetIPAddress | ForEach-Object IPAddress)
foreach ($ip in [Net.Dns]::GetHostAddresses($origin.DnsSafeHost)) {
  if (-not [Net.IPAddress]::IsLoopback($ip) -and $ip.ToString() -notin $localIps) {
    throw '诊断地址必须解析到本机，避免将登录口令发到其他电脑'
  }
}

New-Item -ItemType Directory -Path $releases -Force | Out-Null
$lease = [IO.File]::Open((Join-Path $data 'release.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
  $task = Get-ScheduledTask -TaskName $taskName
  if (@($task.Actions).Count -ne 1) { throw 'PalmConsole 计划任务必须只有一个运行入口' }
  $current = $task.Actions[0] | Select-Object Execute,Arguments,WorkingDirectory
  $null = Get-ActionRoot $current
  $nodePath = (Get-ActionCommand $current).Node
  $pending = Read-ReleaseRecord $pendingPath
  $history = Read-ReleaseRecord $historyPath
  if ($pending -and -not $Rollback) { throw '发现中断的切换记录，请先用 -Rollback 恢复原入口' }
  if ($Rollback) {
    $target = if ($pending) { $pending.Previous } else { $history.Previous }
    if (-not $target) { throw '没有可回滚的版本' }
    $targetRoot = Get-ActionRoot $target
    if (-not (Test-Path -LiteralPath (Join-Path $targetRoot 'server\server.js'))) { throw '回滚版本的文件缺失' }
  } else {
    $release = [guid]::NewGuid().ToString('N')
    $releaseRoot = Join-Path $releases $release
    New-Item -ItemType Directory -Path $releaseRoot | Out-Null
    Copy-Item -LiteralPath (Join-Path $root 'server'), (Join-Path $root 'public') -Destination $releaseRoot -Recurse
    $exeOutput = Join-Path $releaseRoot 'native\dist'
    $artifacts = Join-Path $releaseRoot 'build'
    dotnet publish (Join-Path $root 'native\PalmHost\PalmHost.csproj') -c Release -r win-x64 --self-contained false --artifacts-path $artifacts -o $exeOutput
    if ($LASTEXITCODE -ne 0) { throw '构建助手失败，运行中的版本未切换' }
    $nodeFiles = @(Get-ChildItem -LiteralPath (Join-Path $releaseRoot 'server') -Filter '*.js') +
      @(Get-ChildItem -LiteralPath (Join-Path $releaseRoot 'public') -Filter '*.js')
    foreach ($file in $nodeFiles) {
      & $nodePath --check $file.FullName
      if ($LASTEXITCODE -ne 0) { throw ('JavaScript 语法检查失败：' + $file.Name) }
    }
    $target = [pscustomobject]@{
      Execute = Join-Path $exeOutput 'PalmHost.exe'
      Arguments = '--backend "' + $nodePath + '" scripts\run-release.js ' + $release
      WorkingDirectory = $root
    }
  }

  if (-not $ProbePassword) { $ProbePassword = Read-Host '输入当前远控口令以验证画面' -AsSecureString }
  if (-not $pending) { Save-ReleaseRecord $pendingPath @{ Previous = $current; Target = $target } }
  Invoke-PalmReleaseSwitch $current $target {
    param($action)
    Stop-Release $action
  } {
    param($action)
    Start-Release $action
  } {
    Test-Release
  } {
    param($previous, $active)
    Save-ReleaseRecord $historyPath @{ Previous = $previous; Current = $active }
    Remove-Item -LiteralPath $pendingPath -Force
  } {
    if (-not $pending) {
      if ($history) { Save-ReleaseRecord $historyPath $history }
      elseif ([IO.File]::Exists($historyPath)) { [IO.File]::Delete($historyPath) }
      [IO.File]::Delete($pendingPath)
    }
  }
  Write-Host '已切换版本并确认画面可取。'
} finally {
  $lease.Dispose()
}
