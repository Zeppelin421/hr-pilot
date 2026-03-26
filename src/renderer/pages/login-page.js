function createStatus() {
  const status = document.createElement('p')
  status.className = 'login-status'
  status.setAttribute('aria-live', 'polite')
  return status
}

export function createLoginPage({ onLoginSuccess }) {
  const wrapper = document.createElement('main')
  wrapper.className = 'login-shell'

  const card = document.createElement('section')
  card.className = 'login-card'

  const eyebrow = document.createElement('div')
  eyebrow.className = 'login-eyebrow'
  eyebrow.textContent = 'SIGN IN'

  const title = document.createElement('h1')
  title.className = 'login-title'
  title.textContent = '欢迎回来'

  const subtitle = document.createElement('p')
  subtitle.className = 'login-subtitle'
  subtitle.textContent = '输入用户名和密码，验证 Electron 登录流程。'

  const form = document.createElement('form')
  form.className = 'login-form'
  form.noValidate = true

  const userField = document.createElement('label')
  userField.className = 'login-field'

  const userLabel = document.createElement('span')
  userLabel.textContent = '用户名'

  const userInput = document.createElement('input')
  userInput.type = 'text'
  userInput.name = 'username'
  userInput.autocomplete = 'username'
  userInput.placeholder = '请输入用户名'
  userInput.required = true

  userField.append(userLabel, userInput)

  const passwordField = document.createElement('label')
  passwordField.className = 'login-field'

  const passwordLabel = document.createElement('span')
  passwordLabel.textContent = '密码'

  const passwordInput = document.createElement('input')
  passwordInput.type = 'password'
  passwordInput.name = 'password'
  passwordInput.autocomplete = 'current-password'
  passwordInput.placeholder = '请输入密码'
  passwordInput.required = true

  passwordField.append(passwordLabel, passwordInput)

  const submitButton = document.createElement('button')
  submitButton.type = 'submit'
  submitButton.className = 'login-submit'
  submitButton.textContent = '登录'

  const status = createStatus()

  function setStatus(message, type = '') {
    status.textContent = message
    status.className = `login-status${type ? ` is-${type}` : ''}`
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault()

    const username = userInput.value.trim()
    const password = passwordInput.value

    submitButton.disabled = true
    setStatus('正在登录...')

    try {
      const result = await window.authAPI.login(username, password)

      if (result.ok) {
        setStatus('')
        onLoginSuccess()
        return
      }

      setStatus(result.message, 'error')
      passwordInput.focus()
      passwordInput.select()
    } catch (error) {
      setStatus(`登录失败：${error.message}`, 'error')
    } finally {
      submitButton.disabled = false
    }
  })

  form.append(userField, passwordField, submitButton, status)
  card.append(eyebrow, title, subtitle, form)
  wrapper.append(card)

  queueMicrotask(() => {
    userInput.focus()
  })

  return wrapper
}
