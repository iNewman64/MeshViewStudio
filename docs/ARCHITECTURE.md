# MeshView Studio 架构说明

## 0.6.2 原始多边形显示（不暴露三角剖分）

多边形拓扑以 `polygonOffsets / polygonVertices` 为权威；`triangleIndices / triangleFace` 只用于 WebGL 三角图元填充、BVH 求交等内部光栅化流程。v0.6.2 起，线框 / 叠加线框的边索引、边拾取拓扑、检查器统计、面 / 边拾取面板和复制文本都以原始多边形为准，不再出现三角片编号、重心坐标、三角剖分对角线或“三角面”主统计。以 `public/samples/polygon-mesh.obj`（由用户提供的 `D:\清理网格.obj` 原样复制）为例：44 个顶点、24 个原始面（2 个 22 边形端面 + 22 个四边形）、132 条多边形边（66 条唯一边），线框仅绘制 132 条边而非 252 条三角化边。

`s off` 作为模型级平滑开关被解析：`smoothShading=false` 时“光滑”样式也把原始多边形当作平面片显示；`flat` 样式对多边形网格使用按原始面角点展开的 Newell 法向填充 VAO（最多 4,000,000 个角点，超过则回退到逐三角片导数法向），使 22 边形端面法向一致、不泄漏内部三角片的明暗分界。它只在 `s off` 或 `flat` 样式按需构建。

## 0.6.1 网格审核与视口交互

C++17 网格组件通过 `native/PublicAPI/MeshAudit.h` 暴露原生接口。CMake 构建静态库，应用通过轻量 WebAssembly 适配层调用同一套算法。审核 Worker 返回检查项、原始顶点索引、拓扑错误和水密性判断。详见[审核说明](AUDIT.md)。

审核面板默认限制在视口内。点击「独立窗口」时将现有面板移入同源子窗口，文件树选择、任务和渲染仍由所属工程管理。返回主窗口保留报告，关闭窗口清除高亮并取消尚未完成的审核。右键隔离以当前视口为单位，首次隔离保存显隐集合，恢复时取回该集合。最近文件在读取、写入和显示时统一保留 10 条。

## 历史设计记录 · 0.5.0

## 1. 设计目标

MeshView Studio 的第一版要在桌面端把三件事做扎实：

1. **导入完整**：Wavefront OBJ 的网格、多边形、线、点、分组、材质引用与常见不规范写法都能安全读取；百万级三角面不阻塞界面。
2. **显示准确**：从 `1e+30` 到 `1e-30` 的几何数量级、`1e-8` 的超薄层间距、10 位小数坐标显示都不失真；GPU 画面与 CPU 拾取严格对齐。
3. **便于演化**：解析、数据契约、拾取、相机、渲染、UI 与桌面壳解耦，编辑 / 处理菜单作为显式预留接口存在，不把“查看器”写死成最终形态。

非目标（v0.5.0）：网格修改内核、贴图渲染、多选、撤销栈与工程文件；本轮只统一模型文案与取色 / 交互，尚未接入 STL / OFF / OSG 导入器（路线图已有 importers 规划）。

## 2. 总览

```mermaid
flowchart LR
  subgraph Electron["Electron 主进程"]
    FS["文件对话框 / 最近路径"] --> IPC["ipcMain<br/>app://bundle 协议"]
  end

  subgraph UI["Renderer · TypeScript 工作台"]
    APP["MeshViewApp<br/>状态 / 交互编排"]
    TREE["文件树 / 检查器 / 菜单"]
    PICK["ScenePicker<br/>面 · 顶点 · 线段"]
    CAM["OrbitCamera<br/>double 轨道 / 裁剪面"]
    GL["MeshRenderer<br/>WebGL 2 通道"]
  end

  subgraph Workers["Web Workers"]
    OBJ["obj.worker.ts<br/>OBJ 字节解析"]
    BVH["bvh.worker.ts<br/>中位数 BVH"]
  end

  FS --> APP
  APP --> TREE
  APP --> OBJ
  OBJ -- "MeshBuffers + progress" --> APP
  APP --> GL
  APP --> BVH
  BVH -- "BVHData" --> APP
  APP --> CAM
  APP --> PICK
  PICK -- "BVHIndex + ScreenVertexIndex" --> CAM
  GL --> CANVAS["WebGL 2 Canvas"]
  PICK --> TREE
```

界面采用“单文档工作台 + 多模型场景”的只读状态机模型：`AppState` 保存显示偏好、模型列表、当前模型、锁定/悬停拾取和加载任务。所有会改变画面或 DOM 的操作最终收敛到 `scheduleRender()` 或少量 `sync*` 方法，**空闲时不跑 GPU 循环**。

## 3. 目录与职责

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 入口编排 | `src/main.ts` | `MeshViewApp`：菜单动作、工具栏、文件载入 Promise、拾取事件、覆盖层、设置持久化、modals、toast、测试钩子 |
| 数据契约 | `src/types.ts` | `MeshBuffers`、`ParseStats`、`FacePick / VertexPick / LinePick`、`BVHData`、`SceneModel`、`DesktopBridge` |
| OBJ 解析 | `src/geometry/objParser.ts` | 字节扫描、token 解析、多边形拓扑、耳切三角化、Newell 累加、分组/材质、统计与警告 |
| 多边形数学 | `src/geometry/objGeometry.ts` | 平移归一化的 Newell 向量面积 / 单位法向；支持极大极小尺度的权重回退 |
| BVH | `src/geometry/bvh.ts` | 中位数最长轴划分；`BVHIndex.raycast()` 的双精度 Möller–Trumbore 求交 |
| 格式化 | `src/geometry/format.ts` | 坐标 10 / 12 位固定小数、`>=1e21` 的精确整数位 Intl 格式、字节 / 时间 / 计数格式 |
| 轨道相机 | `src/render/camera.ts` | 双精度 `target / distance / yaw / pitch`、取景、平移、围绕真实点的缩放、裁剪面、射线生成、投影 |
| 着色器 | `src/render/shaders.ts` | GLSL ES 3.00：背景渐变、平面/光滑曲面、深度预通道、线、点、选中线、参考网格 |
| 渲染器 | `src/render/renderer.ts` | 编译程序、VAO/VBO/IBO、场景单位同步、通道调度、边索引延迟构建、选中轮廓、统计 |
| 拾取 | `src/interaction/picker.ts` | 面射线选择、所有模型最近命中；每视图顶点分桶；线段屏幕距离；遮挡检查 |
| 解析 Worker | `src/workers/obj.worker.ts` | 仅负责调用 `parseObj`、节流上报进度、转移所有 typed array 的 buffer |
| BVH Worker | `src/workers/bvh.worker.ts` | 在首帧之后异步构建 BVH；转移节点 / order 数组 |
| UI 辅助 | `src/ui/{icons,hero,menus}.ts` | 图标；欢迎页二十面体与轴 gizmo；菜单模型 / 动态启用态 / 控制器 |
| 样式 | `src/styles.css` | 标题栏 / 菜单 / 工具栏 / 三栏工作台 / 视口覆盖层 / 检查器 / 状态栏 / 响应式 / 浅色背景 |
| 桌面壳 | `electron/main.cjs`、`electron/preload.cjs` | 多窗口、`app://` 静态协议、IPC、文件读取 / 对话框、安全策略 |
| 边拓扑 | `src/geometry/edgeTopology.ts`、`src/workers/edge.worker.ts` | 原始多边形面环的唯一无向边表、相邻原多边形面片邻接 CSR；不含三角剖分对角线（v0.6.2） |

## 4. OBJ 解析

### 4.1 字节扫描而非整文件字符串

`parseObj(ArrayBuffer | Uint8Array)` 直接在 UTF-8 字节上逐物理行扫描：

- 不把几百 MB 的 ASCII 文件整体转成 JS 字符串，避免 2× 内存峰值与解码开销。
- 物理行结束符兼容 `\n` / `\r\n`，起始支持 UTF-8 BOM。
- 反斜杠续行会按需拼成一个紧凑的 `Uint8Array` 逻辑行；普通行没有额外拷贝。
- 数字快速路径：≤15 位有效尾数时用自写 ASCII 扫描（整数 + 小数 + 指数）；更长的尾数或超过 300 位的小数用 `Number(TextDecoder.decode(slice))` 走引擎的正确舍入，保证 `Float64` 结果与 `Number(token)` 一致。`901.0000000000000000` 这类尾部零会被识别为 3 位有效数字，不触发慢路径。
- 顶点索引读取第一个 `/` 字段，并按当前已读顶点数解析负索引；任何越界、零索引或非数字都使该记录作废并计数 `warnings`，不会中断后续记录。
- 名称（`o / g / usemtl`）按 UTF-8 fatal 解码；失败回退 `gb18030` 再回退 UTF-8 replacement，兼容测试数据中常见的 GBK 注释 / 分组名。

