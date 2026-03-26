/* ---------------------------------------------------------------
 * 详情弹窗
 * -------------------------------------------------------------- */

function createSectionBlock(title, items) {
  if (!items || items.length === 0) return null

  const section = document.createElement('section')
  section.className = 'td-section'

  const heading = document.createElement('h4')
  heading.className = 'td-section-title'
  heading.textContent = title
  section.append(heading)

  items.forEach((item) => {
    const block = document.createElement('div')
    block.className = 'td-section-item'

    if (item.header) {
      const h = document.createElement('p')
      h.className = 'td-item-header'
      h.textContent = item.header
      block.append(h)
    }

    if (item.sub) {
      const s = document.createElement('p')
      s.className = 'td-item-sub'
      s.textContent = item.sub
      block.append(s)
    }

    if (item.body) {
      const b = document.createElement('p')
      b.className = 'td-item-body'
      b.textContent = item.body
      block.append(b)
    }

    section.append(block)
  })

  return section
}

function normalizeSummaryText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractExperienceSummary(item) {
  const content = normalizeSummaryText(item?.content || '')
  if (content) {
    const parts = content
      .split(/\n+/)
      .map((part) => normalizeSummaryText(part))
      .filter(Boolean)
    return parts[parts.length - 1] || content
  }

  return normalizeSummaryText(item?.title || '')
}

function buildTalentSummary(talent) {
  const workSummary = Array.isArray(talent.workExperiences)
    ? talent.workExperiences
        .map(extractExperienceSummary)
        .filter(Boolean)
        .map((text, index) => `#${index + 1}. ${text}`)
        .join('')
    : ''

  const projectSummary = Array.isArray(talent.projectExperiences)
    ? talent.projectExperiences
        .map(extractExperienceSummary)
        .filter(Boolean)
        .map((text, index) => `#${index + 1}. ${text}`)
        .join('')
    : ''

  return `工作经历：【${workSummary}】 项目经历：【${projectSummary}】`
}

function createTalentDetailModal(talent) {
  const overlay = document.createElement('div')
  overlay.className = 'td-overlay'

  const panel = document.createElement('div')
  panel.className = 'td-panel'

  /* ---------- 关闭按钮 ---------- */
  const closeBtn = document.createElement('button')
  closeBtn.className = 'td-close'
  closeBtn.innerHTML = '&times;'
  closeBtn.setAttribute('aria-label', '关闭')
  closeBtn.addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })

  /* ---------- 基本信息头部 ---------- */
  const head = document.createElement('div')
  head.className = 'td-head'

  const nameEl = document.createElement('h2')
  nameEl.className = 'td-name'
  nameEl.textContent = talent.name || '—'

  const metaChips = document.createElement('div')
  metaChips.className = 'td-meta-chips'

  const metaValues = [
    talent.age,
    talent.workYears || talent.experience,
    talent.educationLevel || talent.education,
    talent.careerStatus,
    talent.currentResidence || talent.location
  ].filter(Boolean)

  metaValues.forEach((v) => {
    const chip = document.createElement('span')
    chip.className = 'td-chip'
    chip.textContent = v
    metaChips.append(chip)
  })

  head.append(nameEl, metaChips)

  /* ---------- 求职期望 ---------- */
  const expectations = [
    talent.desiredCity ? `期望城市：${talent.desiredCity}` : null,
    talent.desiredJobType || talent.expectedPosition
      ? `期望职类：${talent.desiredJobType || talent.expectedPosition}`
      : null,
    talent.desiredSalary || talent.salary
      ? `期望薪资：${talent.desiredSalary || talent.salary}`
      : null,
    talent.desiredIndustry && (Array.isArray(talent.desiredIndustry) ? talent.desiredIndustry.length > 0 : talent.desiredIndustry)
      ? `期望行业：${Array.isArray(talent.desiredIndustry) ? talent.desiredIndustry.join('、') : talent.desiredIndustry}`
      : null
  ].filter(Boolean)

  let expectSection = null
  if (expectations.length > 0) {
    expectSection = document.createElement('div')
    expectSection.className = 'td-expect'
    expectations.forEach((text) => {
      const tag = document.createElement('span')
      tag.className = 'td-expect-tag'
      tag.textContent = text
      expectSection.append(tag)
    })
  }

  /* ---------- 工作经历（字段：title / content） ---------- */
  const workItems = Array.isArray(talent.workExperiences)
    ? talent.workExperiences.map((w) => ({
        header: w.title || null,
        body: w.content || null
      }))
    : []

  /* ---------- 项目经历（字段：title / content） ---------- */
  const projectItems = Array.isArray(talent.projectExperiences)
    ? talent.projectExperiences.map((p) => ({
        header: p.title || null,
        body: p.content || null
      }))
    : []

  /* ---------- 教育经历（字段：school / period / major / degree / studyType） ---------- */
  const eduItems = Array.isArray(talent.educationExperiences)
    ? talent.educationExperiences.map((e) => ({
        header: e.school || null,
        sub: [e.period, e.major, e.degree, e.studyType].filter(Boolean).join(' · ')
      }))
    : []

  /* ---------- 个人优势 ---------- */
  let advantageSection = null
  if (talent.personalAdvantage) {
    advantageSection = document.createElement('section')
    advantageSection.className = 'td-section'
    const ah = document.createElement('h4')
    ah.className = 'td-section-title'
    ah.textContent = '个人优势'
    const ab = document.createElement('p')
    ab.className = 'td-item-body'
    ab.style.whiteSpace = 'pre-wrap'
    ab.textContent = talent.personalAdvantage
    advantageSection.append(ah, ab)
  }

  const scrollBody = document.createElement('div')
  scrollBody.className = 'td-body'

  scrollBody.append(head)
  if (expectSection) scrollBody.append(expectSection)

  const workSection = createSectionBlock('工作经历', workItems)
  if (workSection) scrollBody.append(workSection)

  const projectSection = createSectionBlock('项目经历', projectItems)
  if (projectSection) scrollBody.append(projectSection)

  const eduSection = createSectionBlock('教育经历', eduItems)
  if (eduSection) scrollBody.append(eduSection)

  if (advantageSection) scrollBody.append(advantageSection)

  panel.append(closeBtn, scrollBody)
  overlay.append(panel)

  return overlay
}

