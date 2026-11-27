# 掌上控制台 Palm Console

用平板（浏览器或自带的 Android 壳 App）远程控制这台 Windows 电脑。局域网内走路由器直连，不绕外网。

**当前状态：T1–T10 全部实现，已在华为平板上做过真机验收（触控、键盘、输入法、电源、竖屏布局、外接鼠标键盘、
高清画面、流畅帧率、沉浸全屏、独立 App、全屏鼠标融合）。画面默认抓 1920×1080、目标 24fps，平板实测 22–26fps，
并带四档手动／自动清晰度；「全屏」是真的铺满屏幕；平板上可以装一个 25 KB 的壳 App，打开就是全屏控制台、
返回键先退沉浸；壳 App 全屏时，接在平板上的鼠标不按键移动就能直接带动电脑光标（本地箭头隐藏，只看到电脑光标）；
连着平板拉画面或操作时，电脑不会因空闲关屏、进入睡眠。**
README 里「实测」一节是真实跑出来的数据；没验证过的项目也都明说了。

## 它是怎么连起来的

```
平板浏览器  ──HTTP/SSE──▶  Node 后端 0.0.0.0:8787  ──HTTP──▶  PalmHost.exe 127.0.0.1:8731
(同一 Wi-Fi)               (口令 / 会话 / 静态页)     X-Palm-Token      (截屏 / 注入 / 电源)
```

三段都在本机同一台 Windows 上：浏览器只跟 8787 说话，Node 只跟 8731 说话，
原生助手只监听回环地址，用启动时随机生成的令牌鉴权（端口不会暴露出去）。
会话令牌只以 SHA-256 哈希落盘到 `data/sessions.json`，后端重启后已登录设备仍可直接进入；默认 30 天，勾选「记住这台电脑」才下发长期 Cookie，不勾选只保持当前浏览器会话。

## 平板连不上时，先跑这一条命令

```powershell
powershell -ExecutionPolicy Bypass -File scripts\doctor.ps1
```

它只读、不改系统设置：查后端进程与端口、两条防火墙规则、网卡与网络类型，最后**直接打印平板该填的地址**
（局域网、Tailscale 地址、MagicDNS 域名），并顺带报告平板在 Tailscale 上是否在线。
现成的二维码图在 `docs/connect-qr.png`（左：同一 Wi-Fi；右：Tailscale）。

三条路，从快到稳：

1. **平板浏览器直接打开（不装任何东西，先用这条）**
   平板连同一个 Wi-Fi，浏览器输入 doctor 第 4 节打印的局域网地址（当前是 `http://192.168.3.16:8787/`），
   用电脑上同一个口令登录。页面本身不依赖壳 App，也不需要 App 里存着的地址，
   所以「电脑换了网段就连不上」在这条路上不会发生。
   要注意：局域网是 HTTP，Chrome 对它不算安全上下文，加到主屏只是普通快捷方式（仍带地址栏），
   想要全屏无地址栏还是装下面第 3 条的新版壳 App。

2. **Tailscale 地址（写过一次就不再失效，异地也能用）**
   平板装 Tailscale 并登录同一账号，浏览器开 `http://<电脑 100.x>:8787/`（当前 `http://100.72.78.25:8787/`），
   或用 MagicDNS 名 `http://laptop-6a5or7vj.tail926619.ts.net:8787/`。
   路由器把电脑从 192.168.1.x 换到 192.168.3.x 时，这两个地址都不变。

3. **把平板上的壳 App 换成新版**
   平板浏览器打开 `http://<电脑IP>:8787/`，登录卡片上有「下载新版 App 安装包」，也可以直接开 `http://<电脑IP>:8787/update.apk`。
   新版 App 会自动发现局域网里的电脑（UDP 8788 广播应答），不再把 `192.168.1.100` 写死。
   App 里可以存两个地址：**局域网地址**（自动发现会写进去）和**异地地址**（Tailscale）。
   填了异地地址、且当前 Wi-Fi 不是设置里记下的「家用 Wi-Fi」时，直接走异地地址；
   在家用 Wi-Fi 上则先探测局域网地址，不通再退回异地地址。
   平板这次实际生效的是异地地址 `https://laptop-6a5or7vj.tail926619.ts.net/`——Tailscale Serve 已经把 443
   反代到本机 8787，所以不用写端口，也不受路由器换网段影响。
   `GET /update.json` 给出安装包大小、SHA-256 和编译时间，`HEAD /update.apk` 带 `X-Palm-Apk-Sha256`，可以先核对再装。
   旧版 App 里点下载链接没反应是正常的：旧版 WebView 没有下载监听，这一次必须用平板浏览器下载安装。

换了地址就要重新登录一次：Cookie 和 localStorage 按站点（origin）隔离，局域网地址、Tailscale 地址、旧 IP
在浏览器看来是三个不同的站点。口令忘了跑 `scripts\reset-password.ps1`。

## 结构

```
public/          前端 PWA：原生 HTML/CSS/JS，无框架、无构建、无 npm
server/          Node 24 后端：只用标准库，零依赖
native/PalmHost/ C# 助手：.NET 10 + WinForms，仅 BCL
native/android/  平板壳 App（纯 WebView，无 Gradle）：清单、资源、MainActivity
native/dist/     编译产物：PalmHost.exe、PalmConsole.apk
scripts/         安装 / 卸载 / 设口令 / 打 APK
  build-android.ps1      用便携工具链出 APK
  fetch-android-tools.ps1 一次性下载 JDK 与 Android SDK 到 tools/
tools/           便携构建工具链（JDK 21、build-tools 34、android-34、r8.jar），不入库
test/            Node 单测与原生助手、电源脚本回归测试
docs/            规格、契约、任务、工程约定（实现依据）
design-preview/  三张效果图，只读参考
verify/          验收截图（Edge 无头 + 平板真机实拍）与 tablet-drive-report.json
```

## 本机试运行（不需要管理员）

```powershell
# 1) 设口令（写进 config.json 的 scrypt 哈希，重启后端生效）
node scripts\set-password.js 你的口令

# 2) 编译原生助手（.NET 10 SDK）
dotnet publish native\PalmHost\PalmHost.csproj -c Release -o native\dist

# 3) 起后端（会自己拉起助手）
node server\server.js

# 4) 本机或同一 Wi-Fi 的平板打开
http://127.0.0.1:8787
http://<电脑局域网 IP>:8787      # 启动日志会打印实际地址
```

