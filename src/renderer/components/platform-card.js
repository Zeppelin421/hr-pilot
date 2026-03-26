function getPlatformPresentation(platform, state) {
  if (!platform.enabled) {
    return {
      buttonText: platform.actionText,
      statusText: '该平台暂未开放。',
      connected: false,
      loginWindowOpen: false
    }
  }

  if (state?.extractingJobs) {
    return {
      buttonText: '提取中',
      statusText:
        state.lastWorkflowMessage || '已登录成功，正在进入职位中心并提取职位信息。',
      connected: true,
      loginWindowOpen: Boolean(state.loginWindowOpen)
    }
  }

  if (state?.connected) {
    return {
      buttonText: '重新打开',
      statusText:
        state.jobCount > 0
          ? `已提取 ${state.jobCount} 条在线中职位，可继续后续自动化流程。`
          : state.lastWorkflowMessage || '已保存登录会话，可继续后续自动化流程。',
      connected: true,
      loginWindowOpen: Boolean(state.loginWindowOpen)
    }
  }

  if (state?.loginWindowOpen) {
    return {
      buttonText: '查看窗口',
      statusText: '登录窗口已打开，请在新窗口完成企业登录。',
      connected: false,
      loginWindowOpen: true
    }
  }

  return {
    buttonText: platform.actionText,
    statusText: '点击启动后，在新窗口完成企业账号登录。',
    connected: false,
    loginWindowOpen: false
  }
}

export function createPlatformCard(platform, state, options = {}) {
  const card = document.createElement('article')
  card.className = 'platform-card'

  const dot = document.createElement('span')
  dot.className = 'platform-dot'

  const logo = document.createElement('img')
  logo.className = 'platform-logo'
  logo.src = platform.logo
  logo.alt = `${platform.name} 图标`

  const title = document.createElement('h3')
  title.className = 'platform-title'
  title.textContent = platform.name

  const status = document.createElement('p')
  status.className = 'platform-status'

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'platform-action'
  button.disabled = !platform.enabled

  if (platform.enabled) {
    button.addEventListener('click', () => {
      options.onAction?.(platform.id)
    })
  }

  function updateState(nextState = {}) {
    const presentation = getPlatformPresentation(platform, nextState)

    button.textContent = presentation.buttonText
    button.disabled = !platform.enabled || Boolean(nextState.extractingJobs)
    button.className = `platform-action${platform.enabled ? '' : ' is-disabled'}`
    dot.className = 'platform-dot'
    card.className = 'platform-card'

    if (presentation.connected) {
      dot.classList.add('is-connected')
      card.classList.add('is-connected')
    } else if (presentation.loginWindowOpen) {
      dot.classList.add('is-pending')
    }

    status.textContent = presentation.statusText
  }

  card.append(dot, logo, title, status, button)
  updateState(state)

  return {
    element: card,
    updateState
  }
}
