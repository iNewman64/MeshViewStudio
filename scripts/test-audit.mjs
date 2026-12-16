import assert from 'node:assert/strict';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { ROOT, TEST_RESULTS, ensureDir, startPreview, launchBrowser, waitForModelLoaded, waitForSampleOrModel } from './lib/harness.mjs';

const exe = process.argv[2];
const server = exe ? null : await startPreview(4186);
ensureDir(TEST_RESULTS);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = exe ? await electron.launch({ executablePath: path.resolve(exe), cwd: ROOT, env,
  args: ['--user-data-dir=' + path.join(TEST_RESULTS, 'audit-profile')] }) : null;
const browser = app ? null : await launchBrowser();
const errors = [];
try {
  const page = app ? await app.firstWindow() : await browser.newPage({ viewport: { width: 1460, height: 930 } });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  if (server) await page.goto(server.url);
  await waitForSampleOrModel(page);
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
  await page.locator('.audit-window header button').click();
  await select(1);
  for (const action of ['boundary','overlap']) {
    await command(action);
    assert(await page.isHidden('.audit-window'));
    await waitChange(clean,true);
    await right();
    await waitChange(clean,false);
    console.log(action, 'highlight and right-click OK');
  }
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
  assert.deepEqual(errors,[]);
  console.log('Mesh quality UI passed', exe || 'browser');
} finally {
  if (errors.length) console.error(errors);
  await browser?.close();
  await app?.close();
  server?.stop();
}
