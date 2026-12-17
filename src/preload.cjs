const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('speaker', {
  initial: () => ipcRenderer.invoke('initial'),
  readLibrary: () => ipcRenderer.invoke('read-library'),
  selectReference: (slot, id) => ipcRenderer.invoke('select-reference', slot, id),
  preferReference: (id, preferred) => ipcRenderer.invoke('prefer-reference', id, preferred),
  openAudioFolder: kind => ipcRenderer.invoke('open-audio-folder', kind),
  pickAudioFolder: kind => ipcRenderer.invoke('pick-audio-folder', kind),
  renameAudio: (id, name) => ipcRenderer.invoke('rename-audio', id, name),
  previewCapture: payload => ipcRenderer.invoke('preview-capture', payload),
  saveCapture: payload => ipcRenderer.invoke('save-capture', payload),
  pickEnginePath: key => ipcRenderer.invoke('pick-engine-path', key),
  openProject: () => ipcRenderer.invoke('open-project'),
  saveProject: payload => ipcRenderer.invoke('save-project', payload),
  openPassage: () => ipcRenderer.invoke('open-passage'),
  savePassage: payload => ipcRenderer.invoke('save-passage', payload),
  estimate: payload => ipcRenderer.invoke('estimate', payload),
  effectInfo: id => ipcRenderer.invoke('effect-info', id),
  render: payload => ipcRenderer.invoke('render', payload),
  cancelRender: () => ipcRenderer.invoke('cancel-render'),
  exportWav: id => ipcRenderer.invoke('export-wav', id),
  showExport: () => ipcRenderer.invoke('show-export'),
  onProgress: callback => ipcRenderer.on('render-progress', (_event, payload) => callback(payload))
});