## 平板怎么找到电脑（自动发现）

电脑的局域网地址由路由器 DHCP 分配，换网段或续租就会变（本项目就遇到过
`192.168.1.100` → `192.168.3.16`）。所以平板 App 不再依赖手填的固定地址：

- Node 后端在 UDP **8788** 上监听探测广播（`server/discovery.js`）；平板 App 连接前先广播
  `PALM-DISCOVER/1`，后端回一个 JSON（含 HTTP 端口、协议、本机所有局域网地址），
  App 挑一个和自己在同一 `/24` 的地址直连，连上后把地址存下来复用。
- 平板设置里点「自动发现」也能手动触发一次，结果直接填进地址框。
- 地址彻底没见过（没装过、恢复出厂）时首次启动直接自动发现，不再回落到写死的 `192.168.1.100`。
- 需要两条防火墙入站规则：TCP 8787（控制通道）和 UDP 8788（自动发现），都由
  `scripts/install.ps1` 添加，且 `-Profile Any`（家 Wi-Fi 常被 Windows 判成"公用网络"，
  只放行专用网络会直接连不上）。手动核验：`powershell -File scripts\doctor.ps1`。
- 自动发现靠广播，AP 隔离（路由器的"访客网络/客户端隔离"）会拦掉它，这种 Wi-Fi 下只能手填地址。

## 永久地址：换网段、换路由器都不用改

局域网 IP 是路由器临时分配的，真正不变的是这台电脑的 Tailscale 名字：

```
https://laptop-6a5or7vj.tail926619.ts.net/
```

- 后端启动时探测 Tailscale（`server/identity.js`：`tailscale status --json` 取 `Self.DNSName`，
  再读 `tailscale serve status` 判断 443 是否已反代到本端口），结果缓存 60 秒，通过
  `/api/endpoints` 的 `stable` / `stableList` 下发给页面。没装 Tailscale 的机器返回 null，不影响局域网直连。
- 页面「更多 → 永久地址」显示这个域名，并把它写回 App（`PalmNative.rememberStable`），平板自己记住。
- 选路顺序：在家 Wi-Fi 且局域网可达 → 局域网（延迟最低）；局域网不可达 → 永久地址；永久地址也不可达 →
  自动发现一次 → 最后才弹手填窗口。每一级只试一次，不会来回跳。
- 所以 DHCP 换 IP、换路由器、换网段都不用再改地址；平板不在同一 Wi-Fi 时也走它。
- 这条通道要求平板也登录同一个 tailnet（平板装 Tailscale 并登录）；平板没装时只能用局域网地址。

首次运行没有 `config.json` 时会用默认值启动（口令为空，登录会提示先设口令）。

## 装成开机自启（需要管理员）

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1   # 全量还原
```

`install.ps1` 做六件事：写配置 → 编译助手 → 注册计划任务（**仅用户登录时运行 + 最高权限**，
否则进程落到 session 0 会截出黑屏）→ 加 8787 TCP + 8788 UDP 入站规则（所有网络类型）→ 关掉睡眠/休眠/合盖
（原电源方案 GUID 和交流电设定记在 `scripts/.install-state.json`，卸载时还原到原方案）→ 启动并打印访问地址。
计划任务用 PalmHost 的图形启动器在 Windows 登录时静默启动后端。双击任务栏通知区域的 PalmConsole 图标可打开本机窗口，查看或复制平板地址、打开网页登录和设置访问口令。关闭或最小化窗口后，远控继续运行。右键托盘图标选择「退出掌上控制台」会停止服务并断开平板。双击桌面快捷方式可重新启动。退出只影响当前 Windows 登录，下次登录会照常自启。失败后每分钟重试，最多连续重试五次。**没有「每五分钟补启动」**：那会反复拉起第二套实例，抢 UDP 8788 的应答、把平板带到别的端口；现在端口被占时后端直接退出并提示「已有一个在运行」（`server/server.js` 的 `EADDRINUSE` 分支），只用默认 `config.json` 的实例才应答自动发现。电脑未登录、锁屏或睡眠时无法控制桌面。
旧版安装记录如果缺少原方案和休眠超时，卸载会保留记录并提示手动核对电源设置。
`uninstall.ps1` 按记录还原电源策略、删任务、删规则、停进程；**不会删** `config.json` 和日志。

## 升级与回滚

已安装计划任务时，用管理员 PowerShell 运行以下命令。升级前可用 `-WhatIf` 查看操作。升级会先构建独立版本，再切换现有计划任务，登录拉取一帧作为验收。验证失败会恢复原入口。切换期间控制台会短暂断开。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1 -WhatIf
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1 -Rollback
```

版本位于 `data/releases/`，共用项目根的配置和会话。第一次升级的回滚目标是旧计划任务入口，仍指向当前源码目录。此后的回滚目标为独立版本。HTTPS 服务升级时加 `-ProbeOrigin https://<证书匹配的本机名称>:<端口>`。升级命令沿用已有防火墙规则和电源设置。

## 配置

`config.json`（不入库，别提交）：

```json
{
  "port": 8787,
  "bindHost": "0.0.0.0",
  "passwordHash": "scrypt$<salt-hex>$<hash-hex>",
  "helper": { "exePath": "native/dist/PalmHost.exe", "port": 8731 },
  "capture": { "width": 1920, "quality": 70, "fps": 24 }
}
```

口令是 scrypt（N=16384, r=8, p=1, keylen=64）；可在 PalmConsole 本机窗口设置访问口令，保存后旧会话立即失效。也可用 `node scripts/set-password.js <口令>` 从命令行修改，重启后端后生效。升级到新版会话格式时也需要重新登录一次。
`capture.width/quality` 是请求没带参数时的默认值，前端按档位在请求里带 `w`/`q`，后端夹在 640–2560 宽、30–90 质量之间；
跨设备连接需要加密时，在 `config.json` 的 `tls` 中填入 `certPath` 和 `keyPath`，路径相对于配置文件目录。平板访问的 HTTPS 主机名或 IP 必须匹配证书，且平板需信任证书签发方。带 TLS 时只监听 HTTPS，并设置 Secure Cookie。`tls: null` 保留局域网 HTTP。初次安装默认只放行本地子网，可用 `-RemoteAddress` 指定平板 IP 或网段。已有防火墙规则可在 Windows 管理工具中收窄。