### 4.2 数据结构与内存增长

解析过程中使用 `Float64Buffer / Float32Buffer / Uint32Buffer` 倍增容量；结束后切片为精确长度的 typed array，并通过 transfer list 零拷贝交给主线程。

返回的 `MeshBuffers` 同时包含：

- `positions: Float64Array`（3 × V）
- `polygonOffsets: Uint32Array`（F + 1）、`polygonVertices: Uint32Array`（原始多边形角点）
- `triangleIndices: Uint32Array`（3 × T）、`triangleFace: Uint32Array`（T → 原多边形）。这两者只是内部三角光栅化 / BVH 求交数据，不是面向用户的网格结构
- `vertexNormals: Float32Array`（面积加权的归一化顶点法向）
- `colors: Float32Array | null`（OBJ 顶点色）
- `lineSegments: Uint32Array`（2 × S）、`points: Uint32Array`（顶点池索引）
- `vertexUsed: Uint8Array`（顶点 / 线 / 点拾取与显示过滤）
- `smoothShading: boolean`（解析 `s off` / `s 0` 得到的模型级平滑开关；无 `s` 指令保持历史默认的 smooth）
- `bounds`, `center`, `radius`, `stats`（含 `polygonsOver3`、`maxFaceVertices`、`smoothShading` 等）

**原始多边形是权威结构**：`polygonOffsets / polygonVertices` 保存完整的原始面环；渲染、显示、线框、统计与拾取的面 / 边信息都以原始多边形为准。`triangleFace` 仅把内部求交 / 光栅化三角片映射回原多边形。`pick` 的 `polygonSize / vertexIndices / faceNormal / area / centroid` 均来自原始多边形，而不是三角片局部。

### 4.3 内部光栅化三角化（不对外暴露）

- 3 边：直接写入一个三角片。
- 4–256 边：将多边形按 Newell 主法向投影到主导平面，去掉连续重复角点，然后做耳切（带方向符号与包含测试）。严格耳全部失败时逐个裁剪，保证终止；退化法向则回退扇形。
- >256 边：直接回退扇形（避免 O(n²) 的不可控耗时）。
- 每个有效多边形的 Newell 法向 / 面积也会按面积权重累加到所有角点的顶点法向，供光滑样式使用。
- `obj.stats.polygonsOver3 / maxFaceVertices` 记录 n 边形统计：v0.6.2 起检查器直接显示「多边形」与「最大边数」，状态栏 / toast / 树标签按面数计数，不再显示三角片数。
- v0.6.2 起，三角化结果仅用于 WebGL 的 `TRIANGLES` 填充与 BVH 面求交；线框 / 叠加边缓冲、边拾取、面 / 边拾取详情均从原始多边形环生成，不显示或暴露三角剖分对角线、三角片编号、重心坐标。`s off` / `s 0`（以及 `s on` / 数字平滑组）会被读取为模型级 `smoothShading`，用于平面多边形着色。

### 4.4 空文件与推断点云

没有任何 `v` 的记录视为空；有 `v` 但没有任何 `f/l/p` 时，把所有顶点按 `points` 显示（`inferredPoints=true`）。完全空文件或只有注释的文件不加入场景，而是弹出警告。

## 5. 场景、GPU 与坐标精度

### 5.1 场景单位与本地锚点

`MeshRenderer.syncModels()` 在每帧开始时计算：

```
sceneUnit = max(可见模型的 mesh.radius)  // 若无可见模型则为 1
```

每个模型的 `anchor = mesh.center`（包围盒中心，double）。VBO 中每个顶点写入 12 个 float32：

```
hi = fround((pos - anchor) / sceneUnit)
lo = fround((pos - anchor) / sceneUnit - hi)
normal, color
```

当 `sceneUnit` 变化（添加、移除、显示 / 隐藏模型）时，重新上传各模型 VBO；索引缓冲与 BVH 不重建。这样场景中所有顶点在 GPU 中都是 O(1) 相对坐标，且 double 的低位被保留在 `lo` 里。

### 5.2 世界→视图矩阵与其转置问题

`OrbitCamera.basis()` 给出 `right / up / forward / dir`。视图变化矩阵的**行**是 `right^T / up^T / (-forward)^T`，即在列主序 `mat3` 中应传：

```
[ right.x, up.x, -forward.x,
  right.y, up.y, -forward.y,
  right.z, up.z, -forward.z ]
```

代码中 `viewRotationParts()` 与 `viewRotation()` 都遵循这个顺序；`tests/camera.test.ts` 的 H/L 矩阵拆分乘向量测试会在有人改回“把基向量当列”时立即失败。相机原点固定为 `target - forward * distance`，屏幕射线只是方向不同——两个都曾被测试捕获的真实缺陷。

### 5.3 顶点着色器中的 double-single

`shaders.ts` 的 `POSITION_CHUNK` 提供：

- `dsTwoSum`、`dsSplit`（Veltkamp splitter 4097）、`dsTwoProd`（Dekker 无误差乘法）、`dsAddProduct`
- `dsAddColumn`：对一个矩阵列的 `Rhi*posHi + Rlo*posHi + Rhi*posLo` 三组误差自由乘积做 double-single 累加
- `viewPosition()`：对 3 列累加位置高/低分量 + 平移高/低分量，最后才 `ax.x + ax.y` 舍入为 float32

平移量在 JS 中由 double 计算：

```
T = R_view * ((anchor - target) / sceneUnit) + (0, 0, -distance / sceneUnit)
```

然后 `split3(T)` 拆成 `uTransHi / uTransLo`。归一化后的顶点和 T 都处于 O(1)，Double-single 精度在 `D = 1e-5` 时仍足以把画面与 CPU 拾取对齐到亚像素。

### 5.4 裁剪面与深度

`OrbitCamera.updateClip()`：

```
fitPad = 1.25 * R
near   = max(D - fitPad, 0.08 * D)
far    = D + max(fitPad, 12 * D)
```

- 适应视图时（`D ≈ 3.3R`）近裁剪面在相机与包围球之间，远平面覆盖整个场景。
- 深度放大时 `near` 随 `D` 线性缩小，焦点附近的透视深度分辨率约为 `k·D`；`D = 1e-5` 时对 `1e-8` 层间距仍有充足余量。
- `far` 更宽松是为了避免超大三角片在极端放大时被近/远两个平面夹出数值上不稳定的薄片（曾在 SwiftShader 上观察到偶发缺像素）。宽松 far 不牺牲焦点处的深度精度，因为 `near` 也随 `D` 缩小。
- 投影矩阵由 double 计算后以 `camera.near / sceneUnit`、`camera.far / sceneUnit` 进入 float32；`camera.projectionMatrix(out, unit)` 的 `unit` 不能省略。

### 5.5 缩放锚点

`wheel` 回调中：

1. 先通过当前拾取模式在该像素调用 `ScenePicker.pick()`。
2. 若有命中，取真实表面点 `P = hit.point` 调用 `camera.zoomTowardPoint(factor, P)`：
   ```
   D' = clamp(D*factor)
   target' = P + (target - P) * (D'/D)
   camera' = target' + dir*D' = P + (cam - P) * (D'/D)
   ```
   相机沿“旧相机 → P”的连线推进，`P` 留在光标下。
3. 若无命中（点云空隙、BBox 外的空白、BVH 尚未就绪），围绕当前 target 缩放，而不是围绕目标平面上的虚拟点缩放，避免焦点漂移。

该设计使 45 档滚轮缩放到约 `3.6e-6` 世界单位仍稳定命中同一片 `1e-8` 薄层，且视点翻转后下层薄片正确露出。

## 6. 拾取管线

### 6.1 面

`ScenePicker.faceRayPick()` 遍历所有可见且含三角面的模型：

- BVH 就绪：`BVHIndex.raycast()` 的 slab 遍历 + Möller–Trumbore 双精度求交，选择最近 `t`。
- BVH 仍由 Worker 构建：返回 `pending=true`，不阻塞 UI；状态栏显示“拾取索引 构建中”。首帧渲染不等待 BVH。
- 命中后由 `triangleFace` 找回原多边形，计算 float64 质心、Newell 法向、面积、重心坐标，并组装 `FacePick`。

### 6.2 顶点 / 点元

