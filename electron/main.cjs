const { app, BrowserWindow, protocol, dialog, ipcMain, clipboard, Menu, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');

const isDev = Boolean(process.env.MESHVIEW_DEV_URL);
const distDir = path.resolve(__dirname, '..', 'dist');
const preloadPath = path.join(__dirname, 'preload.cjs');
const APP_SCHEME = 'app';
const APP_HOST = 'bundle';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

/** All project windows are peers; scenes live independently in each renderer process. */
const windows = new Set();
/** Initial OBJ path(s) handed once to each freshly created window. */
const launchFiles = new Map();
let initialLaunchFile = '';

function findObjArg(argv) {
  if (!Array.isArray(argv)) return '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string' || !arg || arg.startsWith('-')) continue;
    if (arg === '.' || arg === path.resolve('.')) continue;
    if (!/\.obj$/i.test(arg)) continue;
    try {
      const full = path.resolve(arg);
      if (fs.statSync(full).isFile()) return full;
    } catch {
      /* not an accessible file */
    }
  }
  return '';
}

function mimeFor(file) {
  const ext = path.extname(file).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    case '.obj':
      return 'text/plain; charset=utf-8';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

async function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== APP_HOST) return new Response('Not found', { status: 404 });
      let rel = decodeURIComponent(url.pathname);
      if (!rel || rel === '/') rel = '/index.html';
      const file = path.resolve(distDir, `.${rel}`);
      if (file !== distDir && !file.startsWith(distDir + path.sep)) {
        return new Response('Forbidden', { status: 403 });
      }
      const bytes = await fsp.readFile(file);
      return new Response(bytes, {
        status: 200,
        headers: {
          'content-type': mimeFor(file),
          'cache-control': 'no-store',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

async function readFileEntry(targetPath) {
  const full = path.resolve(String(targetPath));
  const stat = await fsp.stat(full);
  if (!stat.isFile()) throw new Error('目标不是文件');
  if (stat.size > 2_600_000_000) throw new Error('文件超过 2.6 GB，超出当前版本内存缓冲区的支持范围');
  const buf = await fsp.readFile(full);
  return {
    path: full,
    name: path.basename(full),
    size: buf.byteLength,
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
  };
}

function createWindow(fileToOpen = '') {
  const win = new BrowserWindow({
    width: 1460,
    height: 930,
    minWidth: 1100,
    minHeight: 690,
    // Show the dark-background window immediately; the renderer paints its static UI
    // before deferred WebGL initialization. This removes the blank wait before the
    // former ready-to-show gate without exposing a white flash.
    show: true,
    backgroundColor: '#0f131a',
    title: 'MeshView Studio',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0e1218',
      symbolColor: '#a5b2c4',
      height: 36,
    },
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  windows.add(win);
  const wcId = win.webContents.id;
  const files = (Array.isArray(fileToOpen) ? fileToOpen : [fileToOpen]).filter(
    (file) => typeof file === 'string' && file.length > 0,
  );
  launchFiles.set(wcId, files);
  win.on('closed', () => {
    windows.delete(win);
    launchFiles.delete(wcId);
  });
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && frameName === 'meshview-audit') {
      const [x, y] = win.getPosition();
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: win, modal: false, width: 354, height: 630, minWidth: 290, minHeight: 250,
          x: x + 260, y: y + 100, title: '网格质量总览', backgroundColor: '#1c2026',
          titleBarStyle: 'default', titleBarOverlay: false, autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = isDev && url.startsWith(process.env.MESHVIEW_DEV_URL || '');
    if (!allowed && !url.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) event.preventDefault();
  });

  if (isDev) {
    win.loadURL(process.env.MESHVIEW_DEV_URL);
    if (process.env.MESHVIEW_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`);
  }
  return win;
}

// No single-instance lock: every launch (and File → New Project) is an independent project.
// Each BrowserWindow has its own renderer, AppState, renderer context and model list.
initialLaunchFile = findObjArg(process.argv);

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  if (!isDev) await registerAppProtocol();
  registerIpc();
  createWindow(initialLaunchFile ? [initialLaunchFile] : []);
  initialLaunchFile = '';
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function registerIpc() {
  ipcMain.handle('dialog:openObj', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return [];
    const result = await dialog.showOpenDialog(win, {
      title: '打开模型',
      buttonLabel: '打开',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '网格模型 (*.obj)', extensions: ['obj'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled) return [];
    const entries = [];
    for (const filePath of result.filePaths) {
      try {
        entries.push(await readFileEntry(filePath));
      } catch (err) {
        entries.push({
          path: filePath,
          name: path.basename(filePath),
          size: 0,
          data: new Uint8Array(0),
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return entries;
  });

  ipcMain.handle('file:readPath', async (_event, targetPath) => {
    try {
      return await readFileEntry(targetPath);
    } catch (err) {
      return {
        path: String(targetPath),
        name: path.basename(String(targetPath)),
        size: 0,
        data: new Uint8Array(0),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle('app:getLaunchFile', (event) => {
    const file = (launchFiles.get(event.sender.id) || [])[0] || '';
    launchFiles.delete(event.sender.id);
    return file;
  });

  ipcMain.handle('app:getLaunchFiles', (event) => {
    const files = launchFiles.get(event.sender.id) || [];
    launchFiles.delete(event.sender.id);
    return files;
  });

  ipcMain.handle('dialog:pickObjPaths', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return [];
    const result = await dialog.showOpenDialog(win, {
      title: '新建工程 — 选择模型',
      buttonLabel: '在新工程窗口打开',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '网格模型 (*.obj)', extensions: ['obj'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('window:newProject', (event, filePaths) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const files = Array.isArray(filePaths)
      ? filePaths.filter((file) => typeof file === 'string' && file.length > 0).map((file) => path.resolve(file))
      : [];
    const win = createWindow(files);
    if (parent) {
      const [px, py] = parent.getPosition();
      win.setPosition(px + 34, py + 34);
    }
    win.once('ready-to-show', () => win.focus());
    return true;
  });

  ipcMain.handle('dialog:savePng', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { saved: false, error: '窗口不可用' };
    const bytes = payload?.bytes;
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      return { saved: false, error: '没有可保存的图像数据' };
    }
    const defaultName = typeof payload?.defaultName === 'string' ? payload.defaultName : 'meshview-snapshot.png';
    const result = await dialog.showSaveDialog(win, {
      title: '保存视图快照',
      defaultPath: defaultName,
      filters: [{ name: 'PNG 图像', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    try {
      await fsp.writeFile(result.filePath, Buffer.from(bytes));
      return { saved: true, path: result.filePath };
    } catch (err) {
      return { saved: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clipboard:write', (_event, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  ipcMain.handle('app:getInfo', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
  }));
}
