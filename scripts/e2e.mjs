// End-to-end acceptance test against the built web bundle in headless Chrome.
// Covers mesh primitives, styles, picking, locking, menus, background, 1e-8 sheets and
// 10-decimal precision. Run `npm run build` then `npm run test:e2e`.
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  SAMPLES,
  TEST_RESULTS,
  ensureDir,
  launchBrowser,
  startPreview,
  stopPreview,
  waitForBvhReady,
  waitForModelLoaded,
  waitForSampleOrModel,
} from './lib/harness.mjs';

ensureDir(path.join(TEST_RESULTS, 'e2e'));
const server = await startPreview(Number(process.env.MESHVIEW_TEST_PORT) || 4182);
let browser;
const results = [];
const pageErrors = [];
const consoleErrors = [];
let currentSection = 'setup';

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ section: currentSection, name, ok, detail: ok ? '' : detail });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) process.exitCode = 1;
}

function section(name) {
  currentSection = name;
  console.log(`\n[${name}]`);
}

async function freshPage(context) {
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(`${currentSection}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`${currentSection}: ${m.text()}`);
  });
  await page.goto(server.url, { waitUntil: 'networkidle' });
  // Every acceptance section starts from clean default display / pick preferences. The
  // settings still persist within each page (and in real use across windows), this only
  // avoids one section's style / pick-mode leaking into the next independent scenario.
  await page.evaluate(() => localStorage.removeItem('meshview.prefs.v1'));
  await page.reload({ waitUntil: 'networkidle' });
  await waitForSampleOrModel(page);
  return page;
}

async function pickAtLocal(page, x, y) {
  return page.evaluate(([px, py]) => window.__meshview.pickAtLocal(px, py), [x, y]);
}

async function surfacePatchStats(page) {
  return page.evaluate(() => {
    const c = document.getElementById('viewport');
    const gl = c.getContext('webgl2');
    const w = 96;
    const h = 64;
    const x0 = Math.floor((c.width - w) / 2);
    const y0 = Math.floor((c.height - h) / 2);
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let bright = 0;
    let dark = 0;
    for (let i = 0; i < w * h; i++) {
      const r = buf[i * 4];
      const g = buf[i * 4 + 1];
      const b = buf[i * 4 + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (r > 120 && g > 90 && lum > 95) bright++;
      else if (lum < 70) dark++;
    }
    return { bright, dark, total: w * h, brightFraction: bright / (w * h), darkFraction: dark / (w * h) };
  });
}

try {
  browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: 1460, height: 930 },
    deviceScaleFactor: 1,
    permissions: ['clipboard-read', 'clipboard-write'],
  });

  // ── 1. Welcome + model load + normal picking ──────────────────────────────
  section('欢迎页、模型载入与拾取');
  let page = await freshPage(context);
  check('欢迎页显示', await page.locator('#welcome').isVisible());
  const welcomeCopy = await page.locator('#welcome').innerText();
  check(
    '欢迎页文案精简、无装饰性标签',
    !/每一处细节|PRECISION MESH|Float64|GPU 局部原点/.test(welcomeCopy) && welcomeCopy.includes('未打开模型') && welcomeCopy.length < 110,
    welcomeCopy,
  );
  const removedChrome = await page.evaluate(() => ({
    gpuChip: Boolean(document.getElementById('gpu-chip')),
    tips: Boolean(document.querySelector('.tips-section')),
    footnote: Boolean(document.querySelector('.inspector-footnote')),
    lightingHint: Boolean(document.getElementById('lighting-hint')),
    leftFooter: Boolean(document.querySelector('.left-footer')),
    menuHint: Boolean(document.querySelector('.menubar-hint')),
  }));
  check('移除顶部 WebGL 2 徽标、操作速览、精度脚注等冗余区块', Object.values(removedChrome).every((v) => !v), JSON.stringify(removedChrome));
  check('WebGL 2 初始化成功', await page.evaluate(() => document.getElementById('modal-backdrop').hidden));
  check(
    '渲染器信息存在',
    (await page.evaluate(() => document.getElementById('status-renderer').title)).length > 5,
  );
  await page.locator('.menu-root[data-menu="file"] .menu-trigger').click();
  const initialFileMenu = await page.locator('.menu-root[data-menu="file"] .menu-pop').innerText();
  await page.keyboard.press('Escape');
  check(
    '无效的「载入示例」入口已删除（欢迎页与文件菜单）',
    !welcomeCopy.includes('载入示例') &&
      !initialFileMenu.includes('载入示例') &&
      (await page.locator('#btn-welcome-sample').count()) === 0,
    JSON.stringify({ welcomeCopy, initialFileMenu }),
  );
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  let state = await page.evaluate(() => window.__meshview.getState());
  check('模型文件载入', state.models.length === 1 && state.models[0].triangles === 14336, JSON.stringify(state.models));
  check('默认光滑样式', state.style === 'smooth');
  check(
    '检查器底部载入耗时 / 文件大小行已删除',
    await page.evaluate(() => !document.querySelector('.load-meta') && !document.getElementById('stat-load') && !document.getElementById('stat-size')),
  );
  const uiCopyAudit = await page.evaluate(() => {
    const visibleText = document.body.innerText;
    const attrs = [...document.querySelectorAll('[title],[aria-label]')].flatMap((el) => [
      el.getAttribute('title') ?? '',
      el.getAttribute('aria-label') ?? '',
    ]);
    // File extensions are lowercase `.obj`; only the old OBJ acronym is being audited.
    const hits = [...(visibleText.match(/OBJ/g) ?? [])];
    const attrHits = attrs.filter((s) => /OBJ/.test(s));
    return { visibleObjCount: hits.length, attrHits: attrHits.slice(0, 5) };
  });
  check(
    '界面可见文字与提示不再出现 OBJ，改为通用的模型 / 网格模型',
    uiCopyAudit.visibleObjCount === 0 && uiCopyAudit.attrHits.length === 0,
    JSON.stringify(uiCopyAudit),
  );
  const canvasBox = await page.locator('#viewport').boundingBox();
  const cx = canvasBox.x + canvasBox.width * 0.5;
  const cy = canvasBox.y + canvasBox.height * 0.5;
  await page.mouse.move(cx, cy);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face', null, { timeout: 10_000 });
  const hover = await page.evaluate(() => window.__meshview.getState().hover);
  const coords = await page.locator('#pick-x').textContent();
  check('悬停拾取到四边面', hover.kind === 'face' && hover.polygonSize === 4, JSON.stringify(hover).slice(0, 200));
  check('坐标默认 10 位小数', /^[−-]?\d+\.\d{10}$/.test(coords), coords);
  const pickFonts = await page.evaluate(() => ({
    x: parseFloat(getComputedStyle(document.getElementById('pick-x')).fontSize),
    kind: parseFloat(getComputedStyle(document.getElementById('pick-kind')).fontSize),
    model: parseFloat(getComputedStyle(document.getElementById('pick-model')).fontSize),
    label: parseFloat(getComputedStyle(document.querySelector('.coord-label')).fontSize),
    sub: parseFloat(getComputedStyle(document.querySelector('#pick-sub .sub-row code')).fontSize),
    empty: parseFloat(getComputedStyle(document.getElementById('pick-empty')).fontSize),
  }));
  check('拾取信息文字层级已放大', pickFonts.x >= 12 && pickFonts.kind >= 12 && pickFonts.model >= 11 && pickFonts.label >= 11 && pickFonts.sub >= 11 && pickFonts.empty >= 12, JSON.stringify(pickFonts));
  const pickText = await page.locator('#pick-sub').innerText();
  check('检查器显示法向/质心/面积/拓扑', ['法向', '质心', '面积', '拓扑'].every((t) => pickText.includes(t)));
  await page.mouse.click(cx, cy);
  await page.waitForFunction(() => Boolean(window.__meshview.getState().locked));
  state = await page.evaluate(() => window.__meshview.getState());
  check('单击锁定面片', state.locked.kind === 'face' && state.locked.faceIndex === hover.faceIndex);
  check('锁定标记可见', await page.evaluate(() => !document.getElementById('marker-locked').hidden && document.getElementById('marker-label').textContent.includes('已锁定')));
  check('锁定状态徽标', (await page.locator('#pick-state-text').textContent()).includes('已锁定'));
  await page.locator('#btn-copy-coords').click();
  await page.waitForTimeout(120);
  const clipboard = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n').trim();
  check('复制拾取坐标', /^X: .+\nY: .+\nZ: .+$/s.test(clipboard) && clipboard.split('\n')[0].split('.')[1].length === 10, clipboard);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.__meshview.getState().locked);
  check('Esc 解除锁定', !(await page.locator('#pick-detail').isVisible()));
  await page.mouse.click(cx, cy);
  await page.waitForFunction(() => Boolean(window.__meshview.getState().locked));
  await page.mouse.click(cx, cy, { button: 'right' });
  await page.waitForFunction(() => !window.__meshview.getState().locked);
  check('锁定拾取后鼠标右键单击解除锁定', !(await page.evaluate(() => Boolean(window.__meshview.getState().locked))));
  await page.mouse.click(cx, cy);
  await page.waitForFunction(() => Boolean(window.__meshview.getState().locked));
  const targetBeforeRightDrag = await page.evaluate(() => window.__meshview.getDebug().camera.target);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(cx + 40, cy + 12, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(220);
  const afterRightDragLocked = await page.evaluate(() => ({
    locked: Boolean(window.__meshview.getState().locked),
    target: window.__meshview.getDebug().camera.target,
  }));
  check(
    '右键拖动仍为平移且不会解除锁定',
    afterRightDragLocked.locked &&
      Math.hypot(
        afterRightDragLocked.target[0] - targetBeforeRightDrag[0],
        afterRightDragLocked.target[1] - targetBeforeRightDrag[1],
        afterRightDragLocked.target[2] - targetBeforeRightDrag[2],
      ) > 0.01,
    JSON.stringify({ before: targetBeforeRightDrag, after: afterRightDragLocked }),
  );
  await page.locator('#btn-unlock').click();
  await page.waitForFunction(() => !window.__meshview.getState().locked);
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '01-sample-smooth.png') });

  // ── 2. Display controls ──────────────────────────────────────────────────
  section('显示样式、叠加、背景与面板');
  await page.locator('.tool-mode[data-style="flat"]').click();
  await page.waitForTimeout(150);
  check('渲染样式切换', (await page.evaluate(() => window.__meshview.getState().style)) === 'flat');
  check('渲染模式按钮 active', await page.locator('.tool-mode[data-style="flat"]').evaluate((el) => el.classList.contains('active')));
  await page.locator('.tool-mode[data-style="wireframe"]').click();
  await page.waitForTimeout(450);
  state = await page.evaluate(() => window.__meshview.getState());
  check('线框样式绘制四边形边界（不含内部三角剖分对角线）', state.style === 'wireframe' && state.lastStats.lines === 7168 * 4 && state.lastStats.triangles === 14336, JSON.stringify(state.lastStats));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '02-wireframe.png') });
  await page.locator('.tool-mode[data-style="smooth"]').click();
  await page.locator('#btn-overlay').click();
  await page.waitForTimeout(300);
  state = await page.evaluate(() => window.__meshview.getState());
  check('叠加线框开关', state.wireOverlay === true && state.lastStats.lines > 0);
  check('工具栏显示叠加状态', await page.locator('#btn-overlay').evaluate(b => b.classList.contains('active')));
  await page.locator('#btn-overlay').click();
  await page.locator('#btn-grid').click();
  check('参考网格开关', (await page.evaluate(() => window.__meshview.getState().showGrid)) === false);
  await page.locator('#btn-grid').click();
  await page.locator('#btn-backlight').click();
  check('背面补光开关', (await page.evaluate(() => window.__meshview.getState().backlight)) === false);
  await page.locator('#btn-backlight').click();
  await page.locator('#bg-swatches .swatch[data-color="#e9e6df"]').click();
  await page.waitForTimeout(200);
  check('背景切换为纸白', (await page.evaluate(() => window.__meshview.getState().backgroundColor)) === '#e9e6df');
  check('背景色十六进制读数', (await page.locator('#bg-swatches .active').getAttribute('data-color')) === '#e9e6df');
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '03-paper-background.png') });
  await page.locator('#bg-swatches .swatch[data-color="#171d27"]').click();
  const widthBefore = (await page.locator('#viewport').boundingBox()).width;
  await page.locator('#btn-left').click();
  await page.waitForTimeout(250);
  const widthAfter = (await page.locator('#viewport').boundingBox()).width;
  check('隐藏左侧工作区扩展视口', widthAfter > widthBefore + 100 && (await page.locator('#workspace').evaluate((el) => el.classList.contains('hide-left'))), `${widthBefore} → ${widthAfter}`);
  await page.locator('#btn-left').click();
  await page.waitForTimeout(200);
  check('恢复左侧工作区', (await page.locator('#left-panel').isVisible()) && (await page.locator('#viewport').boundingBox()).width < widthAfter - 100);

  // ── 3. Menus + modal + screenshot download ───────────────────────────────
  section('菜单、质量审核入口与快照导出');
  await page.locator('.menu-root[data-menu="edit"] .menu-trigger').click();
  const editMenu = page.locator('.menu-root[data-menu="edit"] .menu-pop');
  check('编辑菜单只保留可用功能', await editMenu.locator('.menu-item').count() === 3 && !(await editMenu.innerText()).includes('预留'));
  await page.keyboard.press('Escape');
  await page.locator('.menu-root[data-menu="mesh"] .menu-trigger').click();
  const meshMenu = page.locator('.menu-root[data-menu="mesh"] .menu-pop');
  check('网格菜单提供三个审核功能', (await meshMenu.locator('[data-action^="audit:"]:enabled').count()) === 3);
  await page.keyboard.press('Escape');
  await page.locator('.menu-root[data-menu="help"] .menu-trigger').click();
  await page.locator('.menu-root[data-menu="help"] .menu-item[data-action="showAbout"]').click();
  await page.waitForFunction(() => !document.getElementById('modal-backdrop').hidden);
  check('关于窗口打开', (await page.locator('#modal-body').innerText()).includes('MeshView Studio') || (await page.locator('#modal-body').innerText()).includes('高精度'));
  await page.locator('#modal-close').click();
  check('关于窗口关闭', await page.evaluate(() => document.getElementById('modal-backdrop').hidden));
  const downloadPromise = page.waitForEvent('download', { timeout: 15_000 });
  await page.locator('#btn-screenshot').click();
  const download = await downloadPromise;
  const exportPath = path.join(TEST_RESULTS, 'e2e', 'export.png');
  await download.saveAs(exportPath);
  check('PNG 视图快照导出', /\.png$/i.test(download.suggestedFilename()) && fs.statSync(exportPath).size > 10_000, download.suggestedFilename());

// ── 4. Mixed mesh primitives + polygon/line/point picking ───────────────
  section('混合模型：凹多边形、线段、点元与树');
  await page.close();
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'mixed-primitives.obj'));
  await waitForModelLoaded(page, 1);
  await waitForBvhReady(page);
  await page.waitForTimeout(200);
  state = await page.evaluate(() => window.__meshview.getState());
  const mixedId = state.models[0]?.id;
  check('混合模型载入', state.models.length === 1 && state.models[0].name === 'mixed-primitives.obj' && state.models[0].vertices === 12, JSON.stringify(state.models));
  const stats = await page.evaluate(() => ['stat-v', 'stat-max-edges', 'stat-face', 'stat-lines', 'stat-points', 'stat-mat'].map((id) => document.getElementById(id).textContent));
  check('混合图元统计（顶点 / 最大边数 / 多边形 / 线段 / 点元）', JSON.stringify(stats.slice(0, 5)) === JSON.stringify(['12', '8', '1', '6', '12']), JSON.stringify(stats));
  const treeText = await page.locator('#file-tree').innerText();
  check('混合模型只显示文件名和类型', treeText.trim() === 'mixed-primitives.obj\n多边形网格 / 线段 / 点云', treeText);

  await page.locator('#pick-modes button[data-pick="face"]').click();
  let target = null;
  const box2 = await page.locator('#viewport').boundingBox();
  outerFace: for (let ly = 200; ly <= 720; ly += 24) {
    for (let lx = 300; lx <= 860; lx += 24) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.modelId === mixedId && info.kind === 'face') {
        target = { lx, ly, info };
        break outerFace;
      }
    }
  }
  check('命中凹 8 边形', Boolean(target) && target.info.faceIndex === 0 && target.info.polygonSize === 8, JSON.stringify(target?.info).slice(0, 200));
  await page.mouse.move(box2.x + target.lx, box2.y + target.ly);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  await page.mouse.click(box2.x + target.lx, box2.y + target.ly);
  await page.waitForFunction(() => window.__meshview.getState().locked?.kind === 'face');
  check('单击锁定凹多边形', (await page.locator('#pick-kind').textContent()) === '面片 #1');
  check('面顶点坐标明细 8 行', (await page.locator('#pick-vertices .vertex-line').count()) === 8);
  check('凹多边形面积正确', Math.abs((await page.evaluate(() => window.__meshview.getState().locked.area)) - 5.6025) < 1e-9);
  await page.locator('#pick-vertex-details summary').click();
  check('展开面顶点坐标', (await page.locator('#pick-vertex-details').getAttribute('open')) !== null);
  await page.locator('#btn-unlock').click();
  await page.locator('#pick-modes button[data-pick="line"]').click();
  let lineTarget = null;
  outerLine: for (let ly = 160; ly <= 740; ly += 20) {
    for (let lx = 200; lx <= 900; lx += 20) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.modelId === mixedId && info.kind === 'line') {
        lineTarget = { lx, ly, info };
        break outerLine;
      }
    }
  }
  check('线段拾取可用', Boolean(lineTarget), 'no line target');
  if (lineTarget) {
    await page.mouse.move(box2.x + lineTarget.lx, box2.y + lineTarget.ly);
    await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'line');
    await page.mouse.click(box2.x + lineTarget.lx, box2.y + lineTarget.ly);
    await page.waitForFunction(() => window.__meshview.getState().locked?.kind === 'line');
    check('锁定线段并显示端点/长度', (await page.locator('#pick-kind').textContent()).startsWith('线段') && (await page.locator('#pick-sub').innerText()).includes('端点'));
    await page.keyboard.press('Escape');
  }
  await page.locator('#pick-modes button[data-pick="vertex"]').click();
  let vertexTarget = null;
  outerVertex: for (let ly = 160; ly <= 740; ly += 16) {
    for (let lx = 200; lx <= 900; lx += 16) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.modelId === mixedId && info.kind === 'vertex' && info.standalonePoint) {
        vertexTarget = { lx, ly, info };
        break outerVertex;
      }
    }
  }
  check('顶点 / 点元拾取可用', Boolean(vertexTarget), 'no standalone point target');
  if (vertexTarget) {
    await page.mouse.move(box2.x + vertexTarget.lx, box2.y + vertexTarget.ly);
    await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'vertex');
    const h = await page.evaluate(() => window.__meshview.getState().hover);
    check('拾取点元读数有效', typeof h.vertexIndex === 'number' && (await page.locator('#pick-kind').textContent()).includes('点元'), JSON.stringify(h));
  }
  await page.locator('#pick-modes button[data-pick="auto"]').click();
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '04-mixed-primitives.png') });
  // Multi-model workspace: append a second file and confirm the tree and scene scale update.
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page, 2);
  const multi = await page.evaluate(() => ({
    names: window.__meshview.getState().models.map((m) => m.name),
    tree: document.getElementById('file-tree').innerText,
    count: document.getElementById('tree-count').textContent,
    title: document.getElementById('title-doc').textContent,
    noTips: !document.querySelector('.tips-section') && !document.querySelector('.left-footer'),
  }));
  check('多文件场景与文件树', multi.names.length === 2 && multi.count === '2' && multi.tree.includes('mixed-primitives.obj') && multi.tree.includes('torus-knot.obj') && multi.title.includes('未命名工程') && multi.noTips, JSON.stringify(multi).slice(0, 260));
  await page.close();

  // ── 5. Thin sheets at 1e-8 + huge coordinates + extreme zoom ─────────────
  section('1e-8 薄片、超大坐标与极端缩放');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'thin-sheets-1e-8.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(200);
  let best = null;
  for (let ly = 170; ly <= 560; ly += 12) {
    for (let lx = 250; lx <= 620; lx += 12) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.kind === 'face') {
        const lxv = info.point[0] - 1e9;
        const lyv = info.point[1] + 1e9;
        const score = Math.hypot(lxv - 1 / 3, lyv - 1 / 3);
        if (!best || score < best.score) best = { lx, ly, score, info };
      }
    }
  }
  // Refine around the coarse sample independently of the toolbar height.
  if (best) {
    const { lx: x, ly: y } = best;
    for (let ly = y - 6; ly <= y + 6; ly += 2) {
      for (let lx = x - 6; lx <= x + 6; lx += 2) {
        const info = await pickAtLocal(page, lx, ly);
        if (info?.kind !== 'face') continue;
        const score = Math.hypot(info.point[0] - 1e9 - 1 / 3, info.point[1] + 1e9 - 1 / 3);
        if (score < best.score) best = { lx, ly, score, info };
      }
    }
  }
  check('找到薄片内部采样点', Boolean(best) && best.score < 0.03, JSON.stringify(best && { score: best.score, info: best.info }));
  const box3 = await page.locator('#viewport').boundingBox();
  await page.mouse.move(box3.x + best.lx, box3.y + best.ly);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  check('俯视命中上层薄片（z = 1e-8）', (await page.locator('#pick-z').textContent()) === '0.0000000100', await page.locator('#pick-z').textContent());
  check('超大 XY 坐标精确到 10 位', /^1000000000\.\d{10}$/.test(await page.locator('#pick-x').textContent()), await page.locator('#pick-x').textContent());
  const zoomPoints = [5, 10, 15, 20, 25, 30, 35, 40, 45];
  let badZoomPixels = 0;
  let zoomLog = [];
  for (let i = 1; i <= 45; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(21);
    if (zoomPoints.includes(i)) {
      await page.waitForTimeout(90);
      const r = await page.evaluate(([lx, ly]) => {
        const c = document.getElementById('viewport');
        const gl = c.getContext('webgl2');
        const p = new Uint8Array(4);
        gl.readPixels(lx, c.height - 1 - ly, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
        const h = window.__meshview.getState().hover;
        const d = window.__meshview.getDebug();
        return {
          pixel: [...p],
          point: h?.point ?? null,
          zText: document.getElementById('pick-z').textContent,
          distance: d.camera.distance,
          near: d.camera.near,
          target: d.camera.target,
        };
      }, [best.lx, best.ly]);
      zoomLog.push({ step: i, distance: r.distance, pixel: r.pixel[0], point: r.point, zText: r.zText });
      if (!(r.pixel[0] > 110 && r.pixel[1] > 85 && r.pixel[2] < 185)) badZoomPixels++;
      if (r.zText !== '0.0000000100') badZoomPixels++;
    }
  }
  const finalZoom = zoomLog[zoomLog.length - 1];
  check('连续 45 档滚轮深度缩放后仍绘制薄片', badZoomPixels === 0 && finalZoom && finalZoom.distance < 1e-5, JSON.stringify(zoomLog));
  check('缩放后拾取仍在同一薄片内部', finalZoom && finalZoom.point && finalZoom.zText === '0.0000000100' && Math.abs(finalZoom.point[0] - best.info.point[0]) < 0.002, JSON.stringify(finalZoom));
  check('深度缩放指标（相机距离）', finalZoom && finalZoom.distance < 1e-5, String(finalZoom?.distance));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '05-thin-sheet-deep-zoom.png') });
  await page.keyboard.press('r');
  await page.waitForTimeout(180);
  // Orbit below the plane and confirm the lower sheet (z = 0) becomes the visible layer.
  await page.mouse.move(box3.x + box3.width * 0.5, box3.y + box3.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box3.x + box3.width * 0.5, box3.y + box3.height * 0.5 - 330, { steps: 14 });
  await page.mouse.up();
  await page.waitForTimeout(350);
  let below = null;
  for (let ly = 130; ly <= 700 && !below; ly += 28) {
    for (let lx = 100; lx <= 780 && !below; lx += 28) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.kind === 'face' && Math.abs(info.point[2]) < 5e-9) below = { lx, ly, info };
    }
  }
  check('翻转视点后下层薄片可见', Boolean(below), 'no lower layer hit below');
  if (below) {
    await page.mouse.move(box3.x + below.lx, box3.y + below.ly);
    await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face', null, { timeout: 5000 });
    check('下层薄片拾取 z = 0', (await page.locator('#pick-z').textContent()) === '0.0000000000', await page.locator('#pick-z').textContent());
  }
  await page.close();

  // ── 6. Precision tetrahedron + decimal precision + copy ──────────────────
  section('极大坐标、10 / 12 位小数与复制');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'precision-tetra.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  const box4 = await page.locator('#viewport').boundingBox();
  await page.mouse.move(box4.x + box4.width * 0.5, box4.y + box4.height * 0.5);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  const expected10 = await page.evaluate(() => {
    const h = window.__meshview.getState().hover;
    return h.point.map((v) => v.toFixed(10));
  });
  const shown = await page.evaluate(() => ['pick-x', 'pick-y', 'pick-z'].map((id) => document.getElementById(id).textContent.replace('−', '-')));
  check('Float64 坐标按 10 位小数显示', JSON.stringify(shown) === JSON.stringify(expected10), JSON.stringify({ shown, expected10 }));
  check('包围盒最小坐标 10 位显示', /^\(123456789\.\d{10}, −98765432\.\d{10}, 0\.0000123456\)$/.test(await page.locator('#bbox-min').textContent()), await page.locator('#bbox-min').textContent());
  await page.mouse.click(box4.x + box4.width * 0.5, box4.y + box4.height * 0.5);
  await page.waitForFunction(() => Boolean(window.__meshview.getState().locked));
  await page.locator('#btn-set-digits').click();
  await page.waitForTimeout(100);
  const digitLabel = await page.locator('#btn-set-digits').textContent();
  const shown12 = await page.locator('#pick-x').textContent();
  check('坐标精度可切换至 12 位', digitLabel.includes('12') && /^[−-]?\d+\.\d{12}$/.test(shown12), `${digitLabel} / ${shown12}`);
  await page.locator('#btn-copy-coords').click();
  await page.waitForTimeout(100);
  const clip12 = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n').trim();
  check('剪贴板坐标保留 12 位小数', clip12.split('\n').every((line) => /^[XYZ]: -?\d+\.\d{12}$/.test(line)), clip12);
  await page.locator('#pick-vertex-details summary').click();
  check('展开面顶点坐标列表', (await page.locator('#pick-vertices .vertex-line').count()) >= 3);
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '06-precision-tetra.png') });
  await page.close();

  // ── 7. Backlight rules on a pair of opposite-winding triangles ───────────
  section('背面补光：反向面片几乎消失 / 明显较暗');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(ROOT, 'tests', 'fixtures', 'backface-pair.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(200);
  await page.locator('#view-presets button[data-preset="top"]').click();
  await page.waitForTimeout(350);
  const readBacklightPair = () =>
    page.evaluate(() => {
      const c = document.getElementById('viewport');
      const gl = c.getContext('webgl2');
      const rect = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const pts = [
        ['front', [-0.9, -0.26666666666666666, 0]],
        ['back', [0.9, -0.26666666666666666, 0]],
      ];
      const out = {};
      for (const [name, point] of pts) {
        const p = window.__meshview.projectPoint(point);
        const px = Math.max(0, Math.min(c.width - 1, Math.floor(p.x * dpr)));
        const py = Math.max(0, Math.min(c.height - 1, Math.floor((rect.height - p.y) * dpr)));
        const u = new Uint8Array(4);
        gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, u);
        out[name] = [...u];
      }
      const s = window.__meshview.getState();
      return { ...out, backlight: s.backlight, style: s.style };
    });
  const meanRgb = (p) => (p[0] + p[1] + p[2]) / 3;
  const backOn = await readBacklightPair();
  check('背面补光开启：反向面片明显较暗但仍可辨', backOn.backlight === true && backOn.style === 'smooth' && meanRgb(backOn.back) < meanRgb(backOn.front) * 0.65 && meanRgb(backOn.back) > 40, JSON.stringify({ front: backOn.front, back: backOn.back, meanFront: meanRgb(backOn.front), meanBack: meanRgb(backOn.back) }));
  await page.locator('#btn-backlight').click();
  await page.waitForTimeout(300);
  const backOff = await readBacklightPair();
  check('关闭背面补光：反向面片暗到几乎不可见', backOff.backlight === false && meanRgb(backOff.back) < 25 && meanRgb(backOff.back) < meanRgb(backOff.front) * 0.15, JSON.stringify({ front: backOff.front, back: backOff.back, meanFront: meanRgb(backOff.front), meanBack: meanRgb(backOff.back) }));
  check('背面补光关闭不改变正向面的明暗', Math.abs(meanRgb(backOff.front) - meanRgb(backOn.front)) <= 3, JSON.stringify({ on: backOn.front, off: backOff.front }));
  await page.locator('#btn-backlight').click();
  await page.locator('.tool-mode[data-style="flat"]').click();
  await page.waitForTimeout(250);
  const flatOn = await readBacklightPair();
  check('面法向渲染样式遵循相同规则', flatOn.style === 'flat' && flatOn.backlight === true && meanRgb(flatOn.back) < meanRgb(flatOn.front) * 0.65 && meanRgb(flatOn.back) > 35, JSON.stringify({ front: flatOn.front, back: flatOn.back }));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '07-backlight-pair.png') });
  await page.close();

  // ── 8. Mesh boundary edge picking and adjacent faces ──────────────────────
  section('网格边拾取与邻接面片信息');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(200);
  await page.locator('#pick-modes button[data-pick="line"]').click();
  await page.waitForTimeout(150);
  const boxE = await page.locator('#viewport').boundingBox();
  let edgeTarget = null;
  outerEdge: for (let ly = 140; ly <= 640; ly += 8) {
    for (let lx = 160; lx <= 700; lx += 8) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.kind === 'edge' && info.boundary) {
        edgeTarget = { lx, ly, info };
        break outerEdge;
      }
    }
  }
  check('线段模式命中网格面片边界', Boolean(edgeTarget) && edgeTarget.info.kind === 'edge' && edgeTarget.info.boundary === true, JSON.stringify(edgeTarget?.info).slice(0, 220));
  if (edgeTarget) {
    await page.mouse.move(boxE.x + edgeTarget.lx, boxE.y + edgeTarget.ly);
    await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'edge', null, { timeout: 5000 });
    const edgeHover = await page.evaluate(() => window.__meshview.getState().hover);
    check(
      '边界显示两个邻接原面片',
      edgeHover.adjacentFaces.length === 2 && edgeHover.adjacentFaces[0].faceIndex !== edgeHover.adjacentFaces[1].faceIndex && edgeHover.adjacentFaces.every((f) => f.polygonSize === 4 && f.area > 0),
      JSON.stringify(edgeHover.adjacentFaces).slice(0, 260),
    );
    await page.mouse.click(boxE.x + edgeTarget.lx, boxE.y + edgeTarget.ly);
    await page.waitForFunction(() => window.__meshview.getState().locked?.kind === 'edge');
    await page.waitForTimeout(160);
    const edgePanel = await page.locator('.pick-card').innerText();
  check('边界拾取面板显示类型与邻接面片摘要', edgePanel.includes('网格边') && edgePanel.includes('多边形边界边') && edgePanel.includes('2 个邻接面片') && edgePanel.includes('面 #') && edgePanel.includes('邻接'), edgePanel.slice(0, 500));
    await page.locator('#pick-vertex-details summary').click();
    await page.waitForTimeout(140);
    check('邻接面片详情列出两个面（法向 / 面积 / 质心）', (await page.locator('#pick-vertices .edge-face-line').count()) === 2 && (await page.locator('#pick-vertices').innerText()).includes('法向') && (await page.locator('#pick-vertices').innerText()).includes('面积') && (await page.locator('#pick-vertices').innerText()).includes('质心'));
    await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '08-mesh-edge.png') });
    await page.locator('#btn-unlock').click();
    await page.waitForTimeout(120);
  }
  const quadTopology = await page.evaluate(() => window.__meshview.getState().edgeTopologies[0]);
  check(
    '四边形网格边索引仅包含原始面片边界，三角剖分对角线不可拾取',
    Boolean(quadTopology) && quadTopology.edges === 14336 && quadTopology.boundaryEdges === quadTopology.edges && quadTopology.incidences === 28672,
    JSON.stringify(quadTopology),
  );
  await page.close();

  // ── 9. Extreme-zoom regression: guard + pivot-aware clip planes ───────────
  section('极限缩放 / 转动 / 缩回的显示回归');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'precision-tetra.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(220);
  const boxZ = await page.locator('#viewport').boundingBox();
  const zx = boxZ.x + boxZ.width * 0.5;
  const zy = boxZ.y + boxZ.height * 0.5;
  await page.mouse.move(zx, zy);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  await page.keyboard.down('Shift');
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(28);
  }
  await page.keyboard.up('Shift');
  await page.waitForTimeout(260);
  const guarded = await page.evaluate(() => {
    const d = window.__meshview.getDebug();
    return { distance: d.camera.distance, minDistance: d.camera.minDistance, radius: d.radius, near: d.camera.near, far: d.camera.far };
  });
  check('极限滚轮缩放被限制在安全下限（5e-6 场景半径 / 至少 4 ULP）', guarded.distance >= guarded.minDistance * 0.999 && guarded.distance <= guarded.minDistance * 1.01 && guarded.minDistance >= guarded.radius * 5e-6 * 0.999 && guarded.minDistance >= 4 * 1.49e-8 * 0.9, JSON.stringify(guarded));
  const patchIn = await surfacePatchStats(page);
  check('极限放大下的表面连续，无棋盘伪影 / 空洞', patchIn.brightFraction > 0.9 && patchIn.darkFraction < 0.05, JSON.stringify(patchIn));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '09-deep-zoom-guarded.png') });
  await page.mouse.move(zx, zy);
  await page.mouse.down();
  await page.mouse.move(zx + 140, zy + 30, { steps: 16 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const patchRotated = await surfacePatchStats(page);
  check('极限放大时转动视角显示正常', patchRotated.brightFraction > 0.9 && patchRotated.darkFraction < 0.05, JSON.stringify(patchRotated));
  await page.mouse.move(zx, zy);
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(45);
  }
  await page.waitForTimeout(320);
  const patchOut = await surfacePatchStats(page);
  const afterOut = await page.evaluate(() => {
    const d = window.__meshview.getDebug();
    return { distance: d.camera.distance, near: d.camera.near, far: d.camera.far };
  });
  check('从极限放大缩小后无棋盘 / 斑驳伪影，距离正常增大', patchOut.brightFraction > 0.9 && patchOut.darkFraction < 0.05 && afterOut.distance > guarded.distance * 2.5, JSON.stringify({ patchOut, afterOut }));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '10-deep-zoom-after-out.png') });
  await page.close();

  section('离心轨道缩回：裁剪面覆盖回归');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(220);
  const boxT = await page.locator('#viewport').boundingBox();
  const txc = boxT.x + boxT.width * 0.5;
  const tyc = boxT.y + boxT.height * 0.5;
  await page.mouse.move(txc, tyc);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  for (let i = 0; i < 24; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(24);
  }
  await page.waitForTimeout(180);
  await page.mouse.move(txc, tyc);
  await page.mouse.down();
  await page.mouse.move(txc + 520, tyc, { steps: 30 });
  await page.mouse.up();
  await page.waitForTimeout(240);
  for (let i = 0; i < 28; i++) {
    await page.keyboard.press('-');
    await page.waitForTimeout(32);
  }
  await page.waitForTimeout(350);
  const clip = await page.evaluate(() => {
    const c = window.__meshview.getDebug().camera;
    const cp = Math.cos(c.pitch);
    const fwd = [-cp * Math.cos(c.yaw), -cp * Math.sin(c.yaw), -Math.sin(c.pitch)];
    const off = [c.sceneCenter[0] - c.target[0], c.sceneCenter[1] - c.target[1], c.sceneCenter[2] - c.target[2]];
    const centerDepth = c.distance + fwd[0] * off[0] + fwd[1] * off[1] + fwd[2] * off[2];
    return { near: c.near, far: c.far, nearest: centerDepth - c.sceneRadius, farthest: centerDepth + c.sceneRadius, distance: c.distance };
  });
  check('离轴轨道缩回后近 / 远裁剪面仍完整包住可见场景包围球', clip.near <= clip.nearest + 1e-9 && clip.far >= clip.farthest - 1e-9, JSON.stringify(clip));
  check('缩回后的相机距离与裁剪范围有效', clip.distance > 1 && clip.far > clip.distance && clip.near > 0 && clip.near < clip.distance, JSON.stringify(clip));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '11-offcenter-clip.png') });
  await page.close();

  // ── 10. Horizontal / vertical split views, independent cameras ────────────
  section('视图分割：水平 / 垂直与独立相机');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(220);
  const camBeforeSplit = await page.evaluate(() => window.__meshview.getDebug().camera);
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  const viewMenuText = await page.locator('.menu-root[data-menu="view"] .menu-pop').innerText();
  check('“视图”菜单列出水平分割、垂直分割与取消分割', viewMenuText.includes('水平分割视图（上下）') && viewMenuText.includes('垂直分割视图（左右）') && viewMenuText.includes('取消视图分割'), viewMenuText.slice(0, 260));
  await page.locator('.menu-item[data-action="split:h"]').click();
  await page.waitForFunction(() => window.__meshview.getState().paneCount === 2 && window.__meshview.getState().viewSplit === 'h');
  await page.waitForTimeout(450);
  const splitH = await page.evaluate(() => {
    const panes = [...document.querySelectorAll('.view-pane')].map((pane) => {
      const r = pane.getBoundingClientRect();
      return { id: pane.id, x: r.x, y: r.y, width: r.width, height: r.height, cls: pane.className };
    });
    const d = window.__meshview.getDebug();
    const s = window.__meshview.getState();
    return { panes, cameras: d.cameras, split: s.viewSplit, count: s.paneCount, active: s.activePane, grid: document.getElementById('view-grid').className };
  });
  check('水平分割为上下两个视口', splitH.count === 2 && splitH.split === 'h' && splitH.panes.length === 2 && splitH.panes[1].y >= splitH.panes[0].y + splitH.panes[0].height - 2 && Math.abs(splitH.panes[0].x - splitH.panes[1].x) < 1, JSON.stringify(splitH.panes));
  check('第二个视口共享当前视角、渲染与网格', splitH.cameras.length === 2 && Math.abs(splitH.cameras[1].yaw - splitH.cameras[0].yaw) < 1e-9 && Math.abs(splitH.cameras[1].distance - splitH.cameras[0].distance) < 1e-9 && splitH.cameras[1].width > 200 && splitH.cameras[1].height > 200 && Math.abs(splitH.cameras[0].yaw - camBeforeSplit.yaw) < 1e-9);
  const secondaryPick = await page.evaluate(() => {
    const pane = document.getElementById('pane-secondary');
    const r = pane.getBoundingClientRect();
    return { info: window.__meshview.pickAtLocal(r.width * 0.5, r.height * 0.5, 1) };
  });
  check('第二个视口可进行面拾取', secondaryPick.info?.kind === 'face', JSON.stringify(secondaryPick).slice(0, 160));
  const sbox = await page.locator('#pane-secondary').boundingBox();
  await page.mouse.move(sbox.x + sbox.width * 0.5, sbox.y + sbox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(sbox.x + sbox.width * 0.5 + 80, sbox.y + sbox.height * 0.5 + 20, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(350);
  const afterDrag = await page.evaluate(() => ({ cameras: window.__meshview.getDebug().cameras, state: window.__meshview.getState() }));
  check('拖动第二个视口仅改变其自身相机，并切换为活动视口', afterDrag.state.activePane === 1 && Math.abs(afterDrag.cameras[0].yaw - camBeforeSplit.yaw) < 1e-9 && Math.abs(afterDrag.cameras[1].yaw - camBeforeSplit.yaw) > 0.2, JSON.stringify({ primaryYaw: afterDrag.cameras[0].yaw, secondaryYaw: afterDrag.cameras[1].yaw, active: afterDrag.state.activePane }));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '12-split-horizontal.png') });
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  await page.locator('.menu-item[data-action="split:v"]').click();
  await page.waitForFunction(() => window.__meshview.getState().viewSplit === 'v');
  await page.waitForTimeout(450);
  const splitV = await page.evaluate(() => ({
    panes: [...document.querySelectorAll('.view-pane')].map((pane) => { const r = pane.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }),
    state: window.__meshview.getState(),
  }));
  check('垂直分割为左右两个视口', splitV.state.viewSplit === 'v' && splitV.state.paneCount === 2 && splitV.panes.length === 2 && splitV.panes[1].x >= splitV.panes[0].x + splitV.panes[0].width - 2 && Math.abs(splitV.panes[0].y - splitV.panes[1].y) < 1, JSON.stringify(splitV.panes));
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '13-split-vertical.png') });
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  await page.locator('.menu-item[data-action="split:none"]').click();
  await page.waitForFunction(() => window.__meshview.getState().paneCount === 1 && window.__meshview.getState().viewSplit === 'none');
  await page.waitForTimeout(350);
  const unsplit = await page.evaluate(() => ({ state: window.__meshview.getState(), secondary: Boolean(document.getElementById('pane-secondary')), width: document.getElementById('viewport').getBoundingClientRect().width }));
  check('取消分割回到单视口并回到主相机', unsplit.state.paneCount === 1 && unsplit.state.activePane === 0 && !unsplit.secondary && unsplit.width > 700, JSON.stringify(unsplit));
  await page.close();

  // ── 10b. Middle-button double-click fits the active view ──────────────────
  section('鼠标中键双击适应视图');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(220);
  const boxM = await page.locator('#viewport').boundingBox();
  const mx = boxM.x + boxM.width * 0.5;
  const my = boxM.y + boxM.height * 0.5;
  const camFit = await page.evaluate(() => window.__meshview.getDebug().camera);
  await page.mouse.move(mx, my);
  await page.mouse.down();
  await page.mouse.move(mx + 140, my + 30, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(160);
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(24);
  }
  await page.waitForTimeout(220);
  const camChanged = await page.evaluate(() => window.__meshview.getDebug().camera);
  check('中键双击前先改变视角', Math.abs(camChanged.yaw - camFit.yaw) > 0.2 && camChanged.distance < camFit.distance * 0.8, JSON.stringify({ fit: { d: camFit.distance, yaw: camFit.yaw }, changed: { d: camChanged.distance, yaw: camChanged.yaw } }));
  await page.mouse.click(mx, my, { button: 'middle' });
  await page.waitForTimeout(120);
  const camSingle = await page.evaluate(() => ({ cam: window.__meshview.getDebug().camera, locked: window.__meshview.getState().locked }));
  check('单次中键单击不触发适应视图、不改锁定', Math.abs(camSingle.cam.distance - camChanged.distance) < 1e-6 && camSingle.locked === null, JSON.stringify({ dAfter: camSingle.cam.distance, expected: camChanged.distance }));
  await page.waitForTimeout(620);
  await page.mouse.click(mx, my, { button: 'middle' });
  await page.waitForTimeout(70);
  await page.mouse.click(mx, my, { button: 'middle' });
  await page.waitForTimeout(300);
  const camDouble = await page.evaluate(() => window.__meshview.getDebug().camera);
  const nearVec = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  check(
    '鼠标中键双击恢复全部可见模型的适应视图并保留当前朝向',
    Math.abs(camDouble.distance - camFit.distance) < camFit.distance * 1e-5 &&
      nearVec(camDouble.target, camFit.target) < 1e-5 &&
      Math.abs(camDouble.yaw - camChanged.yaw) < 1e-6 &&
      Math.abs(camDouble.pitch - camChanged.pitch) < 1e-6,
    JSON.stringify({ fitted: { d: camDouble.distance, t: camDouble.target, yaw: camDouble.yaw, pitch: camDouble.pitch }, expected: { d: camFit.distance, t: camFit.target, yaw: camChanged.yaw, pitch: camChanged.pitch } }),
  );
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(24);
  }
  await page.waitForTimeout(180);
  const camSlowStart = await page.evaluate(() => window.__meshview.getDebug().camera);
  await page.waitForTimeout(540);
  await page.mouse.click(mx, my, { button: 'middle' });
  await page.waitForTimeout(620);
  await page.mouse.click(mx, my, { button: 'middle' });
  await page.waitForTimeout(180);
  const camSlow = await page.evaluate(() => window.__meshview.getDebug().camera);
  check('两次间隔过久的中键点击不误触适应视图', Math.abs(camSlow.distance - camSlowStart.distance) < 1e-6 && camSlow.distance < camFit.distance * 0.8, JSON.stringify({ afterSlow: camSlow.distance, before: camSlowStart.distance }));
  await page.mouse.move(mx, my);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(mx + 50, my + 16, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(220);
  const camPan = await page.evaluate(() => window.__meshview.getDebug().camera);
  check('中键拖动平移仍然可用', Math.hypot(camPan.target[0] - camSlow.target[0], camPan.target[1] - camSlow.target[1], camPan.target[2] - camSlow.target[2]) > 1e-4, JSON.stringify({ before: camSlow.target, after: camPan.target }));
  await page.close();

  // ── 11. Independent project windows (browser fallback path) ───────────────
  section('工程多开：独立窗口与独立场景');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.locator('.menu-root[data-menu="file"] .menu-trigger').click();
  const fileMenuText = await page.locator('.menu-root[data-menu="file"] .menu-pop').innerText();
  check('文件菜单提供“新建工程窗口”', fileMenuText.includes('新建工程窗口'));
  const popupPromise = context.waitForEvent('page');
  await page.locator('.menu-item[data-action="newProject"]').click();
  const popup = await popupPromise;
  popup.on('pageerror', (e) => pageErrors.push(`new-project popup: ${e.message}`));
  popup.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`new-project popup: ${m.text()}`);
  });
  await popup.waitForLoadState('domcontentloaded');
  await waitForSampleOrModel(popup);
  await popup.waitForTimeout(250);
  const newProject = await popup.evaluate(() => ({ models: window.__meshview.getState().models.length, welcome: !document.getElementById('welcome').hidden, panes: window.__meshview.getState().paneCount }));
  const firstProject = await page.evaluate(() => window.__meshview.getState().models.map((m) => m.name));
  check('新建工程是独立窗口，初始工程为空且原窗口保留自己的模型', newProject.models === 0 && newProject.welcome === true && newProject.panes === 1 && firstProject.length === 1 && firstProject[0] === 'torus-knot.obj', JSON.stringify({ newProject, firstProject }));
  await popup.setInputFiles('#file-input', path.join(SAMPLES, 'precision-tetra.obj'));
  await waitForModelLoaded(popup);
  await waitForBvhReady(popup);
  const secondProject = await popup.evaluate(() => window.__meshview.getState().models.map((m) => m.name));
  const firstAfter = await page.evaluate(() => window.__meshview.getState().models.map((m) => m.name));
  check('不同工程窗口的场景相互独立', secondProject.length === 1 && secondProject[0] === 'precision-tetra.obj' && firstAfter.length === 1 && firstAfter[0] === 'torus-knot.obj', JSON.stringify({ secondProject, firstAfter }));
  await popup.close();
  await page.close();

  // ── 12. Orthographic / perspective projection per view ────────────────────
  section('正交 / 透视投影切换');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(200);
  const perspView = await page.evaluate(() => {
    const d = window.__meshview.getDebug();
    const s = window.__meshview.getState();
    const c = document.getElementById('viewport');
    const tp = window.__meshview.projectPoint(d.camera.target);
    return {
      orthographic: s.orthographic,
      proj: d.proj,
      camera: d.camera,
      label: document.getElementById('btn-projection-label').textContent,
      viewLabel: document.querySelector('#pane-primary .vp-view-label').textContent,
      pressed: document.getElementById('btn-projection').getAttribute('aria-pressed'),
      targetScreen: { x: tp.x, y: tp.y, w: d.cameras[0].width, h: d.cameras[0].height },
    };
  });
  check(
    '默认透视投影：透视矩阵与界面状态，目标在视口中心',
    !perspView.orthographic &&
      perspView.proj[15] === 0 &&
      Math.abs(perspView.proj[11] + 1) < 1e-6 &&
      perspView.label === '透视' &&
      perspView.viewLabel === '透视' &&
      perspView.pressed === 'false' &&
      Math.abs(perspView.targetScreen.x - perspView.targetScreen.w / 2) < 0.01 &&
      Math.abs(perspView.targetScreen.y - perspView.targetScreen.h / 2) < 0.01,
    JSON.stringify({ proj: perspView.proj, label: perspView.label, screen: perspView.targetScreen }),
  );
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  const projectionMenuText = await page.locator('.menu-item[data-action="toggleProjection"]').innerText();
  await page.locator('.menu-item[data-action="toggleProjection"]').click();
  await page.waitForTimeout(240);
  const orthoView = await page.evaluate(() => {
    const d = window.__meshview.getDebug();
    const s = window.__meshview.getState();
    const tp = window.__meshview.projectPoint(d.camera.target);
    return {
      orthographic: s.orthographic,
      proj: d.proj,
      camera: d.camera,
      label: document.getElementById('btn-projection-label').textContent,
      viewLabel: document.querySelector('#pane-primary .vp-view-label').textContent,
      pressed: document.getElementById('btn-projection').getAttribute('aria-pressed'),
      targetScreen: { x: tp.x, y: tp.y, w: d.cameras[0].width, h: d.cameras[0].height },
    };
  });
  check(
    '视图菜单切换正交投影，矩阵 / 界面 / 朝向与枢轴保持',
    projectionMenuText.includes('正交投影') &&
      orthoView.orthographic &&
      orthoView.proj[15] === 1 &&
      Math.abs(orthoView.proj[11]) < 1e-6 &&
      orthoView.label === '正交' &&
      orthoView.viewLabel === '正交' &&
      orthoView.pressed === 'true' &&
      Math.abs(orthoView.camera.distance - perspView.camera.distance) < 1e-9 &&
      orthoView.camera.target.every((v, i) => Math.abs(v - perspView.camera.target[i]) < 1e-12) &&
      Math.abs(orthoView.camera.yaw - perspView.camera.yaw) < 1e-12 &&
      Math.abs(orthoView.camera.pitch - perspView.camera.pitch) < 1e-12 &&
      Math.abs(orthoView.targetScreen.x - orthoView.targetScreen.w / 2) < 0.01 &&
      Math.abs(orthoView.targetScreen.y - orthoView.targetScreen.h / 2) < 0.01,
    JSON.stringify({ menu: projectionMenuText, proj: orthoView.proj, label: orthoView.label }),
  );
  const orthoFace = await page.evaluate(() => {
    const c = document.getElementById('viewport');
    return window.__meshview.pickAtLocal(c.clientWidth / 2, c.clientHeight / 2);
  });
  check('正交投影下平行射线面拾取仍命中', orthoFace?.kind === 'face', JSON.stringify(orthoFace).slice(0, 140));
  await page.locator('#pick-modes button[data-pick="vertex"]').click();
  await page.waitForTimeout(80);
  const orthoVertex = await page.evaluate(() => {
    const c = document.getElementById('viewport');
    for (let y = 70; y < c.clientHeight - 40; y += 20) {
      for (let x = 50; x < c.clientWidth - 40; x += 20) {
        const info = window.__meshview.pickAtLocal(x, y);
        if (info?.kind === 'vertex') return { x, y, kind: info.kind, vertexIndex: info.vertexIndex };
      }
    }
    return null;
  });
  check('正交投影下顶点屏幕投影与遮挡拾取', Boolean(orthoVertex), JSON.stringify(orthoVertex));
  await page.locator('#pick-modes button[data-pick="line"]').click();
  await page.waitForTimeout(100);
  const orthoEdge = await page.evaluate(() => {
    const c = document.getElementById('viewport');
    for (let y = 70; y < c.clientHeight - 40; y += 20) {
      for (let x = 50; x < c.clientWidth - 40; x += 20) {
        const info = window.__meshview.pickAtLocal(x, y);
        if (info?.kind === 'edge') return { x, y, kind: info.kind, edgeIndex: info.edgeIndex };
      }
    }
    return null;
  });
  check('正交投影下网格边屏幕投影与遮挡拾取', Boolean(orthoEdge), JSON.stringify(orthoEdge));
  await page.locator('#pick-modes button[data-pick="face"]').click();
  const boxProj = await page.locator('#viewport').boundingBox();
  const pcx = boxProj.x + boxProj.width * 0.5;
  const pcy = boxProj.y + boxProj.height * 0.5;
  await page.mouse.move(pcx, pcy);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(240);
  const orthoZoomed = await page.evaluate(() => {
    const d = window.__meshview.getDebug();
    const s = window.__meshview.getState();
    const c = document.getElementById('viewport');
    return {
      distance: d.camera.distance,
      orthographic: s.orthographic,
      target: d.camera.target,
      pick: window.__meshview.pickAtLocal(c.clientWidth / 2, c.clientHeight / 2)?.kind ?? null,
    };
  });
  check(
    '正交投影下滚轮缩放仍正交且可拾取',
    orthoZoomed.distance < orthoView.camera.distance * 0.85 && orthoZoomed.orthographic && orthoZoomed.pick === 'face',
    JSON.stringify(orthoZoomed),
  );
  await page.keyboard.press('o');
  await page.waitForTimeout(200);
  const backToPersp = await page.evaluate(() => {
    const d = window.__meshview.getDebug();
    const s = window.__meshview.getState();
    return {
      orthographic: s.orthographic,
      proj: d.proj,
      distance: d.camera.distance,
      target: d.camera.target,
      label: document.getElementById('btn-projection-label').textContent,
    };
  });
  check(
    'O 键切回透视并保留缩放后的距离与枢轴',
    !backToPersp.orthographic &&
      backToPersp.proj[15] === 0 &&
      Math.abs(backToPersp.proj[11] + 1) < 1e-6 &&
      backToPersp.label === '透视' &&
      Math.abs(backToPersp.distance - orthoZoomed.distance) < 1e-9 &&
      backToPersp.target.every((v, i) => Math.abs(v - orthoZoomed.target[i]) < 1e-12),
    JSON.stringify(backToPersp),
  );
  await page.close();

  // Orthographic depth is linear; tight clipping should still resolve 1e-8 sheets at deep zoom.
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'thin-sheets-1e-8.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(180);
  await page.keyboard.press('o');
  await page.waitForTimeout(180);
  let bestOrthoThin = null;
  for (let ly = 170; ly <= 560; ly += 12) {
    for (let lx = 250; lx <= 620; lx += 12) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.kind === 'face') {
        const score = Math.hypot(info.point[0] - 1e9 - 1 / 3, info.point[1] + 1e9 - 1 / 3);
        if (!bestOrthoThin || score < bestOrthoThin.score) bestOrthoThin = { lx, ly, score, info };
      }
    }
  }
  if (bestOrthoThin) {
    await page.mouse.move(bestOrthoThin.lx, bestOrthoThin.ly);
    for (let i = 0; i < 45; i++) {
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(21);
    }
    await page.waitForTimeout(180);
    const orthoThin = await page.evaluate(([lx, ly]) => {
      const c = document.getElementById('viewport');
      const gl = c.getContext('webgl2');
      const px = new Uint8Array(4);
      gl.readPixels(lx, c.height - 1 - ly, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const d = window.__meshview.getDebug();
      const s = window.__meshview.getState();
      return { pixel: [...px], zText: document.getElementById('pick-z').textContent, distance: d.camera.distance, orthographic: s.orthographic };
    }, [bestOrthoThin.lx, bestOrthoThin.ly]);
    check(
      '正交投影深缩放仍区分 1e-8 薄层（紧深度范围 + 正确拾取）',
      orthoThin.orthographic && orthoThin.distance < 1e-5 && orthoThin.zText === '0.0000000100' && orthoThin.pixel[0] > 110 && orthoThin.pixel[1] > 85 && orthoThin.pixel[2] < 185,
      JSON.stringify(orthoThin),
    );
  } else {
    check('正交投影深缩放仍区分 1e-8 薄层（找到采样点）', false, 'no sampling point');
  }
  // Hiding every model must not reset / clamp the tightly zoomed camera, must show a normal
  // empty scene (no dedicated all-hidden message), and showing the model again must keep
  // the exact same camera pose.
  const cameraBeforeHide = await page.evaluate(() => window.__meshview.getDebug().camera);
  const cameraEqual = (a, b) =>
    Math.abs(a.distance - b.distance) <= Math.max(1e-18, a.distance * 1e-12) &&
    a.target.every((v, i) => Math.abs(v - b.target[i]) <= Math.max(1e-12, Math.abs(v) * 1e-12)) &&
    ['yaw', 'pitch', 'near', 'far', 'minDistance', 'maxDistance', 'sceneRadius'].every((key) => a[key] === b[key]) &&
    a.sceneCenter.every((v, i) => a.sceneCenter[i] === b.sceneCenter[i]) &&
    a.projection === b.projection;
  await page.locator('.tree-model .mini-icon.eye').first().click();
  await page.waitForTimeout(280);
  const hiddenAll = await page.evaluate(() => {
    const s = window.__meshview.getState();
    return {
      camera: window.__meshview.getDebug().camera,
      visible: s.visibleModelIds,
      triangles: s.paneStats[0]?.triangles ?? null,
      allHiddenElement: document.getElementById('all-hidden') !== null,
      showAllButton: document.getElementById('btn-show-all') !== null,
      welcomeHidden: document.getElementById('welcome').hidden,
      modalHidden: document.getElementById('modal-backdrop').hidden,
    };
  });
  check(
    '全部隐藏后照常显示空场景，无全隐藏提示遮罩',
    hiddenAll.visible.length === 0 &&
      hiddenAll.triangles === 0 &&
      !hiddenAll.allHiddenElement &&
      !hiddenAll.showAllButton &&
      hiddenAll.welcomeHidden === true &&
      hiddenAll.modalHidden === true,
    JSON.stringify({ visible: hiddenAll.visible, triangles: hiddenAll.triangles, allHiddenElement: hiddenAll.allHiddenElement, showAllButton: hiddenAll.showAllButton, welcomeHidden: hiddenAll.welcomeHidden }),
  );
  check('全部隐藏不会移动 / 钳制相机（保持深度缩放的位姿与深度保护）', cameraEqual(cameraBeforeHide, hiddenAll.camera), JSON.stringify({ before: cameraBeforeHide, hidden: hiddenAll.camera }));
  await page.locator('.tree-model .mini-icon.eye').first().click();
  await page.waitForTimeout(280);
  const shownAgain = await page.evaluate(() => ({ camera: window.__meshview.getDebug().camera, visible: window.__meshview.getState().visibleModelIds, allHiddenElement: document.getElementById('all-hidden') !== null }));
  check(
    '重新显示模型后相机位置维持不变，模型回到当前视图',
    shownAgain.visible.length === 1 && cameraEqual(cameraBeforeHide, shownAgain.camera) && !shownAgain.allHiddenElement,
    JSON.stringify({ before: cameraBeforeHide, shown: shownAgain.camera, visible: shownAgain.visible }),
  );
  await page.close();

  // ── 13. Workspace / project tree: new-window plus, rename, add, collapse ──
  section('工作区 / 工程树：新窗口、重命名、添加与折叠');
  page = await freshPage(context);
  const treeStart = await page.evaluate(() => {
    const s = window.__meshview.getState();
    return {
      projectName: s.projectName,
      workspaceOpen: s.workspaceTreeOpen,
      projectOpen: s.projectTreeOpen,
      workspaceAdd: document.getElementById('btn-add-sidebar').title,
      projectAdd: document.getElementById('btn-add-project').title,
      workspaceToggle: document.getElementById('btn-workspace-toggle').getAttribute('aria-expanded'),
      projectToggle: document.getElementById('btn-project-toggle').getAttribute('aria-expanded'),
      projectRowVisible: Boolean(document.getElementById('project-row').offsetParent),
      emptyVisible: !document.getElementById('tree-empty').hidden,
    };
  });
  check(
    '工作区行（新工程窗口）与工程行（添加模型）职责分开',
    treeStart.projectName === '未命名工程' &&
      treeStart.workspaceAdd.includes('新建工程') &&
      treeStart.workspaceAdd.includes('新窗口') &&
      treeStart.projectAdd.includes('添加模型') &&
      treeStart.workspaceToggle === 'true' &&
      treeStart.projectToggle === 'true' &&
      treeStart.projectRowVisible &&
      treeStart.emptyVisible,
    JSON.stringify(treeStart),
  );
  let chooserPromiseTree = page.waitForEvent('filechooser');
  await page.locator('#btn-add-project').click();
  let chooserTree = await chooserPromiseTree;
  await chooserTree.setFiles(path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(180);
  const projectAddResult = await page.evaluate(() => ({
    names: window.__meshview.getState().models.map((m) => m.name),
    projectName: window.__meshview.getState().projectName,
    pages: 1,
  }));
  check(
    '工程行的 + 将模型加入当前工程，在原视口打开',
    projectAddResult.names.length === 1 && projectAddResult.names[0] === 'torus-knot.obj' && projectAddResult.projectName === '未命名工程' && context.pages().length === 1,
    JSON.stringify(projectAddResult),
  );
  await page.locator('#btn-rename-project').click();
  const renameInputVisible = await page.locator('#project-name-input').isVisible();
  await page.locator('#project-name-input').fill('桥梁结构工程');
  await page.locator('#project-name-input').press('Enter');
  await page.waitForTimeout(180);
  const renamedProject = await page.evaluate(() => ({
    state: window.__meshview.getState().projectName,
    name: document.getElementById('project-name').textContent,
    title: document.getElementById('title-doc').textContent,
    docTitle: document.title,
    inputHidden: document.getElementById('project-name-input').hidden,
  }));
  check(
    '重命名工程同步名称 / 标题栏 / 文档标题',
    renameInputVisible &&
      renamedProject.state === '桥梁结构工程' &&
      renamedProject.name === '桥梁结构工程' &&
      renamedProject.title === '桥梁结构工程 / torus-knot.obj' &&
      renamedProject.docTitle.includes('桥梁结构工程') &&
      renamedProject.inputHidden,
    JSON.stringify(renamedProject),
  );
  await page.locator('#project-name').dblclick();
  await page.locator('#project-name-input').fill('监测工程');
  await page.locator('#project-name-input').press('Enter');
  await page.waitForTimeout(120);
  check('双击工程名称也可重命名', (await page.evaluate(() => window.__meshview.getState().projectName)) === '监测工程');
  await page.locator('#btn-project-toggle').click();
  const projectCollapsed = await page.evaluate(() => ({
    open: window.__meshview.getState().projectTreeOpen,
    expanded: document.getElementById('btn-project-toggle').getAttribute('aria-expanded'),
    modelsVisible: Boolean(document.getElementById('file-tree').offsetParent),
    projectNameVisible: Boolean(document.getElementById('project-name').offsetParent),
    addVisible: Boolean(document.getElementById('btn-add-project').offsetParent),
  }));
  check(
    '工程树可收起：隐藏模型树但保留工程标题行与 +',
    !projectCollapsed.open && projectCollapsed.expanded === 'false' && !projectCollapsed.modelsVisible && projectCollapsed.projectNameVisible && projectCollapsed.addVisible,
    JSON.stringify(projectCollapsed),
  );
  await page.locator('#btn-project-toggle').click();
  await page.locator('#btn-workspace-toggle').click();
  const workspaceCollapsed = await page.evaluate(() => ({
    open: window.__meshview.getState().workspaceTreeOpen,
    expanded: document.getElementById('btn-workspace-toggle').getAttribute('aria-expanded'),
    bodyVisible: Boolean(document.getElementById('workspace-tree-body').offsetParent),
    headerVisible: Boolean(document.querySelector('.workspace-header').offsetParent),
    addVisible: Boolean(document.getElementById('btn-add-sidebar').offsetParent),
  }));
  check(
    '工作区树可收起：隐藏整个树体但保留工作区行与 +',
    !workspaceCollapsed.open && workspaceCollapsed.expanded === 'false' && !workspaceCollapsed.bodyVisible && workspaceCollapsed.headerVisible && workspaceCollapsed.addVisible,
    JSON.stringify(workspaceCollapsed),
  );
  await page.locator('#btn-workspace-toggle').click();
  const pagesBeforeWorkspaceAdd = context.pages().filter((p) => !p.isClosed()).length;
  const workspacePopupPromise = context.waitForEvent('page');
  chooserPromiseTree = page.waitForEvent('filechooser');
  await page.locator('#btn-add-sidebar').click();
  chooserTree = await chooserPromiseTree;
  await chooserTree.setFiles(path.join(SAMPLES, 'precision-tetra.obj'));
  const workspacePopup = await workspacePopupPromise;
  workspacePopup.on('pageerror', (e) => pageErrors.push(`workspace-plus popup: ${e.message}`));
  workspacePopup.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`workspace-plus popup: ${m.text()}`);
  });
  await workspacePopup.waitForFunction(() => window.__meshview?.getState().models.length === 1 && !window.__meshview.getState().loading, null, { timeout: 30_000 });
  await workspacePopup.waitForTimeout(180);
  const workspaceNew = await workspacePopup.evaluate(() => ({
    names: window.__meshview.getState().models.map((m) => m.name),
    projectName: window.__meshview.getState().projectName,
    panes: window.__meshview.getState().paneCount,
    hasTreeAdd: Boolean(document.getElementById('btn-add-project')),
  }));
  const oldAfterWorkspaceAdd = await page.evaluate(() => window.__meshview.getState().models.map((m) => m.name));
  const pagesAfterWorkspaceAdd = context.pages().filter((p) => !p.isClosed()).length;
  check(
    '工作区行的 + 在平台内新建工程窗口并打开所选模型，原视口模型不变',
    workspaceNew.names.length === 1 &&
      workspaceNew.names[0] === 'precision-tetra.obj' &&
      workspaceNew.panes === 1 &&
      workspaceNew.hasTreeAdd &&
      oldAfterWorkspaceAdd.length === 1 &&
      oldAfterWorkspaceAdd[0] === 'torus-knot.obj' &&
      pagesAfterWorkspaceAdd === pagesBeforeWorkspaceAdd + 1 &&
      workspaceNew.projectName === '未命名工程',
    JSON.stringify({ workspaceNew, oldAfterWorkspaceAdd, pagesBeforeWorkspaceAdd, pagesAfterWorkspaceAdd }),
  );
  await workspacePopup.close();
  await page.close();

  // ── 14. Per-view display state after splitting ────────────────────────────
  section('分割视图：按视口独立显隐 / 样式 / 背景 / 投影');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(200);
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  await page.locator('.menu-item[data-action="split:h"]').click();
  await page.waitForFunction(() => window.__meshview.getState().paneCount === 2);
  await page.waitForTimeout(380);
  const paneStatsOf = async () =>
    page.evaluate(() => window.__meshview.getState().paneStats.map((s) => (s ? { triangles: s.triangles, lines: s.lines, drawCalls: s.drawCalls } : null)));
  const displayOf = async () => page.evaluate(() => window.__meshview.getState().paneDisplays);
  const initialDisplays = await displayOf();
  check(
    '分割出的新视口初始继承完整显示设置',
    initialDisplays.length === 2 &&
      ['style', 'wireOverlay', 'showGrid', 'backlight', 'backgroundColor', 'orthographic'].every((key) => initialDisplays[0][key] === initialDisplays[1][key]) &&
      JSON.stringify(initialDisplays[0].hidden) === '[]' &&
      JSON.stringify(initialDisplays[1].hidden) === '[]',
    JSON.stringify(initialDisplays),
  );
  const sboxPer = await page.locator('#pane-secondary canvas').boundingBox();
  await page.mouse.move(sboxPer.x + sboxPer.width * 0.5, sboxPer.y + sboxPer.height * 0.5);
  await page.waitForTimeout(200);
  const hoverState = await page.evaluate(() => ({
    active: window.__meshview.getState().activePane,
    activeIds: [...document.querySelectorAll('.view-pane.active')].map((el) => el.id),
    distances: window.__meshview.getDebug().cameras.map((c) => c.distance),
  }));
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(200);
  const afterWheelOnInactive = await page.evaluate(() => ({
    active: window.__meshview.getState().activePane,
    distances: window.__meshview.getDebug().cameras.map((c) => c.distance),
  }));
  check(
    '悬停未点击的视口不会成为活动视口，滚轮也不会操作它',
    hoverState.active === 0 &&
      hoverState.activeIds.length === 1 &&
      hoverState.activeIds[0] === 'pane-primary' &&
      afterWheelOnInactive.active === 0 &&
      JSON.stringify(hoverState.distances) === JSON.stringify(afterWheelOnInactive.distances),
    JSON.stringify({ hoverState, afterWheelOnInactive }),
  );
  await page.mouse.click(sboxPer.x + 12, sboxPer.y + sboxPer.height - 16);
  await page.waitForTimeout(260);
  const selectedSecondary = await page.evaluate(() => {
    const pane = document.getElementById('pane-secondary');
    const other = document.getElementById('pane-primary');
    const st = getComputedStyle(pane);
    return {
      active: window.__meshview.getState().activePane,
      activeIds: [...document.querySelectorAll('.view-pane.active')].map((el) => el.id),
      outlineWidth: st.outlineWidth,
      outlineColor: st.outlineColor,
      inactiveOutlineWidth: getComputedStyle(other).outlineWidth,
      locked: window.__meshview.getState().locked,
    };
  });
  check(
    '必须点击才选中第二视口，活动视口外框略高亮',
    selectedSecondary.active === 1 &&
      selectedSecondary.activeIds.length === 1 &&
      selectedSecondary.activeIds[0] === 'pane-secondary' &&
      parseFloat(selectedSecondary.outlineWidth) >= 2 &&
      selectedSecondary.outlineColor.includes('133, 230, 218') &&
      parseFloat(selectedSecondary.inactiveOutlineWidth) === 0 &&
      selectedSecondary.locked === null,
    JSON.stringify(selectedSecondary),
  );
  const primaryStatsBefore = (await paneStatsOf())[0];
  await page.locator('#btn-projection').click();
  await page.waitForTimeout(240);
  const projectionPer = await page.evaluate(() => ({
    displays: window.__meshview.getState().paneDisplays,
    labels: [...document.querySelectorAll('.vp-view-label')].map((e) => e.textContent),
    active: window.__meshview.getState().activePane,
    ortho: window.__meshview.getState().orthographic,
  }));
  check(
    '选中第二视口切换正交只影响该视口',
    projectionPer.active === 1 &&
      projectionPer.ortho &&
      projectionPer.displays[1].orthographic === true &&
      projectionPer.displays[0].orthographic === false &&
      projectionPer.labels[1].includes('正交') &&
      projectionPer.labels[0].includes('透视'),
    JSON.stringify(projectionPer),
  );
  await page.locator('#btn-overlay').click();
  await page.waitForTimeout(260);
  const overlayPer = await displayOf();
  const statsAfterOverlay = await paneStatsOf();
  check(
    '叠加线框只在活动视口生效，另一视口绘制统计不变',
    overlayPer[1].wireOverlay === true &&
      overlayPer[0].wireOverlay === false &&
      JSON.stringify(statsAfterOverlay[0]) === JSON.stringify(primaryStatsBefore) &&
      statsAfterOverlay[1].lines > 0,
    JSON.stringify({ overlayPer, primaryStatsBefore, statsAfterOverlay }),
  );
  await page.locator('.tool-mode[data-style="wireframe"]').click();
  await page.waitForTimeout(260);
  const stylePer = await page.evaluate(() => window.__meshview.getState());
  const statsAfterStyle = await paneStatsOf();
  check(
    '显示样式只改变活动视口，主视口保持光滑样式与绘制统计',
    stylePer.style === 'wireframe' &&
      stylePer.paneDisplays[1].style === 'wireframe' &&
      stylePer.paneDisplays[0].style === 'smooth' &&
      JSON.stringify(statsAfterStyle[0]) === JSON.stringify(primaryStatsBefore) &&
      (await page.locator('.tool-mode.active').getAttribute('data-style')) === 'wireframe',
    JSON.stringify({ style: stylePer.style, displays: stylePer.paneDisplays.map((d) => d.style), primaryStatsBefore, statsAfterStyle }),
  );
  await page.locator('#model-swatches .swatch[data-color="#82a2c6"]').click();
  await page.waitForTimeout(160);
  const colorPer = await page.evaluate(() => window.__meshview.getState().paneDisplays);
  check(
    '模型颜色只改活动视口，另一视口保持原色',
    Object.keys(colorPer[1].colors).length === 1 &&
      Object.values(colorPer[1].colors)[0] === '#82a2c6' &&
      Object.keys(colorPer[0].colors).length === 0,
    JSON.stringify(colorPer.map((d) => d.colors)),
  );
  await page.locator('#bg-swatches .swatch[data-color="#e9e6df"]').click();
  await page.waitForTimeout(220);
  const bgPer = await page.evaluate(() => ({
    displays: window.__meshview.getState().paneDisplays,
    light: [...document.querySelectorAll('.view-pane')].map((el) => el.classList.contains('light-bg')),
    hex: document.querySelector('#bg-swatches .active').dataset.color.toUpperCase(),
  }));
  check(
    '背景色只改变活动视口，浅色背景样式也按视口区分',
    bgPer.displays[1].backgroundColor === '#e9e6df' &&
      bgPer.displays[0].backgroundColor === '#171d27' &&
      bgPer.light[1] === true &&
      bgPer.light[0] === false &&
      bgPer.hex === '#E9E6DF',
    JSON.stringify(bgPer),
  );
  await page.locator('.tree-model .mini-icon.eye').first().click();
  await page.waitForTimeout(280);
  const hidePer = await page.evaluate(() => {
    const s = window.__meshview.getState();
    const c0 = document.getElementById('viewport');
    const c1 = document.querySelector('#pane-secondary canvas');
    const p1 = c1.getBoundingClientRect();
    const p0 = c0.getBoundingClientRect();
    return {
      displays: s.paneDisplays,
      visible: s.visibleModelIds,
      stats: s.paneStats,
      treeHidden: document.querySelector('.tree-model')?.classList.contains('hidden'),
      pickActive: window.__meshview.pickAtLocal(p1.width / 2, p1.height / 2, 1),
      pickPrimary: window.__meshview.pickAtLocal(p0.width / 2, p0.height / 2, 0),
    };
  });
  check(
    '模型显隐只作用于当前视口：活动视口隐藏 / 另一视口仍渲染且可拾取',
    hidePer.displays[1].hidden.length === 1 &&
      hidePer.displays[0].hidden.length === 0 &&
      hidePer.visible.length === 0 &&
      hidePer.stats[1].triangles === 0 &&
      hidePer.stats[0].triangles > 0 &&
      hidePer.treeHidden === true &&
      hidePer.pickActive === null &&
      hidePer.pickPrimary?.kind === 'face',
    JSON.stringify({ hidden: hidePer.displays.map((d) => d.hidden), stats: hidePer.stats.map((s) => s && { triangles: s.triangles, drawCalls: s.drawCalls }), treeHidden: hidePer.treeHidden, pickActive: hidePer.pickActive, pickPrimary: hidePer.pickPrimary?.kind }),
  );
  const pboxPer = await page.locator('#pane-primary canvas').boundingBox();
  await page.mouse.move(pboxPer.x + 30, pboxPer.y + 30);
  await page.mouse.down();
  await page.mouse.move(pboxPer.x + 34, pboxPer.y + 32, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(280);
  const backPrimary = await page.evaluate(() => ({
    active: window.__meshview.getState().activePane,
    style: window.__meshview.getState().style,
    wireOverlay: window.__meshview.getState().wireOverlay,
    backgroundColor: window.__meshview.getState().backgroundColor,
    visible: window.__meshview.getState().visibleModelIds.length,
    overlayActive: document.getElementById('btn-overlay').classList.contains('active'),
    activeStyle: document.querySelector('.tool-mode.active')?.getAttribute('data-style'),
    treeHidden: document.querySelector('.tree-model')?.classList.contains('hidden'),
    labels: [...document.querySelectorAll('.vp-view-label')].map((e) => e.textContent),
  }));
  check(
    '点击另一视口即恢复它自己的显示状态与控件',
    backPrimary.active === 0 &&
      backPrimary.style === 'smooth' &&
      backPrimary.wireOverlay === false &&
      backPrimary.backgroundColor === '#171d27' &&
      backPrimary.visible === 1 &&
      backPrimary.overlayActive === false &&
      backPrimary.activeStyle === 'smooth' &&
      backPrimary.treeHidden === false &&
      backPrimary.labels[0].includes('透视') &&
      backPrimary.labels[1].includes('正交'),
    JSON.stringify(backPrimary),
  );
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  await page.locator('.menu-item[data-action="split:none"]').click();
  await page.waitForFunction(() => window.__meshview.getState().paneCount === 1);
  await page.waitForTimeout(220);
  const afterUnsplit = await page.evaluate(() => ({
    active: window.__meshview.getState().activePane,
    style: window.__meshview.getState().style,
    overlay: window.__meshview.getState().wireOverlay,
    bg: window.__meshview.getState().backgroundColor,
    visible: window.__meshview.getState().visibleModelIds.length,
    paneCount: window.__meshview.getState().paneCount,
  }));
  check(
    '取消分割后回到主视口及其显示状态',
    afterUnsplit.active === 0 &&
      afterUnsplit.style === 'smooth' &&
      afterUnsplit.overlay === false &&
      afterUnsplit.bg === '#171d27' &&
      afterUnsplit.visible === 1 &&
      afterUnsplit.paneCount === 1,
    JSON.stringify(afterUnsplit),
  );
  await page.close();

  // ── 15. Custom RGB color picker for model color & viewport background ─────
  section('自定义 RGB 色卡：模型颜色与视口背景');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(180);
  await page.locator('#model-swatches [data-custom-color="model"]').click();
  await page.waitForFunction(() => !document.getElementById('color-picker-backdrop').hidden);
  const pickerInitial = await page.evaluate(() => {
    const value = (id) => document.getElementById(id).value;
    return {
      title: document.getElementById('color-picker-title').textContent,
      context: document.getElementById('color-picker-context').textContent,
      r: value('cp-r'),
      g: value('cp-g'),
      b: value('cp-b'),
      hex: value('cp-hex'),
      oldHex: document.getElementById('cp-old-hex').textContent,
      cards: document.querySelectorAll('#cp-card-grid .cp-card').length,
      coreParts: Boolean(
        document.getElementById('cp-sv') &&
          document.getElementById('cp-hue') &&
          document.getElementById('cp-preview') &&
          document.getElementById('cp-preview-old'),
      ),
      activeId: document.activeElement?.id,
    };
  });
  check(
    '模型颜色取色窗口：色域 / 色相条 / 新旧预览 / RGB / HEX / 色卡',
    pickerInitial.title.includes('自定义模型颜色') &&
      pickerInitial.context.includes('torus-knot.obj') &&
      pickerInitial.r === '212' &&
      pickerInitial.g === '173' &&
      pickerInitial.b === '122' &&
      pickerInitial.hex === '#D4AD7A' &&
      pickerInitial.oldHex === '#D4AD7A' &&
      pickerInitial.cards === 18 &&
      pickerInitial.coreParts,
    JSON.stringify(pickerInitial),
  );
  await page.locator('#cp-r').fill('18');
  await page.locator('#cp-g').fill('52');
  await page.locator('#cp-b').fill('86');
  await page.waitForTimeout(100);
  const afterRgb = await page.evaluate(() => ({
    r: document.getElementById('cp-r').value,
    g: document.getElementById('cp-g').value,
    b: document.getElementById('cp-b').value,
    hex: document.getElementById('cp-hex').value,
    previewHex: document.getElementById('cp-preview-hex').textContent,
  }));
  check(
    'RGB 输入实时同步预览与 HEX',
    afterRgb.r === '18' && afterRgb.g === '52' && afterRgb.b === '86' && afterRgb.hex === '#123456' && afterRgb.previewHex === '#123456',
    JSON.stringify(afterRgb),
  );
  await page.locator('#cp-card-grid .cp-card[data-color="#4c7fe0"]').click();
  await page.waitForTimeout(80);
  const afterCard = await page.evaluate(() => ({
    r: document.getElementById('cp-r').value,
    g: document.getElementById('cp-g').value,
    b: document.getElementById('cp-b').value,
    hex: document.getElementById('cp-hex').value,
  }));
  check(
    '色卡可一键选用',
    afterCard.hex === '#4C7FE0' && afterCard.r === '76' && afterCard.g === '127' && afterCard.b === '224',
    JSON.stringify(afterCard),
  );
  await page.locator('#cp-hue').evaluate((el) => {
    el.value = '120';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const svBox = await page.locator('#cp-sv').boundingBox();
  await page.mouse.click(svBox.x + svBox.width * 0.5, svBox.y + svBox.height * 0.5);
  await page.waitForTimeout(100);
  const afterSv = await page.evaluate(() => ({
    r: Number(document.getElementById('cp-r').value),
    g: Number(document.getElementById('cp-g').value),
    b: Number(document.getElementById('cp-b').value),
    hex: document.getElementById('cp-hex').value,
    previewHex: document.getElementById('cp-preview-hex').textContent,
  }));
  const svHex = `#${[afterSv.r, afterSv.g, afterSv.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  check(
    '拖动色相条与饱和度 / 明度区取色，RGB 字段保持一致',
    afterSv.hex === svHex && afterSv.previewHex === svHex && afterSv.hex !== '#4C7FE0',
    JSON.stringify({ afterSv, svHex }),
  );
  await page.locator('#cp-hex').fill('#336699');
  await page.waitForTimeout(80);
  const afterHex = await page.evaluate(() => ({
    r: document.getElementById('cp-r').value,
    g: document.getElementById('cp-g').value,
    b: document.getElementById('cp-b').value,
    previewHex: document.getElementById('cp-preview-hex').textContent,
  }));
  check(
    'HEX 输入同步 RGB 与预览',
    afterHex.r === '51' && afterHex.g === '102' && afterHex.b === '153' && afterHex.previewHex === '#336699',
    JSON.stringify(afterHex),
  );
  await page.locator('#cp-ok').click();
  await page.waitForFunction(() => document.getElementById('color-picker-backdrop').hidden);
  await page.waitForTimeout(160);
  const modelCustom = await page.evaluate(() => {
    const s = window.__meshview.getState();
    const id = s.models[0].id;
    return {
      color: s.paneDisplays[0].colors[id],
      customActive: document.querySelector('#model-swatches [data-custom-color="model"]').classList.contains('active'),
      presetActive: document.querySelectorAll('#model-swatches .swatch[data-color].active').length,
    };
  });
  check(
    '确定后应用自定义 RGB 模型颜色并选中自定义色块',
    modelCustom.color === '#336699' && modelCustom.customActive && modelCustom.presetActive === 0,
    JSON.stringify(modelCustom),
  );
  await page.locator('#model-swatches [data-custom-color="model"]').click();
  await page.waitForFunction(() => !document.getElementById('color-picker-backdrop').hidden);
  await page.locator('#cp-hex').fill('#FF0000');
  await page.locator('#cp-cancel').click();
  await page.waitForFunction(() => document.getElementById('color-picker-backdrop').hidden);
  const modelAfterCancel = await page.evaluate(() => {
    const s = window.__meshview.getState();
    return s.paneDisplays[0].colors[s.models[0].id];
  });
  check('取消取色不会改动模型颜色', modelAfterCancel === '#336699', String(modelAfterCancel));
  await page.locator('#bg-swatches [data-custom-color="background"]').click();
  await page.waitForFunction(() => !document.getElementById('color-picker-backdrop').hidden);
  const bgPicker = await page.evaluate(() => ({
    title: document.getElementById('color-picker-title').textContent,
    hex: document.getElementById('cp-hex').value,
    popoverHidden: !document.querySelector('#bg-popover, #btn-bg'),
  }));
  check(
    '背景取色入口打开 RGB 色卡窗口且顶部无重复入口',
    bgPicker.title === '自定义视口背景' && bgPicker.hex === '#171D27' && bgPicker.popoverHidden,
    JSON.stringify(bgPicker),
  );
  await page.locator('#cp-r').fill('240');
  await page.locator('#cp-g').fill('230');
  await page.locator('#cp-b').fill('210');
  await page.waitForTimeout(100);
  const bgRgb = await page.evaluate(() => ({ hex: document.getElementById('cp-hex').value, previewHex: document.getElementById('cp-preview-hex').textContent }));
  check('背景 RGB 输入换算为 HEX', bgRgb.hex === '#F0E6D2' && bgRgb.previewHex === '#F0E6D2', JSON.stringify(bgRgb));
  await page.locator('#cp-ok').click();
  await page.waitForFunction(() => document.getElementById('color-picker-backdrop').hidden);
  await page.waitForTimeout(180);
  const bgCustom = await page.evaluate(() => {
    const s = window.__meshview.getState();
    return {
      bg: s.backgroundColor,
      light: document.querySelector('#pane-primary').classList.contains('light-bg'),
      customActive: document.querySelector('#bg-swatches [data-custom-color="background"]').classList.contains('active'),
      presetActive: document.querySelectorAll('#bg-swatches .swatch[data-color].active').length,
    };
  });
  check(
    '确定后应用自定义 RGB 视口背景，浅色对比与自定义色块生效',
    bgCustom.bg === '#f0e6d2' && bgCustom.light && bgCustom.customActive && bgCustom.presetActive === 0,
    JSON.stringify(bgCustom),
  );
  await page.locator('#bg-swatches [data-custom-color="background"]').click();
  await page.waitForFunction(() => !document.getElementById('color-picker-backdrop').hidden);
  await page.locator('#cp-hex').fill('#000000');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('color-picker-backdrop').hidden);
  const bgAfterEsc = await page.evaluate(() => window.__meshview.getState().backgroundColor);
  check('输入框聚焦时 Esc 仍可取消取色并保留原背景', bgAfterEsc === '#f0e6d2', bgAfterEsc);
  await page.close();

  // ── 16. Polygon mesh: original polygon loops, no triangulation diagonals ───
  section('多边形网格：按原始多边形显示，不三角化');
  page = await freshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'polygon-mesh.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForFunction(() => window.__meshview.getState().edgeTopologies[0] !== null, null, { timeout: 30000 });
  await page.waitForTimeout(220);
  const polygonState = await page.evaluate(() => window.__meshview.getState());
  const polygonModel = polygonState.models[0];
  check(
    '22 边形端面 + 22 个四边形的网格按原始拓扑载入',
    polygonState.models.length === 1 &&
      polygonModel.vertices === 44 &&
      polygonModel.faces === 24 &&
      polygonModel.polygonsOver3 === 24 &&
      polygonModel.maxFaceVertices === 22 &&
      polygonModel.smoothShading === false,
    JSON.stringify(polygonModel),
  );
  const polygonText = await page.evaluate(() => ({
    stats: [...document.querySelectorAll('.stat-strip > div')].map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim()),
    status: document.getElementById('status-scene').textContent,
    toast: document.getElementById('toast-stack').innerText,
    treeSub: document.querySelector('.tree-model .model-sub')?.textContent ?? '',
    hasTriangleStat: Boolean(document.getElementById('stat-tri')),
    triangleWords: document.body.innerText.match(/三角(?:面|片|网格|形|剖分|化)/g) ?? [],
  }));
  check(
    '检查器显示顶点 / 多边形 / 最大边数，不再显示三角面',
    polygonText.stats.includes('44 顶点') &&
      polygonText.stats.includes('24 多边形') &&
      polygonText.stats.includes('22 最大边数') &&
      !polygonText.hasTriangleStat &&
      polygonText.triangleWords.length === 0,
    JSON.stringify(polygonText),
  );
  check(
    '载入提示、状态栏与文件树按原始多边形计数',
    polygonText.status.includes('24 多边形') && polygonText.toast.includes('24 个多边形') && polygonText.treeSub === '多边形网格',
    JSON.stringify(polygonText),
  );
  check(
    '边索引只含 66 条原始多边形边与 132 条邻接关系（无三角剖分对角线）',
    JSON.stringify(polygonState.edgeTopologies[0]) === JSON.stringify({ edges: 66, boundaryEdges: 66, incidences: 132 }),
    JSON.stringify(polygonState.edgeTopologies[0]),
  );
  await page.locator('.tool-mode[data-style="wireframe"]').click();
  await page.waitForTimeout(280);
  const polygonWire = await page.evaluate(() => {
    const s = window.__meshview.getState();
    return { style: s.style, polygons: s.lastStats.polygons, lines: s.lastStats.lines };
  });
  check(
    '线框仅绘制 132 条多边形面边（不是 84 三角片 × 3 = 252 条剖分边）',
    polygonWire.style === 'wireframe' && polygonWire.polygons === 24 && polygonWire.lines === 132,
    JSON.stringify(polygonWire),
  );
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '22-polygon-wireframe.png') });
  await page.locator('.tool-mode[data-style="smooth"]').click();
  await page.locator('#btn-overlay').click();
  await page.waitForTimeout(260);
  const polygonOverlay = await page.evaluate(() => {
    const s = window.__meshview.getState();
    return { style: s.style, overlay: s.wireOverlay, polygons: s.lastStats.polygons, lines: s.lastStats.lines };
  });
  check(
    '光滑模式的叠加线框同样只绘制原始多边形边界（s off 使面片保持平面着色）',
    polygonOverlay.style === 'smooth' && polygonOverlay.overlay && polygonOverlay.polygons === 24 && polygonOverlay.lines === 132,
    JSON.stringify(polygonOverlay),
  );
  await page.screenshot({ path: path.join(TEST_RESULTS, 'e2e', '23-polygon-overlay.png') });
  await page.locator('#btn-overlay').click();
  await page.waitForTimeout(120);

  await page.locator('#pick-modes button[data-pick="face"]').click();
  await page.waitForTimeout(150);
  const polygonBox = await page.locator('#viewport').boundingBox();
  let polygonCap = null;
  outerPolygonCap: for (let ly = 70; ly <= 480 && !polygonCap; ly += 16) {
    for (let lx = 100; lx <= 760 && !polygonCap; lx += 16) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.kind === 'face' && info.polygonSize === 22) polygonCap = { lx, ly, info };
    }
  }
  check(
    '面拾取命中 22 边形端面，并保留 22 个原始顶点索引',
    Boolean(polygonCap) && polygonCap.info.faceIndex === 0 && polygonCap.info.vertexIndices.length === 22,
    JSON.stringify(polygonCap?.info).slice(0, 260),
  );
  if (polygonCap) {
    await page.mouse.move(polygonBox.x + polygonCap.lx, polygonBox.y + polygonCap.ly);
    await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
    await page.mouse.click(polygonBox.x + polygonCap.lx, polygonBox.y + polygonCap.ly);
    await page.waitForFunction(() => window.__meshview.getState().locked?.kind === 'face');
    await page.waitForTimeout(160);
    const capPanel = await page.locator('.pick-card').innerText();
    check(
      '22 边形拾取面板按多边形拓扑显示，不含三角片编号 / 重心坐标',
      capPanel.includes('面片 #1') && capPanel.includes('22 边形') && !/三角片|重心坐标|三角剖分/.test(capPanel),
      capPanel.slice(0, 500),
    );
    await page.locator('#pick-vertex-details summary').click();
    await page.waitForTimeout(120);
    check(
      '22 边形面顶点明细保留全部 22 个原始顶点',
      (await page.locator('#pick-vertices-summary').textContent()).includes('22') && (await page.locator('#pick-vertices .vertex-line').count()) === 22,
      String(await page.locator('#pick-vertices .vertex-line').count()),
    );
    await page.locator('#btn-copy-detail').click();
    await page.waitForTimeout(180);
    const capClipboard = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
    check(
      '复制的面拾取详情含 22 边形顶点，不含三角剖分 / 重心坐标字段',
      capClipboard.includes('多边形边数: 22') &&
        capClipboard.includes('面顶点:') &&
        !/三角片|重心坐标|三角剖分/.test(capClipboard),
      capClipboard.slice(0, 320),
    );
    await page.locator('#btn-unlock').click();
    await page.waitForTimeout(120);
  }

  await page.locator('#pick-modes button[data-pick="line"]').click();
  await page.waitForTimeout(180);
  let polygonEdge = null;
  outerPolygonEdge: for (let ly = 80; ly <= 720 && !polygonEdge; ly += 12) {
    for (let lx = 80; lx <= 780 && !polygonEdge; lx += 12) {
      const info = await pickAtLocal(page, lx, ly);
      if (info && info.kind === 'edge') polygonEdge = { lx, ly, info };
    }
  }
  check(
    '网格边拾取只命中原始多边形边界（邻接两个原始面片）',
    Boolean(polygonEdge) &&
      polygonEdge.info.boundary === true &&
      polygonEdge.info.adjacentFaces.length === 2 &&
      polygonEdge.info.adjacentFaces.every((f) => f.polygonSize === 4 || f.polygonSize === 22),
    JSON.stringify(polygonEdge?.info).slice(0, 320),
  );
  if (polygonEdge) {
    await page.mouse.move(polygonBox.x + polygonEdge.lx, polygonBox.y + polygonEdge.ly);
    await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'edge');
    await page.waitForTimeout(120);
    const polygonEdgePanel = await page.locator('#pick-sub').innerText();
    check(
      '边信息面板显示“多边形边界边”，不暴露剖分对角线',
      polygonEdgePanel.includes('多边形边界边') && !/剖分对角线|三角片|三角剖分/.test(polygonEdgePanel),
      polygonEdgePanel.slice(0, 300),
    );
  }
  await page.close();

  // ── 17. File tree: full-name hover tooltip and clipping ──────────────────
  section('文件树：完整文件名提示与文字不越界');
  page = await freshPage(context);
  const longFileName = 'very-long-网格模型文件名-for-overflow-test-一二三四五六七八九十.obj';
  await page.setInputFiles('#file-input', {
    name: longFileName,
    mimeType: 'text/plain',
    buffer: fs.readFileSync(path.join(SAMPLES, 'mixed-primitives.obj')),
  });
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await page.waitForTimeout(180);
  const treeHover = await page.evaluate(() => {
    const node = document.querySelector('.tree-model');
    const row = node.querySelector('.tree-row');
    const title = node.querySelector('.model-title');
    return {
      nodeTitle: node.getAttribute('title'),
      rowTitle: row.getAttribute('title'),
      titleText: title.textContent,
      titleTruncated: title.scrollWidth > title.clientWidth,
      oldHint: node.outerHTML.includes('单击选择'),
      modelSub: node.querySelector('.model-sub')?.textContent ?? '',
    };
  });
  check(
    '悬停模型节点只显示完整文件名，不再显示“单击选择…”提示',
    treeHover.nodeTitle === longFileName &&
      treeHover.rowTitle === longFileName &&
      treeHover.titleText === longFileName &&
      treeHover.titleTruncated &&
      !treeHover.oldHint &&
      /^(多边形网格|三角网格)( \/ (线段|点云))*$/.test(treeHover.modelSub) && await page.locator('.tree-kids, .tree-chevron').count() === 0,
    JSON.stringify(treeHover),
  );
  await page.setViewportSize({ width: 1240, height: 900 });
  await page.waitForTimeout(350);
  const treeFit = await page.evaluate(() => {
    const node = document.querySelector('.tree-model');
    const nr = node.getBoundingClientRect();
    const bad = [];
    for (const el of node.querySelectorAll('.tree-row *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.left < nr.left - 0.5 || r.right > nr.right + 0.5)) {
        bad.push({ cls: el.className, text: (el.textContent || '').slice(0, 28), left: r.left, right: r.right, nodeRight: nr.right });
      }
    }
    const firstRow = node.querySelector('.tree-row');
    const parent = document.getElementById('left-panel');
    return {
      bad: bad.slice(0, 6),
      panelOverflow: parent.scrollWidth - parent.clientWidth,
      rowScroll: firstRow.scrollWidth - firstRow.clientWidth,
      titleOverflow: getComputedStyle(node.querySelector('.model-title')).textOverflow,
      subOverflow: getComputedStyle(node.querySelector('.model-sub')).textOverflow,
    };
  });
  check(
    '窄侧栏下文件树与详情文字不越出节点边框（省略号收束）',
    treeFit.bad.length === 0 && treeFit.panelOverflow <= 1 && treeFit.rowScroll <= 1 && treeFit.titleOverflow === 'ellipsis' && treeFit.subOverflow === 'ellipsis',
    JSON.stringify(treeFit),
  );
  await page.close();

  check('全流程无页面异常', pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '));
  check('浏览器控制台无错误', consoleErrors.length === 0, consoleErrors.slice(0, 4).join(' | '));
  await context.close();
} catch (err) {
  check('E2E 运行器异常', false, err instanceof Error ? err.stack || err.message : String(err));
} finally {
  if (browser) await browser.close().catch(() => {});
  stopPreview(server);
}

const failed = results.filter((r) => !r.ok);
const report = {
  generatedAt: new Date().toISOString(),
  passed: results.length - failed.length,
  failed: failed.length,
  total: results.length,
  pageErrors,
  consoleErrors,
  results,
};
fs.writeFileSync(path.join(TEST_RESULTS, 'e2e-report.json'), JSON.stringify(report, null, 2));
console.log(`\nE2E summary: ${report.passed}/${report.total} checks passed${failed.length ? `, ${failed.length} FAILED` : ''}`);
if (failed.length) {
  for (const f of failed) console.log(`  FAILED [${f.section}] ${f.name}: ${f.detail}`);
  process.exitCode = 1;
}