`capture.fps` 是目标帧率（默认 24，夹在 5–30），前端按 1000/fps 排抓帧节奏。档位见下面的「画面清晰度」与「画面帧率」。

## 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/healthz` | 免登录探活 |
| POST | `/api/login` | 口令登录，默认下发 30 天 HttpOnly Cookie；`remember:false` 时只下发浏览器会话 Cookie（服务端 12 小时）；连错 5 次锁 5 分钟（429） |
| POST | `/api/logout` | 退出 |
| GET | `/api/state` | 主机在线/延迟、画面参数、系统信息、待执行电源、在线人数 |
| GET | `/api/screen.jpg?w=&q=` | 当前画面 JPEG（`no-store`） |
| POST | `/api/input` | 单条或最多 512 条数组批量注入，成功 204 |
| POST | `/api/power` | `lock/shutdown/restart/sleep/cancel` |
| GET | `/api/endpoints` | 局域网可访问地址 |
| GET | `/api/events` | SSE：先 `hello`，之后每 2 秒推一次 `state` |

输入消息（`docs/CONTRACT.md`）：`move{x,y}`、`click{x,y,button,double}`、`down{button}`、`up{button}`、
`scroll{dx,dy}`、`key{vk}`、`keydown{vk}`、`keyup{vk}`、`combo{keys[]}`、`text{text}`；坐标一律 0..1 归一化。

## 外接鼠标 / 键盘

给平板插上 USB 或蓝牙鼠标、键盘后，浏览器送来的是 `pointerType: "mouse"` 和成对的 `keydown/keyup`，
前端据此切到「直接控制」，不再走触控板的相对位移：

- **鼠标**：画面内移动就是绝对定位；左键按两种语义处理——设备能派发悬停移动（电脑、带精确指针的平板）时
  按下 / 抬起发 `down` / `up`，拖拽、双击天然可用；设备拿不到悬停移动（华为平板，见下节）时
  按住拖动只移动光标、不按电脑左键，抬手位移小于 10px 才算一次点击。
  中键 `click middle`、右键 `click right`；滚轮在普通浏览器按 `100 × devicePixelRatio` 折算一格（Android 高分屏会把 wheel delta 放大 2.5 倍），
  华为平板则把滚轮改写成触摸事件，由页面 / 壳 App 识别后一格一步转发，见下节「滚轮」。
  鼠标在画面外（页头、操作栏、弹层上）不转发，避免点弹层时误点电脑。
- **壳 App 全屏时鼠标融合**：用 `PalmConsole.apk` 打开并进入沉浸后，平板的外接鼠标不按键移动就直接控制电脑光标，
  页面本地箭头隐藏，画面里只剩电脑自己的光标；退出全屏、移到黑边或弹出面板时恢复本地箭头与原来的按住拖动语义。
  浏览器里没有这层原生桥，仍是上面的按住拖动逻辑（原因见下节）。
- **键盘**：按下发 `keydown`、抬起发 `keyup`，所以 Shift/Ctrl 组合、按住连发、Ctrl+C 都是真的按键。
  焦点在页面自己的输入框（口令框、输入法文本框）时不转发；有弹层打开时不转发（Esc 仍用来关弹层）；
  中文组字过程中不转发。
- **防粘键**：切后台或失焦时，页面会主动释放键盘和鼠标按钮。失联时 Windows 助手会在最后一次心跳后约 5–6 秒释放。
- 首次检测到外部鼠标 / 键盘各弹一次提示，之后不再打扰。

### 平板浏览器里的鼠标：为什么必须按住拖动

华为平板（TGR-W10 / Android 12 / Chrome 138）把蓝牙鼠标当触摸设备映射，**不把悬停移动交给浏览器**：

- 在画面区挂了钩子，用户不按键悬停 5 秒再拖一次，共 330 个指针事件：
  `pointerrawupdate 161`、`pointermove 150`、`pointerdown 3`、`pointerup 3`、`pointerover 2`、`pointerenter 11`，
  其中**按钮为 0 的移动事件是 0 个**——不按键一个 move 都没有；`pointerover`/`pointerenter` 只在按下那一刻合成出来。
- 页面里 `matchMedia('(hover)').matches` 是 `true`、`(pointer:fine)` 是 `false`，说明系统自己知道接了鼠标，
  只是把它当触摸走。Chrome 138 的 `chrome://flags` 和系统设置里都没有相关开关，浏览器网页层拿不到悬停；
  壳 App 可以绕过，见下一节。
- 于是改成：**按住拖动 = 移动光标**（只发 `move`，不按电脑左键，避免每次找位置都变成框选或拖窗口），
  抬手位移小于 10px 且不超过 900ms 才算点击；轻点、双击、右键、滚轮都照常。
  设备一旦派发过悬停移动，就自动回到标准的 `down`/`up` 拖拽语义，电脑上插鼠标的体验不受影响。

### 壳 App 全屏：把平板鼠标变成电脑鼠标

EMUI 只是不把悬停交给 WebView 的网页层，`Activity.dispatchGenericMotionEvent` 仍能收到 `SOURCE_MOUSE` 的
`ACTION_HOVER_MOVE`。壳 App 从这里把坐标归一化后调页面里的 `window.palmHover(x,y)`，绕开被吞掉的 DOM 悬停：

- 只在「壳 App + 已登录 + 沉浸模式 + 页面可见 + 指针在画面内」时生效；黑边、面板、确认框、断线遮罩都按画面外处理，
  不会把鼠标锁在画面里。
- 悬停只发 `move`，不按任何键；16ms 合并一次，避免高频事件把 `/api/input` 打满。
- 生效时给 `<body>` 加 `is-fused`，画面 `cursor:none` 隐藏本地箭头；电脑截图本来就画了系统光标
  （`ScreenCapture.DrawCursor`），所以画面上只剩电脑那一个指针。退出沉浸、切后台或页面重载都会恢复本地箭头。