`ScreenVertexIndex` 为每个模型的 `vertexUsed` 顶点建立屏幕空间分桶（28 px 桶）：

- 投影公式使用 `D + dot(rel, forward)` 的真实深度（与相机投影一致）。
- 查询时只扫描半径 10 px 内的桶内顶点，按屏幕距离排序候选。
- 从相机向候选点发出双精度射线，与当前视口所有可见模型的 BVH 求交。容差按距离、模型半径和世界坐标精度计算。锁定标记与边、线段拾取共用该判定。
- 顶点索引按模型缓存，任何相机 / 视口 / 可见性变化 `picker.invalidate()`。
- `智能` 模式在无面命中时，只选择独立点元（`points` 列表），不会误选未公开的网格顶点；显式 `顶点` 模式才选取所有已使用顶点。

### 6.3 线段

`linePick()` 对每个独立线段做：

- 两端点正交投影到屏幕，线段-点到光标最短距离 ≤ 9 px；
- 参数 `t` 映射回 double 三维点（避免在 GPU 上做粗拾取）；
- 若模型有 BVH，检查该点是否被曲面遮挡；
- 选取全场景屏幕距离最近者。

### 6.4 锁定与可视化

- `PickedInfo` 是不可变快照；`locked` 与 `hover` 分别保存在 `AppState`。
- 鼠标移动只重算 `hover`（rAF 节流），不触发整帧 WebGL 重绘；仅更新 DOM 标记位置与文本。
- 锁定面片时按原始多边形的边界生成端点缓冲，线段和网格边共用同一套宽线着色器。顶点的圆环和标签随遮挡状态更新。
- 图钉 / 标签是 DOM 覆盖层，不进入 WebGL 画布，因此导出 PNG 只包含三维场景与轮廓，不含 UI 文本。

## 7. 渲染通道

每帧 `MeshRenderer.render()` 的顺序（单帧仅 2–4 次 draw call + 背景）：

1. `viewport`；清除深度；`drawBackground()` 全屏三角形渐变（中心、中间、边缘三色 + 1/255 级抖动防色带）。
2. 可选参考网格（`GRID_VS/FS`，自适应间距、X / Y 轴着色、周边淡出；深度测试写入关闭）。
3. 各可见模型：
   - `flat`：多边形网格（`polygonsOver3 > 0`）优先使用按原始面角点展开的填充 VAO（每个角点的法向是该原始多边形的 Newell 法向，走光滑着色程序的常量法向光照），不再把内部三角片的明暗分界显示出来；超大网格（>4,000,000 角点）或三角网格回退到 `FLAT_VS/FS` 的片元 `normalize(cross(dFdx(vViewPos), dFdy(vViewPos)))`，朝相机定向后双面着色。若叠加线框则启用 `POLYGON_OFFSET_FILL (1,1)` 把面推后。
   - `wireframe`：`DEPTH_VS/FS` 颜色掩码关闭 + polygon offset 写深度；`WIRE_VS/FS` 只绘制原始多边形边（边索引 IBO 首次按需由 `polygonOffsets / polygonVertices` 生成，2 × Σn 个 Uint32，Σn 为原始面角点总数）。`stats.lines` 计原始多边形边段数（共享边按两个面的环各计一次）。
   - `smooth`：`SMOOTH_VS/FS`；`vNormal = uViewRotHi * aNormal` 后片元归一化、双面定向；高光指数 52。若网格显式 `s off`（`smoothShading=false`），改用原始多边形面法向的展开填充，保持平面多边形观感。
   - 独立线段：暖橙色 `WIRE` 线；独立点：`POINT_VS/FS` 圆形抗锯齿点精灵（有三角面时在裁剪空间 z 方向做小量 bias，保证表面上点元不被共面深度遮掉）。
   - 线 / 点绘制开启 alpha 混合；线框与网格使用 MSAA 默认抗锯齿（上下文 `antialias: true`）。
4. 审核面、边、点和锁定轮廓都保留深度测试。高亮边与轮廓使用 `STROKE` 程序。

### 7.1 着色细节

- 光照在视图空间：`L1=(-0.40,0.62,0.67)`、`L2=(0.66,-0.43,0.61)`（归一化后），半球环境光 + `wrap²` 补光。
- `base = pow(modelColor, 2.2) * pow(vertexColor, 2.2)`，输出前 `pow(col, 1/2.2)`；对高光与边缘光做轻微 peak shoulder。
- `gl_FrontFacing == false` 表示两侧绕向相反，按「背面补光」开关分两种结果（v0.2）：
  - 开启：使用反向面基色亮度 × 低照度冷色（`0.13 + 0.11·d2 + 0.06·hemi`）加极弱边光；明显较暗但保持轮廓可读，不再与正面同等亮度。
  - 关闭：`base * 0.004 + (0.00020, 0.00028, 0.00042)`，反向面接近黑色，几乎融入背景。
  - 正向面（`gl_FrontFacing == true`）完全不受该开关影响。Flat 与 Smooth 共用这段片元逻辑。
- 平面样式的导数是屏幕空间几何法向，天然不受 OBJ 面绕向影响；光滑样式依赖网格拓扑平均法向，所以逆向面仍按反向法向参与双面光照。

### 7.2 线框边索引

首次切到线框或开启叠加时，`ensureEdgeBuffer()` 遍历 `polygonOffsets / polygonVertices` 的原始面环，为每个面生成 n 条边（2 × Σn 个索引）并上传。以四边形网格为例：不再生成每个三角片 3 条边，而是只生成 4 条原始边；22 边形端面只生成 22 条边，绝无内部耳切对角线。构建完成后同一模型的后续线框帧不再重建；边缓冲大小按原始面角点总数线性增长，低矩形网格线框索引约减半。`flat` 与 `s off` 的逐面法向展开填充 VAO 也按需构建并随 `unit` 变化 / 模型删除释放。

## 8. 相机与交互

`OrbitCamera` 是双精度轨道相机：

- `fit(center, radius, aspect)`：`distance = 1.12 * radius / min(sin(fovY/2), sin(fovX/2))`，保证包围球在横纵视口内；`setPreset()` 支持前后左右顶底 + 等轴测（上下极区由 pitch ±1.5 rad 夹住避免上方向退化）。
- 左键 `orbitBy(dx,dy)`：`yaw -= dx*0.006; pitch = clamp(pitch + dy*0.006, -1.5, 1.5)`。
- 平移 `panBy(dx,dy,viewportHeight)`：`unitPerPixel = 2D·tan(fovY/2)/H`，target 沿相机 right / up 移动。
- `project()` 返回 CSS 像素、视图深度与 onScreen；`rayFromScreen()` 由同一 basis、NDC 与视锥参数构造。
- `zoomTowardPoint()` 见 5.5；`zoomBy()` 供键盘 `+ / -` 与无命中回退。

视口层只负责收集手势并调用相机 / 拾取，不在多处直接改矩阵；`scheduleRender()` 通过 rAF 合并同一帧里的多次状态变化。指针捕获保证拖出窗口仍能结束拖拽；拖拽阈值 2 px 区分单击拾取。

## 9. 加载与 Worker 生命周期

```
打开文件(文件对话框 / 拖放 / 命令行 / 最近)
  → toTransferable buffer
  → new Worker(obj.worker.ts, {type:'module'})
  → postMessage({type:'parse', buffer}, [buffer])        // 零拷贝
  → progress 消息：0.04 + p*0.83 映射到加载卡进度条
  → done 消息：MeshBuffers + 所有 typed array buffers 转移回主线程
  → 创建 SceneModel → GPU VBO/IBO 首次上传 → 首帧渲染
  → loading 结算、关闭加载卡、写最近记录、启动 BVH Worker
```

- 一次只允许一个加载任务；`取消载入` 中止 Worker 并结算 Promise，避免竞态。
- `currentJob / requestId` 过滤过期进度 / 结果；被移除模型的 BVH Worker 会终止并丢弃结果。
- 空文件或零有效几何不会留在场景中。
- 载入耗时 `model.loadMs` 包括文件读取、解析、首帧绘制与 GPU 上传，所以 UI 显示的是真实端到端时间；`mesh.stats.parseMs` 只计 Worker 内解析时间。
- 最近记录只保存规范化的本地路径、名字、大小、时间。

## 10. Electron 桌面壳

