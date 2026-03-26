const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('authAPI', {
  login: (username, password) =>
    ipcRenderer.invoke('auth:login', { username, password }),
  getState: () => ipcRenderer.invoke('auth:get-state'),
  logout: () => ipcRenderer.invoke('auth:logout'),
  getVersions: () => ({
    chrome: process.versions.chrome,
    electron: process.versions.electron,
    node: process.versions.node
  })
})

contextBridge.exposeInMainWorld('platformAPI', {
  open: (platformId) => ipcRenderer.invoke('platform:open', platformId),
  getStates: () => ipcRenderer.invoke('platform:get-states'),
  getJobs: (platformId) => ipcRenderer.invoke('platform:get-jobs', platformId),
  getTalents: (platformId) => ipcRenderer.invoke('platform:get-talents', platformId),
  clearSession: (platformId) =>
    ipcRenderer.invoke('platform:clear-session', platformId),
  refreshJobs: (platformId) =>
    ipcRenderer.invoke('platform:refresh-jobs', platformId),
  searchTalents: (platformId, job) =>
    ipcRenderer.invoke('platform:search-talents', platformId, job),
  exportDebug: (platformId) =>
    ipcRenderer.invoke('platform:export-debug', platformId),
  onStateChanged: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('platform:state-changed', listener)

    return () => {
      ipcRenderer.removeListener('platform:state-changed', listener)
    }
  }
})
