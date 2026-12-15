import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SAMPLES = path.join(ROOT, 'public', 'samples');
export const TEST_RESULTS = path.join(ROOT, 'test-results');
export const CACHE = path.join(ROOT, '.benchmark-cache');

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('No Chrome/Edge executable found. Set CHROME_PATH before running this script.');
  return found;
}

/** Starts the already-built Vite preview (dist/) on a dedicated test port. */
export async function startPreview(port = 4182) {
  const url = `http://127.0.0.1:${port}/`;
  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing. Run "npm run build" first.');
  }
  const child = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: ROOT, stdio: 'ignore', windowsHide: true },
  );
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  const deadline = Date.now() + 20_000;
  let up = false;
  while (Date.now() < deadline) {
    if (exited) break;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(800) });
      if (res.ok) {
        up = true;
        break;
      }
    } catch {
      /* keep polling */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!up) {
    stopPreview({ child });
    throw new Error(`Preview server did not start on ${url}`);
  }
  return {
    url,
    child,
    stop: () => stopPreview({ child }),
  };
}

export function stopPreview(server) {
  if (!server?.child) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(server.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      server.child.kill('SIGTERM');
    }
  } catch {
    /* already stopped */
  }
}

export function gpuArgs() {
  const forced = process.env.MESHVIEW_GPU;
  if (forced === 'swiftshader' || forced === 'software') {
    return ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  }
  if (process.platform === 'win32') {
    return ['--use-angle=d3d11', '--ignore-gpu-blocklist'];
  }
  return ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
}

export async function launchBrowser(extraArgs = []) {
  return chromium.launch({
    executablePath: findChrome(),
    headless: true,
    args: [...gpuArgs(), ...extraArgs],
  });
}

export async function waitForSampleOrModel(page) {
  await page.waitForFunction(() => Boolean(window.__meshview), null, { timeout: 20_000 });
}

export async function waitForModelLoaded(page, count = 1, timeout = 120_000) {
  await page.waitForFunction((n) => window.__meshview?.getState().models.length >= n && !window.__meshview.getState().loading, count, {
    timeout,
  });
}

export async function waitForBvhReady(page, timeout = 120_000) {
  await page.waitForFunction(() => document.getElementById('status-bvh')?.textContent.includes('就绪'), null, { timeout });
}

export async function closeWithScreenshot(page, browser, browserErrors) {
  // kept for callers that need custom handling
  await browser.close();
}
