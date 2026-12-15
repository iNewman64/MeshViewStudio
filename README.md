# MeshView Studio

**高精度桌面三维网格查看工作台 · v0.1.0**

MeshView Studio 是一款面向 Windows 的本地 3D 网格查看与诊断工具，交互与界面参考 MeshLab。首版聚焦“把网格看清楚、看准确”：支持多边形 / 线段 / 点元 OBJ，提供渲染、线框、光滑三种显示样式，随时读取 Float64 精度的拾取坐标，并为后续网格编辑与处理内核预留了完整菜单和接口。

![MeshView Studio 工作台](docs/screenshots/02-smooth-sample.png)

> 当前版本是**只读查看版**。`编辑`、`网格`、`处理` 菜单中的编辑/滤镜命令已接入菜单系统并统一标记为“即将推出”，查看、拾取、显示与诊断功能均可直接使用。

## 快速开始

### 直接运行

运行已打包的 Windows x64 便携版：

```text
release/MeshView-Studio-0.1.0-x64-portable.exe
```

- 无需安装；解压到临时目录后启动，首次启动需要几秒。
- 可直接把 `.obj` 文件拖进窗口，或把 OBJ 路径作为命令行参数传入。
- 本构建未做代码签名，Windows SmartScreen 可能提示“未知发布者”；这是本地未签名构建的正常现象。
- 需要支持 WebGL 2 的显卡与驱动（Windows 上建议启用硬件加速）。

![Windows 便携版原生窗口](docs/screenshots/11-desktop-native.png)

*最终便携版在 Windows 桌面上的原生窗口：系统标题栏按钮、文件树、检查器与锁定拾取状态均可见。*

### 从源码运行

环境：Node.js ≥ 20、npm；Windows 10/11。仓库已包含完整 `package-lock.json`。

```powershell
npm install
npm run build
npm start            # 用 Electron 加载 dist/ 中的生产构建
```

浏览器调试：

```powershell
npm run dev          # Vite 开发服务器 http://127.0.0.1:5173
# 另开一个终端：
$env:MESHVIEW_DEV_URL = 'http://127.0.0.1:5173'; npm start
```

只预览静态构建：`npm run preview`（`http://127.0.0.1:4173`）。

### 测试与基准

```powershell
npm test                 # 18 个单元测试：OBJ 解析、BVH、相机与投影
npm run test:e2e         # 57 项浏览器端 E2E 验收（真实 WebGL 2）
npm run bench            # 百万三角面基准（首次自动生成 .benchmark-cache/million-grid.obj）
npm run docs:screenshots # 重新生成 docs/screenshots/ 下的界面截图
npm run icons            # 重新生成 build/icon.ico 与 build/icon.png
```

E2E 与基准脚本会自动启动独立端口的 Vite Preview 和本机 Chrome（无头模式，Windows 下优先使用 D3D11 硬件后端；可设 `MESHVIEW_GPU=swiftshader` 切到软件渲染后端）。脚本运行时把结果写到 `test-results/`；本次交付的归档报告位于 [docs/reports/e2e-hardware.json](docs/reports/e2e-hardware.json)、[docs/reports/e2e-swiftshader.json](docs/reports/e2e-swiftshader.json) 与 [docs/reports/benchmark.json](docs/reports/benchmark.json)。

## 操作方式

与 MeshLab 一致的左键旋转、右键平移、滚轮缩放，并补充了高精度查看所需的细节：

| 操作 | 效果 |
| --- | --- |
| 左键拖动 | 围绕当前焦点旋转视图 |
| 右键 / 中键拖动，`Shift` + 左键拖动 | 平移视图 |
| 滚轮 | **朝向光标下的真实网格表面点**缩放；若无拾取目标则围绕焦点缩放 |
| `Shift` + 滚轮 | 深度缩放加速（约 13 倍 / 刻度），用于进入 `1e-8` 薄层 |
| 悬停 | 实时拾取并显示坐标、面质心、法向、面积、多边形 / 三角片索引 |
| 左键单击 | 锁定当前拾取；再次点击同一元素或按 `Esc` 解除 |
| `F` / `R` | 适应全部可见模型 / 重置为等轴测视角 |
| `1` / `2` / `3` | 渲染样式 / 线框样式 / 光滑样式 |
| `W` / `G` / `B` | 叠加线框 / 参考网格 / 背面补光 |
| `Ctrl+O` | 打开 OBJ（支持一次选多个） |
| `Ctrl+Shift+S` | 导出当前视图为 PNG |
| `Ctrl+C` | 复制当前拾取点的 X / Y / Z 坐标 |
| `+` / `-` | 围绕焦点放大 / 缩小 |
| `F1` | 快捷键一览 |

