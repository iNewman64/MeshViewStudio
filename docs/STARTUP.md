# 启动速度：测量、瓶颈与优化

版本 0.5.0（启动优化 v0.3.0 引入，v0.4.x 起沿用） · 2026-12-16 · Windows 检查机（与基准文档同机：RTX 3090 / Windows 10.0.19042，系统处于日常多个应用运行状态）

## 结论

“软件打开慢”的主要来源不是 OBJ 解析，也不是 WebGL 场景，而是 **旧版单文件 `portable.exe` 每次启动都要自解压整个 Electron 应用**。查看 electron-builder 的 `portable.nsi` 模板可见：每次启动先 `RMDir /r $TEMP\<unpackDir>`，把约 400 MB 的 app 解压到临时目录，`ExecWait` 等应用退出，然后再删除该目录。在检查机上这一步每次约 **11–16 s**。

v0.3.0 引入、v0.4.x 起沿用的解决方式分两层：

1. **分发格式**：推荐的快速 ZIP 包只解压一次，之后直接启动 `MeshView Studio.exe`；`npm run pack:fast` 构建。旧单文件便携版保留，但只适合偶尔使用。
2. **应用启动**：主窗口立即显示（深色背景与欢迎页一致，不会先闪白屏）；WebGL 上下文 / 着色器 / 默认网格初始化推迟到静态界面首次可绘制之后；7 个着色器程序改为先全部发起编译 / 链接、再统一查询状态，让驱动并行编译。

> v0.5.0 起同时提供 **Windows NSIS 安装包**（GitHub Releases 的主推荐下载）：安装一次后直接运行原生程序，启动阶段与快速 ZIP 解压版相同，均没有旧 portable 的每次自解压成本。本节测量的是免安装快速 ZIP 的启动。

## 最终交付构建的实测（0.5.0）

测量脚本：[scripts/bench-startup.mjs](../scripts/bench-startup.mjs)。每次运行使用全新 `user-data-dir`（无偏好 / 缓存状态），通过 `--remote-debugging-port` 轮询页面目标：

- **target**：从 `spawn` 到 CDP 看到 `app://bundle` 页面目标（此时窗口已经可见）；
- **app ready**：再到 `window.__meshview` 可用，即 UI 已绑定、WebGL 上下文、7 个着色器程序和首帧渲染已完成；
- **FCP / 阶段耗时**：页面自己的 `performance.now()` 与 `performance.getEntriesByType('paint')`；`contextMs / programsMs / totalMs` 来自 `MeshRenderer` 构造函数内的实际计时。

最终 0.5.0 构建测得（两次连续启动，均为最终 ZIP 的重新解压目录；本地磁盘已缓存）：

| 启动对象 | 第 1 次 target / ready | 第 2 次 target / ready | 说明 |
| --- | --- | --- | --- |
| 快速 ZIP 解压后的 `MeshView Studio.exe` | 9598 / 10733 ms | **3475 / 4522 ms** | 第 1 次是刚解压后第一次启动，Windows 实时扫描新文件、预读约 400 MB 内容；第 2 次及以后是日常启动速度 |
| `MeshView-Studio-0.5.0-x64-portable.exe` | 20932 / 21920 ms | **17329 / 18299 ms** | 每次启动重复自解压；与快速版相同应用代码，差异全部来自解压与清理 |

同一次测量的应用内部耗时（解压目录版第 2 次 / 便携版第 2 次）：

| 阶段 | 解压目录版 | 便携版 |
| --- | ---: | ---: |
| `first-paint` / `first-contentful-paint`（相对页面 timeOrigin） | 1792 ms | 1776 ms |
| 渲染器构造：WebGL2 context 创建 | 546 ms | 451 ms |
| 渲染器构造：7 个着色器程序编译 / 链接 + uniform 查找 | 124 ms | 136 ms |
| 渲染器构造合计 | 670 ms | 587 ms |
| 应用 `uiReady`（页面 timeOrigin 之后） | 1938 ms | 1932 ms |

多次最终包启动采样（含 0.4.0 / 0.4.1 / 0.5.0）的日常 target 为 3.1–3.9 s、app ready 为 4.0–5.0 s；便携版在同机为 15–24 s。**快速包日常启动约为便携版的 1/4–1/5 时间**（随系统负载波动）。压缩包一次性解压本身 PowerShell `Expand-Archive` 实测约 6–13 s（本轮约 12.5 s；随磁盘 / 扫描负载变化），只发生一次。

> 注意：这里“第 1 次”的 12–13 s **不是**每次启动的成本——它只在把新文件解压 / 复制到本地后的第一次启动出现（Windows Defender 实时扫描）。如果每天都用，第一次之后即回到约 4 s；如果只用 `portable.exe`，每次都得付全部解压成本。

## 应用内优化拆解

### 1. 立即显示窗口、让首帧先画静态界面

此前 `BrowserWindow` 使用 `show: false`，并等 `ready-to-show`。同时 `start()` 在页面启动时同步执行 `initStaticIcons / prefs / initSwatches / new MeshRenderer(...) / bindUi / syncAllUi`；其中 `new MeshRenderer` 会创建 WebGL2 上下文并编译 7 个着色器程序、建立 VAO / VBO，同步耗时约 1 秒；在这之前浏览器无法与用户交互。