/* ---------------------------------------------------------------
 * 列表卡片（精简版）
 * -------------------------------------------------------------- */

function createTalentCard(talent, onClick) {
  const card = document.createElement('article')
  card.className = 'tc-card'
  card.setAttribute('role', 'button')
  card.setAttribute('tabindex', '0')

  /* 姓名行 */
  const nameRow = document.createElement('div')
  nameRow.className = 'tc-name-row'

  const name = document.createElement('span')
  name.className = 'tc-name'
  name.textContent = talent.name || '—'

  const metaLine = document.createElement('span')
  metaLine.className = 'tc-meta'
  metaLine.textContent = [
    talent.age,
    talent.workYears || talent.experience,
    talent.educationLevel || talent.education,
    talent.careerStatus
  ]
    .filter(Boolean)
    .join(' · ')

  nameRow.append(name, metaLine)

  const interviewStatus = talent.interviewStatus || '未处理'
  const statusBadge = document.createElement('span')
  statusBadge.className =
    `tc-status ${interviewStatus === '可面' ? 'is-pass' : interviewStatus === '不可面' ? 'is-fail' : 'is-pending'}`
  statusBadge.textContent = `是否可面：${interviewStatus}`
  nameRow.append(statusBadge)

  /* 居住地 + 求职期望 */
  const infoRow = document.createElement('div')
  infoRow.className = 'tc-info-row'

  const residence = document.createElement('span')
  residence.className = 'tc-residence'
  const resText = talent.currentResidence || talent.location
  residence.textContent = resText ? `📍 ${resText}` : ''

  const expectText = [
    talent.desiredCity,
    talent.desiredJobType || talent.expectedPosition,
    talent.desiredSalary || talent.salary
  ]
    .filter(Boolean)
    .join(' / ')

  const expect = document.createElement('span')
  expect.className = 'tc-expect'
  expect.textContent = expectText ? `求职期望：${expectText}` : ''

  if (resText) infoRow.append(residence)
  if (expectText) infoRow.append(expect)
  if (talent.greetingStatus) {
    const greetStatus = document.createElement('span')
    greetStatus.className = 'tc-greet-status'
    greetStatus.textContent = `沟通状态：${talent.greetingStatus}`
    infoRow.append(greetStatus)
  }

  const summaryButton = document.createElement('button')
  summaryButton.type = 'button'
  summaryButton.className = 'jobs-summary-button'
  summaryButton.textContent = '摘要'

  const summary = document.createElement('div')
  summary.className = 'jobs-summary-box'
  summary.hidden = true

  const summaryLabel = document.createElement('p')
  summaryLabel.className = 'jobs-summary-label'
  summaryLabel.textContent = '人才摘要'

  const summaryText = document.createElement('p')
  summaryText.className = 'jobs-summary-text'
  summaryText.textContent = buildTalentSummary(talent)

  summary.append(summaryLabel, summaryText)

  const toggleSummary = (event) => {
    event.preventDefault()
    event.stopPropagation()
    const nextHidden = !summary.hidden
    summary.hidden = nextHidden
    summaryButton.textContent = nextHidden ? '摘要' : '收起摘要'
  }

  summaryButton.addEventListener('click', toggleSummary)
  summaryButton.addEventListener('keydown', (event) => {
    event.stopPropagation()
  })

  /* 右侧箭头指示 */
  const idRow = talent.resumeId
    ? (() => {
        const element = document.createElement('div')
        element.className = 'tc-resume-id'
        element.textContent = `resumeId: ${talent.resumeId}`
        return element
      })()
    : null

  const arrow = document.createElement('span')
  arrow.className = 'tc-arrow'
  arrow.textContent = '›'
  arrow.setAttribute('aria-hidden', 'true')

  card.append(nameRow)
  if (resText || expectText) card.append(infoRow)
  card.append(summaryButton, summary)
  if (idRow) card.append(idRow)
  card.append(arrow)

  const open = () => {
    const modal = createTalentDetailModal(talent)
    document.body.append(modal)
    onClick?.()
  }

  card.addEventListener('click', open)
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      open()
    }
  })

  return card
}

