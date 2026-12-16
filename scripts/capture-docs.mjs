// Captures a clean, deterministic set of documentation screenshots from the built app.
// Usage: npm run build && node scripts/capture-docs.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  SAMPLES,
  ensureDir,
  launchBrowser,
  startPreview,
  stopPreview,
  waitForBvhReady,
  waitForModelLoaded,
  waitForSampleOrModel,
} from './lib/harness.mjs';

const outDir = path.join(ROOT, 'docs', 'screenshots');
ensureDir(outDir);
const server = await startPreview(4183);
let browser;
const errors = [];

async function newFreshPage(context) {
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(server.url, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.removeItem('meshview.prefs.v1'));
  await page.reload({ waitUntil: 'networkidle' });
  await waitForSampleOrModel(page);
  return page;
}

async function noToasts(page) {
  await page.waitForFunction(() => document.getElementById('toast-stack').children.length === 0, null, { timeout: 7000 }).catch(() => {});
  await page.evaluate(() => {
    document.getElementById('toast-stack').replaceChildren();
    document.querySelector('.right-panel .panel-scroll').scrollTop = 0;
    document.querySelector('.left-panel .panel-scroll').scrollTop = 0;
  });
  await page.waitForTimeout(160);
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(outDir, name) });
  console.log('captured', name);
}

