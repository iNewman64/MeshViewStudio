import assert from 'node:assert/strict';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { ROOT, TEST_RESULTS, ensureDir, startPreview, launchBrowser, waitForModelLoaded, waitForSampleOrModel } from './lib/harness.mjs';

const exe = process.argv[2];
const server = exe ? null : await startPreview(4186);
ensureDir(TEST_RESULTS);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const dev = exe === '--electron';
const app = exe ? await electron.launch({ executablePath: path.resolve(dev ? 'node_modules/electron/dist/electron.exe' : exe), cwd: ROOT, env,
  args: [...(dev ? ['.'] : []), '--user-data-dir=' + path.join(TEST_RESULTS, 'audit-profile')] }) : null;
const browser = app ? null : await launchBrowser();
const errors = [];
try {
  const page = app ? await app.firstWindow() : await browser.newPage({ viewport: { width: 1460, height: 930 } });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  if (server) await page.goto(server.url);
  await waitForSampleOrModel(page);
  if (app) {
    await page.evaluate(() => {
      const files = Array.from({ length: 12 }, (_, i) =>
        ({ name: i + '.obj', path: 'C:/models/' + i + '.obj', when: Date.now() - i }));
      localStorage.setItem('meshview.recent.v1', JSON.stringify(files));
    });
    await page.reload();
    await waitForSampleOrModel(page);
    assert.equal(await page.locator('.recent-item').count(), 10);
    assert.equal(await page.locator('.recent-item-name').last().innerText(), '9.obj');
    await page.click('#btn-clear-recent');
  }
  const meshMenu = page.locator('[data-menu="mesh"] .menu-trigger');
  const command = async action => {
    await meshMenu.click();
    await page.locator(`[data-action="audit:${action}"]`).click();
  };
  const model = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  const face = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  await command('open');
  assert(await page.isDisabled('#audit-run'));
  await page.setInputFiles('#file-input', [
    model('边界.obj', face),
    model('重叠.obj', face + 'v 0.25 0.25 0\nv 1.25 0.25 0\nv 0.25 1.25 0\nf 4 5 6\n'),
  ]);
  await waitForModelLoaded(page,2);
  const select = i => page.locator('.model-row').nth(i).click();
  const audit = async () => {
    await page.click('#audit-run');
    await page.waitForFunction(() => !!document.querySelector('#audit-rows input') || document.querySelector('#audit-run').textContent === '审核');
    console.log(await page.innerText('#audit-status'));
    assert.equal(await page.locator('#audit-rows input').count(),10);
  };
  const canvas = page.locator('#viewport');
  const rect = await canvas.boundingBox();
  const right = async () => {
    await page.mouse.click(rect.x + rect.width - 60,rect.y + rect.height - 95,{button:'right'});
    await page.mouse.move(10, 100);
  };
  const pixels = () => page.evaluate(() => {
    const gl = document.querySelector('#viewport').getContext('webgl2');
    const buf = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,buf);
    let sum=0;
    for (let i=0;i<buf.length;i+=4) sum+=buf[i]+buf[i+1]+buf[i+2];
    if (gl.getError()) throw Error('WebGL error');
    return sum;
  });
  const waitChange = async (old, changed) => {
    const start = Date.now();
    while (((await pixels()) !== old) !== changed) {
      if (Date.now() - start > 5000) throw Error('Unexpected overlay pixels: ' + await page.locator('body').innerText());
      await page.waitForTimeout(80);
    }
  };
  await select(1);
  assert.equal(await page.innerText('#audit-name'), '重叠.obj');
  await page.waitForTimeout(200);
  const clean = await pixels();
  await audit();
  const box = page.locator('#audit-rows input[value="overlap"]');
  assert.equal(await box.locator('..').locator('b').innerText(), '2');
  await box.check();
  await waitChange(clean,true);
  await page.locator('#audit-rows input[value="boundary"]').check();
  await page.mouse.move(10,100);
  await page.waitForFunction(() => !document.querySelector('.toast'));
  await page.waitForTimeout(100);
  await page.screenshot({path:path.join(TEST_RESULTS, 'audit.png')});
  await right();
  await waitChange(clean,false);
  assert.equal(await page.locator('#audit-rows input:checked').count(),0);
  await select(0);
  assert.equal(await page.innerText('#audit-name'),'边界.obj');
  assert.equal(await page.locator('#audit-rows input').count(),0);
  await audit();
  assert(await box.isDisabled());
  assert.match(await page.innerText('#audit-status'), /未发现拓扑错误\s+非水密/);
  const panel = page.locator('.audit-window');
  const original = await panel.boundingBox();
  await page.mouse.move(original.x + 45, original.y + 15);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width + 100, rect.y + 150, { steps: 6 });
  await page.mouse.up();
  const moved = await panel.boundingBox();
  assert(moved.x > original.x && moved.x + moved.width <= rect.x + rect.width + 1, 'panel confined to viewport');
  const detach = async () => {
    const opened = app ? app.waitForEvent('window', { timeout: 8000 }) : page.waitForEvent('popup');
    await page.click('#audit-detach');
    const popup = await opened;
    popup.setDefaultTimeout(7000);
    assert.equal(await popup.innerText('#audit-name'), '边界.obj');
    return popup;
  };
  const popup = await detach();
  assert.equal(await popup.locator('#audit-rows input').count(), 10);
  await select(1);
  assert.equal(await popup.innerText('#audit-name'), '重叠.obj');
  await popup.click('#audit-run');
  await popup.locator('#audit-rows input[value="overlap"]').check();
  await waitChange(clean, true);
  await popup.click('#audit-detach');
  await panel.waitFor();
  assert.equal(await page.locator('#audit-rows input:checked').count(), 1);
  await select(0);
  const second = await detach();
  await second.close();
  await page.waitForFunction(() => document.querySelector('.audit-window')?.hidden);
  console.log('drag, detached audit, reattach and external close OK');
  await select(1);
  for (const action of ['boundary','overlap']) {
    await command(action);
    assert(await page.isHidden('.audit-window'));
    await waitChange(clean,true);
    await right();
    await waitChange(clean,false);
    console.log(action, 'highlight and right-click OK');
  }
  const state = () => page.evaluate(() => window.__meshview.getState());
  const isolate = async (i, restore = false) => {
    await page.locator('.model-row').nth(i).click({ button: 'right' });
    await page.locator('.model-menu button').nth(restore ? 1 : 0).click();
  };
  const split = async mode => {
    await page.click('[data-menu="view"] .menu-trigger');
    await page.click('[data-action="split:' + mode + '"]');
  };
  const ids = (await state()).models.map(m => m.id);
  await split('v');
  await page.locator('.tree-model .eye').nth(0).click();
  await isolate(0);
  assert.deepEqual((await state()).visibleModelIds, [ids[0]]);
  assert.deepEqual((await state()).paneDisplays[1].hidden, []);
  await isolate(1);
  assert.deepEqual((await state()).visibleModelIds, [ids[1]]);
  await isolate(0);
  await isolate(0, true);
  assert.deepEqual((await state()).visibleModelIds, [ids[1]]);
  await page.locator('.tree-model .eye').nth(0).click();
  await select(1);
  await split('none');
  console.log('isolate, switch, restore previous visibility in a split view OK');
  await command('open');
  await page.locator('.tree-model.active .remove').click();
  assert.equal(await page.innerText('#audit-name'),'边界.obj');
  await page.setInputFiles('#file-input', model('顶点.obj', face + 'v 0 1 0\n'));
  await waitForModelLoaded(page, 2);
  await audit();
  const beforePoints = await pixels();
  await page.locator('#audit-rows input[value="duplicates"]').check();
  await waitChange(beforePoints,true);
  await right();
  await waitChange(beforePoints,false);
  await page.locator('[data-menu="file"] .menu-trigger').click();
  await page.locator('[data-action="clearScene"]').click();
  assert(await page.isDisabled('#audit-run'));
  assert.equal(await page.locator('.tree-model').count(),0);
  // A covered triangle must not change any pixels, even with all overlays active.
  await page.setInputFiles('#file-input', [
    model('back.obj', face + 'v 0 0 0\nf 4 2 3\n'),
    model('cover.obj', 'v -2 -2 1\nv 3 -2 1\nv 3 3 1\nv -2 3 1\nf 1 2 3 4\n'),
  ]);
  await waitForModelLoaded(page, 2);
  await select(0);
  await page.click('[data-preset="top"]');
  await page.waitForFunction(() => window.__meshview.getState().bvhBuilding === 0);
  await audit();
  await page.mouse.move(10,100);
  await page.waitForTimeout(150);
  const covered = await pixels();
  for (const id of ['badEdges', 'duplicates', 'overlap']) {
    await page.locator('#audit-rows input[value="' + id + '"]').check();
  }
  await page.waitForTimeout(180);
  assert.equal(await pixels(), covered, 'covered edges, faces and vertices should all be invisible');
  await page.locator('.tree-model .eye').nth(1).click();
  await waitChange(covered, true);
  await page.waitForTimeout(180);
  const exposed = await pixels();
  await right();
  await waitChange(exposed, true);
  console.log('occluded highlights hidden and exposed marks visible OK');
  await page.locator('.audit-window header .icon-btn').click();
  const target = await page.evaluate(() => window.__meshview.projectPoint([0.25,0.25,0]));
  await page.mouse.click(rect.x + target.x, rect.y + target.y);
  await page.waitForFunction(() => !document.querySelector('#marker-locked').hidden);
  assert.equal((await state()).locked.kind, 'face');
  await page.locator('.tree-model .eye').nth(1).click();
  await page.waitForFunction(() => document.querySelector('#marker-locked').hidden);
  await page.waitForTimeout(150);
  const hiddenSelection = await pixels();
  assert((await state()).locked);
  await right();
  await page.waitForTimeout(100);
  assert.equal(await pixels(), hiddenSelection, 'covered selection cannot draw over the foreground');
  assert.equal((await state()).locked, null);
  console.log('covered picked face outline and marker hidden OK');
  assert.deepEqual(errors,[]);
  console.log('Mesh quality UI passed', exe || 'browser');
} finally {
  if (errors.length) console.error(errors);
  await browser?.close();
  await app?.close();
  server?.stop();
}