/* ---------------------------------------------------------------
 * 页面容器
 * -------------------------------------------------------------- */

export function createTalentsPage({
  jobs,
  selectedJobKey,
  talents,
  loading,
  statusText,
  lastSearchedJobTitle,
  onSelectJob,
  onSearch
}) {
  const section = document.createElement('section')
  section.className = 'jobs-page'

  const header = document.createElement('header')
  header.className = 'jobs-page-header'

  const titleWrap = document.createElement('div')

  const title = document.createElement('h2')
  title.className = 'jobs-page-title'
  title.textContent = '人才列表'

  const subtitle = document.createElement('p')
  subtitle.className = 'jobs-page-subtitle'
  subtitle.textContent =
    statusText ||
    (lastSearchedJobTitle
      ? `最近一次查找职位：${lastSearchedJobTitle}`
      : '选择职位后，可直接跳转到智联搜索人才页并抓取前 10 位人才。')

  titleWrap.append(title, subtitle)

  const actionRow = document.createElement('div')
  actionRow.className = 'talents-toolbar'

  const select = document.createElement('select')
  select.className = 'talents-job-select'
  select.disabled = loading || jobs.length === 0

  const placeholder = document.createElement('option')
  placeholder.value = ''
  placeholder.textContent = jobs.length === 0 ? '暂无可选职位' : '请选择职位'
  select.append(placeholder)

  jobs.forEach((job) => {
    const option = document.createElement('option')
    option.value = job.key
    option.textContent = job.label
    option.selected = job.key === selectedJobKey
    select.append(option)
  })

  select.addEventListener('change', (event) => {
    onSelectJob?.(event.target.value)
  })

  const searchButton = document.createElement('button')
  searchButton.type = 'button'
  searchButton.className = 'topbar-button'
  searchButton.disabled = loading || !selectedJobKey
  searchButton.textContent = loading ? '查找中...' : '查找人才'
  searchButton.addEventListener('click', () => {
    onSearch?.()
  })

  actionRow.append(select, searchButton)
  header.append(titleWrap, actionRow)

  const body = document.createElement('div')
  body.className = 'jobs-page-body'

  if (talents.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'jobs-page-empty'
    empty.textContent = loading
      ? '正在从智联搜索人才页抓取人才列表，请稍候...'
      : '还没有人才结果。先从左上角选择职位，再点击"查找人才"。'
    body.append(empty)
  } else {
    const list = document.createElement('div')
    list.className = 'tc-list'
    talents.forEach((talent) => {
      list.append(createTalentCard(talent))
    })
    body.append(list)
  }

  section.append(header, body)
  return section
}
