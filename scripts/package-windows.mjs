import { build } from 'electron-builder';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 packaging requires Windows x64.');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const staging = path.resolve('test-results', 'github');
mkdirSync(staging, { recursive: true });
await build({ publish: 'never' });
const zip = `MeshView-Studio-${version}-x64-fast.zip`;
const setup = `MeshView-Studio-${version}-x64-setup.exe`;
// Only the unpacked app and installer live in release/. Stage the ZIP for GitHub.
for (const name of [zip, 'builder-debug.yml', 'latest.yml']) {
  const file = path.resolve('release', name);
  if (name === zip || existsSync(file)) renameSync(file, path.join(staging, name));
}
for (const file of [path.join(staging, zip), path.resolve('release', setup)]) {
  console.log(`${file}  ${(statSync(file).size / 1048576).toFixed(1)} MiB`);
}