try {
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1460, height: 930 }, deviceScaleFactor: 1 });

  // 01 · Welcome
  let page = await newFreshPage(context);
  await page.waitForTimeout(850);
  await shot(page, '01-welcome.png');

  // 02 · Smooth model
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await noToasts(page);
  await shot(page, '02-smooth-sample.png');

  // 03 · Picking a face
  const box = await page.locator('#viewport').boundingBox();
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  await page.mouse.move(cx, cy);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  await page.mouse.click(cx, cy);
  await page.waitForFunction(() => window.__meshview.getState().locked?.kind === 'face');
  await page.waitForTimeout(280);
  await page.evaluate(() => {
    document.querySelector('.right-panel .panel-scroll').scrollTop = 0;
  });
  await shot(page, '03-picking-locked.png');
  await page.keyboard.press('Escape');
  await page.mouse.move(box.x + 14, box.y + 12);
  await page.waitForTimeout(150);

  // 04 · Wireframe
  await page.locator('.tool-mode[data-style="wireframe"]').click();
  await page.waitForTimeout(420);
  await shot(page, '04-wireframe.png');

  // 05 · Flat + wire overlay
  await page.locator('.tool-mode[data-style="flat"]').click();
  await page.locator('#btn-overlay').click();
  await page.waitForTimeout(320);
  await shot(page, '05-flat-wire-overlay.png');
  await page.locator('#btn-overlay').click();
  await page.locator('.tool-mode[data-style="smooth"]').click();
  await page.waitForTimeout(150);

  // 06 · Light / paper background
  await page.locator('#btn-bg').click();
  await page.locator('#bg-popover-swatches .swatch[data-color="#e9e6df"]').click();
  await page.locator('#btn-bg').click();
  await page.mouse.move(box.x + 14, box.y + 12);
  await page.waitForTimeout(260);
  await shot(page, '06-paper-background.png');
  await page.locator('#btn-bg').click();
  await page.locator('#bg-popover-swatches .swatch[data-color="#171d27"]').click();
  await page.locator('#btn-bg').click();

  // 07 · Reserved edit/process menus
  await page.locator('.menu-root[data-menu="edit"] .menu-trigger').click();
  await page.waitForTimeout(180);
  await shot(page, '07-edit-roadmap-menu.png');
  await page.keyboard.press('Escape');
  await page.close();

  // 08 · Mixed primitives
  page = await newFreshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'mixed-primitives.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await noToasts(page);
  const boxM = await page.locator('#viewport').boundingBox();
  let target = null;
  outer: for (let ly = 200; ly <= 720; ly += 20) {
    for (let lx = 300; lx <= 900; lx += 20) {
      const info = await page.evaluate(([x, y]) => window.__meshview.pickAtLocal(x, y), [lx, ly]);
      if (info && info.kind === 'face' && info.polygonSize === 8) {
        target = { lx, ly };
        break outer;
      }
    }
  }
  await page.mouse.move(boxM.x + target.lx, boxM.y + target.ly);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  await page.mouse.click(boxM.x + target.lx, boxM.y + target.ly);
  await page.waitForFunction(() => window.__meshview.getState().locked?.kind === 'face');
  await page.waitForTimeout(260);
  await page.evaluate(() => {
    document.querySelector('.right-panel .panel-scroll').scrollTop = 0;
  });
  await shot(page, '08-mixed-primitives.png');
  await page.close();

  // 09 · 1e-8 thin sheet, zoomed under the cursor
  page = await newFreshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'thin-sheets-1e-8.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await noToasts(page);
  const boxT = await page.locator('#viewport').boundingBox();
  let best = null;
  for (let ly = 200; ly <= 560; ly += 12) {
    for (let lx = 240; lx <= 640; lx += 12) {
      const info = await page.evaluate(([x, y]) => window.__meshview.pickAtLocal(x, y), [lx, ly]);
      if (info && info.kind === 'face') {
        const score = Math.hypot(info.point[0] - 1e9 - 1 / 3, info.point[1] + 1e9 - 1 / 3);
        if (!best || score < best.score) best = { lx, ly, score };
      }
    }
  }
  await page.mouse.move(boxT.x + best.lx, boxT.y + best.ly);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  for (let i = 0; i < 45; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(19);
  }
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    document.querySelector('.right-panel .panel-scroll').scrollTop = 0;
  });
  await shot(page, '09-thin-sheet-1e-8.png');
  await page.close();

  // 10 · High-coordinate precision tetrahedron with full precision readout
  page = await newFreshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'precision-tetra.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await noToasts(page);
  const boxP = await page.locator('#viewport').boundingBox();
  await page.mouse.move(boxP.x + boxP.width * 0.5, boxP.y + boxP.height * 0.5);
  await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'face');
  await page.mouse.click(boxP.x + boxP.width * 0.5, boxP.y + boxP.height * 0.5);
  await page.waitForFunction(() => Boolean(window.__meshview.getState().locked));
  await page.locator('#pick-vertex-details summary').click();
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    document.querySelector('.right-panel .panel-scroll').scrollTop = 150;
  });
  await shot(page, '10-precision-tetra.png');
  await page.close();

  // 11 · Mesh boundary edge with adjacent original faces
  page = await newFreshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await noToasts(page);
  await page.locator('#pick-modes button[data-pick="line"]').click();
  await page.waitForTimeout(160);
  const boxE = await page.locator('#viewport').boundingBox();
  let edge = null;
  outerEdge: for (let ly = 140; ly <= 640; ly += 8) {
    for (let lx = 160; lx <= 700; lx += 8) {
      const info = await page.evaluate(([x, y]) => window.__meshview.pickAtLocal(x, y), [lx, ly]);
      if (info && info.kind === 'edge' && info.boundary) {
        edge = { lx, ly };
        break outerEdge;
      }
    }
  }
  if (edge) {
    await page.mouse.move(boxE.x + edge.lx, boxE.y + edge.ly);
    await page.waitForFunction(() => window.__meshview.getState().hover?.kind === 'edge');
    await page.mouse.click(boxE.x + edge.lx, boxE.y + edge.ly);
    await page.waitForFunction(() => window.__meshview.getState().locked?.kind === 'edge');
    await page.locator('#pick-vertex-details summary').click();
    await page.waitForTimeout(240);
    await page.evaluate(() => {
      document.querySelector('.right-panel .panel-scroll').scrollTop = 238;
    });
    await shot(page, '11-edge-adjacent-faces.png');
  } else {
    errors.push('capture-docs: edge target not found');
  }
  await page.close();

  // 12 / 13 · Horizontal and vertical split views
  page = await newFreshPage(context);
  await page.setInputFiles('#file-input', path.join(SAMPLES, 'torus-knot.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await noToasts(page);
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  await page.locator('.menu-item[data-action="split:h"]').click();
  await page.waitForFunction(() => window.__meshview.getState().paneCount === 2);
  await page.waitForTimeout(550);
  await shot(page, '12-split-horizontal.png');
  await page.locator('.menu-root[data-menu="view"] .menu-trigger').click();
  await page.locator('.menu-item[data-action="split:v"]').click();
  await page.waitForFunction(() => window.__meshview.getState().viewSplit === 'v');
  await page.waitForTimeout(550);
  await shot(page, '13-split-vertical.png');
  await page.close();

  // 14 / 15 · Reversed-winding triangle pair: backlight enabled then disabled
  page = await newFreshPage(context);
  await page.setInputFiles('#file-input', path.join(ROOT, 'tests', 'fixtures', 'backface-pair.obj'));
  await waitForModelLoaded(page);
  await waitForBvhReady(page);
  await noToasts(page);
  await page.locator('#view-presets button[data-preset="top"]').click();
  await page.waitForTimeout(350);
  await shot(page, '14-backlight-on.png');
  await page.locator('#btn-backlight').click();
  await page.waitForTimeout(300);
  await shot(page, '15-backlight-off.png');
  await page.close();
  await context.close();
  if (errors.length) console.log('page errors:', errors);
} finally {
  if (browser) await browser.close().catch(() => {});
  stopPreview(server);
}
