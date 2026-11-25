# 工程约定（给编码代理）

> 本机策略禁止自动创建根目录的 `AGENTS.md`。请把本文件复制一份到项目根、改名为 `AGENTS.md`，Codex 才会自动读取；或者直接把本文件路径写进给它的第一句话里。

## 这是什么

用平板浏览器远程控制这台 Windows 电脑的自建工具。三个进程：静态 PWA → Node 后端 → C# 原生助手。先读 `docs/SPEC.md`、`docs/CONTRACT.md`、`docs/TASKS.md`。

## 技术栈（不要换）

| 层 | 技术 | 约束 |
|---|---|---|
| 前端 | 原生 HTML/CSS/JS | **无框架、无构建、无 npm**，直接由 Node 静态托管 |
| 后端 | Node 24 + 标准库 | **零依赖**，不用 express/ws，HTTP 用 `node:http`，推送用 SSE |
| 助手 | C# .NET 10 WinForms | 只用 BCL，不加 NuGet；`net10.0-windows` |

## 目录

```
public/          前端（index.html / app.css / app.js / manifest / sw.js / 图标）
server/          Node 后端
native/PalmHost/ C# 助手
native/dist/     助手发布产物（dotnet publish 输出，不入库）
scripts/         install.ps1 / uninstall.ps1 / set-password.js
docs/            规格与契约
design-preview/  效果图，**只读**，不许改
config.json      本机配置，不入库
```

## 常用命令

```powershell
# 后端（开发时前台跑）
node server/server.js

# 助手：编译
dotnet build native\PalmHost\PalmHost.csproj -c Debug

# 助手：发布成单目录可执行
dotnet publish native\PalmHost\PalmHost.csproj -c Release -r win-x64 --self-contained false -o native\dist

# 后端测试（node:test）
node --test test/

# 设置口令
node scripts/set-password.js 你的口令
```

## 硬性禁令

1. **不要引入任何第三方依赖**：不加 `package.json`、不 `npm install`、不加 NuGet 包、不引入前端框架或打包器。
2. **不要修改 `design-preview/`**，它是设计基准。
3. **不要修改系统设置**（注册表、电源策略、防火墙）——除非是 `scripts/install.ps1` / `uninstall.ps1`，且必须成对、可逆。
4. **不要用 RDP / VNC / 第三方远控 SDK** 作为主方案。
5. 不要为了「好看」重画界面：`docs/SPEC.md` 的色板、字号、间距、布局就是验收标准。

## 代码风格

- 2 空格缩进；CommonJS；`'use strict'`；文件名小写连字符。
- 注释写「为什么」，不写「是什么」；语言用中文。
- C#：`Nullable=enable`、`ImplicitUsings=enable`，一个职责一个文件。
- 错误要落到日志（`%LOCALAPPDATA%\PalmHost\palmhost.log` 与后端 stdout），不要吞异常。

## 平台事实（写代码时默认成立，别自己推翻）

- Windows 11 **家庭版**，没有远程桌面服务端。
- 屏幕物理 1920×1080，系统缩放 **125%** → 逻辑 1536×864。助手必须 per-monitor-v2 DPI 感知。
- 局域网 `192.168.1.100`，网关 `192.168.1.1`；外网是运营商 CGNAT，**没有公网 IP，也没有 IPv6**。
- 目标设备是华为平板，浏览器为 Chromium 内核（华为浏览器 / Chrome）。

## 交付纪律

- 按 `docs/TASKS.md` 的任务顺序做，一次一个。
- 每个任务结束必须**实际执行**该任务的「验收」命令并看到预期输出，再往下走。
- 声称完成前自查三件事：文件真的写进去了、命令真的跑过了、输出真的对。
- 交付时报：改了哪些文件、跑了哪些命令、看到了什么结果。