- 平板浏览器（不是壳 App）没有这层桥：WebView 不派发悬停，页面只能走「按住拖动」的兜底。

### 滚轮：华为把滚轮改写成触摸

华为 ROM 不把物理滚轮交给 WebView，而是在 `MouseWheelSynthesizer` 里改写成「压力 1.0、尺寸 1px」的合成触摸
（source 0x1002、deviceId 0、toolType 0）。壳 App 的 `WheelTouchFilter` 在 `dispatchTouchEvent` 入口认出这类事件，
累计 64 CSS px 调页面暴露的 `window.palmNativeScroll(dy, nx, ny)`；页面校验「控制台 + 在线 + 沉浸 + 指针在画面内」后
转成 `scroll` 消息发给电脑。真实手指的特征是 deviceId 5、压力 1.96–5.35、尺寸 105–146，不会被当成滚轮吞掉。

- 普通浏览器没有这层原生过滤，页面用同样特征识别合成触摸；系统若同时派发 DOM `wheel`，页面按 250ms 时间窗去重。
- 新版壳 App 还会把 `SOURCE_MOUSE` / `SOURCE_MOUSE_RELATIVE` 的 `ACTION_SCROLL` 归一化后走同一个 `palmNativeScroll`，作为 WebView 不派发 DOM wheel 的兜底。
- 回归：`CDP_PORT=9334 CDP_FILTER=<电脑局域网IP>:8787 node verify/tablet-wheel-touch.mjs`；
  端到端可用 Android `uinput` 虚拟鼠标注入 `REL_WHEEL` 验证（一格把记事本从第 1 行滚到第 4 行）。

## 画面清晰度

画面是电脑桌面缩成 JPEG 发给平板的，清楚不清楚由抓图宽度、JPEG 质量和平板上的显示尺寸共同决定。

- 后端按请求的 `w`/`q` 抓图，夹在 640–2560 宽、30–90 质量之间；`/api/state` 会带电脑桌面的真实像素
  （`pixelW`/`pixelH`，本机 1920×1080）和上限 `maxW`，前端据此决定最多能抓多大。
- 「更多 → 画面」四档：

  | 档位 | 抓图宽度 | JPEG 质量 | 说明 |
  |---|---|---|---|
  | 自动（默认） | 画面显示宽度 × 像素比，最多到电脑桌面宽度 | 72 | 一般就用这个 |
  | 流畅 | 1024 | 50 | 省流量，老路由器 / 手机热点 |
  | 清晰 | 1536 | 70 | 固定中间档 |
  | 超清 | 1920 | 78 | 与 1080p 桌面 1:1 |

- 自动档的抓图宽度 = 画面显示宽度 × 像素比（DPR 最多按 2 算），再夹到自动上限、电脑桌面宽度和 2560 之间。横向平板
  1120 宽会算出 2240，夹到 1920——**直接抓原生分辨率、跳过缩放反而最快**：助手省掉把 32bpp 桌面缩成 24bpp 的
  30ms 左右，实测空闲时抓 1920 用 27ms，抓 1536 要 41ms。竖屏 736 宽时按 1472 抓，帧更小。
- 自动档每 3 秒观察绘制帧率、下载和解码耗时。持续跟不上时依次降低 JPEG 质量、目标帧率与分辨率。稳定后逐步恢复。手动档保持用户选择。
- 平板上 canvas 只有 1120 CSS 宽（设备像素 2800），1920 的帧仍要放大 1.46 倍显示；但电脑桌面本身只有 1920，
  再抓大也只是插值，没有更多信息。所以 1920 是这套 1080p 桌面的上限，比原来的 1280 清楚一档半。

## 画面帧率

原来那版是「抓一帧 → 等下载 → 解码 → 画完 → 再抓下一帧」的全串行循环，节奏还取自助手自测的出图率：
前端拉得越慢，测到的 fps 越低，下一帧等得越久——自己把自己锁在 4fps 左右。

现在：

- **目标帧率由后端配置**：`capture.fps` 默认 24（夹 5–30），前端按 1000/24 ≈ 42ms 排节奏，不再看助手的自测值。
- **两帧在飞**：当前帧还在下载 / 解码 / 绘制时，下一帧的抓图请求已经发出，电脑抓图、Wi-Fi 传输、平板解码三段时间重叠。
  助手每帧抓屏 + 编码约 30–45ms，所以实际绘制落在 22–26fps。
- **诊断**：角标显示平板到后端的往返和绘制帧率。浏览器控制台运行 `window.palmDiag()` 可查看助手往返、请求到响应头、下载、解码、每帧字节、画面带宽估算及最近 60 批输入确认耗时的 P95。
  `/api/state` 的 `fps` 是助手自测出图率，只作诊断。
- 断线、切后台、退出登录时会中止所有在飞的请求；每帧只在分辨率变化时重排 canvas，解码优先 `createImageBitmap`。

实测（平板 TGR-W10，1920×1080 桌面，5GHz Wi-Fi）：改造前 4.0–4.3fps；现在 6 秒窗口画 133 帧 = **22.2fps**，
请求间隔中位 42ms、每帧约 196KB、下载中位 2ms（Wi-Fi 实测吞吐 25–38MB/s）。四档：流畅 22.6fps、清晰 23.0fps、
超清 25.3fps、自动 22.7fps。

上限在哪：`CopyFromScreen` 抓 1080p 桌面本身要 26–30ms，JPEG 编码 3–6ms；再往上得换 MJPEG 流或别的抓屏方式，
当前这套 HTTP 轮询在这台机器上大约 25fps 封顶。

## 连接时保持电脑唤醒

平板正在拉画面或发输入时，助手会让 Windows 不关显示器、不进睡眠——Windows 黑屏后会连带锁屏，
一旦锁上助手就抓不到桌面，平板只剩最后一帧。

- 助手在固定后台线程里持有 `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)`，
  每 15 秒续一次（这个 API 按线程生效，换个线程就失效）；`/screen`、`/input` 每个请求都会刷新活动时间。
- 平板关掉页面、切后台或断线后，最多 2 分钟没有画面 / 输入请求，助手就自动归还，电脑恢复原来的关屏 / 睡眠策略；
  平板只是放着，不会一直拦着电脑省电。`/health` 的 `awake` 和 `powercfg /requests` 都能看到当前状态。
