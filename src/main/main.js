const path = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')
const {
  getAppAuthState,
  initializeAppAuth,
  markLoggedIn,
  markLoggedOut
} = require('./auth/app-auth')
const {
  appendOperationLog,
  clearZhaopinSession,
  exportCurrentPageStructure,
  getExtractedTalents,
  getOperationLogFilePath,
  initializeZhaopinPlatform,
  getExtractedJobs,
  getZhaopinState,
  openZhaopinLoginWindow,
  retriggerJobsExtraction,
  searchTalentsByJob
} = require('./platforms/zhaopin')

if (require('electron-squirrel-startup')) {
  app.quit()
}

const APP_ID = 'com.squirrel.ElectronLoginApp.ElectronLoginApp'
const DEMO_USER = {
  username: 'admin',
  password: '123456'
}
let mainWindow = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: '#f4ede2',
    title: 'AI 招聘助手',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  })

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

async function handleLogin(_event, payload) {
  const username = String(payload?.username ?? '').trim()
  const password = String(payload?.password ?? '')
  await appendOperationLog('app.login.requested', {
    username,
    hasPassword: Boolean(password)
  })

  if (!username || !password) {
    await appendOperationLog('app.login.rejected', {
      reason: 'missing_credentials'
    })
    return {
      ok: false,
      message: '请输入用户名和密码。'
    }
  }

  const isValid =
    username === DEMO_USER.username && password === DEMO_USER.password

  if (isValid) {
    await markLoggedIn()
  }

  await appendOperationLog('app.login.result', {
    username,
    ok: isValid
  })

  return {
    ok: isValid,
    message: isValid
      ? '登录成功，欢迎进入 AI 招聘助手。'
      : '用户名或密码错误。演示账号：admin / 123456'
  }
}

async function handleGetAuthState() {
  const state = await getAppAuthState()
  await appendOperationLog('app.authState.read', state)
  return state
}

async function handleLogout() {
  await markLoggedOut()
  await appendOperationLog('app.logout.success', {})

  return {
    ok: true
  }
}

async function handleOpenPlatform(_event, platformId) {
  await appendOperationLog('ipc.platform.open.requested', {
    platformId
  })

  if (platformId === 'zhilian') {
    const result = await openZhaopinLoginWindow()
    await appendOperationLog('ipc.platform.open.result', {
      platformId,
      result
    })
    return result
  }

  return {
    ok: false,
    message: '当前平台暂未开放。'
  }
}

async function handleGetPlatformStates() {
  const states = {
    zhilian: await getZhaopinState()
  }
  await appendOperationLog('ipc.platform.states.result', states)
  return states
}

async function handleGetPlatformJobs(_event, platformId) {
  await appendOperationLog('ipc.platform.jobs.requested', {
    platformId
  })

  if (platformId === 'zhilian') {
    const jobs = await getExtractedJobs()
    await appendOperationLog('ipc.platform.jobs.result', {
      platformId,
      jobCount: jobs.length,
      logFilePath: getOperationLogFilePath()
    })
    return jobs
  }

  return []
}

async function handleGetPlatformTalents(_event, platformId) {
  await appendOperationLog('ipc.platform.talents.requested', {
    platformId
  })

  if (platformId === 'zhilian') {
    const result = await getExtractedTalents()
    await appendOperationLog('ipc.platform.talents.result', {
      platformId,
      jobTitle: result?.jobTitle ?? null,
      talentCount: Array.isArray(result?.talents) ? result.talents.length : 0
    })
    return result
  }

  return {
    jobTitle: null,
    jobNumber: null,
    updatedAt: null,
    talents: []
  }
}

async function handleClearPlatformSession(_event, platformId) {
  await appendOperationLog('ipc.platform.clearSession.requested', {
    platformId
  })

  if (platformId === 'zhilian') {
    const state = await clearZhaopinSession()
    await appendOperationLog('ipc.platform.clearSession.result', {
      platformId,
      state
    })
    return {
      ok: true,
      state
    }
  }

  return {
    ok: false,
    message: '当前平台暂未开放。'
  }
}

async function handleRefreshPlatformJobs(_event, platformId) {
  await appendOperationLog('ipc.platform.refreshJobs.requested', {
    platformId
  })

  if (platformId === 'zhilian') {
    const result = await retriggerJobsExtraction()
    await appendOperationLog('ipc.platform.refreshJobs.result', {
      platformId,
      result
    })
    return result
  }

  return {
    ok: false,
    message: '当前平台暂未开放。'
  }
}

async function handleSearchPlatformTalents(_event, platformId, job) {
  await appendOperationLog('ipc.platform.searchTalents.requested', {
    platformId,
    job
  })

  if (platformId === 'zhilian') {
    const result = await searchTalentsByJob(job)
    await appendOperationLog('ipc.platform.searchTalents.result', {
      platformId,
      result
    })
    return result
  }

  return {
    ok: false,
    message: '当前平台暂未开放。'
  }
}

async function handleExportPlatformDebug(_event, platformId) {
  await appendOperationLog('ipc.platform.exportDebug.requested', {
    platformId
  })

  if (platformId === 'zhilian') {
    const result = await exportCurrentPageStructure()
    await appendOperationLog('ipc.platform.exportDebug.result', {
      platformId,
      result
    })
    return result
  }

  return {
    ok: false,
    message: '当前平台暂未开放。'
  }
}

app.whenReady().then(() => {
  app.setAppUserModelId(APP_ID)
  initializeAppAuth({
    userDataPath: app.getPath('userData')
  })
  initializeZhaopinPlatform({
    userDataPath: app.getPath('userData'),
    getMainAppWindow: () => mainWindow
  })
  void appendOperationLog('app.ready', {
    userDataPath: app.getPath('userData'),
    logFilePath: getOperationLogFilePath()
  })
  ipcMain.handle('auth:login', handleLogin)
  ipcMain.handle('auth:get-state', handleGetAuthState)
  ipcMain.handle('auth:logout', handleLogout)
  ipcMain.handle('platform:open', handleOpenPlatform)
  ipcMain.handle('platform:get-states', handleGetPlatformStates)
  ipcMain.handle('platform:get-jobs', handleGetPlatformJobs)
  ipcMain.handle('platform:get-talents', handleGetPlatformTalents)
  ipcMain.handle('platform:clear-session', handleClearPlatformSession)
  ipcMain.handle('platform:refresh-jobs', handleRefreshPlatformJobs)
  ipcMain.handle('platform:search-talents', handleSearchPlatformTalents)
  ipcMain.handle('platform:export-debug', handleExportPlatformDebug)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  void appendOperationLog('app.windowAllClosed', {
    platform: process.platform
  })
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
