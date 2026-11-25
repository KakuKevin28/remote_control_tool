# 任务分解

一次做一个，做完用「验收」实际跑通再往下。T1–T4 是原生助手，T5–T6 是后端，T7–T8 是前端，T9 是部署，T10 是真机验收。

每个任务都假设你已读过 `docs/SPEC.md` 与 `docs/CONTRACT.md`。

---

## T1 · 助手骨架

**产出**：`native/PalmHost/PalmHost.csproj`、`Program.cs`、`HttpApi.cs`、`NativeMethods.cs`、`Log.cs`

**要点**
- `net10.0-windows`、WinForms、`Nullable=enable`、`ImplicitUsings=enable`、`x64`、自带 app.manifest 声明 per-monitor-v2 DPI 感知。
- 解析 `--port`、`--token`；`HttpListener` 只绑 `http://127.0.0.1:<port>/`。
- 所有请求校验 `X-Palm-Token`，常量时间比较，失败 401。
- 实现 `/health`、`/display`、`/system`（先返回真实但静态的字段：主机名、用户名、电池、开机时长）。
- 监听成功后向 stdout 打印 `PALM-READY <port>` 并 flush；日志写 `%LOCALAPPDATA%\PalmHost\palmhost.log`。
- 单个请求异常只回 500，不能让进程退出。

**验收**
```powershell
dotnet build native\PalmHost\PalmHost.csproj -c Debug          # 0 error 0 warning
dotnet run --project native\PalmHost\PalmHost.csproj -- --port 8799 --token dev   # 另开窗口
curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:8799/health                       # 401
curl.exe -s -H "X-Palm-Token: dev" http://127.0.0.1:8799/health                         # {"ok":true,...}
curl.exe -s -H "X-Palm-Token: dev" http://127.0.0.1:8799/display                        # virtual.w=1920?
```
`/display` 里的 `virtual.w` 应为 1920（物理像素），不是 1536——这是 DPI 感知生效的证据。

---

## T2 · 截图

**产出**：`ScreenCapture.cs`

**要点**
- `Graphics.CopyFromScreen` 抓虚拟桌面（多屏拼合），按 `w` 等比缩放，`q` 控制 JPEG 质量。
- 图上必须画出当前鼠标指针（`GetCursorInfo` + 图标绘制），否则用户看不见光标。
- 编码串行加锁，避免 3fps 并发把 GDI 打死。
- 统计近 5 秒平均帧耗时，填进 `/system.captureFps`。

**验收**
```powershell
curl.exe -s -H "X-Palm-Token: dev" -o shot.jpg "http://127.0.0.1:8799/screen?w=1280&q=55"
# 文件 > 30KB，且前两字节是 FF D8
$b=[IO.File]::ReadAllBytes("shot.jpg"); "{0:X2}{1:X2}" -f $b[0],$b[1]; $b.Length
```
打开 `shot.jpg` 目视：桌面完整、鼠标箭头在正确位置、无黑边。

---

## T3 · 输入注入

**产出**：`InputInjector.cs`

**要点**：严格按 `docs/CONTRACT.md` §二「输入消息」实现 8 种 `kind`。归一化坐标 → 虚拟桌面绝对像素。`text` 走 `SendInput` + `KEYEVENTF_UNICODE`（中文、emoji 都要过）。

**验收**（在电脑前看着屏幕）
```powershell
$h=@{'X-Palm-Token'='dev';'Content-Type'='application/json'}
Invoke-RestMethod -Method Post -Headers $h -Uri http://127.0.0.1:8799/input -Body '{"kind":"move","x":0.5,"y":0.5}'
Invoke-RestMethod -Method Post -Headers $h -Uri http://127.0.0.1:8799/input -Body '{"kind":"click","x":0.5,"y":0.5}'
Invoke-RestMethod -Method Post -Headers $h -Uri http://127.0.0.1:8799/input -Body '{"kind":"text","text":"你好 palm"}'
```
1. 光标移到屏幕正中；2. 点击落在正中；3. 先手动打开记事本并把光标放进输入框，跑第三条能上屏「你好 palm」。
4. 非法输入：`{"kind":"move","x":"a"}` 返回 400 且带 `bad input:`。

---

## T4 · 电源与托盘

**产出**：`PowerManager.cs`、`TrayApp.cs`

**要点**：`lock` 即时；`shutdown/restart/sleep` 延迟 60 秒，期间 `/system.pendingPower` 非空，`cancel` 撤销（关机用 `shutdown /a`）。托盘常驻、菜单「打开日志 / 退出」、窗口不显示。

**验收**
```powershell
Invoke-RestMethod -Method Post -Headers $h -Uri http://127.0.0.1:8799/power -Body '{"action":"shutdown","delaySec":60}'
Invoke-RestMethod -Headers $h -Uri http://127.0.0.1:8799/system     # pendingPower 非空
Invoke-RestMethod -Method Post -Headers $h -Uri http://127.0.0.1:8799/power -Body '{"action":"cancel"}'
Invoke-RestMethod -Headers $h -Uri http://127.0.0.1:8799/system     # pendingPower 为 null
```
再单独验一次 `{"action":"lock"}`：屏幕真的锁上。
**注意**：测 `shutdown` 时务必先确认 `cancel` 有效，别真把电脑关了。

