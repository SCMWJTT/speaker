const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('speaker', {
  initial: () => ipcRenderer.invoke('initial'),
  pickVoices: () => ipcRenderer.invoke('pick-voices'),
  pickEnginePath: key => ipcRenderer.invoke('pick-engine-path', key),
  openPassage: () => ipcRenderer.invoke('open-passage'),
  savePassage: payload => ipcRenderer.invoke('save-passage', payload),
  estimate: payload => ipcRenderer.invoke('estimate', payload),
  render: payload => ipcRenderer.invoke('render', payload),
  cancelRender: () => ipcRenderer.invoke('cancel-render'),
  exportWav: id => ipcRenderer.invoke('export-wav', id),
  showExport: () => ipcRenderer.invoke('show-export'),
  onProgress: callback => ipcRenderer.on('render-progress', (_event, payload) => callback(payload))
});

