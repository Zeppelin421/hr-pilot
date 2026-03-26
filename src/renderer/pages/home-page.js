import { createJobsPage } from '../components/jobs-modal.js'
import { createPlatformCard } from '../components/platform-card.js'
import { createSidebar } from '../components/sidebar.js'
import { createTalentsPage } from '../components/talents-page.js'
import { navigationItems } from '../data/navigation.js'
import { platformItems } from '../data/platforms.js'

function createHeader({
  onExportDebug,
  onClearPlatformSession,
  onLogout
}) {
  const header = document.createElement('header')
  header.className = 'topbar'

  const titleWrap = document.createElement('div')
  titleWrap.className = 'topbar-title'

  const title = document.createElement('h1')
  title.textContent = '开启AI招聘，更多求职者等你联系'

  const subtitle = document.createElement('p')
  subtitle.textContent = '一键启动招聘平台，先把招聘入口集中到这里。'

  titleWrap.append(title, subtitle)

  const badgeRow = document.createElement('div')
  badgeRow.className = 'topbar-actions'

  const exportDebugButton = document.createElement('button')
  exportDebugButton.type = 'button'
  exportDebugButton.className = 'topbar-button is-ghost'
  exportDebugButton.textContent = '导出页面结构'
  exportDebugButton.addEventListener('click', onExportDebug)

  const clearSessionButton = document.createElement('button')
  clearSessionButton.type = 'button'
  clearSessionButton.className = 'topbar-button is-ghost'
  clearSessionButton.textContent = '清空智联会话'
  clearSessionButton.addEventListener('click', onClearPlatformSession)

  const logoutButton = document.createElement('button')
  logoutButton.type = 'button'
  logoutButton.className = 'topbar-button is-danger'
  logoutButton.textContent = '退出登录'
  logoutButton.addEventListener('click', onLogout)

  badgeRow.append(exportDebugButton, clearSessionButton, logoutButton)

  header.append(titleWrap, badgeRow)
  return header
}

function createPlatformSection({ platformStates, onPlatformAction }) {
  const section = document.createElement('section')
  section.className = 'platform-section'

  const grid = document.createElement('div')
  grid.className = 'platform-grid'
  const cardControllers = new Map()

  platformItems.forEach((item) => {
    const controller = createPlatformCard(item, platformStates[item.id], {
      onAction: onPlatformAction
    })

    cardControllers.set(item.id, controller)
    grid.append(controller.element)
  })

  section.append(grid)
  return {
    element: section,
    updatePlatformState(platformId, nextState) {
      cardControllers.get(platformId)?.updateState(nextState)
    }
  }
}

function createProfileSection() {
  const section = document.createElement('section')
  section.className = 'content-section'

  const card = document.createElement('div')
  card.className = 'content-card'

  const title = document.createElement('h2')
  title.className = 'content-card-title'
  title.textContent = '个人信息'

  const description = document.createElement('p')
  description.className = 'content-card-description'
  description.textContent = '个人信息模块暂未开放，后续可以在这里承接账号资料、偏好配置等内容。'

  card.append(title, description)
  section.append(card)
  return section
}

function createLoadingSection(message) {
  const section = document.createElement('section')
  section.className = 'content-section'

  const card = document.createElement('div')
  card.className = 'content-card'

  const text = document.createElement('p')
  text.className = 'content-card-description'
  text.textContent = message

  card.append(text)
  section.append(card)
  return section
}

