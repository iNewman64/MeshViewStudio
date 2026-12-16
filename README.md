# MeshView Studio

用于查看 Wavefront OBJ、精确拾取坐标和审核三角网格的 Windows 桌面程序。支持同时打开多个模型、分屏对照、导出 PNG。模型和审核结果在本机处理，原文件保持只读。

## 下载 0.6.0

| Windows x64 | 使用方式 |
| --- | --- |
| [免安装快速版 ZIP](https://github.com/iNewman64/MeshViewStudio/releases/download/v0.6.0/MeshView-Studio-0.6.0-x64-fast.zip) | 完整解压到固定目录，运行 `MeshView Studio.exe`。保留同目录的文件和子目录。 |
| [安装包 EXE](https://github.com/iNewman64/MeshViewStudio/releases/download/v0.6.0/MeshView-Studio-0.6.0-x64-setup.exe) | 运行安装程序，选择安装位置。支持开始菜单、桌面快捷方式和卸载。 |

这两个包使用同一份应用程序。当前版本未签名，Windows 可能提示未知发布者。

## 网格质量审核

拖入 OBJ 文件，在左侧文件树中点击模型，打开「网格」菜单的「质量审核和计算」分组。

- **显示网格边界边** 直接标出只有一个入射面的边。
- **显示重叠面片** 标出所有发生正面积共面重叠的三角面。只接触一点或共用一条边的相邻面不会被标红。
- **网格质量总览** 打开后仍可点击文件树切换模型。确认模型名，点击「审核」。右侧勾选框支持多选，悬停可查看统计口径。拖动标题栏可移开窗口。

在视口内右键单击清除高亮，右键拖动仍然平移。切换模型会清除旧报告和高亮，并中止进行中的审核。查看隐藏模型的问题时会在活动视口显示该模型。

![同时显示两个三角面的边界和重叠面片](docs/screenshots/quality.png)

审核基于导入后生成的三角形。孔洞包含外轮廓，因此有意开放的曲面也会提示拓扑错误。重叠按参与面数统计，自相交按非共面相交的面片对数统计。详细定义、验证范围和已知限制见[网格审核说明](docs/AUDIT.md)。

## 操作

| 操作 | 快捷方式 |
| --- | --- |
| 打开一个或多个模型，另建独立工程窗口 | Ctrl+O，Ctrl+N |
| 旋转、平移、缩放 | 左键拖动，右键拖动，滚轮 |
| 适应窗口、重置视角 | F 或中键双击，R |
| 透视与正交切换 | O |
| 按面着色、线框、光滑 | 1、2、3 |
| 叠加线框、参考网格、背面补光 | W、G、B |
| 拾取坐标 | 悬停读取，单击锁定，Ctrl+C 复制，右键或 Esc 解除 |
| 导出当前视图 | Ctrl+Shift+S |

双击文件树中的模型聚焦。通过「视图」菜单分割视口，点击视口切换活动区域。模型颜色、显隐、视口背景和显示样式按视口独立设置。背景色在右侧「颜色」中修改。

检查器支持智能、顶点、面、线段或网格边拾取。面片显示面积、法向、质心、三角片编号和重心坐标，边显示端点、长度和邻接面。点击坐标精度可在 4、6、8、10、12 位小数之间切换。原始坐标按 Float64 存储，[精度说明](docs/PRECISION.md)介绍了双精度拾取和 GPU 坐标拆分。

## 构建和测试

建议使用 Node.js 24 和 Windows x64。仓库包含 C++ 源码和编译后的 WebAssembly 模块，常规构建不依赖外部网格 SDK。

```sh
npm ci
npm run build
npm start
npm test
npm run test:e2e
npm run bench
npm run release
```

- `npm run dev` 启动浏览器开发服务。端到端测试和基准测试需要本机 Chrome 或 Edge，也可用 `CHROME_PATH` 指定浏览器。
- 修改 `native/` 后先执行 `npm run build:audit`，工具链和扩展方式见[网格审核说明](docs/AUDIT.md)。
- `npm run release` 构建一次，在 `release/` 生成 `win-unpacked/` 和安装包。供 GitHub 上传的快速版 ZIP 放在 `test-results/github/`。构建脚本不会联网发布。
- `npm run pack:dir` 仅构建可直接启动的目录。打包后可用 `node scripts/test-audit.mjs "release/win-unpacked/MeshView Studio.exe"` 验证桌面版。

本机 1,002,528 三角面规则曲面测试中，从应用开始加载到首帧约 0.75 秒，完整审核约 2.84 秒。测试环境为 Windows 10、Chrome 120、RTX 3090。相交密集的模型可能明显更慢。[原始测量记录](docs/reports/benchmark-0.6.0.json)记录了测试环境、帧率和审核结果。