左键/右键的拖拽阈值是 2 px：小于阈值才视为单击拾取，拖动时不会误锁。触摸板 / 鼠标滚轮事件按浏览器 `deltaMode` 归一化。

## 已实现功能

### OBJ 支持

- `v x y z`（含 `w` 齐次坐标、`v x y z r g b [a]` 扩展顶点色）
- `f` 三角形、四边形与任意多边形；**凹多边形使用耳切法三角化**，极大多边形（>256 边）回退为扇形；连续重复角点自动去重
- 负索引、混合引用 `v/vt/vn`、`v//vn`、正斜杠字段；`vt` / `vn` 被安全跳过（首版不显示贴图；`vn` 不替代按面法向计算的光滑法向）
- 独立线段 `l`（2 个及以上顶点，连续生成线段）与点元 `p`；点元与网格顶点均可拾取
- `o` / `g` 分组与对象统计、`usemtl` 材质名、`s`、未知指令与注释跳过
- 反斜杠续行、CRLF、UTF-8 BOM、任意空白、行内注释、UTF-8 / GB18030 分组名称回退解码
- 容错：越界索引、非数字坐标、零面积 / 重复点面片会产生可统计的警告，而不是中断整个导入
- **只含顶点、没有 `f/l/p` 的文件**自动按点云显示
- 空文件 / 纯注释文件给出明确提示，不创建空模型

内置样例（均由 [scripts/generate-fixtures.mjs](scripts/generate-fixtures.mjs) 生成）：

| 样例 | 用途 |
| --- | --- |
| [torus-knot.obj](public/samples/torus-knot.obj) | 环面结，7,168 个四边形 / 14,336 三角面，用来对比三种着色方式 |
| [mixed-primitives.obj](public/samples/mixed-primitives.obj) | 凹 8 边形（6 个三角面）+ 3 条折线（6 段）+ 12 个点元 + 顶点色 + 多材质 |
| [thin-sheets-1e-8.obj](public/samples/thin-sheets-1e-8.obj) | XY 位于约 ±1e9、上下层 Z 相差恰好 `1e-8` 的两片共形三角形 |
| [precision-tetra.obj](public/samples/precision-tetra.obj) | XY 为 9–10 位整数、局部尺寸约 1 的四面体，用于 10 / 12 位小数读数 |

### 显示与明暗

- **渲染样式**：用屏幕空间导数求每个三角片的几何法向（与三角形绕向无关地朝向相机），再双面光照，适合检查面片结构。
- **线框样式**：先写深度预通道（带 polygon offset），再绘制三角边，得到有遮挡关系的线框；`叠加线框` 可叠加在渲染/光滑样式上。
- **光滑样式**：按共享顶点累计面积加权面法向并归一化；相比 OBJ 自带的 `vn`，这一策略直接从当前拓扑计算，避免不一致法向导致的黑斑。
- **背面补光（双面光照）**：法向相反的面片始终以朝向相机的法向参与布光，再获得冷色背面补光，不会压成黑色；关闭后背面明显变暗，便于辨别绕向。可在显示面板、工具栏或 `视图` 菜单切换。
- 背景色：6 个预设 + 任意自定义颜色（工具栏“背景”弹出面板内取色器）；深色、浅色背景都会自动切换叠加文字 / 标记与网格的对比度。
- 模型颜色：7 个预设；若 OBJ 含顶点色，会与模型颜色相乘显示。
- 参考网格：平面锚定在当前焦点附近，间距按 1-2-5 规则随缩放自适应；X 轴红、Y 轴绿；极端近距离检查时自动让位给物体。
- 光照方向基于视图空间的双主光 + 半球环境光 + 边缘光 + Blinn-Phong 高光，再经轻微 shoulder 色调映射，避免过曝与饱和度丢失。