- `electron/main.cjs` 在 `app.whenReady()` 前注册特权 `app` scheme：`standard / secure / supportFetchAPI / corsEnabled / stream`；之后 `protocol.handle('app', …)` 从 `dist/` 读取文件并做路径穿越校验与扩展名 MIME 映射。这样 Vite 的 ES module Worker 在 `file://` 下不会触发 CORS / origin 问题，CSP 也无需放宽到 `unsafe-eval`。
- `BrowserWindow`：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`spellcheck: false`、`backgroundThrottling: false`；`titleBarStyle: 'hidden'` + `titleBarOverlay` 提供 Windows 原生最小化 / 最大化 / 关闭按钮区。
- IPC：
  - `dialog:openObj` → 多选 OBJ → 逐文件 `readFileEntry`
  - `file:readPath` → 最近文件 / 启动路径读取（错误以 `{error}` 返回，不抛出到渲染进程未捕获）
  - `dialog:savePng` → PNG 保存
  - `clipboard:write`
  - `app:getLaunchFile` / `app:getInfo`
  - `window:newProject`（v0.2）→ 新建独立 BrowserWindow，不继承当前窗口的任何未保存场景状态
- **工程多开（v0.2）**：移除了 `requestSingleInstanceLock` 与 `second-instance` 路径。`windows` 集合保存所有 BrowserWindow；`launchFiles` 用 `webContents.id` 记录每个窗口尚未消费的启动 OBJ 路径。首次启动的 `process.argv` 只交给初始窗口；`Ctrl+N` 或菜单新建的窗口拿到空路径、独立渲染进程与 WebGL 上下文。对话框使用 `BrowserWindow.fromWebContents(event.sender)` 作为父窗口。`app:getLaunchFile` 读取一次即删除，避免新窗口重复打开初始文件。多次从系统启动本应用也会得到独立进程 / 工程（实测第二个进程能正常加载自己的窗口）。显示偏好与最近记录通过同一用户配置目录的 localStorage 在各窗口共享，模型 / 相机 / 拾取状态完全隔离。
- 文件读取上限 2.6 GB，每个打开任务按顺序执行。
- preload 仅暴露 `window.meshview`（`DesktopBridge`）；`webUtils.getPathForFile` 用于拖入文件的真实路径，失败时回退为 `file.name`（仍可解析显示，只是不写最近记录）。
- 生产模式下 `Menu.setApplicationMenu(null)`，使用页面内菜单；不依赖 Chromium 原生菜单外观。

## 11. UI 状态与可访问性

- 所有按钮均为真实 `<button>`，带 `title / aria-label`；`view-switch` 与开关使用 `aria-checked`，拾取模式 / 样式使用 `aria-pressed`；菜单弹层 `role=menu / menuitem`。
- 菜单支持鼠标切换、Esc 关闭、点击外部关闭；编辑 / 处理菜单中预留项明确 `disabled` + “即将推出”徽标 + 说明 note，不伪装成可用命令。
- 响应式断点：`≤1330px` 隐藏工具栏文字型按钮的标签、缩短菜单提示；`≤1120px` 收紧侧栏与 welcome 视觉；矮窗口按高度缩放 / 隐藏欢迎页 hero，保证操作按钮在 690px 高度仍可见。
- 浅色背景时每个 pane 的 `.view-pane.light-bg` 自动切换 CSS：面包屑改为深色半透明胶囊、悬停十字改为深色描边；分割后各视口按自己的背景色决定。
- `prefers-reduced-motion` 下关闭所有过渡 / 浮动动画。
- 通知 toast 最多 4 条，可手动关闭；下载 / 复制 / 移除等操作均有明确反馈。

## 12. 验证策略

三层测试互相补位：

1. **纯函数单元测试**（Vitest）：解析器与几何数学可在 Node 中独立于 DOM 测试；相机测试直接数值验证易出错的矩阵 / 射线 / 投影不变量。
2. **端到端验收**（Playwright + 真实 Chrome headless + WebGL 2）：不是 mock 渲染，而是对真实 `dist/` bundle 操作 DOM、鼠标、滚轮、剪贴板、下载，并读取 `gl.readPixels`、相机状态与拾取坐标。
3. **性能基准**：同一浏览器环境、同一生成的 1,002,528 三角面文件，脚本自动记录并写入 `test-results/benchmark.json`；可切换 SwiftShader 验证功能兼容性（不比较其性能）。

关键回归断言：

- 相机 `viewRotationParts` 矩阵 × 向量等于与 basis 的点积；`rayFromScreen` 原点在所有像素一致；`project` 与 `rayFromScreen` 互为逆；`zoomTowardPoint` 保持屏幕坐标不变。
- E2E 在 1e-8 薄片上先验证俯视读 `z=1e-8`，再以内部像素为锚点连续 45 次滚轮（每档中途读光标处 `gl.readPixels` 与相机距离，镜头缩至 <1e-5 世界单位），断言无背景穿透、读数一直为上层，随后翻转到下方读 `z=0`。
- E2E 的 149 项检查（v0.6.2）覆盖界面、菜单、文件树、IO 反馈、背面明暗、网格边拾取、极限缩放回归、视图分割、多窗口独立场景、中键双击适应视图、正交投影、工作区 / 工程树、按视口独立显示、点击选择 / 显隐位姿、文案 / 文件树 / 自定义 RGB / 右键解锁，以及 v0.6.2 的 22 边形原始面显示、无剖分对角线、逐多边形边索引、`s off` 逐面着色、面 / 边拾取与复制详情回归。

## 13. 扩展路线图

当前预留的菜单与数据接口按以下顺序填充：

1. **选择集与撤销栈**：新建 `SceneSelection`（激活模型、元素类型集合、锁定拾取作为快捷输入），实现 `Command {do, undo}` 历史；`locked` 的 `PickedInfo` 即可直接转换成单元素选择。
2. **编辑模式**：当进入顶点 / 面编辑时，在 `MeshRenderer` 之上启用局部子 VBO 与 transform gizmo；修改后的 `MeshBuffers` 由新的“网格版本”对象替换，BVH、VBO、统计按版本号增量或全量刷新。预览期保持只读原始文件。
3. **处理滤镜 Worker**：新建 `process.worker.ts`，输入 `MeshBuffers`，输出新的 `MeshBuffers` 或范围更新（如顶点位置）；Laplacian / QEM / Loop 等独立模块共用 `MeshBuffers` 契约，不依赖 DOM 或渲染器。
4. **导入 / 导出**：新增 `importers/` 目录，统一输出 `MeshBuffers + IO warnings`；PLY / STL 可复用同一场景、拾取与渲染层。OBJ 导出由多边形 / 线 / 点数组写出，保留原始 Float64 坐标的小数位。
5. **诊断扩展**：法向 / 绕向可视化、测量（点-点、点到面、角度、面积/体积）、网格质量直方图；可直接消费 `vertexNormals`、`triangleFace`、原多边形顶点数组和 BVH。

所有未实现命令已在 `src/ui/menus.ts` 的 `reserved()` 中显式登记；实现一条就将其从 `reserved` 改为带 `action` 的条目并在 `runAction()` 绑定即可。

## 14. 诊断入口

页面 JS 中暴露 `window.__meshview`（只读自动化 / 故障排查）：

| 方法 | 说明 |
| --- | --- |
| `getState()` | 当前模型摘要、样式、背景、小数位、锁定 / 悬停、指针、加载状态、最近一次渲染统计 |
| `getDebug()` | 相机全参、场景单位、首顶点 / 索引、投影矩阵、renderer 信息 |
| `pickAtLocal(x, y)` | 以 CSS 像素坐标同步调用当前拾取器，不改变锁定状态 |
| `projectPoint([x,y,z])` | 以当前相机 / 视口将世界点投影为 CSS 像素 + 深度 |

这些入口不写业务状态，不会影响用户操作。E2E 与基准脚本依赖它们；未来的自动化测试也可复用。

## 15. 为什么没有使用第三方 3D 引擎

选择自研 WebGL 2 渲染器而非现成 3D 引擎（Three.js / Babylon 等），核心原因是坐标精度与深度控制：

- 通用引擎的顶点管线假定 float32 世界矩阵，难以无损加入 double-single 顶点变换；把超大坐标模型整体缩放成 float32 会在 `1e-8` 层间距处直接丢失信息。
- 需要把拾取 / 镜头锚点 / 裁剪面 / 颜色与样式逐项调到可验证的不变量，而不是在引擎黑盒上打补丁。
- 自研渲染器体量很小（GLSL 约 300 行、渲染器约 800 行 TS），无运行时依赖，启动快、调试透明。

代价是需要自己维护 VAO / 着色器 / 均匀 / 坐标约定；上述单元测试和 E2E 正是为这些约定提供回归保护。

