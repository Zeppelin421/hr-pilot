const path = require('node:path')
const fs = require('node:fs/promises')

let authStateFilePath = ''

function initializeAppAuth({ userDataPath }) {
  authStateFilePath = path.join(userDataPath, 'app-auth-state.json')
}

async function readAuthState() {
  try {
    const content = await fs.readFile(authStateFilePath, 'utf8')
    return JSON.parse(content)
  } catch {
    return {
      loggedIn: false
    }
  }
}

async function writeAuthState(payload) {
  await fs.mkdir(path.dirname(authStateFilePath), { recursive: true })
  await fs.writeFile(authStateFilePath, JSON.stringify(payload, null, 2), 'utf8')
}

async function markLoggedIn() {
  await writeAuthState({
    loggedIn: true,
    updatedAt: new Date().toISOString()
  })
}

async function markLoggedOut() {
  await writeAuthState({
    loggedIn: false,
    updatedAt: new Date().toISOString()
  })
}

async function getAppAuthState() {
  return readAuthState()
}

module.exports = {
  getAppAuthState,
  initializeAppAuth,
  markLoggedIn,
  markLoggedOut
}
