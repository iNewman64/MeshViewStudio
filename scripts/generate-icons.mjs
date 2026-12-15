// Renders MeshView Studio's application icon with the locally installed Chrome and packs
// PNG-compressed entries into a Windows .ico file (no native image libraries required).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(root, 'build');
fs.mkdirSync(buildDir, { recursive: true });

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const executablePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!executablePath) {
  console.error('No Chrome/Edge executable found; set CHROME_PATH to generate icons.');
  process.exit(1);
}

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="100%" height="100%">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.8" y2="1">
      <stop offset="0" stop-color="#193341"/>
      <stop offset="0.52" stop-color="#0e1d28"/>
      <stop offset="1" stop-color="#080e15"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="48%" r="54%">
      <stop offset="0" stop-color="#7addd5" stop-opacity=".28"/>
      <stop offset=".62" stop-color="#4b9ea7" stop-opacity=".08"/>
      <stop offset="1" stop-color="#3b7f93" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="top" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#d6faf5"/>
      <stop offset=".5" stop-color="#9be6dd"/>
      <stop offset="1" stop-color="#5bc1b9"/>
    </linearGradient>
    <linearGradient id="left" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2a6f78"/>
      <stop offset="1" stop-color="#13313e"/>
    </linearGradient>
    <linearGradient id="right" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#398e91"/>
      <stop offset="1" stop-color="#184551"/>
    </linearGradient>
    <filter id="soft" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="11"/>
    </filter>
  </defs>
  <rect x="5" y="5" width="246" height="246" rx="54" fill="url(#bg)"/>
  <rect x="5" y="5" width="246" height="246" rx="54" fill="none" stroke="#3a5a69" stroke-width="2.5" stroke-opacity=".8"/>
  <rect x="12" y="12" width="232" height="232" rx="48" fill="none" stroke="#a4e8e1" stroke-opacity=".10" stroke-width="1.5"/>
  <circle cx="128" cy="124" r="86" fill="url(#glow)"/>
  <g filter="url(#soft)" opacity=".5">
    <polygon points="128,38 206,82 128,224 50,178" fill="#49b9b4" opacity=".36"/>
  </g>
  <g>
    <polygon points="128,34 210,80 128,126 46,80" fill="url(#top)"/>
    <polygon points="46,80 128,126 128,222 46,174" fill="url(#left)"/>
    <polygon points="210,80 210,174 128,222 128,126" fill="url(#right)"/>
    <polygon points="128,34 210,80 128,126 46,80" fill="none" stroke="#d9fff9" stroke-opacity=".62" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M128 126v96M46 80l82 46 82-46M46 174l82-48 82 48" fill="none" stroke="#d2f8f2" stroke-opacity=".5" stroke-width="2" stroke-linejoin="round"/>
    <path d="M89 69.5 128 91l39-21.5M128 91v13" fill="none" stroke="#1c545e" stroke-opacity=".45" stroke-width="1.6"/>
    <circle cx="128" cy="126" r="10" fill="#10222b" fill-opacity=".8" stroke="#ffbb6a" stroke-width="4.2"/>
    <circle cx="128" cy="126" r="3.6" fill="#ffe1b8"/>
    <circle cx="197" cy="92" r="4.5" fill="#ffe1b8" fill-opacity=".9"/>
  </g>
  <path d="M38 65c3-17 12-26 29-30" fill="none" stroke="#d6faf5" stroke-opacity=".3" stroke-width="3" stroke-linecap="round"/>
</svg>`;

const browser = await chromium.launch({ executablePath, headless: true, args: ['--force-device-scale-factor=1'] });
const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
await page.setContent(
  `<html><head><style>html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden}svg{display:block;width:100vw;height:100vh}</style></head><body>${svg}</body></html>`,
);
await page.waitForTimeout(120);

const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = new Map();
for (const size of sizes) {
  await page.setViewportSize({ width: size, height: size });
  await page.waitForTimeout(60);
  const buf = await page.screenshot({ type: 'png', omitBackground: true });
  pngs.set(size, buf);
}
await page.setViewportSize({ width: 512, height: 512 });
await page.waitForTimeout(80);
const large = await page.screenshot({ type: 'png', omitBackground: true });
fs.writeFileSync(path.join(buildDir, 'icon.png'), large);
await browser.close();

// ICONDIR + ICONDIRENTRY headers, followed by PNG-compressed image payloads.
const count = sizes.length;
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(count, 4);
const entries = [];
let offset = 6 + count * 16;
for (const size of sizes) {
  const png = pngs.get(size);
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size >= 256 ? 0 : size, 0);
  entry.writeUInt8(size >= 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2);
  entry.writeUInt8(0, 3);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += png.length;
  entries.push({ png, entry });
}
const ico = Buffer.concat([header, ...entries.map((e) => e.entry), ...entries.map((e) => e.png)]);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico);
fs.writeFileSync(path.join(buildDir, 'icon-256.png'), pngs.get(256));
console.log(`icons written: build/icon.ico (${ico.length} bytes, ${count} sizes), build/icon.png (512px)`);