## 16. v0.2.0 增量设计

### 16.1 每个工程窗口 = 一个独立渲染进程

`electron/main.cjs` 不再持有单个 `mainWindow` / `launchFile`。它维护 `windows: Set<BrowserWindow>` 与 `launchFiles: Map<webContents.id, string>`；每次 `createWindow(path?)` 都新建一个 `BrowserWindow`，把该窗口初始 OBJ 记录到映射中，并在关闭时清理。`File → 新建工程窗口` / `Ctrl+N` 调用 preload 的 `newProjectWindow()` → IPC `window:newProject` → `createWindow('')`；新窗口从空白 AppState 开始。对话框和 PNG 保存使用 `BrowserWindow.fromWebContents(event.sender)`，不再借用“主窗口”。没有单实例锁后，多个 Electron 进程也各自建窗口；显示偏好 / 最近记录是浏览器配置级共享数据，场景、相机、拾取与 WebGL 资源互不影响。

### 16.2 同一窗口的多视口（分割）

`MeshViewApp.panes: ViewPane[]` 代替了单个 camera / picker / renderer 字段。`ViewPane` 包含：独立的 DOM 根（`.view-pane`）、canvas、`MeshRenderer`（独立 WebGL2 上下文）、`OrbitCamera`、`ScenePicker`、当前 stats 与覆盖层引用（axis svg、crumb、stats chip、marker）。app 的 `camera / picker / renderer` getter 指向 `activePaneIndex` 对应的视口，因此既有的菜单 / 工具栏 / 快捷键全部只作用于活动视口；v0.4.1 起 `activePaneIndex` 仅由点击更新（canvas pointerdown 或 pane 内非 canvas UI 的 pointerdown），不再由 pointerenter / pointermove 或滚轮切换；分割时活动 pane 有 2 px 高亮边框。渲染循环逐 pane 渲染同一模型列表，但使用各自相机、各自显示设置（v0.4.0 起）与 `SelectionOverlay`（全局锁定选择在两个视口都高亮）。

`view-grid` 用 CSS Grid 排列两个 pane：`.split-h` 是两行（上下），`.split-v` 是两列（左右）。新 pane 复制创建时活动 pane 的相机（`OrbitCamera.copyFrom`），随后独立。`makePane` 会为新 picker 重新登记场景模型，并注入 app 持有的 `bvhData` / `edgeData` Map 的引用结果（BVHIndex 只包装同一份 typed array，不复制节点；每个视口只重建自己的屏幕桶）。workers 只启动一套；结果到达后通过 `for pane` 分发给全部 picker。`取消视图分割` 移除第二 pane DOM，释放其 WebGL 上下文；相机布局不写入偏好。激活第二视口后，F / R / 视图预设作用于它；两个视口都能面 / 点 / 边拾取，写入同一个工程全局的 locked / hover 状态。

### 16.3 网格边索引与拾取

`edgeTopology.ts` 从**原始多边形面环**建立唯一无向边表（v0.6.2 起；不再使用三角化边）：

- 键 `minVertex * vertexCount + maxVertex` → edgeId（要求 V < 9000 万，避免超过安全整数）。
- 只遍历每个原始多边形的相邻角点对，加入无向边；共享边只保留一个 edgeId，`(face, next)` 链表按原多边形面索引去重后压成 CSR：`edgeFaceOffsets[E+1]`、`edgeFaces`。因此流形网格边有 2 个邻接原面片，开放边界 1 个，非流形边 >2 个；不存在三角剖分对角线（权重 1 的单邻接边）。
- 所有保存的边都是原始多边形边界，`edgeBoundary` 保留字段兼容性并恒为 1。`polygon-mesh.obj` 的 2 个 22 边形 + 22 个四边形得到 66 条唯一边、132 条面-边邻接。
- 整个构建在 `edge.worker.ts` 中并行执行；1,002,528 三角面模型的边邻接索引在首帧后与 BVH 并行完成，到两者都就绪的实测墙钟约 1.0 s。

`ScenePicker.meshEdgePick` 用 `ScreenEdgeIndex`：投影每条唯一边，Liang–Barsky 裁到视口边缘，2D DDA 插入 32 px 网格；查询只检查光标附近的桶，按屏幕距离排序候选。对每个候选求三维最近点，使用模型 BVH 做遮挡测试（和顶点拾取相同的容差），通过后由 CSR 邻接表生成 `adjacentFaces`（面索引、边数、Newell 法向、质心、面积）。同一次拾取还会比较独立线段，返回屏幕距离最近者；`PickResult.pending` 在边邻接仍构建时提示。`line` 模式报告 `EdgePick { kind:'edge', edgeIndex, endpoints, boundary, adjacentFaces }`（`boundary` 恒为 true；面板与复制文本只写「多边形边界边」）；UI 的 `.edge-face-line` 展示每个邻接面。`SelectionOverlay` 新增 `kind:'edge'`（vertexA/B），高亮动态 VBO 用两个顶点画边界。边拓扑就绪后会清空每个 picker 的屏幕桶，因为 CPU 索引与模型索引名称独立。

### 16.4 多视口下的输入与状态

`bindPaneInput(pane)` 为每个 pane 绑定 pointerdown/move/up、pointerenter/leave、wheel 与视角预设按钮。`setActivePane(index)` 切换活动 pane，清空旧 hover、取消 hover 计时器并更新边框、检查器与性能读数。v0.4.1 起 pointermove / pointerenter 对非活动 pane 直接忽略（不修改 pointer / hover、相机或活动态），wheel 只有在点击后的活动 pane 中才生效；canvas pointerdown 与 pane 内非 canvas UI 的 pointerdown 才调用 `setActivePane`。拖动状态 `DragState.paneIndex` 与事件闭包绑定到发起 pane；缩放锚点仍先在该 pane 自己的相机 / picker 上做面 / 边拾取，再 `zoomTowardPoint`。`updateMarkers()` 在每个 pane 用各自相机投影全局 locked 点（两个视口都显示锁定图钉），hover 十字只在活动 pane 显示。`getDebug().cameras[]` 暴露每个 pane 的相机；`pickAtLocal(x, y, paneIndex)` 与 `projectPoint(p, paneIndex)` 可指定 pane。

### 16.5 视图裁剪与缩放安全边界

`OrbitCamera` 增加 `sceneCenter`，`fit()` / `setSceneBounds()` 同步设置；可见性改变时 app 调用 `syncSceneBounds()` 更新每个 pane 的裁剪边界（不移动相机；v0.4.1 进一步改为不改缩放保护与距离）。`updateClip()` 以 `targetOffset = |target - sceneCenter|`：

```
nearPad = max(1.25R, targetOffset + 1.15R)
farPad  = max(1.25R + targetOffset, 12D)
near    = max(D - nearPad, 0.01D)
far     = D + farPad
```

当枢轴偏离场景中心（缩放锚到表面点、或平移后）时，几何可能位于 `D - 2R` 甚至更近处；旧 `near = D - 1.25R` 会切掉它们。新公式按实际枢轴偏移留白，并在需要时把 near 放宽到 1% D，避免切出裂口。E2E 的离心轨道回归断言 `near <= 场景最近深度` 与 `far >= 场景最远深度`。

另外，`minDistance = max(R*5e-6, 4*ULP(sceneCenter), 1e-300)`（并夹在 maxDistance/2 内）。此前的 `R*1e-10` 允许相机进入 float32 透视插值 / 深度 / 超三角光栅都失去精度的区域；在 precision-tetra 上 Shift+滚轮 20 档直达 `8.6e-10` 后，表面会出现大面积棋盘伪影，转动再缩回时会异常。硬件光栅在 `8.29e-7` 已经不出现棋盘，但 SwiftShader 软件光栅仍显示大片灰色背面；统一下限提高到 `5e-6R` 后，hardware 与 SwiftShader 在该模型上都停在约 `4.15e-6`，表面连续。薄片模型 45 档缩放到 `3.6e-6` 的深度验证保持通过（该模型下限约 `3.535e-6`）。

### 16.6 界面精简

移除的标识：`gpu-chip`、`.tips-section`、`.left-footer`、`.inspector-footnote`、`lighting-hint`、`.menubar-hint`、hero 插画与卖点标签。保留的 DOM ID 被测试锁定，例如 `#viewport` 仍指主 pane canvas。样式在 `src/styles.css` 末尾的 “Round 2” 区覆盖旧值：左栏 246 px、右栏 338 px；欢迎页为中性「打开网格模型」入口；检查器坐标 12.5 px、字段 11.5 px、类型 12 px；菜单注解和 redundant notes 移除，预留项只保留简短分组标题。`.welcome-icon` 用静态 cube 图标替换原 `buildHeroArt()`。界面没有新增框架或图标库依赖。