### 拾取与坐标信息

- 拾取模式：`智能`（有曲面时优先曲面，否则尝试光标附近的独立线段 / 点元）、`顶点`、`面`、`线段`。
- 悬停实时更新；单击锁定，锁定后旋转 / 平移 / 缩放期间坐标不变；可一键解除。Esc 也可解锁。
- 面片信息：OBJ 1 基面索引、三角片索引、多边形边数、面上精确点、面质心（顶点均值）、Newell 法向、面积、重心坐标、该面的所有顶点索引与 10 位小数坐标。
- 顶点 / 点元：OBJ 顶点索引、是否独立点元、X/Y/Z 精确坐标。
- 线段：端点、线段在 OBJ 中的序号、线上精确点、长度。
- 坐标显示默认为 **10 位小数**，可切换为 4 / 6 / 8 / 10 / 12 位（检查器“10 位小数”按钮或 `工具` 菜单）。
- 绝对值小于当前显示分辨率的非零分量，固定小数位下会显示为 `0.0000000000`，下方同时以科学计数法提示真实量级；悬停坐标框的 `title` 也给出全精度科学计数法（详细模式还会额外给出完整浮点值）。
- 复制坐标输出纯 ASCII 的 `X: ... / Y: ... / Z: ...`；复制详情包含模型名、索引、坐标、法向、质心、面积、重心坐标与所有面顶点坐标。
- 拾取使用 **CPU 双精度射线求交 + BVH**，不依赖 GPU 深度缓冲精度；顶点 / 线段拾取使用按视图建立的屏幕分桶索引，并检查是否被前方曲面遮挡。

### 工作区与界面

- 顶部标题栏（Electron 原生窗口按钮叠加）、可点击菜单栏（文件 / 编辑 / 视图 / 网格 / 处理 / 工具 / 帮助）、工具栏、左侧工作区与文件树、中央视口、右侧检查器、底部状态栏。
- 文件树按模型展开：模型摘要、多边形 / 三角面数量、独立线段、点元、对象 / 分组列表、材质名、解析容错提示；支持选中、双击聚焦、显示 / 隐藏、移除、折叠展开。
- 多文件场景：可同时打开多个 OBJ，自动整体适应视图；移除模型后重新计算可见包围盒。
- 最近打开（桌面版）：通过 Electron 主进程记录本地路径；最多 8 条，点击可重新载入。浏览器预览不持久化本地路径。
- 面板可拖动分隔条调整宽度；左右面板均可用工具栏按钮隐藏 / 显示，偏好写入 `localStorage`（渲染样式、叠加、网格、补光、背景色、拾取模式、小数位、面板状态）。
- 截图：导出当前 WebGL 视口为 PNG；桌面版弹出保存对话框，浏览器版触发下载。
- 状态栏：场景统计、拾取坐标、拾取索引状态（构建中 / 就绪 / 空闲）、CPU 提交耗时 / 绘制调用次数、GPU 渲染器摘要。
- 加载卡片：文件读取、后台解析进度条、取消载入；顶栏与状态栏同步显示。
- 菜单中的 `帮助 → 渲染与性能信息 / 数据精度架构说明 / 快捷键一览 / 关于` 提供可复现的诊断信息。

### 拖放与 Electron 桌面集成

- 拖入 `.obj`（单文件或多文件）即可载入；非 OBJ 文件会提示并忽略；窗口内有全屏拖放提示。
- 应用通过特权 `app://bundle/` 协议加载静态资源，启用 `contextIsolation`、禁用 `nodeIntegration`、开启 sandbox 的 preload 只暴露最小 IPC 面。
- 文件选择对话框 / 最近文件读取 / PNG 保存 / 剪贴板 / 启动参数 / 第二实例打开文件（`second-instance`）均走主进程 IPC。
- 启动时的 `.obj` 路径、双击关联（若由命令行传入）会直接载入。

### 已预留的编辑 / 处理菜单

