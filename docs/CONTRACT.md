# 掌上控制台 · 接口契约 v1

本文件是唯一权威契约。任何一方不得擅自改字段名；需要新增字段时只增不改。

项目根：`C:\Users\guoxi\Desktop\远程控制`

```
public/            PWA（无构建，纯 HTML/CSS/JS）
server/            Node 后端（**零依赖**，只用 Node 标准库）
native/PalmHost/   C# 原生助手（.NET 10 WinForms）
native/dist/       dotnet publish 输出
scripts/           安装 / 卸载 / 启动脚本
config.json        本机配置（不入库）
```

**整条链路不装任何 npm 包**：没有 `package.json`、没有 `node_modules`，直接 `node server/server.js`。
HTTP 用 `node:http`，事件推送用 SSE，画面用 JPEG 轮询，输入用 POST。

## 一、进程关系

```
平板浏览器 ──HTTP──> server.js (0.0.0.0:8787) ──HTTP──> PalmHost.exe (127.0.0.1:<端口>)
```

- `PalmHost.exe` 只监听 `127.0.0.1`，端口由 `--port <n>` 指定，令牌由 `--token <hex>` 指定。
- 启动成功后向 stdout 打印一行 `PALM-READY <port>`，随后保持运行。
- Node 负责拉起与看护：崩溃后 3 秒重启，连续 5 次失败则标记离线，在 `/api/state` 里返回 `host.error`。

## 二、原生助手 HTTP API

所有请求必须带 `X-Palm-Token: <token>`，否则 `401 {"ok":false,"error":"unauthorized"}`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | `{"ok":true,"ts":1727337600123,"pid":1234,"awake":true,"inputLease":true,"touchInput":true}` |
| GET | `/system` | 见下 |
| GET | `/display` | 见下 |
| GET | `/screen?w=1280&q=55` | 返回 `image/jpeg` 字节，含鼠标指针 |
| POST | `/input` | 见「输入消息」 |
| POST | `/power` | 见「电源消息」 |

`/screen` 与 `/input` 每次请求都会刷新助手的活动时间：有活动时助手持有 Windows 的显示与系统唤醒请求
（`SetThreadExecutionState`，避免空闲关屏后连带锁屏），连续 2 分钟没有这两类请求就归还；`/health.awake` 表示当前是否持有。
`/power` 不刷新活动时间，手动锁屏/睡眠照常执行。

`/system`：
```json
{"ok":true,"hostName":"OMEN-15","userName":"郭享","foregroundTitle":"未命名 - 记事本",
 "batteryPercent":100,"charging":true,"uptimeSec":74521,"sessionLocked":false,
 "pendingPower":null,"captureFps":2.0}
```
`pendingPower` 为 `{"action":"shutdown","executeAt":1727337660123}` 或 `null`。

`/display`：
```json
{"ok":true,"scale":1.25,"monitors":[{"x":0,"y":0,"w":1536,"h":864,"primary":true}],
 "virtual":{"x":0,"y":0,"w":1536,"h":864}}
```

### 输入消息（POST /input，body 为单个对象或有序数组）

坐标一律**归一化 0..1**（相对虚拟桌面），助手换算成像素；服务端与前端不关心实际分辨率。

```json
{"kind":"move","x":0.5,"y":0.5}
{"kind":"click","x":0.5,"y":0.5,"button":"left","double":false}
{"kind":"down","button":"left"}
{"kind":"up","button":"left"}
{"kind":"scroll","dx":0,"dy":-3}
{"kind":"key","vk":27}
{"kind":"keydown","vk":17}
{"kind":"keyup","vk":17}
{"kind":"touch","id":1,"phase":"down","x":0.5,"y":0.5}
{"kind":"heartbeat"}
{"kind":"release"}
{"kind":"combo","keys":[17,67]}
{"kind":"text","text":"你好"}
```
- `button` ∈ `left|right|middle`，默认 `left`。
- `scroll.dy` 正数向上、负数向下；一格 = 1。
- `key` 用 Windows 虚拟键码；`combo` 按序按下、逆序松开。
- `keydown` / `keyup` 是**真按下、真抬起**（vk 1..254），用于外接键盘的连发、Shift 组合与快捷键；
  助手每批最多接受 64 个消息和 64 KiB。Node 会按这两个限制分批，保持原顺序。
  浏览器通过 `X-Palm-Client` 标识页面，Node 将登录会话与页面标识绑定为助手使用的 `X-Palm-Controller`。持有键、鼠标按钮或触点时页面每秒发送 `heartbeat`，失焦和切后台发送 `release`。助手在上次续期约 5–6 秒后释放超时的输入。
- `touch` 将最多五个触点转为 Windows 触控。每根手指使用独立的 `id`（1..5），按 `down`、若干 `move`、`up` 或 `cancel` 的顺序发送。抬起和取消采用该触点最近成功送到 Windows 的坐标。一次手势由一个页面持有，`host.touchInput` 为真时才可使用。
- `text` 必须是完整字符串，助手用 `SendInput` + `KEYEVENTF_UNICODE` 逐字符送出，支持中文与 emoji。
- 成功 `{"ok":true}`；非法 `400 {"ok":false,"error":"bad input: ..."}`。