## 17. v0.3.0 增量：中键双击与启动优化

### 17.1 中键双击适应视图

浏览器的 `dblclick` 只对主键（左键）可靠触发，因此 `bindPaneInput` 自己识别中键双击：`lastMiddleClick = { time, x, y, paneIndex }`。每次中键 `pointerup` 且本次没有移动（`DragState.moved === false`）时：

- 若同 pane、距上次点击 ≤ 500 ms、位置差 ≤ 6 px → 清空状态并调用 `fitScene()`（活动视口适应全部可见模型，等价 `F`，保留 yaw / pitch）。
- 否则记录本次点击为新的 first click。
- 中键移动超过 2 px 成为平移时在 pointermove 立即清空 `lastMiddleClick`；任何非中键的 pointerdown 也清空；不同 pane 不合并。单次中键点击、慢速两次点击不会触发适应视图，中键拖动平移保持原行为。

pointerdown 早先已调用 `setActivePane(pane.index)`，因此分割视图下在哪个 pane 双击就在哪个 pane 做适应。`fitScene` 只改变活动 pane 的 `distance` 与 `target`（场景包围球中心），其他 pane 的相机不变。E2E 的「鼠标中键双击适应视图」分组覆盖 5 项：改变视角、单次不触发、双击恢复且保留朝向、间隔 >500 ms 不触发、拖动平移仍可用。

### 17.2 启动：窗口先出现、WebGL 后初始化

`electron/main.cjs` 的 `BrowserWindow` 改为 `show: true`；`backgroundColor: '#0f131a'` 与欢迎页底色一致，因此不会闪白。`src/main.ts` 的 `start()` 先 `initStaticIcons / prefs / initSwatches / bindUi / MenuController / syncAllUi / handleResize` 并安装 resize 观察；然后 `await yieldForFirstPaint()`，只在这之后才 `setupRenderer()`：

- 该等待是 `requestAnimationFrame(() => setTimeout(resolve, 0))`，另有 90 ms 定时兜底（隐藏 / 节流的窗口可能不触发 rAF），避免启动被浏览器帧调度卡住。
- 在没有 renderer 的短暂阶段，`handleResize()` 直接返回；`syncAllUi()` 的模型 / 相机依赖路径均在空场景安全。renderer 创建后再同步一次 UI 与尺寸。
- 这使欢迎页 / 工作台先绘制，随后同步的 WebGL2 context 与程序创建在已显示的窗口内完成，首帧内容不再等待整个 GPU 管线。

着色器并行化：`MeshRenderer.createProgramBatch(specs)` 对 7 个程序先全部 compileShader（14 个）并 linkProgram，再统一检查 COMPILE / LINK 状态与取 uniform（`createProgram` 已由该批处理替换）。实测程序阶段 499.5 → 123–175 ms，渲染器构造 1019.7 → 625–698 ms（context 创建约 0.49–0.58 s 是剩余主要部分，取决于 GPU 进程）。`initTiming` 与 `window.__meshview.getStartupTiming()` 用于诊断；E2E 只依赖最终状态。

### 17.3 分发：快速 ZIP 取代每次自解压

新增 `scripts/package-fast.mjs` / `npm run pack:fast`：先 `npm run pack:dir`，在 `release/win-unpacked` 写入 `使用说明.txt`，再 `Compress-Archive -CompressionLevel Optimal` 生成 `release/MeshView-Studio-0.5.0-x64-fast.zip`（约 130 MB，解压后约 400 MB）。用户解压一次后直接运行 `MeshView Studio.exe`；不再有 portable NSIS 每次启动的 `RMDir /r` → 解压 → 退出清理步骤。原 `pack:portable` 保留作临时单文件用途。`scripts/bench-startup.mjs` / `npm run bench:startup` 通过 CDP 轮询 `app://bundle` 页面目标与 `window.__meshview` 测量 target / app-ready 时间并保存 `test-results/startup.json`。详细实测与误差来源见 [STARTUP.md](STARTUP.md)。

## 18. v0.4.0 增量：正交投影、工作区 / 工程树、按视口显示

### 18.1 正交 / 透视投影（每视口独立）

`OrbitCamera.projection: 'perspective' | 'orthographic'` 默认 `perspective`。`projectionMatrix(out, unit)` 在正交模式下取 `halfHeight = distance * tan(fovY/2)`、`halfWidth = halfHeight * aspect`，矩阵 `m[15] = 1`（透视是 `m[11] = -1`）；即正交视口在枢轴平面的画面高度与当前透视完全相同，切换投影只改变投影方式，不改变 `distance / target / yaw / pitch`，因此目标的位置与显隐大小不跳变。`copyFrom` 会复制投影方式，分割时第二视口继承当前视口的投影，之后 `setProjection()` 只改活动视口。

投影与拾取统一：

- `project()` 正交分支以 `distance * tanHalf` 为分母（不再除以每点的 viewZ）；深度仍返回 `D + dot(rel, forward)`，只用于前后排序 / 遮挡与 near 判断。
- `rayFromScreen(x,y)` 正交分支返回平行于 `forward` 的射线；每条射线起点在通过 target 的像平面上，按 NDC × halfWidth / halfHeight 平移。透视分支保持固定相机原点 + 每像素方向。
- `rayThroughPoint(p)` 供顶点 / 线段 / 网格边遮挡测试复用：透视从相机原点指向 p；正交从 p 沿平行投影反推的像平面起点出发、方向为 `forward`。`ScenePicker` 的 `ScreenVertexIndex`、`ScreenEdgeIndex`、`linePick`、`meshEdgePick` 使用同一个 `ortho ? D*tan : depth*tan` 投影分母与 `rayThroughPoint` 遮挡，面拾取直接使用 `rayFromScreen` 的平行射线。
- 缩放 / 平移沿用同一公式：`panBy` 的 `2D·tan(fovY/2)/H` 正好等于正交半高 / 像素；滚轮仍先 `pickAt` 真实表面点，再沿光标射线 `zoomTowardPoint`，在正交下同样保持拾取点位于原光标处。`minDistance` / `maxDistance` 上下限与 `fit` / `resetView` 共用。

深度裁剪是正交特有的改动：透视的 near 越近、深度分辨率越高；正交是线性深度，范围过宽会在极深缩放时让 `1e-8` 两层发生 z-fighting。`updateClip()` 在正交时使用围绕相机枢轴的紧凑线性 slab：

```
halfDepth = max(0.75 D, min(1.25 R + targetOffset, 3 D))
near      = max(D - halfDepth, 0.01 D)
far       = D + halfDepth
```

缩到较远时 `halfDepth` 仍覆盖完整可见场景（含离轴枢轴偏移），深缩放时收窄为约 `3D`，使得 `1e-8` 层间隔在 24 位深度缓冲下仍可分辨。相机切回透视时 `near/far` 恢复原透视公式。单元测试锁定正交矩阵的 near/far 映射、`project/rayFromScreen` 往返、`rayThroughPoint` 平行线、正交下光标锚定缩放、场景覆盖与深缩放深度步长；E2E 验证菜单 / `O` 切换、面 / 顶点 / 网格边拾取、紧 slab 下 45 档薄片缩放仍读到 `z=1e-8`、分割后只切换一个视口。

### 18.2 工作区 → 工程 → 模型树

左侧面板现在是三级结构的可折叠树：

- **工作区根行**：标题 `工作区` 前的 chevron（`btn-workspace-toggle`）切换 `state.workspaceTreeOpen`；折叠时 `#left-panel.workspace-collapsed #workspace-tree-body { display:none }`，保留标题行与 `+`。工作区行的 `+`（同样在文件菜单 `新建工程并打开模型…`）打开 `dialog:pickObjPaths` 原生多选文件对话框；选中后调用 `newProjectWindow(paths)` → IPC `window:newProject` 在新 BrowserWindow 中打开，每个选中路径在**新窗口**里顺序载入；当前窗口不动。浏览器预览走同语义的 fallback：`file-input` 选文件后 `window.open`，新窗口通过同源 `postMessage` 注册 ready，再接收结构化克隆的 `File[]` 并调用 `loadBrowserFiles`。
- **工程行**：`btn-rename-project` 或双击 `#project-name` 打开 `#project-name-input` 内联编辑；Enter / blur 提交，Esc 取消，空名称保持原名。`state.projectName` 同步 `#title-doc`、`document.title` 与每个 pane 的 `.vp-crumb`；工程名仅属于当前窗口会话，不写入共享偏好。`btn-project-toggle` 切换 `state.projectTreeOpen`，`#tree-shell.project-collapsed #project-models { display:none }`。行的 `+`（`btn-add-project`）调用与原「打开模型」相同的 `openFileDialog → loadPathEntries`，把模型 **加入当前工程窗口**。原工具栏 / `Ctrl+O` / 空状态按钮 / 拖放仍执行「加入当前工程」。
- 两个折叠状态写入 `PREFS_KEY`（`workspaceTreeOpen / projectTreeOpen`），`applyPanelState → syncProjectChrome` 应用类名与 `aria-expanded`。工程行始终存在，`#tree-empty` 仅在无模型时显示；`#file-tree` 增量仍由 `renderTree()` 重绘，其眼睛图标 / `hidden` 样式由**活动视口**的显隐决定。