`编辑`、`网格` 与 `处理` 菜单目前将路线图入口统一标记为 `即将推出` 并禁用。已预留的项目包括：

- 编辑：撤销 / 重做、顶点选择与移动、面选择与编辑、删除选中元素、局部 / 全局变换、合并 / 拆分对象
- 网格：按连通域 / 边界选择、边折叠简化、顶点拖动、网格布尔、边界轮廓提取
- 处理：拉普拉斯平滑、二次误差简化（QEM）、Loop 细分曲面、孔洞填充、法向重算与一致化、坐标变换 / 配准、网格修复、采样与重网格化

接口层面，拾取结果已经是稳定的数据契约（`FacePick / VertexPick / LinePick`），包含原 OBJ 顶点和面索引；`MeshBuffers` 同时保留多边形拓扑与三角化后拓扑，可直接作为后续几何内核的输入。实现路线见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#扩展路线图)。

## 精度设计（为什么能处理 1e-8 薄片与极大坐标）

1. **原始数据始终是 Float64**：解析线程直接扫描 UTF-8 字节，坐标以 double 写入 `Float64Array`，坐标读数、包围盒、质心、法向、面积和 BVH 射线求交都使用 double。
2. **GPU 顶点是双单精度（double-single）**：每个模型以包围盒中心为锚点，`(p - anchor) / sceneUnit` 被拆成高 / 低两个 float32 存入 VBO。顶点着色器用 Dekker 无误差乘法和 TwoSum 累加 27 项乘积（旋转矩阵也拆成高 / 低 mat3），最后才舍入为 float32。直接写 `rot * hi + translation` 在极端缩放下会产生数像素的位置漂移，这一点已由测试锁定。
3. **相机相对坐标**：平移量 `R*(anchor - target)/unit + (0,0,-distance/unit)` 在 JS 中以 double 计算后拆成 float32 高 / 低分量送入着色器；视图的 `distance` 通过 CPU double 存储。
4. **场景归一化**：`sceneUnit = max(可见模型半径)`；极大（`1e+30`）或极小（`1e-30`）模型都被缩放到 O(1) 的局部范围，视图、深度、网格与线宽逻辑不依赖世界坐标数量级。
5. **世界→视图矩阵按行语义正确存储**：`right / up / -forward` 是变换矩阵的行；在 GLSL 列主序 uniform 中必须转置后传入，否则阴影正确的假象会掩盖画面与拾取点错位。单元测试直接对 `viewRotationParts()` 做矩阵乘向量验证。
6. **极端缩放时的裁剪与深度**：`near = max(D - 1.25R, 0.08D)`，`far = D + max(1.25R, 12D)`。景深分辨率在焦点附近随 `D² / near ≈ D` 线性收紧；较宽松的远平面避免超大三角形在近 / 远裁剪面上产生数值细缝。误差预算：`D = 1e-5` 世界单位时，24 位深度仍能分辨约 `1e-10` 的深度差；在 `z = 0` 与 `z = 1e-8` 两层之间可稳定区分。
7. **缩放锚点取真实表面点**：滚轮先做一次 BVH 拾取，把相机沿“旧相机 → 命中点”的连线推近。命中点始终停在光标下，不会因落在目标平面上的虚拟点而产生焦点漂移。
8. **屏幕调试**：`window.__meshview` 暴露只读状态、拾取与投影诊断方法；E2E 直接在本机 GPU 与 SwiftShader 两套后端上验证连续 45 档滚轮后光标下仍绘制上层薄片，并读取 `z = 0.0000000100`。

完整说明与模块职责见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 性能基准（实测）

测试环境：Windows / Chrome 120 无头模式，ANGLE Direct3D 11，**NVIDIA GeForce RTX 3090**；视口 866 × 785 CSS px。测试模型由 `scripts/generate-fixtures.mjs --big` 生成：**502,681 顶点、501,264 个四边形 = 1,002,528 三角面**，28.5 MB OBJ。

