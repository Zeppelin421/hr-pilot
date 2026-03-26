export async function getPlatformStates() {
  return window.platformAPI.getStates()
}

export async function openPlatform(platformId) {
  return window.platformAPI.open(platformId)
}

export async function getPlatformJobs(platformId) {
  return window.platformAPI.getJobs(platformId)
}

export async function getPlatformTalents(platformId) {
  return window.platformAPI.getTalents(platformId)
}

export async function clearPlatformSession(platformId) {
  return window.platformAPI.clearSession(platformId)
}

export async function refreshPlatformJobs(platformId) {
  return window.platformAPI.refreshJobs(platformId)
}

export async function searchPlatformTalents(platformId, job) {
  return window.platformAPI.searchTalents(platformId, job)
}

export async function exportPlatformDebug(platformId) {
  return window.platformAPI.exportDebug(platformId)
}

export function subscribePlatformStateChanges(listener) {
  return window.platformAPI.onStateChanged(listener)
}