桌面壳侧：`launchFiles: Map<webContents.id, string[]>` 替代单字符串；`app:getLaunchFiles` 返回并消费该窗口的路径数组，`start()` 逐个 `openPath`（`app:getLaunchFile` 保留兼容）。`dialog:pickObjPaths` 只负责多选返回路径，`window:newProject` 接收可选 `filePaths` 数组（默认空 → Ctrl+N 空工程）；preload / `DesktopBridge` 增加 `getLaunchFiles`、`pickObjPathsForNewProject` 并让 `newProjectWindow(filePaths?)` 透传。Electron 实测以两个 OBJ 调用桥接创建新窗口，新窗口同时载入两模型、原窗口仍为空；浏览器端 E2E 通过真实文件选择 / 弹出窗口路径覆盖同样语义。

### 18.3 分割视图的显示状态归属

v0.4 把原先 `AppState` 的 `style / wireOverlay / showGrid / backlight / backgroundColor / pointSize` 移入每个 `ViewPane.display: PaneDisplay`：

```ts
interface PaneDisplay extends DisplaySettings {
  hidden: Set<string>;              // 在此视口隐藏的模型 id
  colors: Map<string, string>;      // 此视口的模型颜色覆盖（缺省用模型基础色）
}
```

- `displayPrefs` 保存启动偏好，主 pane 的 `newDisplay()` 以它为初值；`createSecondaryPane()` 以当前活动 pane 的 `display` 克隆（`hidden` / `colors` 深拷贝），因此分割瞬间两个视口外观相同，之后各自独立。`app.display` getter 指向活动 pane（renderer 初始化前的同步 UI 回退到 `displayPrefs` 的临时视图，不抛错）。
- `setStyle / toggleDisplay / setBackground / setActiveModelColor / toggleModelVisibility` 只改 `display`（活动 pane）；`savePrefs()` 把活动 pane 的显示偏好写入窗口共享偏好（下次启动 / 新窗口的默认显示），并不影响其它 pane。`syncDisplayControls / syncBackgroundControls / renderTree / renderModelInfo / menuState / getState` 均读取活动 pane。浅色背景的 DOM 类从 `.viewport-wrap` 改到每个 pane 的 `.view-pane.light-bg`，对应 CSS 已按 pane 重定向。
- 渲染 / 拾取仍拿到完整模型列表，不因隐藏而 dispose 某 pane 的 GPU 缓冲；`paneModels(pane)` 生成浅拷贝，仅把 `visible` 与 `color` 替换为该 pane 的设置（无覆盖时直接复用原对象）。`renderNow` 对每个 pane 使用 `renderSettings(pane)` 与其自己的模型状态；`ScenePicker.pick` 继续按 `model.visible` 过滤，颜色覆盖只影响渲染。`isModelVisible / modelColor / paneHasVisible(pane)` 与 `paneModels` 是唯一入口，旧的 `model.visible` 全局切换不再直接使用。
- 视口可见性参与场景边界：`visibleBounds(pane)`、`syncSceneBounds()`、载入模型时的 `hadVisible` 记录（逐 pane）、移除 / `fitModel` / after-removal 都按各自可见集合处理。隐藏活动 pane 的某个模型时若它是 locked 模型会清掉全局锁；全局 locked 图钉在可见该模型的 pane 中继续投影显示。
- `setActivePane` 现在调用 `syncAllUi()`，所以点击切换视口后，工具栏样式、叠加、背景、投影按钮、工程树眼睛 / 隐藏状态、检查器色块与菜单勾选都会切换为那个 pane 的显示状态；`syncAllUi` 已挂接在两个 pane 共用的事件上。`getState()` 增加 `paneDisplays[]` / `paneStats[]` / `visibleModelIds` / `orthographic` 供 E2E 验证独立状态，同时保留原有的活动 pane 字段（`style / backgroundColor / ...`）以兼容旧断言。

## 19. v0.4.1 修正：点击选择视口、空场景、可见性不移动相机

### 19.1 只有点击才选中视口

- `bindPaneInput` 的 `pointermove` / `pointerenter` 不再调用 `setActivePane`。非活动 pane 上的 pointermove / pointerenter 直接返回，不写 `state.pointer` / `pointerInside` / hover；`wheel` 在非活动 pane 上直接返回（不 preventDefault、不缩放）。只有 canvas `pointerdown`（左 / 中 / 右键）或 pane 内非 canvas UI（标签、预设按钮等）的 `pointerdown` / 预设 `click` 调用 `setActivePane`。canvas pointerdown 在切换后把 pointer 坐标与 `pointerInside=true` 写入，随后照常进入 orbit / pan / pick；滚轮要点击激活后才作用于该 pane。
- `.view-grid.split .view-pane.active` 从 1 px / 0.4 alpha 改为 `outline: 2px solid rgba(133,230,218,0.68); outline-offset:-2px`，并给活动 pane 的 `.vp-chip` 增加同色系边框 / 文字色；非活动 pane 无 outline。E2E 在悬停后断言 active 仍为 0，滚轮后两 pane 距离不变；点击第二 pane 空白区后 active=1、只有 `#pane-secondary` 带 active 类、computed outline width ≥ 2 px 且颜色为高亮青色、另一 pane outline 为 0 px。

### 19.2 全部隐藏 = 普通空场景，重新显示不动相机

- 删除 `#all-hidden` 遮罩、`#btn-show-all` 按钮与 `.all-hidden*` CSS；`syncWelcomeState` 不再切换任何全隐提示，`showAllModels()` 删除。全部隐藏时 `#welcome.hidden` 仍为 true（有模型）、空场景正常绘制背景 / 参考网格、pane stats triangles=0，没有 modal / 遮罩；在工程树中点击眼睛图标重新显示模型即可。
- 问题根因：`syncSceneBounds()` 在无可见模型时曾调用 `camera.setSceneBounds([0,0,0], 1)`，`setSceneBounds` 又调用 `setSceneRadius(1)`，把深度缩放后的距离钳到 `5e-6`（若原场景半径 < 1，原下限更小）；重新显示时场景半径恢复、但距离已改变。现在 `syncSceneBounds` 对无可见模型的 pane **跳过** `setSceneBounds`，保留上次边界；`OrbitCamera.setSceneBounds()` 只更新 `sceneCenter / sceneRadius` 并 `updateClip()`，不调用 `setSceneRadius`，因此不改写 `minDistance / maxDistance`，不钳制 `distance`，也不动 target / yaw / pitch。`fit()` / 载入 / 移除仍走 `setSceneRadius` / `fit` 更新保护值与边界；用户按 `F` / `R` 仍会显式重新适应。
- E2E 回归使用正交深缩放 45 档后的 1e-8 薄片（distance ≈ 3.6e-6，低于 old fallback `5e-6`）：隐藏前、全部隐藏后、重新显示后比较相机 `distance / target / yaw / pitch / near / far / minDistance / maxDistance / sceneCenter / sceneRadius / projection` 全部一致；隐藏中确认无 `#all-hidden` / `#btn-show-all`、`triangles=0`、welcome 仍隐藏。`tests/camera.test.ts` 新增 `setSceneBounds` 不钳制极近相机、不改缩放保护、不改变位姿的单元断言（总计 26 项单测）。E2E 总计 119 项。

## 20. v0.5.0 改动：模型文案、文件树、自定义 RGB、交互细节

### 20.1 删除示例入口、所有用户措辞改用“模型”