export function createHomePage({
  platformStates,
  onPlatformAction,
  onViewJobs,
  onViewTalents,
  onRefreshJobs,
  onSearchTalents,
  onExportDebug,
  onClearPlatformSession,
  onLogout
}) {
  const shell = document.createElement('div')
  shell.className = 'dashboard-shell'
  let activeSectionId = 'ai-job'
  let jobsRequestToken = 0
  let talentsRequestToken = 0
  let latestTalentJobOptions = []
  const talentSearchState = {
    selectedJobKey: '',
    talents: [],
    loading: false,
    statusText: '',
    lastSearchedJobTitle: ''
  }

  const sidebar = createSidebar({
    items: navigationItems,
    activeId: activeSectionId,
    onNavigate: (nextSectionId) => {
      void renderSection(nextSectionId)
    }
  })

  const main = document.createElement('main')
  main.className = 'dashboard-main'
  const contentHost = document.createElement('div')
  contentHost.className = 'content-host'
  const platformSection = createPlatformSection({
    platformStates,
    onPlatformAction
  })

  main.append(
    createHeader({
      onExportDebug,
      onClearPlatformSession,
      onLogout
    }),
    contentHost
  )

  shell.append(sidebar.element, main)

  function buildTalentJobOptions(jobs) {
    return jobs.map((job, index) => {
      const key = job.jobNumber || `${job.title || 'untitled-job'}::${job.cardIndex ?? index}`
      return {
        key,
        label: job.jobNumber ? `${job.title} (${job.jobNumber})` : job.title || `未命名职位 ${index + 1}`,
        job
      }
    })
  }

  function syncSelectedTalentJobKey(snapshot = null) {
    if (
      talentSearchState.selectedJobKey &&
      latestTalentJobOptions.some((option) => option.key === talentSearchState.selectedJobKey)
    ) {
      return
    }

    if (snapshot?.jobNumber) {
      const matchedByNumber = latestTalentJobOptions.find((option) => option.job.jobNumber === snapshot.jobNumber)
      if (matchedByNumber) {
        talentSearchState.selectedJobKey = matchedByNumber.key
        return
      }
    }

    if (snapshot?.jobTitle) {
      const matchedByTitle = latestTalentJobOptions.find((option) => option.job.title === snapshot.jobTitle)
      if (matchedByTitle) {
        talentSearchState.selectedJobKey = matchedByTitle.key
        return
      }
    }

    talentSearchState.selectedJobKey = latestTalentJobOptions[0]?.key || ''
  }

  function renderTalentsContent() {
    if (activeSectionId !== 'talents-list') {
      return
    }

    contentHost.replaceChildren(
      createTalentsPage({
        jobs: latestTalentJobOptions,
        selectedJobKey: talentSearchState.selectedJobKey,
        talents: talentSearchState.talents,
        loading: talentSearchState.loading,
        statusText: talentSearchState.statusText,
        lastSearchedJobTitle: talentSearchState.lastSearchedJobTitle,
        onSelectJob: (nextJobKey) => {
          talentSearchState.selectedJobKey = nextJobKey
          renderTalentsContent()
        },
        onSearch: async () => {
          const selectedOption = latestTalentJobOptions.find(
            (option) => option.key === talentSearchState.selectedJobKey
          )
          if (!selectedOption || !onSearchTalents) {
            return
          }

          talentSearchState.loading = true
          talentSearchState.statusText = `正在为职位“${selectedOption.job.title || '未命名职位'}”查找人才...`
          renderTalentsContent()

          const result = await onSearchTalents(selectedOption.job)
          if (activeSectionId !== 'talents-list') {
            return
          }

          talentSearchState.loading = false
          talentSearchState.talents = result?.talents || []
          talentSearchState.lastSearchedJobTitle = result?.jobTitle || selectedOption.job.title || ''
          talentSearchState.statusText =
            result?.message ||
            (talentSearchState.talents.length > 0
              ? `已找到 ${talentSearchState.talents.length} 位人才。`
              : '当前没有查找到人才。')
          renderTalentsContent()
        }
      })
    )
  }

  async function renderJobsSection() {
    jobsRequestToken += 1
    const requestToken = jobsRequestToken

    contentHost.replaceChildren(createLoadingSection('正在加载职位列表...'))

    const jobs = onViewJobs ? await onViewJobs() : []
    if (requestToken !== jobsRequestToken || activeSectionId !== 'jobs-list') {
      return
    }

    contentHost.replaceChildren(
      createJobsPage({
        jobs,
        onRefreshJobs: async () => {
          if (!onRefreshJobs) {
            return
          }

          await onRefreshJobs()
          if (activeSectionId === 'jobs-list') {
            await renderJobsSection()
          }
        }
      })
    )
  }

  async function renderTalentsSection() {
    talentsRequestToken += 1
    const requestToken = talentsRequestToken

    contentHost.replaceChildren(createLoadingSection('正在加载职位与人才列表...'))

    const [jobs, talentsSnapshot] = await Promise.all([
      onViewJobs ? onViewJobs() : Promise.resolve([]),
      onViewTalents ? onViewTalents() : Promise.resolve(null)
    ])

    if (requestToken !== talentsRequestToken || activeSectionId !== 'talents-list') {
      return
    }

    latestTalentJobOptions = buildTalentJobOptions(jobs)
    syncSelectedTalentJobKey(talentsSnapshot)

    if (Array.isArray(talentsSnapshot?.talents) && talentsSnapshot.talents.length > 0) {
      talentSearchState.talents = talentsSnapshot.talents
      talentSearchState.lastSearchedJobTitle = talentsSnapshot.jobTitle || ''
      talentSearchState.statusText = talentsSnapshot.jobTitle
        ? `最近一次查找职位：${talentsSnapshot.jobTitle}，共 ${talentsSnapshot.talents.length} 位人才`
        : `最近一次查找到 ${talentsSnapshot.talents.length} 位人才`
    } else if (!talentSearchState.loading) {
      talentSearchState.talents = []
      talentSearchState.lastSearchedJobTitle = ''
      talentSearchState.statusText = ''
    }

    renderTalentsContent()
  }

  async function renderSection(nextSectionId) {
    activeSectionId = nextSectionId
    sidebar.setActive(nextSectionId)

    if (nextSectionId === 'jobs-list') {
      await renderJobsSection()
      return
    }

    if (nextSectionId === 'talents-list') {
      await renderTalentsSection()
      return
    }

    if (nextSectionId === 'profile') {
      contentHost.replaceChildren(createProfileSection())
      return
    }

    contentHost.replaceChildren(platformSection.element)
  }

  void renderSection(activeSectionId)

  return {
    element: shell,
    closeJobsModal() {},
    updatePlatformState: platformSection.updatePlatformState
  }
}
