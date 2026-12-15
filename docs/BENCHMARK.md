# 百万三角面性能基准

测试脚本：[scripts/bench.mjs](../scripts/bench.mjs)  
原始结果：[benchmark.json](reports/benchmark.json) · [运行日志](reports/benchmark.log)  
测试日期：2026-12-15（Asia/Shanghai）

## 环境与数据

| 项 | 值 |
| --- | --- |
| 操作系统 | Windows 10.0.19042，x64 |
| 浏览器 | Chrome 120 Headless（Playwright-core 驱动） |
| GPU / 后端 | NVIDIA GeForce RTX 3090 · ANGLE Direct3D 11（`Direct3D11 vs_5_0 ps_5_0`）· WebGL 2.0 |
| 视口 | 866 × 785 CSS px（完整 1460 × 930 应用窗口，默认左右面板展开，DPR = 1） |
| 基准文件 | `.benchmark-cache/million-grid.obj`（28.5 MB，由生成脚本创建，不随包分发） |
| 顶点 / 四边形 / 三角面 | 502,681 / 501,264 / **1,002,528** |
| 网格构成 | 规则 708 × 708 高度场，每格 2 个三角片，Z 为多频正弦叠加；连续光滑，适合观察旋转与缩放时的拓扑 / 着色变化 |

生成命令：

```powershell
node scripts/generate-fixtures.mjs --big
npm run bench
```

`npm run bench` 在缺少基准文件时会自动生成它，并在 4181 端口启动独立的 Vite Preview。

## 测量方法

- **载入**：从 Playwright `setInputFiles` 开始，到 `MeshBuffers` 解析、首次 GPU 上传与首帧绘制完成、加载卡片关闭为止（墙钟）；应用内部计时 `model.loadMs` 使用 `performance.now()` 记录同一语义。
- **解析耗时**：解析 Worker 的 `parseObj()` 调用时间，不含文件读取、GPU 与 BVH。
- **BVH**：首帧展示后再等待 `status-bvh = 就绪` 的墙钟时间；由独立 Worker 在后台构建，不阻塞首帧。
- **帧节奏**：在页面里连续记录 `requestAnimationFrame` 时间戳；丢弃启动 / 收尾的 2 帧后计算平均间隔、p95、最大值与 `1000 / avg`。动作由真实鼠标事件驱动：左键拖动转台、右键拖动平移、滚轮缩放；每个 move 之间间隔约 18–20 ms，模拟持续手势。
- **CPU 提交耗时**：`MeshRenderer.render()` 调用前后的 `performance.now()` 差，只包含 JS 侧状态、uniform 与 draw call 提交；GPU 执行是异步的，因此它不能当作真实 GPU 帧时间。
- 100 万三角面与 60 Hz rAF 下页面保持流畅；headless Chrome 的合成器在个别时段未限 60 Hz，因此平移阶段读到 120 Hz；报告中保留原始读数，不做人为截断。

## 结果

### 载入与后台索引

| 指标 | 实测 |
| --- | ---: |
| 选择文件 → 加载卡关闭（墙钟） | **785.4 ms** |
| 应用内端到端（`model.loadMs`） | **715.3 ms** |
| Worker 纯 OBJ 解析 | **625.4 ms** |
| 首帧后 BVH 异步构建 | **423.9 ms** |
| 文件大小 | 28.5 MB |
| 端到端吞吐（解析 + 上传 + 首帧） | 约 1.40 M 三角面 / 秒，1.60 M 顶点 / 秒 |

交互在首帧到达时即可开始；BVH 就绪前，状态栏会显示“拾取索引 构建中”。对 100 万三角面的面拾取在 BVH 就绪后可用；顶点 / 线段分桶在首次进入相应模式时按当前视图建立。

### 交互帧节奏

| 模式 / 手势 | rAF 帧数 | 平均间隔 | p95 | 最大 | 平均 FPS |
| --- | ---: | ---: | ---: | ---: | ---: |
| 光滑 · 左键拖动旋转 | 116 | 16.67 ms | 16.7 ms | 16.8 ms | **60.00** |
| 光滑 · 右键拖动平移 | 134 | 8.33 ms | 16.7 ms | 16.8 ms | **120.02**（无头合成器读数） |
| 光滑 · 连续滚轮缩放 | 101 | 16.67 ms | 16.8 ms | 16.8 ms | **60.00** |
| 线框 · 左键拖动旋转（预热后） | 95 | 16.67 ms | 16.8 ms | 16.8 ms | **60.00** |