| 指标 | 实测 |
| --- | ---: |
| 从选文件到首帧 + 加载卡关闭（墙钟） | **785 ms** |
| 应用内端到端载入（含 Worker 解析、GPU 上传、首帧） | **715 ms** |
| Worker 纯解析 | 625 ms |
| 后台 BVH 拾取索引（首帧后异步） | 424 ms |
| 光滑模式：旋转 rAF 节奏 | 60 fps（p95 16.7 ms） |
| 光滑模式：平移 | 120 Hz rAF 读数（p95 16.7 ms；无头合成器未锁定 60 Hz） |
| 光滑模式：连续滚轮缩放 | 60 fps（p95 16.8 ms） |
| 线框模式：旋转（边索引预热后） | 60 fps（p95 16.8 ms），3,007,584 条线段采样 |
| 首次切到线框的边索引构建 + 上传 | 约 25 ms（一次性） |

> “fps / p95”通过页内 `requestAnimationFrame` 时间戳测得，衡量用户可见的交互节奏，不冒充 GPU 硬件计数器；CPU 提交耗时（JS 侧 0.2–0.4 ms）与 GPU 异步执行时间也不是同一概念。完整数据与复现方法见 [docs/BENCHMARK.md](docs/BENCHMARK.md)。

## 验证与测试数据

- **单元测试**：`tests/objParser.test.ts`（基本三角网格、凹 8 边形耳切、负索引 / 续行 / CRLF / BOM、混合图元、顶点色、错误容错、空文件、Float64 精度、极端 1e±150 尺度）、`tests/bvh.test.ts`（空树、重心坐标、随机射线与暴力求交对照）、`tests/camera.test.ts`（世界→视图矩阵、射线原点 / 方向、project / ray 一致性、缩放锚点不变式、小数位格式）。共 **18 项**。
- **E2E 验收**：`scripts/e2e.mjs`，**57 项全部通过**（硬件 [docs/reports/e2e-hardware.json](docs/reports/e2e-hardware.json)、SwiftShader [docs/reports/e2e-swiftshader.json](docs/reports/e2e-swiftshader.json)）。覆盖欢迎页 / 示例、三种样式、叠加 / 网格 / 补光、背景色、面板尺寸、预留菜单、PNG 导出、凹多边形 / 线 / 点拾取、多文件场景、1e-8 薄片上下层拾取与 45 档深度缩放、超大 XY 的 10 / 12 位小数、剪贴板、控制台零错误。
- **真实 testdata 只读抽查**：以下文件在浏览器自动化中直接只读打开展示，均无解析警告：
  - `VisualParts/bunny.obj`：6,002 顶点 / 12,000 三角面
  - `VisualParts/foldFaceMesh.obj`：8 顶点 / 6 三角面
  - `VisualParts/cacle.obj`：42 顶点 / 40 三角面
  - `VisualParts/twofacets.obj`：4 顶点 / 2 面（反向绕向样例）
  - `VisualParts/visualTerrMesh_39.obj`：16,799 顶点 / 33,183 三角面，实测载入 181 ms
  - 以及 `cube.obj`、`sphere.obj` 的解析器冒烟测试（`npm` 单元 / 调试脚本）。原始测试数据未被复制进工程；分发样例全部为程序生成。
- **SwiftShader 软件 GPU 回归**：在 `MESHVIEW_GPU=swiftshader` 下同样通过 1e-8 薄片 45 档深度缩放的光标像素与坐标校验（`docs/PRECISION.md` 中有要点；实际复跑命令 `npm run test:e2e` 前设置该环境变量）。

## 项目结构