- 只拦「空闲自动关屏 / 自动睡眠」这一条路：手动 `Win+L`、组策略下发的锁屏、动态锁（蓝牙手机离开）、
  以及勾了「恢复时显示登录屏幕」的屏保仍会锁。锁上以后助手抓不到桌面，平板停在最后一帧（见排障表）。
- `/power` 不刷新活动时间：在平板上点「锁屏」「睡眠」照常执行。

实测：连上平板拉画面后，`powercfg /requests` 的 `DISPLAY`、`SYSTEM` 下都出现 `...\PalmHost.exe`，
`/health` 返回 `"awake":true`；停止请求 2 分钟后两项都消失、`awake` 回到 `false`。

## 全屏 / 沉浸模式

点操作栏或面板里的「全屏」进入沉浸：页头、操作栏、底部条、触控板全部隐藏，画面按比例铺满屏幕
（16:9 用满宽度，上下留黑边），右上角留三个小按钮：键盘、电源、退出全屏。

- 同时尝试浏览器原生全屏（`requestFullscreen({navigationUI:'hide'})`）并锁横屏；平板 Chrome 原生全屏成功时连地址栏都会消失。
- 退出：右上角「退出全屏」、按 Esc、平板上按返回键（App 里返回键先退沉浸，再按一次才退到后台）。
- 从后台切回来时，如果之前退过全屏，会自动重新进入沉浸。
- 用 App（见下）打开默认就在沉浸模式，不用手动点。
- 壳 App 全屏时，外接鼠标会「融合」进画面：不按键移动即控制电脑光标，本地箭头隐藏（见上节）；浏览器全屏没有这层桥。

## 平板 App（Android 壳）

想要「像软件一样」有桌面图标、打开就全屏、没有地址栏，做了一个很薄的壳（纯 WebView，无 Gradle、无 androidx）：

```
native/android/              清单、资源、MainActivity.java
scripts/build-android.ps1    打包：aapt2 → javac → d8 → zipalign → apksigner
native/dist/PalmConsole.apk  产物（约 45 KB，自签名）
tools/                       便携工具链（JDK 21 + build-tools 34 + android-34 + r8.jar）
```

- 壳做五件事：全屏 WebView 打开自动发现到的 `http://<电脑>:8787/?app=1`、隐系统栏、屏幕常亮、返回键先退沉浸再退 App，
  以及把 `ACTION_HOVER_MOVE` 转给页面的 `window.palmHover`（全屏鼠标融合）。
- 平板 App 的局域网地址默认留空走自动发现（UDP 8788 广播），也可以手填或点「自动发现」按钮；「连接地址」还能保存 Tailscale 的 HTTPS 地址。把当前 Wi-Fi 设为家里网络后，App 会在该网络下优先使用可用的局域网地址，换到其他网络时会切到 Tailscale。Android 需要仅使用 App 时的精确位置权限来读取已保存 Wi-Fi 的名称及网络 ID。两个地址首次使用时分别登录。「更多 → 永久地址」会显示并记住 Tailscale 固定域名（`https://<电脑名>.<tailnet>.ts.net/`），局域网连不上时 App 自动回退到它，换网段不用再改地址。
- 连不上电脑时也能在弹窗中修改地址。App 回到前台会重新检查连接，并恢复沉浸视图。
- 构建：先跑一次 `scripts/fetch-android-tools.ps1`（下 JDK 与 SDK 到 `tools/`，约 430 MB），以后只跑
  `scripts/build-android.ps1` 出 APK；装：`adb install -r native\dist\PalmConsole.apk`。
- 不用 PWA 的原因：局域网是 HTTP，平板 `isSecureContext` 为 false，Service Worker 和「添加到主屏」的独立窗口都不可用，
  华为平板的 GMS 是旁加载的，WebAPK 生成也不可靠。壳 App 能直接跑 HTTP，还能真正隐掉系统栏。
- APK 用自签名证书，只给自己用，不上商店；部分系统会提示「未知来源」，需手动允许。
- 签名库在 `native/android/palm.keystore`（别名 palm，口令 palmconsole），**故意不进 git**：仓库是公开的，
  签名私钥泄露后别人就能签一个同签名的包冒充更新。本机另存了一份备份在
  `%LOCALAPPDATA%\PalmHost\palm.keystore`；换电脑时把这份拷回 `native/android/`，否则新电脑重新生成的
  证书和已装的 App 不一致，只能卸载重装（数据会丢）。

## 测试

```powershell
node --test
dotnet run --project test/native/NativeRegression.csproj
powershell -NoProfile -ExecutionPolicy Bypass -File test/power-settings.test.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File test/upgrade.test.ps1
```

原生助手和 PowerShell 回归测试使用替身验证倒计时、按键释放与电源设置还原。

Node 24.16 不接受目录参数——`node --test test/` 会报 `Cannot find module`，所以统一用 `node --test`。
改 `scripts/*.ps1` 后必须保持 UTF-8 **带 BOM**：PowerShell 5.1 把无 BOM 的 UTF-8 当 ANSI 读，中文会变乱码并直接解析失败（`Unexpected token`）。多数编辑器/工具改完会去掉 BOM，补回来：`$t=[IO.File]::ReadAllText($p,[Text.Encoding]::UTF8); [IO.File]::WriteAllText($p,$t,(New-Object Text.UTF8Encoding($true)))`。
覆盖口令哈希格式、盐随机、坏哈希不抛异常、5 次失败锁定与解锁、失败计数清零、会话生命周期、
会话哈希落盘与重启恢复、Cookie 解析与「记住」差异、截图参数夹取、输入消息校验。

## 实测（本机 i7 + Windows 11 + Node 24.16；前端用 Edge 无头、华为平板 Chrome、平板壳 App）