### 页面与壳 App 的本地桥（非 HTTP）

这一段不经过后端，只存在于 `native/android` 的 WebView 壳里：

- 原生在 `setContentView` 前注册 `addJavascriptInterface(new PalmBridge(), "PalmNative")`，页面可用 `PalmNative.setHoverMode(boolean)`、`PalmNative.setCursorHidden(boolean)`。
- 壳在 `dispatchGenericMotionEvent` 收到 `SOURCE_MOUSE` 的 `ACTION_HOVER_MOVE` / `HOVER_ENTER` 时，
  把相对 WebView 的坐标归一化到 0..1，调用页面暴露的 `window.palmHover(x, y)`；`HOVER_EXIT` 传 `(-1, -1)`。
- 页面只有在「控制台 + 在线 + 沉浸 + 可见 + 指针在画面内」时接受该坐标，只用它发 `move`；
  生效时给 `body` 加 `is-fused` 并隐藏本地光标，退出沉浸 / 切后台 / 页面重载时恢复。
- 普通浏览器没有 `PalmNative`，也没有这条桥；华为平板在浏览器里拿不到悬停移动，仍用「按住拖动 = 只移动光标」兜底。
- 滚轮：华为 ROM 把 `REL_WHEEL` 改写成合成触摸（source 0x1002、deviceId 0、toolType 0、压力 1.0、尺寸 1px）。
  壳在 `dispatchTouchEvent` 入口用 `WheelTouchFilter` 识别，累计 64 CSS px 调 `window.palmNativeScroll(dy, nx, ny)`。
  `dy` 正数向上、负数向下，一格 = 1；`nx`/`ny` 是相对 WebView 的 0..1 坐标。
  页面只在「控制台 + 在线 + 沉浸 + 可见 + 指针在画面内 + 未被面板遮住」时接受，转成 `scroll`；
  250ms 内已收到 DOM `wheel` 时忽略原生转发，避免同一格发两次。
- 新版壳在 `dispatchGenericMotionEvent` 里把 `SOURCE_MOUSE` / `SOURCE_MOUSE_RELATIVE` 的 `ACTION_SCROLL` 也归一化后走同一个函数，
  作为 WebView 不派发 DOM wheel 的兜底。

### 电源消息（POST /power）

```json
{"action":"lock"}
{"action":"shutdown","delaySec":60}
{"action":"restart","delaySec":60}
{"action":"sleep"}
{"action":"cancel"}
```
- `shutdown` / `restart` / `sleep` 延迟执行（默认 60 秒），期间 `pendingPower` 非空，可被 `cancel` 撤销。
- `lock` 立即执行、无撤销。待执行的关机和重启在助手重启后仍可取消。`cancel` 返回 `cancelled` 表明是否确实取消了动作。

## 三、Node 后端 API

会话用 HttpOnly Cookie `palm_sid`（默认 30 天）；`remember:false` 时不下发 `Max-Age`，服务端 12 小时过期。会话 token 只以 SHA-256 哈希落盘到 `data/sessions.json`，后端重启后保留与当前口令版本匹配的会话。口令哈希在 `config.json` 的 `passwordHash`（scrypt）。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/login` | `{password,remember?}` → `{ok:true,name,remember}`；`remember` 默认 true，false 时只发浏览器会话 Cookie；同一 IP 连续失败 5 次锁 5 分钟 → 429 |
| POST | `/api/logout` | 销毁服务端会话、清除 Cookie，并关闭该会话的状态流 |
| GET | `/api/state` | 见下，需登录 |
| GET | `/api/screen.jpg?w=&q=` | 单帧 JPEG，需登录，`Cache-Control: no-store` |
| POST | `/api/input` | 单个输入消息或数组（批量），鉴权后转发，成功 `204` |
| POST | `/api/power` | `{action,delaySec}` → `{ok,pendingPower}`，`cancel` 响应另含 `cancelled` |
| GET | `/api/endpoints` | 见下 |
| GET | `/api/events` | SSE 事件流，需登录 |
| GET | `/healthz` | `{"ok":true}`，免登录，用于探测入口是否可达 |

`/api/state`：
```json
{"ok":true,
 "host":{"online":true,"name":"OMEN-15","latencyMs":12,"touchInput":true,"error":null},
 "screen":{"w":1536,"h":864,"scale":1.25,"fps":2.5,"targetFps":24,"quality":55},
 "system":{"batteryPercent":100,"charging":true,"foregroundTitle":"未命名 - 记事本","uptimeSec":74521,"sessionLocked":false},
 "pendingPower":null,"viewers":1}
