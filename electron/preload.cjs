const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('meshview', {
  isDesktop: true,
  platform: process.platform,
  openObjDialog: () => ipcRenderer.invoke('dialog:openObj'),
  readObjPath: (targetPath) => ipcRenderer.invoke('file:readPath', targetPath),
  getLaunchFile: () => ipcRenderer.invoke('app:getLaunchFile'),
  getLaunchFiles: () => ipcRenderer.invoke('app:getLaunchFiles'),
  pickObjPathsForNewProject: () => ipcRenderer.invoke('dialog:pickObjPaths'),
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
  newProjectWindow: (filePaths = []) => ipcRenderer.invoke('window:newProject', filePaths),
});