- **登录**：`POST /api/login` 200 且下发 Cookie；错口令 401 并回 `remaining:4`；第 6 次请求 429。
- **画面**：默认自动档在平板上抓到 1920×1080、JPEG q72，约 196 KB/帧，实测 22–26fps（6 秒 133 帧 = 22.2fps）；
  手动三档实测 1024×576 / 46 KB / 22.6fps、1536×864 / 113 KB / 23.0fps、1920×1080 / 213 KB / 25.3fps，
  顶栏尺寸与「更多 → 抓图」都跟着变；
  请求 2560 宽时助手按桌面宽夹回 1920（再大只是插值）。画面里能看到鼠标箭头。
- **输入**：`move(0.25,0.25)` 落点 (384,216)、`move(0.9,0.8)` 落点 (1382,690)，与 1920×1080 / 125% 缩放换算一致；
  截图确认光标真的动了，说明 DPI 感知和坐标换算是对的。
- **手势**（Edge 无头合成 PointerEvent，拦截 `/api/input` 校验）：单指滑动 dx=30 → `move(0.525)`（灵敏度 1.6 倍，
  48px 未触发 60px 上限衰减）；轻点 → `click left`；300ms 内再点 → 第二次带 `double:true`；长按 750ms → `down left`，抬手 → `up left`；
  双指滑动 → 只发 `scroll dy:-2`；双指轻点 → `click right`；直点模式轻点 → `move+click`、按住 1.2s → `move+down`、拖拽 → `move`。
- **键盘**：回车 → `key vk:13`；Ctrl 粘滞 + 回车 → `combo [17,13]` 且修饰键自动复位；
  输入法组字期间不发包，选字上屏后整段发 `text`。
- **布局**：430×932 竖屏无整体滚动；932×430 横屏切到右 98px 操作栏；320×568 小屏登录页可纵向滚动、按钮仍在一屏内。
- **PWA**：manifest / sw.js / 192 / 512 图标全部 200，Service Worker 状态 `active`，`isSecureContext` 为真。
- **断线**：杀掉后端 4 秒内出现「正在连接…」遮罩；后端重启后已登录的平板会自动回到控制台，不用重新输入口令
  （会话哈希落盘，重启不丢）；只有会话过期或清空 App 数据才会回到登录页。
- **外接鼠标**（桌面 Edge 无头 + CDP 派发真实 `Input.dispatchMouseEvent`，走同一条前端→后端→助手链路）：
  画面内 `mouseMoved` 按 0.25/0.3 与 0.75/0.7 换算后，Windows 光标落到 (384,259) 与 (1151,604)（期望 384,259 / 1152,605，
  末位 1px 是助手取整）；左键点击命中屏幕上的一个测试窗口（窗口内计数 0→1，标签显示「第 1 次：Left」），
  右键让它计数到 2，中键发出 `click middle`，`deltaY:3000` 被夹成 `scroll dy:-6`；
  画面外的移动不产生任何载荷。
- **外接键盘**：`PalmKB 123` 逐字符发 `keydown/keyup`（vk 80/65/76/77/75/66/32/49/50/51），前台记事本真的收到了文字；
  Ctrl+A / Ctrl+C 也生效（剪贴板把内容读了回来），说明按下-抬起的修饰键语义正确；
  按住 Shift 后触发 `blur`，补发 `keyup 16`，之后 `GetAsyncKeyState(17/16)` 为 0，没有粘键。
- **平板上的外接鼠标 / 键盘**（平板 Chrome 通过 CDP 派发 `pointerType:"mouse"` 与真实按键事件，链路同物理外设）：
  `mouseMoved` 0.5/0.5 换算后 Windows 光标落在 (768,432)（1536×864 的正中）；左键 + 右键点中电脑上的测试窗口（计数到「第 2 次：Right」）；
  滚轮 → `scroll dy:-1`，`deltaY:-3000` 夹成 `scroll dy:-6`；`PalmKB 123` 的 `keydown/keyup` 让电脑记事本收到文字，Ctrl+A / Ctrl+C 生效；
  `keyCode=0` 的合成键用 `e.code` 兜底成 vk 65/55/116/37；六项边界（触摸拖动、画面外、输入框、弹层、blur 补 keyup、滚轮上限）全部符合预期；
  首次检测到外接鼠标 / 键盘各弹一次提示。平板物理外设实测接入的就是 LOGI M240 与 HUAWEI Magnetic Keyboard（`dumpsys input`）。
- **平板浏览器里的鼠标语义**（CDP 派发真实 `pointerType:"mouse"` 事件，每个用例单独 reload 避免状态串味）：
  没有悬停时按住拖动 0.20/0.20 → 0.80/0.70，页面只发 7 条 `move`、没有 `down`/`up`/`click`，
  Windows 光标从 (307,173) 跟到 (1228,605)（期望 1229,605，末位取整），期间 `GetAsyncKeyState(1)` 一直是 0，说明没按左键；
  轻点 0.62/0.34 → `move` + `click left`；先派发一次悬停移动再拖 → `move`/`down`/`move…`/`up` 的标准拖拽。
  脚本 `verify/tablet-mouse-pending.mjs`、`verify/tablet-cursor-follow.mjs`，输出见报告 `hoverDiagnosis` / `mouseSemantics` 段。
  另用 `adb shell input keyevent` 走 Android 系统输入通路（与磁吸键盘同路）敲 A/B/C，页面收到三组 `keydown/keyup`（key 为 a/b/c、`e.code` 为空），
  载荷 `vk 65/66/67`，电脑记事本真的多出 `abc`——键盘这条链路在系统层也验过了。
- **壳 App 全屏鼠标融合**（平板 TGR-W10 + 实体 LOGI M240 蓝牙鼠标，不经过 CDP 合成）：
  在 App 里不按键移动鼠标，页面 `hoverCount` 持续增长（读到 701），`body.is-fused`、画面 `cursor:none`、`cursorHidden:true`，
  logcat 里 `PalmHover` 连续打印（`hover #1501 at 0.451,0.754`、`#1561 at 0.342,0.730`），
  Windows 光标落到 (522,661)，`GetAsyncKeyState(1/2/4)` 全为 false——确实只移动、没有按键。
  退全屏再回全屏后 `palmHover` 仍能重新点亮融合；移到顶部黑边自动恢复本地箭头，移回画面又隐藏；
  合成 `pointerType:"mouse"` 拖动 / 滚轮 / 右键的回归结果不变（`move`×7、`down`/`up`、`scroll dy:6`、`click right`）。
  脚本 `verify/tablet-fuse-verify.mjs`、`verify/tablet-fuse-mouse.mjs`。
