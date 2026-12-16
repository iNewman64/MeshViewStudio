// Reproducible one-million-triangle benchmark: load, BVH, orbit, pan, zoom and wireframe.
// Usage: npm run bench   (optional MESHVIEW_GPU=swiftshader for a software-renderer run)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  CACHE,
  ROOT,
  TEST_RESULTS,
  ensureDir,
  launchBrowser,
  startPreview,
  stopPreview,
  waitForBvhReady,
  waitForModelLoaded,
  waitForSampleOrModel,
} from './lib/harness.mjs';

ensureDir(TEST_RESULTS);
ensureDir(CACHE);
const bigFile = path.join(CACHE, 'million-grid.obj');
if (!fs.existsSync(bigFile)) {
  console.log('Generating one-million-triangle benchmark fixture…');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'generate-fixtures.mjs'), '--big'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const server = await startPreview(4181);
let browser;
const errors = [];
try {
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1460, height: 930 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(server.url, { waitUntil: 'networkidle' });
  await waitForSampleOrModel(page);

  const t0 = performance.now();
  await page.setInputFiles('#file-input', bigFile);
  await waitForModelLoaded(page, 1, 180_000);
  const loadWallMs = performance.now() - t0;
  const stateAfterLoad = await page.evaluate(() => window.__meshview.getState());
  const model = stateAfterLoad.models[0];
  const bvhStart = performance.now();
  await waitForBvhReady(page, 180_000);
  const bvhWallMs = performance.now() - bvhStart;
  // Edge adjacency is built in a second Worker for boundary picking. Wait for both
  // background indexes before measuring frame pacing so edge construction cannot be
  // mistaken for an interactive rendering cost.
  await page.waitForFunction(() => window.__meshview.getState().edgeBuilding === 0, null, { timeout: 180_000 });
  const edgeTopologyWallMs = performance.now() - bvhStart;
  await page.waitForTimeout(450);

  const env = await page.evaluate(() => ({
    renderer: document.getElementById('status-renderer')?.title || '',
    gpuShort: document.getElementById('status-renderer')?.textContent || '',
    ua: navigator.userAgent,
    width: window.__meshview.getDebug().camera.aspect,
    viewport: window.__meshview.getState().lastStats,
  }));
  const box = await page.locator('#viewport').boundingBox();
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;

  async function measure(action) {
    await page.evaluate(() => {
      window.__benchFrames = [];
      window.__benchLast = performance.now();
      window.__benchRunning = true;
      const tick = (t) => {
        window.__benchFrames.push(t - window.__benchLast);
        window.__benchLast = t;
        if (window.__benchRunning) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await action();
    await page.waitForTimeout(70);
    const frames = await page.evaluate(() => {
      window.__benchRunning = false;
      return window.__benchFrames.slice(2);
    });
    return frameStats(frames);
  }

  function frameStats(frames) {
    if (!frames.length) return { frames: 0, avgMs: null, p95Ms: null, maxMs: null, fps: null };
    const sorted = [...frames].sort((a, b) => a - b);
    const avg = frames.reduce((a, b) => a + b, 0) / frames.length;
    return {
      frames: frames.length,
      avgMs: round(avg),
      p95Ms: round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]),
      maxMs: round(Math.max(...frames)),
      fps: round(1000 / avg),
    };
  }

  function round(v, digits = 2) {
    return Number.isFinite(v) ? Number(v.toFixed(digits)) : v;
  }

  // Smooth mode orbit (drag)
  const smoothOrbit = await measure(async () => {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 1; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 1.15;
      await page.mouse.move(cx + Math.sin(a) * 115, cy + (1 - Math.cos(a)) * 34 - 10);
      await page.waitForTimeout(18);
    }
    await page.mouse.up();
  });

  // Smooth mode pan (right-button drag)
  const smoothPan = await measure(async () => {
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'right' });
    for (let i = 1; i <= 30; i++) {
      await page.mouse.move(cx + i * 2, cy + Math.sin(i * 0.3) * 12, { steps: 1 });
      await page.waitForTimeout(18);
    }
    await page.mouse.up({ button: 'right' });
  });

  // Smooth mode zoom (wheel at geometry interior / centre)
  await page.keyboard.press('r');
  await page.waitForTimeout(120);
  const smoothZoom = await measure(async () => {
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, -55);
      await page.waitForTimeout(20);
    }
    for (let i = 0; i < 10; i++) {
      await page.mouse.wheel(0, 45);
      await page.waitForTimeout(20);
    }
  });
  await page.keyboard.press('r');
  await page.waitForTimeout(150);

  const smoothStats = await page.evaluate(() => window.__meshview.getState().lastStats);
  const screenshotAt = path.join(TEST_RESULTS, 'bench-million-smooth.png');
  await page.screenshot({ path: screenshotAt });

  // Wireframe: first switch warms the edge index, then measure interactive orbit.
  await page.locator('.tool-mode[data-style="wireframe"]').click();
  await page.waitForTimeout(500);
  const wireStats = await page.evaluate(() => window.__meshview.getState().lastStats);
  const wireOrbit = await measure(async () => {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 1; i <= 40; i++) {
      const a = (i / 40) * Math.PI;
      await page.mouse.move(cx + Math.sin(a) * 105, cy - (1 - Math.cos(a)) * 26);
      await page.waitForTimeout(18);
    }
    await page.mouse.up();
  });
  await page.waitForTimeout(200);
  const wireStatsWarm = await page.evaluate(() => window.__meshview.getState().lastStats);
  await page.locator('.tool-mode[data-style="smooth"]').click();
  await page.waitForTimeout(120);

  await page.click('[data-menu="mesh"] .menu-trigger');
  await page.click('[data-action="audit:open"]');
  const auditStart = performance.now();
  await page.click('#audit-run');
  await page.waitForFunction(() => document.querySelector('#audit-rows input') ||
    document.querySelector('#audit-run').textContent === '审核', null, { timeout: 180_000 });
  const auditWallMs = round(performance.now() - auditStart, 1);
  const findings = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#audit-rows label')]
    .map(row => [row.querySelector('input').value, Number(row.querySelector('b').textContent.replaceAll(',', ''))])));
  if (findings.holes !== 1 || findings.crossings !== 0 || findings.overlap !== 0) {
    throw new Error('Grid audit failed ' + JSON.stringify(findings) + ' ' + await page.innerText('#audit-status'));
  }
  console.log('Audit', auditWallMs, 'ms', findings);
  const result = {
    auditWallMs, findings,
    generatedAt: new Date().toISOString(),
    file: path.relative(ROOT, bigFile).replaceAll('\\', '/'),
    fileBytes: fs.statSync(bigFile).size,
    vertexCount: model.vertices,
    triangleCount: model.triangles,
    gpu: env.renderer,
    userAgent: env.ua,
    viewport: env.viewport ? `${env.viewport.width} × ${env.viewport.height} CSS px` : '—',
    loadWallMs: round(loadWallMs, 1),
    endToEndLoadMs: round(model.loadMs, 1),
    parseMs: round(model.parseMs ?? 0, 1),
    bvhWallMs: round(bvhWallMs, 1),
    edgeTopologyWallMs: round(edgeTopologyWallMs, 1),
    smooth: {
      cpuSubmitMs: round(smoothStats.renderMs),
      drawCalls: smoothStats.drawCalls,
      triangles: smoothStats.triangles,
      orbit: smoothOrbit,
      pan: smoothPan,
      zoom: smoothZoom,
    },
    wireframe: {
      cpuSubmitMsWarm: round(wireStatsWarm.renderMs),
      drawCalls: wireStatsWarm.drawCalls,
      lines: wireStatsWarm.lines,
      orbit: wireOrbit,
      firstSwitchRenderMs: round(wireStats.renderMs),
    },
    errors,
  };
  fs.writeFileSync(path.join(TEST_RESULTS, 'benchmark.json'), JSON.stringify(result, null, 2));

  console.log('');
  console.log('MeshView Studio — one-million-triangle benchmark');
  console.log('──────────────────────────────────────────────────────────────');
  console.log(`GPU            ${env.renderer}`);
  console.log(`Mesh           ${result.vertexCount.toLocaleString()} vertices · ${result.triangleCount.toLocaleString()} triangles · ${(result.fileBytes / 1048576).toFixed(1)} MB OBJ`);
  console.log(`Load (wall)    ${result.loadWallMs} ms · in-app end-to-end ${result.endToEndLoadMs} ms`);
  console.log(`BVH build      ${result.bvhWallMs} ms (background pick index, after first frame)`);
  console.log(`Edge topology  ${result.edgeTopologyWallMs} ms (background edge adjacency, after first frame)`);
  console.log(`Smooth orbit   ${smoothOrbit.fps} fps avg · p95 ${smoothOrbit.p95Ms} ms · ${smoothOrbit.frames} frames`);
  console.log(`Smooth pan     ${smoothPan.fps} fps avg · p95 ${smoothPan.p95Ms} ms`);
  console.log(`Smooth zoom    ${smoothZoom.fps} fps avg · p95 ${smoothZoom.p95Ms} ms`);
  console.log(`Wire orbit     ${wireOrbit.fps} fps avg · p95 ${wireOrbit.p95Ms} ms · ${wireStatsWarm.lines.toLocaleString()} line segments warm`);
  console.log(`CPU submit     smooth ${result.smooth.cpuSubmitMs} ms · wire ${result.wireframe.cpuSubmitMsWarm} ms (JS-side, GPU async)`);
  if (errors.length) console.log(`Errors         ${errors.length}: ${errors.slice(0, 3).join(' | ')}`);
  console.log(`Results saved  ${path.relative(ROOT, path.join(TEST_RESULTS, 'benchmark.json'))}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  stopPreview(server);
}