```text
meshViewer/
├─ electron/
│  ├─ main.cjs                  # BrowserWindow、app:// 协议、对话框与 IPC
│  └─ preload.cjs               # contextBridge 最小 API
├─ src/
│  ├─ main.ts                   # 工作台状态机、UI 编排、加载 / 相机 / 拾取流程
│  ├─ styles.css                # 桌面级暗色工业风界面
│  ├─ types.ts                  # 共享数据契约
│  ├─ env.d.ts
│  ├─ geometry/
│  │  ├─ objParser.ts           # 字节级 OBJ 解析器（可在 Worker / Node 复用）
│  │  ├─ objGeometry.ts         # Newell 法向、面积与稳健归一化
│  │  ├─ bvh.ts                 # 中位数划分 BVH + 双精度 Möller–Trumbore
│  │  └─ format.ts              # 10 位小数、超大数、科学计数法与字节 / 时长格式
│  ├─ render/
│  │  ├─ camera.ts              # 双精度轨道相机、裁剪面、缩放锚点、投影
│  │  ├─ shaders.ts             # GLSL ES 3.00：double-single 变换、三样式、网格
│  │  └─ renderer.ts            # WebGL2 资源、绘制通道、线框边索引、选中高亮
│  ├─ interaction/picker.ts     # 面射线、顶点分桶、线段最近距离、遮挡检查
│  ├─ workers/
│  │  ├─ obj.worker.ts          # 解析 Worker + 进度
│  │  └─ bvh.worker.ts          # BVH 构建 Worker
│  └─ ui/
│     ├─ icons.ts               # 内联 SVG 图标库
│     ├─ hero.ts                # 欢迎页网格插画与轴指示器
│     └─ menus.ts               # 菜单描述、动态启用 / 勾选、MenuController
├─ scripts/
│  ├─ generate-fixtures.mjs     # 内置样例 / 精度夹具 / 百万网格生成器
│  ├─ bench.mjs                 # 百万三角面自动基准
│  ├─ e2e.mjs                   # 57 项 E2E 验收
│  ├─ capture-docs.mjs          # 文档截图
│  ├─ generate-icons.mjs        # 图标生成
│  └─ lib/harness.mjs
├─ tests/                       # Vitest 单元测试 + 小型夹具
├─ public/samples/              # 随包分发的四个生成样例
├─ build/                       # 应用图标
├─ docs/                        # 架构、基准、精度说明与截图
├─ dist/                        # Vite 生产构建
└─ release/                     # electron-builder 产物（便携 EXE + win-unpacked）
```

## 已知边界与后续工作

- **只读**：当前没有真正的网格修改内核，编辑 / 处理菜单标记为预留；不会修改或回写 OBJ 原文件。
- 仅支持 Wavefront OBJ；不支持导入 `.ply / .stl / .gltf` 等（后续可复用现有 `MeshBuffers` 与拾取 / 渲染层扩展）。
- OBJ 材质只读取 `usemtl` 名称统计，不加载 `.mtl` 中的贴图 / 镜面参数；`vt` 仅被跳过，不做纹理映射；`vn` 不参与着色（改用拓扑重算，确保法向一致性）。
- 极端非凸 / 自相交的多边形耳切可能产生不理想三角化（通常 OBJ 多边形为凸或简单多边形）；>256 边的多边形回退扇形。非平面四边形按 Newell 法向拆成两个三角片。
- 单文件缓冲区上限约 2.6 GB；受 Electron IPC / 浏览器 ArrayBuffer 与可用内存限制。超大文件载入时间随顶点数量线性增长，长小数坐标更多走 JS 原生浮点转换。
- 变更边可见性的同一次渲染需要重建整场景 GPU 缓冲（切换可见性 / 新增大模型时）；后续可做分块增量更新。
- 没有撤销栈、工程文件保存 / 加载、多选或框选工具。
- 未签名便携包；未生成 MSI 安装包（NSIS 便携目标已配置）。

路线图上的下一批工作建议：① 先做选择集数据模型与撤销 / 重做栈；② 接入顶点 / 面编辑与变换手柄；③ 接入 QEM、Laplacian、Loop 与孔洞填充；④ 加 PLY / STL 导入导出；⑤ 增加模型统计直方图、法向 / 面朝向可视化与测量工具。

## 依赖

运行时全部为本地 Web / Electron 能力，不发起任何网络请求。开发依赖：Electron 38.8.6、Vite 7.3.8、TypeScript 5.9.3、Vitest 3.2.7、Playwright-core 1.66.0、electron-builder 26.18.1。完整版本锁定在 [package-lock.json](package-lock.json)。

> **国内网络提示**：下载 Electron 二进制若连接 GitHub 超时，可在执行 `npm install` 前设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`；重新执行 `electron-builder` 打包时再设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/` 与 `ELECTRON_MIRROR`。这只影响安装 / 打包，不影响运行时。
