const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('meshview', {
  isDesktop: true,
  platform: process.platform,
  openObjDialog: () => ipcRenderer.invoke('dialog:openObj'),
  readObjPath: (targetPath) => ipcRenderer.invoke('file:readPath', targetPath),
  getLaunchFile: () => ipcRenderer.invoke('app:getLaunchFile'),
  savePng: (bytes, defaultName) => ipcRenderer.invoke('dialog:savePng', { bytes, defaultName }),
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  onOpenFilePath: (callback) => {
    const listener = (_event, filePath) => callback(filePath);
    ipcRenderer.on('app:open-file-path', listener);
    return () => ipcRenderer.removeListener('app:open-file-path', listener);
  },
});
