// Builds the recommended fast-start Windows distribution.
//
// The old NSIS "portable" exe extracts the whole Electron app to a fresh temp folder on
// EVERY launch and deletes it afterwards. On the validation machine that added roughly
// 11 seconds per start. This script packages the already-unpacked app directory as a ZIP:
// extract once, then launch `MeshView Studio.exe` directly with no per-launch unpacking.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const releaseDir = path.join(root, 'release');
const unpackedDir = path.join(releaseDir, 'win-unpacked');
const zipName = `MeshView-Studio-${pkg.version}-x64-fast.zip`;
const zipPath = path.join(releaseDir, zipName);

console.log('1/3 Building and producing release/win-unpacked…');
execSync('npm run pack:dir', { cwd: root, stdio: 'inherit' });

const readmeName = '使用说明.txt';
const readme = [
  `MeshView Studio ${pkg.version} · Windows x64 · 免安装快速版`,
  '',
  '先解压：',
  '  1. 把整个压缩包解压到一个固定的本地文件夹，例如 D:\\Apps\\MeshView Studio\\',
  '     （不要直接在资源管理器里预览压缩包或从压缩包里双击运行）。',
  '  2. 打开解压后的文件夹，运行 “MeshView Studio.exe”。',
  '  3. 以后每次打开都直接运行这个 exe，不需要重新解压或安装。',
  '',
  '为什么这个版本比 portable.exe 快：',
  '  portable.exe 每次启动都要把 400 MB 左右的程序解压到临时目录，退出后再删除；',
  '  本压缩包只需要解压一次，之后启动就是原生 Electron 应用的启动速度。',
  '',
  '其他说明：',
  '  · 应用只读打开 OBJ，不会修改原文件；',
  '  · 如果想放进桌面，可以右键 exe → 发送到 → 桌面快捷方式；',
  '  · 该构建未做代码签名，Windows 可能提示“未知发布者”。',
  '',
].join('\r\n');
fs.writeFileSync(path.join(unpackedDir, readmeName), readme, 'utf8');

console.log('2/3 Compressing ZIP (one-time extraction package)…');
if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });
const psQuote = (value) => `'${value.replaceAll("'", "''")}'`;
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path ${psQuote(path.join(unpackedDir, '*'))} -DestinationPath ${psQuote(zipPath)} -CompressionLevel Optimal -Force`,
  ],
  { cwd: root, stdio: 'inherit' },
);

const stat = fs.statSync(zipPath);
console.log('3/3 Done');
console.log(`FAST ZIP: ${zipPath} (${(stat.size / 1048576).toFixed(1)} MB)`);
console.log('Contains: MeshView Studio.exe + 使用说明.txt + resources + Electron runtime.');