v0.3 的 `electron/main.cjs` 直接 `show: true` 并设 `backgroundColor: '#0f131a'`。`src/main.ts` 的 `start()` 先完成静态 UI 与事件绑定，再 `await yieldForFirstPaint()`（`requestAnimationFrame` + `setTimeout`，并用 90 ms 定时器作为隐藏窗口不触发 rAF 的兜底）让渲染器描出深色工作台，之后才调用 `setupRenderer()`。随后再同步一轮 UI 状态并绑定 ResizeObserver。

结果是窗口和静态欢迎 / 工作区先出现，WebGL 初始化在这之后短暂进行；主窗口不再等整个 GPU 管线就绪才出现。

### 2. 并行编译着色器程序

旧 `createProgram` 对 7 个程序逐一 `compileShader → getShaderParameter(COMPILE_STATUS) → linkProgram → getProgramParameter(LINK_STATUS)`；每一步状态查询都会阻塞到当前程序完成，驱动基本串行执行。

新 `createProgramBatch` 先把 7 个程序（Flat / Smooth / Depth / Wire / Point / Grid / Background）的 14 个 shader 全部 `compileShader`、7 个 program 全部 `linkProgram`，再统一查询错误与 LINK_STATUS，最后取 uniform。驱动和 GPU 进程可以并行编译；失败时仍逐个程序报出完整错误信息。

机内计时（同一机器、同一天的不同运行有波动）：

| 量 | 优化前 | 优化后（最终包多次采样） |
| --- | ---: | ---: |
| 7 个程序 compile / link / uniform 查找 | **499.5 ms** | **123–175 ms**（典型 130–155） |
| WebGL2 context 创建 | 520 ms | 486–575 ms（基本不变，取决于 GPU 进程） |
| 渲染器构造 total | 1019.7 ms | **625–698 ms** |
| 页面 `first-paint` / FCP（同机一次采样） | 2620 ms | 1500–1820 ms |

这不是把工作删掉：首次模型加载 / 首帧渲染时 7 个程序都已存在，渲染结果与 0.2 一致；`tests/e2e` 的 149 项（含正交投影、按视口显示、点击选视口、隐藏 / 显示保持位姿、工作区 / 工程树、模型文案、文件树、自定义 RGB 取色、右键解锁、原始多边形显示与边拓扑、字体、拾取、薄片深度缩放、分割、多开）与 SwiftShader 回归用于确认。

### 3. 分发：为什么不直接把旧 portable 改小？

`portable.exe` 的自解压步骤写在 NSIS 模板里（`RMDir /r` → 解压全部文件 → 运行 → 退出后删除），无法只改 `artifactName` 消除。用 electron-builder 的 `unpackDirName` 也仍然是每次启动先删再解压。快速 ZIP 则直接分发 `win-unpacked` 目录：

```powershell
npm run pack:fast
# → release/MeshView-Studio-0.5.0-x64-fast.zip  (~130 MB 压缩，解压后约 400 MB)
```

`scripts/package-fast.mjs` 做三件事：`npm run pack:dir` 生成 `win-unpacked`；在目录中写入 `使用说明.txt`（反复提醒先完整解压再运行，以及如何创建桌面快捷方式）；调用 PowerShell `Compress-Archive -CompressionLevel Optimal` 生成 ZIP。ZIP 根目录直接是 `MeshView Studio.exe`（Electron 运行时、locales、resources 等），没有安装器、无需管理员权限。若想要安装体验，也可以手动把解压目录放到任意位置并创建快捷方式。

保留的 `npm run pack:portable` 仍生成单文件 `MeshView-Studio-0.5.0-x64-portable.exe`，适合偶尔打开或放在 U 盘里；README 已不再把它作为主下载入口。

## 复现

```powershell
# 1) 构建推荐包并把文件解压到一个固定目录
npm run pack:fast
Expand-Archive release/MeshView-Studio-0.5.0-x64-fast.zip -DestinationPath "D:\Apps\MeshView Studio" -Force

# 2) 测解压后 exe 的两次启动（第一次可能受系统扫描影响）
npm run bench:startup -- --exe "D:\Apps\MeshView Studio\MeshView Studio.exe" --runs 2

# 3) 对比单文件便携版
npm run bench:startup -- --exe "release\MeshView-Studio-0.5.0-x64-portable.exe" --runs 2
```

`npm run bench:startup` 会把 `targetMs / appReadyMs / FCP / startupTiming / rendererInit` 写到 `test-results/startup.json`。`docs/reports/startup-fast.json` 与 `docs/reports/startup-portable.json` 是本次归档。基准环境不代表所有机器：性能随磁盘（SSD / HDD / U 盘）、Defender 等实时扫描、系统负载而变。如果你的机器上解压后的目录第一次启动仍然慢，先只打开一次让系统完成扫描，再测第二次。

## 没有改变的部分

- 模型解析、BVH、边拓扑 Worker 与渲染路径未降级；`docs/BENCHMARK.md` 的百万面片基准仍按同一脚本测量。
- 快速包不写注册表、不安装服务；运行只读打开 OBJ。窗口偏好 / 最近列表仍保存在用户配置目录，和便携版共享同一应用名（`meshview-studio`）。
- 快速包不会自动更新；更新版本时把新 ZIP 解压覆盖到同一目录即可（保留用户配置目录里的偏好）。