### 绘制统计

| 样式 | draw calls / 帧 | 三角面 | 线元采样 | JS 提交 |
| --- | ---: | ---: | ---: | ---: |
| 光滑 | 2（背景 + 曲面） | 1,002,528 | 0 | 0.2 ms |
| 线框（预热后） | 3（背景 + 深度预通道 + 边） | 1,002,528 | 3,007,584 条边（2 端点 / 边） | 报告取整 < 0.01 ms |
| 线框首次切换 | +1 | — | 构建 6,015,168 个 Uint32 边索引并上传 | 首帧 `renderMs = 24.8 ms`（一次性） |

> 说明：线框边 IBO 包含 6 × 1,002,528 = 6,015,168 个 Uint32；`lastStats.lines` 按线段数计为 3,007,584。首次切换的 24.8 ms 主要花在生成边索引 + `bufferData` 上传。预热后 60 fps 的持续旋转读数是本基准要求的核心指标。

## 解读

- **首屏优先**：BVH 构建 424 ms 被放在首帧之后。即使尚未建完，用户已经可以旋转 / 缩放；状态栏与拾取卡片会如实反映索引状态。
- **单帧成本极低**：百万面片光滑模式每帧只有 2 次 draw call；27 项误差自由乘积 / 顶点的 double-single 变换全部在 GPU 顶点阶段并行完成，CPU 几乎不参与逐顶点计算。
- **真实 GPU 上的上限**：60 fps 是当前无头浏览器的 rAF 上限（平移阶段说明了这一点）。以 RTX 3090 的余量，百万面片远未触顶；集成显卡 / 4K 屏幕的实测需要单独运行本脚本。
- **软件 GPU**：SwiftShader 的渲染正确性通过完整 E2E（57/57），但它是 CPU 光栅化，不用于性能结论。
- **测试数据差异**：本基准文件的坐标只有 6 位小数，解析主要走快速数字路径；真实 testdata 中常见的 16–19 位小数坐标会触发更多原生浮点解析。实测 `VisualParts/visualTerrMesh_39.obj`（33,183 三角面，2.36 MB）端到端 181 ms、其中解析 142 ms，可视作长小数场景的一个样本。

## 真实项目测试数据冒烟结果（只读）

通过 `setInputFiles` 在浏览器端依次打开以下用户指定目录中的文件，全部无解析警告：

| 文件（相对 `gtest_data/testdata/`） | 顶点 | 三角面 | 应用内端到端 |
| --- | ---: | ---: | ---: |
| `VisualParts/bunny.obj` | 6,002 | 12,000 | 77 ms |
| `VisualParts/foldFaceMesh.obj` | 8 | 6 | 31 ms |
| `VisualParts/cacle.obj` | 42 | 40 | 27 ms |
| `VisualParts/twofacets.obj` | 4 | 2 | 26 ms |
| `VisualParts/visualTerrMesh_39.obj` | 16,799 | 33,183 | 181 ms |

（小于 100 ms 的端到端时间包含固定约 25–35 ms 的模型注册、BVH Worker 启动与首帧调度开销。）

## 复现与变体

```powershell
# 硬件后端（Windows 自动优先 D3D11）
npm run bench

# 软件光栅（仅验证兼容性）
$env:MESHVIEW_GPU = 'swiftshader'; npm run bench

# 换用其它浏览器可执行文件
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'; npm run bench
```

`test-results/benchmark.json`（归档副本：[docs/reports/benchmark.json](reports/benchmark.json)）包含本页所有值的完整机器可读版本（含每次手势的帧数、最大值与错误列表）。

## 已知影响性能的因素

1. **DPR > 1**：更高像素率主要影响片元填充（高光、法线、线），对顶点阶段影响较小；应用把 DPR 上限设为 2。
2. **首次功能预热**：首次进入线框、首次进入顶点模式（建立每视图分桶）、首次面拾取（等待 BVH）各有一次性的准备成本，不进入稳定交互帧。
3. **可见性 / 模型增删**：改变可见集合会触发场景归一化单位变化，需要重传顶点 VBO；索引与 BVH 不重建。
4. **文件读取 / IPC**：打包应用中文件经主进程读入后交给 Worker；冷缓存的磁盘读取时间不在解析计时内。
5. **超大规模非索引模型**：如果 OBJ 顶点几乎不共享（每三角片独立顶点），显存与顶点处理量按 3 倍顶点数增长；当前基准的网格是索引共享的规则曲面，是更典型的三角网格。
