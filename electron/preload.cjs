const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('yta', {
  defaultFolder: () => ipcRenderer.invoke('default-folder'),
  pickFolder: (start) => ipcRenderer.invoke('pick-folder', start),
  folderExists: (p) => ipcRenderer.invoke('folder-exists', p),
  run: (job) => ipcRenderer.invoke('run-job', job),
  probe: (url) => ipcRenderer.invoke('probe', url),
  loginStatus: () => ipcRenderer.invoke('login-status'),
  login: (url) => ipcRenderer.invoke('login', url),
  logout: () => ipcRenderer.invoke('logout'),
  cancel: (id) => ipcRenderer.invoke('cancel-job', id),
  pause: (id) => ipcRenderer.invoke('pause-job', id),
  reveal: (file) => ipcRenderer.invoke('reveal', file),
  retryTool: () => ipcRenderer.invoke('retry-tool'),
  toolStatus: () => ipcRenderer.invoke('tool-status'),
  onToolStatus: (cb) => subscribe('tool-status', cb),
  onJobEvent: (cb) => subscribe('job-event', cb),
  onLoginState: (cb) => subscribe('login-state', cb),
  updateState: () => ipcRenderer.invoke('update-state'),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  onUpdateState: (cb) => subscribe('update-state', cb),
  // Ponte com a extensão do navegador (ver electron/bridge.cjs).
  onExternalAdd: (cb) => subscribe('external-add', cb),
  externalAdded: (reply) => ipcRenderer.send('external-added', reply),
  reportItems: (list) => ipcRenderer.send('items-state', list),
  rendererReady: () => ipcRenderer.send('renderer-ready'),
  extensionHelp: () => ipcRenderer.invoke('extension-help'),
  // Histórico, fila salva, playlists, área de transferência, pastas padrão.
  historyList: () => ipcRenderer.invoke('history-list'),
  historyCheck: (keys) => ipcRenderer.invoke('history-check', keys),
  historyRemove: (uid) => ipcRenderer.invoke('history-remove', uid),
  historyClear: () => ipcRenderer.invoke('history-clear'),
  onHistoryChanged: (cb) => subscribe('history-changed', cb),
  queueLoad: () => ipcRenderer.invoke('queue-load'),
  discardWork: (uid) => ipcRenderer.invoke('discard-work', uid),
  queueSave: (list) => ipcRenderer.send('queue-save', list),
  expandPlaylist: (url, folder) => ipcRenderer.invoke('playlist-expand', url, folder),
  clipboardText: () => ipcRenderer.invoke('clipboard-text'),
  specialFolders: () => ipcRenderer.invoke('special-folders'),
  // Janelas do acelerador (src/DownloadDialog.jsx).
  dialogData: () => ipcRenderer.invoke('dialog-data'),
  dialogAnswer: (answer) => ipcRenderer.invoke('dialog-answer', answer),
  dialogFit: (height) => ipcRenderer.send('dialog-fit', height),
  dialogNameFree: (folder, name) => ipcRenderer.invoke('dialog-name-free', folder, name),
  openFile: (file) => ipcRenderer.invoke('open-file', file),
  setDownloadPrefs: (patch) => ipcRenderer.invoke('download-prefs-set', patch),
  onProgressUpdate: (cb) => subscribe('progress-update', cb),
  progressReady: () => ipcRenderer.send('progress-ready'), // a janela de andamento já ouve: manda o último estado
  itemAction: (action) => ipcRenderer.invoke('item-action', action), // da janela de andamento para a fila
  onItemAction: (cb) => subscribe('item-action', cb),
  // 2.0: prévias, Ajustes num lugar só, copiar.
  playlistPreview: (url) => ipcRenderer.invoke('playlist-preview', url),
  filePreview: (url) => ipcRenderer.invoke('file-preview', url),
  appPrefs: () => ipcRenderer.invoke('app-prefs'),
  setAppPrefs: (patch) => ipcRenderer.invoke('app-prefs-set', patch),
  onPrefsChanged: (cb) => subscribe('prefs-changed', cb),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard-write', text),
});