- **平板真机（华为 TGR-W10 / Android 12，CSS 视口 1120×608（Chrome）/ 1120×736（沉浸），DPR 2.5，Chrome + CDP 真实触摸）**：
  在平板 Chrome 里打开 `http://<电脑局域网 IP>:8787`（`scripts\doctor.ps1` 会打印当前该填的地址）登录成功，顶栏显示「延迟 1ms · 1536×864 · 4.5fps」（这是帧率改造前的档位；现在同一条链路是 1920×1080、22fps 以上）。
  单指拖画面发出连续 `move`（x 0.6643→0.7、y 0.4623→0.4941），Windows 光标同步从 (921,350) 移到 (1074,426)，
  与 1536×864 的换算一致；局域网页面再拖一次，14 条 `move` 让光标落到 (918,506)。
  双指轻点 → `click right`；双指上滑 → `scroll dy:1`；切直点后点 0.35/0.45 → 同批 `move`+`click left`，光标 (538,389)；
  快捷键面板点组合键 → `combo [17,67]`；输入法 `Palm 输入测试` → `text`，回车 → `key 13`；
  电源「睡眠」确认后 `/api/state.pendingPower` 出现（57 秒倒计时），取消后归 null；
  竖屏 736×1120 自动切底栏 + 浮动触控板，ESC 发出 `key 27`。逐条断言与截图见 `verify/tablet-drive-report.json`。
- **清晰度四档**（平板 Chrome，页内 fetch 真实 JPEG 并解析文件头）：1024/q50 → 1024×576、46 039 B、56 ms；
  1536/q70 → 1536×864、112 865 B、71 ms；1920/q78 → 1920×1080、212 766 B、67 ms；
  2560/q78 → 仍是 1920×1080、212 940 B（助手按桌面宽夹住）。
  1920 不缩放反而是最快的一档：助手空闲时 27ms，1536 要 41ms（缩放比编码贵）。
  自动档进入后稳定 1920×1080；`/api/state` 里 `pixelW/pixelH` 为 1920/1080、`maxW` 为 2560。
- **沉浸全屏**（平板 Chrome 与壳 App 各测一遍）：进入后 `body.is-immersive`，页头 / 操作栏 / 底部条 / 触控板
  全部 `display:none`；屏幕区 0,0,1120,736 铺满视口，canvas 0,53,1120,630（16:9 居中、上下各 53px 黑边）；
  右上角三个按钮可见。点「退出全屏」立刻恢复工具栏（屏幕区回到 972×533），Esc 与返回键同样退出。
  平板 Chrome 的原生 Fullscreen API 也能成功，视口从 1120×608 变 1120×736（浏览器 UI 隐掉）。
- **平板 App**（华为 TGR-W10，WebView + adb 调试通道）：`adb install -r` 装好后从桌面图标启动，按默认地址
  打开 `/?app=1` 直接进沉浸，登录后角标显示 `JPEG q72 · 1920×1080 · 延迟 1ms · 22–26fps`；返回键按一次只退沉浸（仍停在控制台），
  再按一次退到后台；从后台切回来自动重新进沉浸；`dumpsys power` 里 `mStayOn=true`（屏幕常亮）。
  断网重进弹「连不上电脑」并带当前地址，恢复网络后点「连接」正常回到控制台；清空 App 数据后重新登录也正常。
  App 内用 CDP 派发鼠标拖动（0.3/0.3 → 0.62/0.66），Windows 光标落到 (951,570)（按当时的 1536×864 逻辑尺寸换算），
  与浏览器里一致；合成事件只走 DOM，不经过原生悬停桥，用来确认原语义没有回归。

## 没验证过的（别当成已验证）

- **锁屏的真实执行**：只跑了代码路径。关机已实测：2026-11-27 一次误排的关机倒计时用 `shutdown` 取消成功（事件日志 1074→1075），随后取消后冷却与重复抑制也按预期拦截。
  睡眠在平板上确认到「57 秒后执行」并取消（`pendingPower` 归 null），但没有真让它睡下去。
- **电脑被连着时「到点也不锁」的完整时序**：用 `powercfg /requests` 证明助手持有 `DISPLAY`/`SYSTEM` 请求、
  `/health` 的 `awake` 为 `true`，再用 135 秒空闲验证会自动归还；没有把电源计划改成 1 分钟去等一次真实锁屏
  （失败会把电脑锁住且无法自动解锁）。本机屏保开着（200 分钟、勾了「恢复时显示登录屏幕」），
  纯观看超过这个时长仍会锁，这一段助手管不到。
- **`install.ps1` / `uninstall.ps1`**：语法解析通过，但没有在管理员会话里真跑过（会改计划任务、防火墙和电源策略）。
- **跨网络 / Tailscale**：华为平板切到另一张 Wi-Fi 后，App 自动打开私有 HTTPS 地址，登录后收到电脑画面。平板切回家里 Wi-Fi 后自动恢复局域网访问。
- **壳 App 只在这台 TGR-W10（Android 12 / EMUI）上装过**：其它品牌、其它 Android 版本的系统栏与返回键行为没验证。
- **自动降档**：已通过合成慢速样本测试，尚待用平板实测弱网。
- **平板物理鼠标的手动操作**：平板接着 LOGI M240，已在壳 App 全屏里用实体鼠标验证「不按键移动即控制电脑光标」，
  页面隐藏本地箭头、电脑光标连续跟随；系统层仍不允许注入鼠标事件（`input mouse` 报 `INJECT_EVENTS permission`、
  `sendevent` 被 SELinux 拒绝），所以普通浏览器里的鼠标断言仍是 CDP 派发同形 `pointerType:"mouse"` 事件跑出来的。
  融合依赖 Activity 收到 `ACTION_HOVER_MOVE`，换一台平板/ROM 或换浏览器是否同样可用，未验证。

## 排障