---

## T5 · 后端骨架

**产出**：`server/server.js`、`config.js`、`auth.js`、`routes.js`、`static.js`、`scripts/set-password.js`

**要点**
- `node:http` 手写路由，零依赖；静态托管 `public/`（正确 MIME，HTML/JS/CSS 不缓存，`sw.js` 不缓存）。
- `config.json` 缺省则用内置默认值并在 stdout 提示先设口令。
- scrypt 校验口令；`/api/login` 成功下发 HttpOnly Cookie；按 IP 计数，5 次失败锁 5 分钟（429）。
- `/healthz` 免鉴权；其余 `/api/*` 未登录一律 401。

**验收**
```powershell
node server/server.js
curl.exe -s http://127.0.0.1:8787/healthz                                  # {"ok":true}
curl.exe -s -c c.txt -X POST http://127.0.0.1:8787/api/login -H "Content-Type: application/json" -d "{\"password\":\"test123\"}"
curl.exe -s -b c.txt http://127.0.0.1:8787/api/state                        # 200 或 503（助手未启动）
# 连续 5 次错口令后第 6 次：429
```
`node scripts/set-password.js test123` 之后 `config.json` 的 `passwordHash` 必须变化且能登录成功。

---

## T6 · 助手看护与代理

**产出**：`helper.js`、`sse.js`，补全 `routes.js`

**要点**：spawn 助手并等 `PALM-READY`；崩溃 3 秒重启、连续 5 次失败标记离线；`/api/state` 带 `latencyMs`（周期性 ping `/health` 的 RTT）；`/api/screen.jpg` 透传 JPEG 并夹 `w∈[640,1536]`、`q∈[30,80]`；`/api/input` 校验后转发（离线返回 503）；`/api/events` SSE 每 2 秒推 state；`/api/endpoints` 列出本机局域网 IPv4。

**验收**
```powershell
curl.exe -s -b c.txt http://127.0.0.1:8787/api/state          # host.online=true, latencyMs 是个小数字
curl.exe -s -b c.txt -o f.jpg "http://127.0.0.1:8787/api/screen.jpg?w=1280&q=55"
curl.exe -N -b c.txt http://127.0.0.1:8787/api/events         # 先 hello 再每 2 秒一条 state
Get-Process PalmHost | Stop-Process                            # 3 秒后 /api/state 恢复 online=true
```

---

## T7 · 前端：登录 + 竖屏控制台

**产出**：`public/index.html`、`app.css`、`app.js`、`manifest.webmanifest`、`sw.js`、图标

**要点**：像素级对齐 `design-preview/01-login.html` 与 `02-console-portrait.html`。画面用 canvas 绘制（fetch→blob→`createImageBitmap`），不用 `<img>` 防闪。触控板手势按 `docs/SPEC.md` §8。

**验收**：电脑浏览器开 `http://127.0.0.1:8787`，登录后 2 秒内出画面；鼠标在触控板区滑动，电脑光标跟着动；轻点能点中；双指滚动有效。

---

## T8 · 前端：横屏 + 直点 + 键盘 + 电源 + 重连

**要点**：`orientation:landscape` 切横屏布局（右侧操作栏）；直点模式按 §8 实现；中文走 `compositionend`；电源二次确认 60 秒倒计时；`EventSource` + 轮询各自重试，20 秒无 state 就重建连接并显示离线遮罩。

**验收**
1. 平板横过来，布局变成左画面 + 右操作栏。
2. 直点模式下点画面能点开开始菜单。
3. 软键盘打「你好世界」能在记事本上屏，拼音过程不重复。
4. 点电源 → 60 秒倒计时 → 点取消 → 电脑不关机。
5. 关掉后端再开，前端 10 秒内自己恢复，不用刷新页面。

---

## T9 · 安装与卸载脚本

**产出**：`scripts/install.ps1`、`scripts/uninstall.ps1`

**要点**：按 `docs/SPEC.md` §11 六步。计划任务必须是**「登录时触发 + 最高权限 + 仅用户登录时运行」**，工作目录设为项目根。防火墙只放行专用网络。电源策略改完要能被卸载脚本原样还原（先读旧值存起来）。

**验收**
```powershell
# 管理员 PowerShell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
Get-ScheduledTask PalmConsole | Format-List TaskName,State
Get-NetFirewallRule -DisplayName "Palm Console*" | Format-Table DisplayName,Enabled,Profile
# 重启电脑 → 不手动做任何事 → 平板上仍能打开
powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1
Get-ScheduledTask PalmConsole -ErrorAction SilentlyContinue    # 应报不存在
```

---

## T10 · 真机验收

对着 `HANDOFF.md` 的「完成标准」逐条打勾，并补测：

| 项 | 判定 |
|---|---|
| 首帧 | 从点开到出画面 ≤2s（手机秒表） |
| 输入延迟 | 手指动到光标动，主观无卡顿 |
| 长时稳定 | 连开 2 小时不断线、帧率不衰减 |
| 断电恢复 | 拔电源再插回，1 分钟内恢复 |
| 错误口令 | 连错 5 次提示锁 5 分钟 |
| 中文 | 拼音、标点、emoji 各测一次 |

全部通过后，把实测数据（首帧耗时、平均帧率、丢帧率）写进 `README` 的「实测」小节。