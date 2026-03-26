import { createHomePage } from './pages/home-page.js'
import { createLoginPage } from './pages/login-page.js'
import {
  clearPlatformSession,
  exportPlatformDebug,
  getPlatformJobs,
  getPlatformTalents,
  getPlatformStates,
  openPlatform,
  refreshPlatformJobs,
  searchPlatformTalents,
  subscribePlatformStateChanges
} from './services/platform-service.js'

const root = document.getElementById('app')
let disposeCurrentView = null
let homePageController = null

function setView(element, cleanup = null) {
  if (disposeCurrentView) {
    disposeCurrentView()
  }

  disposeCurrentView = cleanup
  root.replaceChildren(element)
}

async function handlePlatformAction(platformId) {
  try {
    const result = await openPlatform(platformId)

    if (!result.ok) {
      window.alert(result.message)
      return
    }

    if (result.state) {
      homePageController?.updatePlatformState(platformId, result.state)
    }
  } catch (error) {
    window.alert(`打开平台失败：${error.message}`)
  }
}

async function handleViewJobs() {
  try {
    return await getPlatformJobs('zhilian')
  } catch (error) {
    window.alert(`读取职位列表失败：${error.message}`)
    return []
  }
}

async function handleRefreshJobs() {
  try {
    const result = await refreshPlatformJobs('zhilian')

    if (!result.ok) {
      window.alert(result.message || '重新提取职位列表失败。')
      return
    }

    if (result.state) {
      homePageController?.updatePlatformState('zhilian', result.state)
    }
  } catch (error) {
    window.alert(`重新提取职位列表失败：${error.message}`)
  }
}

async function handleGetTalents() {
  try {
    return await getPlatformTalents('zhilian')
  } catch (error) {
    window.alert(`读取人才列表失败：${error.message}`)
    return {
      jobTitle: null,
      jobNumber: null,
      updatedAt: null,
      talents: []
    }
  }
}

async function handleSearchTalents(job) {
  try {
    const result = await searchPlatformTalents('zhilian', job)

    if (!result.ok) {
      window.alert(result.message || '查找人才失败。')
    }

    return result
  } catch (error) {
    window.alert(`查找人才失败：${error.message}`)
    return {
      ok: false,
      message: error.message,
      talents: []
    }
  }
}

async function handleExportDebug() {
  try {
    const result = await exportPlatformDebug('zhilian')

    if (!result.ok) {
      window.alert(result.message || '导出页面结构失败。')
      return
    }

    window.alert(`页面结构已导出到：${result.filePath}`)
  } catch (error) {
    window.alert(`导出页面结构失败：${error.message}`)
  }
}

async function handleClearPlatformSession() {
  const confirmed = window.confirm(
    '确认清空智联会话吗？清空后，下次打开智联需要重新登录。'
  )

  if (!confirmed) {
    return
  }

  try {
    const result = await clearPlatformSession('zhilian')

    if (!result.ok) {
      window.alert(result.message || '清空智联会话失败。')
      return
    }

    if (result.state) {
      homePageController?.updatePlatformState('zhilian', result.state)
    }

    homePageController?.closeJobsModal?.()
    window.alert('智联会话已清空。')
  } catch (error) {
    window.alert(`清空智联会话失败：${error.message}`)
  }
}

async function handleLogout() {
  const confirmed = window.confirm('确认退出当前 APP 登录状态吗？')

  if (!confirmed) {
    return
  }

  try {
    await window.authAPI.logout()
    homePageController?.closeJobsModal?.()
    renderLoginPage()
  } catch (error) {
    window.alert(`退出登录失败：${error.message}`)
  }
}

async function renderHomePage() {
  const platformStates = await getPlatformStates()

  homePageController = createHomePage({
    platformStates,
    onPlatformAction: handlePlatformAction,
    onViewJobs: handleViewJobs,
    onViewTalents: handleGetTalents,
    onRefreshJobs: handleRefreshJobs,
    onSearchTalents: handleSearchTalents,
    onExportDebug: handleExportDebug,
    onClearPlatformSession: handleClearPlatformSession,
    onLogout: handleLogout
  })

  const unsubscribe = subscribePlatformStateChanges(({ platformId, state }) => {
    homePageController?.updatePlatformState(platformId, state)
  })

  setView(homePageController.element, () => {
    unsubscribe()
    homePageController = null
  })
}

function renderLoginPage() {
  setView(
    createLoginPage({
      onLoginSuccess: () => {
        void renderHomePage()
      }
    })
  )
}

async function bootstrap() {
  try {
    const authState = await window.authAPI.getState()

    if (authState?.loggedIn) {
      await renderHomePage()
      return
    }
  } catch {
    // Fall back to the login page if auth state cannot be restored.
  }

  renderLoginPage()
}

void bootstrap()