| 现象 | 先看这里 |
|---|---|
| 平板打不开页面 | 后端是否在跑（`/healthz`）；防火墙有没有 TCP 8787 和 UDP 8788 入站规则；平板和电脑是否同一网段（跨网段会报 `ERR_ADDRESS_UNREACHABLE`，让平板连同一个 Wi-Fi） |
| 平板连到了错误的端口（如 8799） | 本机有第二套后端在跑（旧实例，或带 `PALM_CONFIG` 的测试实例）：发现回包里带的是它自己的端口。`scripts\doctor.ps1` 会直接报「存在多个后端实例」；或执行 `Get-CimInstance Win32_Process -Filter "Name='node.exe'"` 看 CommandLine 里带 `server/server.js` 的进程，只留监听 8787 的那个 |
| 换了网段 / 换了路由器后连不上 | 不用再改地址：App 会回退到「永久地址」。先看「更多 → 永久地址」有没有值，以及平板是否在线 tailnet（`tailscale status`） |
| 登录页底部显示「服务未启动」 | `node server/server.js` 没起来，或者端口被占 |
| 能登录、画面全黑 | 助手是否截到的是锁屏/登录界面；看 `%LOCALAPPDATA%\PalmHost\palmhost.log` |
| 顶栏「离线」 | 助手进程崩了；后端会在 3 秒后重启它，连续 5 次失败才标离线，日志里有原因 |
| 点不准 / 偏移一半 | 缩放或 DPI 变了（`/display` 的 `scale` 应是 1.25、`virtual` 应是 1920×1080）；助手必须 per-monitor-v2 |
| 改完口令还是旧口令 | 重启后端使新口令生效，已登录的设备需重新登录 |
| 外接鼠标不按键时不动 | 先确认是不是用壳 App 并已全屏：浏览器里华为平板不派发悬停（`(pointer:fine)` 为 false），只能按住拖动；壳 App 全屏应看到 `body.is-fused`、画面本地箭头消失，`palmDiag` 的 `hoverCount` 会增长 |
| 壳 App 全屏了，鼠标还是不动 | 看 `palmDiag.nativeBridge` 是否为 true、`hoverCount` 是否增长；logcat 过滤 `PalmHover`。没有日志说明 Activity 没收到悬停，检查是否真的进了沉浸、指针是否在画面内 |
| 重启电脑后要重新登录 | 正常不会再要求；先确认 `data/sessions.json` 没被删、平板没清 App 数据、会话未超过 30 天。清掉后需要重新登录一次 |
| 全屏后上下有黑边 | 电脑是 16:9、平板不是（机身 2800×1840 更宽），等比铺满就会留边；不裁切才能看到整块桌面 |
| 画面还是不够清楚 | 「更多 → 画面」切「超清」，再看顶栏括号里的实际抓图尺寸是不是 1920×1080；自动档被降过会在几秒后回升 |
| 画面突然停住、帧率数字不动 | 电脑可能锁屏了：Windows 安全桌面下助手抓不到画面（日志里是 `Win32Exception (6)`，`ERROR_INVALID_HANDLE`），平板会停在最后一帧并每 500ms 重试；解锁电脑后应自动恢复 |
| 连着平板电脑还是自动锁了 | 先看 `powercfg /requests` 里有没有 PalmHost 的 `DISPLAY`/`SYSTEM` 条目、`/health` 的 `awake` 是否为 `true`；为空说明已空闲超过 2 分钟。手动 `Win+L`、组策略、动态锁、屏保这些不归助手管 |
| 壳 App 提示「连不上电脑」 | 弹框里点「自动发现」重新找一次；仍不行就手填 `scripts\doctor.ps1` 打印的地址；再查平板和电脑是否同一 Wi-Fi |
| App 里返回键没反应 | 第一次按是退沉浸；再按一次才退到后台。想直接退出可长按 Home 划掉 |
| 换了网段后壳 App 一直「连不上电脑」 | 旧版 App 存的是旧 IP；先用平板浏览器打开 doctor 第 4 节的地址，再装新版 App（会自动发现），或直接用浏览器 / PWA |
| 平板点「下载安装包」没反应 | 旧版壳 App 的 WebView 没有下载监听；用平板浏览器打开 `http://<电脑IP>:8787/update.apk` 下载安装 |
| `node --test test/` 报错 | 用 `node --test`（Node 24 不接受目录参数） |

## 已知取舍与限制

- 会话哈希落盘在 `data/sessions.json`，后端重启不丢；登录失败计数仍在内存，重启后清零。
- 令牌通过命令行参数传给助手，本机其他用户能在进程列表里看到——这是台单人电脑，可接受；多用户环境要改成环境变量。
- 默认部署用于局域网。共享网络建议启用 HTTPS 并限定允许访问的设备。
- 关机/重启靠系统 `shutdown.exe` 计时（助手退出倒计时也照常生效），睡眠靠 `SetSuspendState` + 自己的计时器。
- 每次电源动作都会追加到 `logs/power-audit.log`（时间、动作、倒计时、User-Agent、Referer、结果），超过 512 KB 自动轮转成 `.1`。出现过「每 2~4 分钟排一次关机又立刻取消」的循环后加了两道闸：**取消后 15 秒内拒绝新的关机/重启**（409），同一动作 10 秒内重复提交按同一次处理；另有滑窗限流（60 秒内超过 8 次电源请求返回 429）。要查电源动作是谁发的，看这个日志。
- 壳 App 是 WebView 包页面，不是原生重写：省事、改页面不用重装 APK，代价是启动时要等网页加载完才出画面。
- APK 只给自用，调试证书签名；换电脑后要在 App 的弹框里改地址（页面里也能改），不用重新打包。
- 鼠标融合只在壳 App 的沉浸画面内生效：浏览器全屏拿不到 WebView 的悬停事件；黑边与页面面板仍保留本地箭头，避免指针消失后找不回来。
- 画面按 16:9 等比缩放、不裁切：平板比例和电脑不同就会留黑边，要「填满」只能裁掉桌面边缘。

## 安全提醒

这套东西等于把电脑控制权交给任何拿到口令、又能连上 8787 端口的人。口令别用弱密码；不要在公共 Wi-Fi 下暴露这个端口；
外网使用请走 Tailscale 并启用 HTTPS。勾选「记住这台电脑」后，Cookie 本身就是通行证；退出登录会同时销毁服务端会话，要撤销所有已记住的设备则在停止服务后删除 `data/sessions.json` 再启动。