```

实现后的补充：`screen` 还带 `pixelW`/`pixelH`（电脑桌面真实像素，如 1920×1080）、`nativeW`（助手能抓的最大宽度）、
`maxW`（后端接受的上限 2560）和 `tiers`（四档预设）。`w/h` 仍是逻辑尺寸（含系统缩放的换算基准），坐标归一化不变。
`targetFps` 是前端排抓帧节奏的目标帧率（来自 `config.capture.fps`，夹在 5–30）；`fps` 是助手最近实测的出图率，只作诊断。

`/api/endpoints`：
```json
{"ok":true,"lan":[{"ip":"192.168.1.100","url":"http://192.168.1.100:8787"}],
 "origin":"http://192.168.1.100:8787","port":8787}
```

### SSE 事件流 `/api/events`

`Content-Type: text/event-stream`，连接建立立即发一条 `hello`，之后每 2 秒发 `state`：

```
event: hello
data: {"screen":{"w":1536,"h":864,"scale":1.25},"fps":2.5,"quality":55}

event: state
data: {"host":{...},"system":{...},"pendingPower":null,"viewers":1}

event: error
data: {"msg":"host offline"}
```
客户端用 `EventSource` 接收，浏览器自身负责断线重连；前端再补一层「20 秒没收到 state 就重建 EventSource」。

### 画面轮询

前端按当前档位循环请求 `/api/screen.jpg?w=<档位宽度>&q=<档位质量>&n=<自增序号>`，用 `fetch` 取 blob → `createImageBitmap`/`Image` 解码 → 画到 canvas，避免 `<img>` 闪烁。节奏按 `/api/state.screen.targetFps` 算（默认 24fps ≈ 42ms 一帧），不再看助手自测的 `fps`。

实现后的补充：**两帧在飞**——拿到当前帧的响应头就立刻发下一帧请求，解码和绘制当前帧时电脑侧已经在抓下一帧，抓图 / 传输 / 解码重叠。
每帧请求挂 `AbortController` 与 8 秒超时，登记在 `state.inflight`；断线、切后台、退出登录会中止全部在飞请求。
档位由 `server/capture-tiers.js` 定义——`smooth 1024/q50`、`sharp 1536/q70`、`ultra 1920/q78`、
`auto 宽=画面显示宽×像素比（夹到 nativeW，最多 1920）、q72`；后端把 `w` 夹到 640–2560、`q` 夹到 30–90（`test/clamp.test.js` 覆盖）。
自动档按实测绘制帧率反馈：<9fps 乘 0.8（最低 960，冷却 8 秒），>22fps 连续两次乘 1.15 回探（上限 nativeW，冷却 15 秒）；前 12 帧不参与。

## 四、config.json

```json
{
  "port": 8787,
  "bindHost": "0.0.0.0",
  "passwordHash": "scrypt$<salt-hex>$<hash-hex>",
  "helper": {"exePath": "native/dist/PalmHost.exe", "port": 8731},
  "capture": {"width": 1920, "quality": 70, "fps": 24}
}
```
`capture.width/quality` 是请求没带参数时的默认值，前端请求里的 `w`/`q` 优先；`fps` 是目标帧率，夹在 5–30，前端据此排抓帧节奏（服务端不主动推画面）。
生成口令：`node scripts/set-password.js 你的口令`（scrypt N=16384,r=8,p=1，keylen 64，写回 `passwordHash`）。

## 五、前端约束

- 纯静态、无构建、无框架：`index.html`、`app.js`、`app.css`、`manifest.webmanifest`、`sw.js`、`icon-192.png`、`icon-512.png`（图标可用内联 SVG 生成后落盘）。
- 设计严格对齐 `design-preview/01-login.html`、`02-console-portrait.html`、`03-console-landscape.html`：
  - 底色 `#080A0F`，面板 `#0F131B`，描边 `rgba(255,255,255,.07)`；
  - 主色 `#4C7DFF` 只用于可点元素；`#2FE3A8` 只用于在线状态；`#FF5D5D` 只用于电源与录制点；
  - 字体 `"Segoe UI","Microsoft YaHei"`；延迟/帧率/分辨率用 `ui-monospace,Consolas`；
  - 竖屏：上画面 + 下触控板 + 底部工具条；横屏：左画面 + 右操作栏；用 `@media (orientation:landscape)` 切换，桌面宽屏走横屏布局。
- 触控板手势：单指滑动移动光标（带加速度），轻点 = 单击，双指上下滑 = 滚轮，长按 0.6 秒后进入拖拽（按下不放，抬手才 up）。
- 直点模式：点画面把光标移到该处并单击；长按 1 秒 = 按下不放，松手抬起。
- 中文输入：软键盘用真实 `<textarea>` 承接，`compositionend` 后整段发 `{"kind":"text"}`；`compositionstart` 到 `compositionend` 之间不发任何字符，避免重复上屏。
- 必做：断线重连（EventSource + 轮询都重试）、离线遮罩、电源二次确认（60 秒倒计时 + 取消）、局域网加速提示（`/api/endpoints` 返回的本机 IP 与当前 origin 不同则提示可切换）。

## 六、代码风格

- Node 全部 CommonJS，`'use strict'`，2 空格缩进，无 TypeScript，**零第三方依赖**。
- C# 使用 `net10.0-windows` + WinForms，`Nullable=enable`、`ImplicitUsings=enable`，不引入第三方 NuGet。
