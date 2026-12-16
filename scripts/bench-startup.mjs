// Cold-start profiler for the desktop build (run after `npm run pack:dir` / pack:fast).
//
// Measures wall time from spawning the executable until the app:// page target exists
// (the window can already be visible), until window.__meshview is installed (app ready),
// plus the app's own performance.now() phase timings. Each run uses a fresh profile so
// localStorage state from previous sessions cannot affect startup.
//
// Usage:
//   node scripts/bench-startup.mjs [--exe "<path to MeshView Studio.exe>"] [--runs 2]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright-core';
import { ROOT, TEST_RESULTS, ensureDir } from './lib/harness.mjs';

const arg = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const exe = path.resolve(arg('--exe') || path.join(ROOT, 'release', 'win-unpacked', 'MeshView Studio.exe'));
const runs = Math.max(1, Number(arg('--runs') || 2));
if (!fs.existsSync(exe)) {
  console.error(`Startup executable not found: ${exe}\nRun npm run pack:fast (or pack:dir) first.`);
  process.exit(1);
}
ensureDir(TEST_RESULTS);
const profilesDir = path.join(TEST_RESULTS, 'startup-profiles');
ensureDir(profilesDir);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const isWindows = process.platform === 'win32';
let port = 9320;
const runsResult = [];

function cleanup(tag) {
  if (!isWindows) return;
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${tag}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: 'ignore' },
    );
  } catch {
    /* best-effort cleanup */
  }
}

for (let i = 0; i < runs; i++) {
  const tag = `mvbench-${process.pid}-${Date.now()}-${i}`;
  const profile = path.join(profilesDir, tag);
  fs.rmSync(profile, { recursive: true, force: true });
  const p = port++;
  await sleep(350);
  const t0 = performance.now();
  spawn(exe, [`--remote-debugging-port=${p}`, `--user-data-dir=${profile}`], {
    cwd: path.dirname(exe),
    env,
    stdio: 'ignore',
  });
  let target = false;
  while (performance.now() - t0 < 45_000) {
    try {
      const res = await fetch(`http://127.0.0.1:${p}/json/list`);
      if (res.ok) {
        const list = await res.json();
        if (list.some((x) => x.type === 'page' && x.url.startsWith('app://bundle'))) {
          target = true;
          break;
        }
      }
    } catch {
      /* CDP port not open yet */
    }
    await sleep(20);
  }
  const targetMs = performance.now() - t0;
  try {
    if (!target) throw new Error('page target did not appear within 45 s');
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${p}`);
    const pages = browser.contexts().flatMap((c) => c.pages());
    const page = pages.find((x) => x.url().startsWith('app://bundle'));
    if (!page) throw new Error('app://bundle page not found');
    await page.waitForFunction(() => window.__meshview !== undefined, null, { timeout: 30_000 });
    const apiMs = performance.now() - t0;
    const measured = await page.evaluate(() => ({
      timing: window.__meshview.getStartupTiming(),
      rendererInit: window.__meshview.getDebug().rendererInit,
      paints: performance.getEntriesByType('paint').map((x) => ({ name: x.name, startTime: Math.round(x.startTime) })),
      visibility: document.visibilityState,
    }));
    const row = {
      run: i + 1,
      targetMs: Math.round(targetMs),
      appReadyMs: Math.round(apiMs),
      firstPaintMs: measured.paints.find((x) => x.name === 'first-paint')?.startTime ?? null,
      firstContentfulPaintMs: measured.paints.find((x) => x.name === 'first-contentful-paint')?.startTime ?? null,
      startupTiming: measured.timing,
      rendererInit: measured.rendererInit,
      visibility: measured.visibility,
    };
    console.log(
      `run ${i + 1}: target ${row.targetMs} ms · app ready ${row.appReadyMs} ms · FCP ${row.firstContentfulPaintMs} ms · ` +
        `renderer ${Math.round(measured.rendererInit?.totalMs ?? 0)} ms (context ${Math.round(measured.rendererInit?.contextMs ?? 0)} / programs ${Math.round(measured.rendererInit?.programsMs ?? 0)})`,
    );
    runsResult.push(row);
    try {
      await page.evaluate(() => window.close());
    } catch {
      /* ignore */
    }
    await browser.close().catch(() => {});
  } catch (err) {
    console.error(`run ${i + 1} failed: ${err instanceof Error ? err.message : err}`);
    runsResult.push({ run: i + 1, error: String(err) });
    process.exitCode = 1;
  }
  await sleep(350);
  cleanup(tag);
  await sleep(650);
}

const report = {
  generatedAt: new Date().toISOString(),
  exe,
  exeBytes: fs.statSync(exe).size,
  platform: process.platform,
  node: process.version,
  gpuRendererInPage: undefined,
  definitions: {
    targetMs: 'spawn -> CDP page target app://bundle available (window is already visible)',
    appReadyMs: 'spawn -> window.__meshview installed (WebGL + shaders + UI ready)',
    startupTiming: 'performance.now() timestamps inside the renderer',
  },
  runs: runsResult,
};
const reportPath = path.join(TEST_RESULTS, 'startup.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(`Results saved ${path.relative(ROOT, reportPath)}`);