- `SAMPLE_URL` / `loadSample()` / `?sample=1` 启动分支 / `btn-welcome-sample` 绑定 / `loadSample` menu action / LoadBufferOptions.sample / addRecent 的 sample 过滤全部删除；`index.html` 欢迎页的「载入示例」按钮与 `src/ui/menus.ts` 的「载入示例模型」一并删除。欢迎页只剩「打开网格模型」主按钮与一行拖放提示；示例文件 `public/samples/*.obj` 仍作为 E2E / 截图脚本的测试夹具，不再在应用内作为入口。
- 用户可见文案统一：`打开模型` / `打开网格模型` / `打开模型文件` / `添加模型到当前工程` / `新建工程并打开模型…` / `松开以载入模型` / `支持一次拖入多个模型文件`；原生 `dialog:openObj` / `dialog:pickObjPaths` 标题与过滤器为「打开模型」「新建工程 — 选择模型」「网格模型 (*.obj)」。拾取详情、复制详情、帮助 / 关于 / 数据精度弹窗里不再有 OBJ 字面；例如「独立点元（p）」「网格顶点（v）」「顶点 v…（0 基内部索引 …）」「模型面 / 顶点 / 线段索引(1基)」「原模型多边形边界边」。树节点的副标题是「网格模型 · 统计」。内部文件名 / IPC / worker 名仍为实现标识，不在界面显示。当前实际导入器仍只接受 `.obj`（文案说明当前支持的模型格式为 .obj；STL / OFF / OSG 导入未在本轮实现）。
- E2E 新增可见文字扫描：加载模型后 `document.body.innerText`（大小写敏感匹配大写 `OBJ`，避免误伤 `.obj` 扩展名）与所有 `[title]/[aria-label]` 均不再出现旧 OBJ 称谓；欢迎页 / 文件菜单无「载入示例」，`#btn-welcome-sample` 不存在。

### 20.2 文件树悬停文件名与文字收束

- `renderTree()` 在 `.tree-model` 与 `.tree-row` 上设置 `title="${escapeAttr(model.name)}"`（模型 basename 含扩展名的完整文件名），删除旧的 `title="单击选择 · 双击聚焦此模型"`；展开子行没有自己的 title 时会继承该完整文件名，眼睛 / 移除等按钮仍保留各自的操作提示。模型副标题从 `OBJ · …` 改为 `网格模型 · …`。
- 溢出修复：`.tree-model` 增 `min-width:0; overflow:hidden`；`.tree-row` / `.model-label` / `.tree-kids` / `.tree-objects` 加 `min-width:0` 与裁切；`.tree-kids` 左右边距从 23/6 调为 18/4、gap 6→4；`.tree-sub-row > span:not(.tree-sub-count)` 与 `.tree-object-name` 具备 `flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`；`.tree-sub-count` 固定不收缩、最多 55% 宽度并省略；`.tree-object-count` 最多 52% 并省略；`.model-sub` 加 `max-width:100%`。这解决展开详情 / 对象行右侧统计在窄栏被节点内边界截断的问题，同时长文件名主标题保留省略号而非溢出。E2E 用 40+ 字符的中英混合长文件名、缩窄到 1240px（左侧 224px 媒体查询）检查所有子元素都落在 `.tree-model` 边界内、面板无横向滚动、标题 / 子标签 computed `text-overflow:ellipsis`。

### 20.3 自定义 RGB 色卡窗口

- HTML 新增独立 `#color-picker-backdrop`（z-index 650，独立于通用 modal）：`.cp-header`（标题 + 上下文）、`#cp-sv`（饱和度 / 明度色域 + `#cp-sv-knob`）、`#cp-hue`、`#cp-preview` / `#cp-preview-old`（新 / 当前）、`#cp-r/#cp-g/#cp-b`（0–255）、`#cp-hex`（#RRGGBB）、`#cp-card-grid`（18 个色卡）、`#cp-cancel/#cp-ok`。`COLOR_CARDS` 是 18 个中性 + 彩色预设。
- 纯函数 `rgbFromHex / hexFromRgb / rgbToHsv / hsvToRgb` 做转换。`colorPicker: {target:'model'|'background', original, hsv}` 与 `colorPickerReturnFocus`。`syncColorPickerUi()` 更新色域背景 `--cp-hue`、knob 的 left/top、色相条、双预览、RGB / HEX 字段及活动色卡；`cp-hue` / 色域 pointerdown+move 拖动 / 数字输入 / HEX 输入（6 位即时、3 位在 change 展开）/ 色卡点击都同步所有表示。数值字段聚焦时只跳过重写该字段，blur 时归一化；`bindColorPicker()` 一次绑定。
- 入口：`initSwatches()` 给模型颜色与检查器背景色卡后各追加一个 `.swatch.color-custom`（conic 彩色圆 + palette 图标）；分别调用 `openColorPicker('model')` / `openColorPicker('background')`。工具栏背景浮层的 `custom-bg-row` 改成 `#btn-bg-custom` 按钮（去掉原生 `<input type=color>`），同样打开取色窗口并关闭浮层。当前颜色不是预设时，自定义色块加 `.active` 环；预设激活逻辑照旧。
- 取色确定后分别调用 `setActiveModelColor(hex)`（仅当前视口 → `display.colors.set(modelId, hex)`）或 `setBackground(hex)`（当前 pane 背景并持久偏好）；取消 / Esc / 点击遮罩不改颜色。`onKeyDown` 最顶部先处理取色窗口 Escape（即使焦点在输入框）；打开时禁止其它全局快捷键。取色窗口与模型 / 视口背景都按当前活动视口作用。E2E 覆盖 RGB、色卡、色相条 + 色域拖动、HEX、确定 / 取消、背景浅色类、自定义色块激活、输入框内 Esc。

### 20.4 检查器底部与右键解锁

- 删除 `index.html` 中 `.load-meta` 整块（`#stat-load` / `#stat-size`）、`renderModelInfo()` 对两者的所有写入与空态字段、以及 `.load-meta` CSS。右侧模型卡片现在结束在包围盒尺寸；不再显示载入 / 解析耗时或文件大小。
- `finishPointer` 在 `!d.moved && d.button === 2` 时若 `state.locked` 则调用 `unlockSelection()`；`d.moved` 的右键拖动仍按 `pan` 处理并返回（不清锁）。单击空处的既有 `handleViewportSelection(null)` 也仍会解锁。`pick-empty` 提示改为「悬停读取，单击锁定，Esc 或右键单击解除」；快捷键弹窗加入「右键单击（已锁定时）→ 解除拾取锁定」。E2E 在锁定时检查右键单击 / Esc 解锁、以及锁定状态下右键拖动平移后仍保持锁定再用「解除锁定」按钮清除。

### 20.5 NSIS 安装包与 GitHub Release

- `package.json`：`win.target` 增加 `nsis`（x64）并保留 `portable`；移除全局 `artifactName`，改为 `nsis.artifactName = "MeshView-Studio-${version}-${arch}-setup.${ext}"` 与 `portable.artifactName = "...-portable.${ext}"`。`nsis` 配置为 `oneClick:false`、`perMachine:false`、`allowToChangeInstallationDirectory:true`、创建桌面 / 开始菜单快捷方式、`runAfterFinish:true`、`deleteAppDataOnUninstall:false`、界面语言 `2052`（简体中文）。新增 `npm run pack:installer`（build 后 `electron-builder --win nsis`）；既有 `pack:fast` / `pack:portable` 语义不变。
- v0.5.0 的 NSIS 产物：`release/MeshView-Studio-0.5.0-x64-setup.exe`（约 102 MB，公共 Release 附件）。本轮测试以 `/S /D=<test-results\installed-r5>` 静默安装到临时目录，安装器退出码 0，检查 `MeshView Studio.exe` 的 ProductVersion = 0.5.0.0，并实测安装后的应用可经 CDP 启动且加载到新界面（版本 0.5.0、自定义 RGB、无示例按钮、打开标签为「打开模型」）；快捷方式与 HKCU Uninstall 项存在，卸载器 `/S` 退出 0 后安装目录、快捷方式与卸载项均无残留。测试路径与临时 profile 已清理；未签名的安装包由 Windows SmartScreen 提示“未知发布者”属于预期。
- 公共仓库 `https://github.com/iNewman64/MeshViewStudio`（`main` 分支，基线 / Release 标签 `v0.5.0`）。GitHub Release 附件由 `gh release create` 上传：NSIS 安装包为主推荐，同时附带免安装快速 ZIP、单文件便携版与 `SHA256SUMS.txt`。应用代码仓库不纳入 `release/`（大体积二进制被 `.gitignore` 排除），分发以 GitHub Releases 为准；README 的安装版 / ZIP / 便携版下载链接指向 `releases/latest/download/...`。
