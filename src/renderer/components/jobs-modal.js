function buildJobSummary(job) {
  const title = job.title || '未命名职位'
  const location = job.location || '未填写'
  const salary = job.salaryRange || job.salary || '未填写'
  const education = job.educationRequirement || '未填写'
  const experience = job.experienceRequirement || job.experience || '未填写'
  const description = (job.description || '').replace(/\s+/g, '')

  return [
    `岗位名称：${title}`,
    `工作城市：${location}`,
    `薪资：${salary}`,
    `学历：${education}`,
    `工作经验：${experience}`,
    `职位描述${description}`
  ].join(',')
}

function createJobItem(job) {
  const item = document.createElement('article')
  item.className = 'jobs-modal-item'

  const salary = job.salaryRange || job.salary || ''
  const experience = job.experienceRequirement || job.experience || ''
  const detailFields = [
    ['职位类别', job.jobCategory],
    ['经验要求', experience],
    ['职位性质', job.jobNature],
    ['学历要求', job.educationRequirement],
    ['地点', job.location],
    ['薪资范围', salary],
    ['jobNumber', job.jobNumber]
  ].filter(([, value]) => Boolean(value))

  const title = document.createElement('h3')
  title.className = 'jobs-modal-item-title'
  title.textContent = job.title || '未命名职位'

  const meta = document.createElement('div')
  meta.className = 'jobs-modal-item-meta'

  ;[
    job.status ? `状态：${job.status}` : null,
    salary ? `薪资：${salary}` : null,
    experience ? `经验：${experience}` : null,
    job.location ? `地点：${job.location}` : null
  ]
    .filter(Boolean)
    .forEach((text) => {
      const chip = document.createElement('span')
      chip.className = 'jobs-modal-chip'
      chip.textContent = text
      meta.append(chip)
    })

  const detail = document.createElement('div')
  detail.className = 'jobs-modal-item-extra'
  detail.textContent = detailFields.map(([label, value]) => `${label}：${value}`).join('  |  ')

  const raw = document.createElement('p')
  raw.className = 'jobs-modal-item-raw'
  raw.textContent = job.rawText || ''

  const keywords = document.createElement('p')
  keywords.className = 'jobs-modal-item-extra'
  keywords.textContent =
    Array.isArray(job.keywords) && job.keywords.length > 0
      ? `关键词：${job.keywords.join(' / ')}`
      : ''

  const extra = document.createElement('p')
  extra.className = 'jobs-modal-item-extra'
  extra.textContent = [
    job.greetingCount ? `新招呼：${job.greetingCount}` : null,
    job.recruiter ? `招聘者：${job.recruiter}` : null,
    job.publishTime ? `发布时间：${job.publishTime}` : null
  ]
    .filter(Boolean)
    .join('  |  ')

  const description = document.createElement('p')
  description.className = 'jobs-modal-item-raw'
  description.textContent = job.description ? `职位描述：${job.description}` : ''

  const summaryButton = document.createElement('button')
  summaryButton.type = 'button'
  summaryButton.className = 'jobs-summary-button'
  summaryButton.textContent = '摘要'

  const summary = document.createElement('div')
  summary.className = 'jobs-summary-box'
  summary.hidden = true

  const summaryLabel = document.createElement('p')
  summaryLabel.className = 'jobs-summary-label'
  summaryLabel.textContent = '摘要内容'

  const summaryText = document.createElement('p')
  summaryText.className = 'jobs-summary-text'
  summaryText.textContent = buildJobSummary(job)

  summary.append(summaryLabel, summaryText)

  summaryButton.addEventListener('click', () => {
    const nextHidden = !summary.hidden
    summary.hidden = nextHidden
    summaryButton.textContent = nextHidden ? '摘要' : '收起摘要'
  })

  item.append(title, meta)

  if (detail.textContent) {
    item.append(detail)
  }

  if (keywords.textContent) {
    item.append(keywords)
  }

  if (extra.textContent) {
    item.append(extra)
  }

  if (description.textContent) {
    item.append(description)
  }

  item.append(summaryButton, summary)
  item.append(raw)
  return item
}

export function createJobsPage({ jobs, onRefreshJobs }) {
  const section = document.createElement('section')
  section.className = 'jobs-page'

  const header = document.createElement('header')
  header.className = 'jobs-page-header'

  const titleWrap = document.createElement('div')

  const title = document.createElement('h2')
  title.className = 'jobs-page-title'
  title.textContent = '当前提取到的在线中职位'

  const subtitle = document.createElement('p')
  subtitle.className = 'jobs-page-subtitle'
  subtitle.textContent =
    jobs.length > 0 ? `共 ${jobs.length} 条在线中职位` : '当前还没有可展示的在线中职位'

  titleWrap.append(title, subtitle)

  const actionRow = document.createElement('div')
  actionRow.className = 'jobs-page-actions'

  const refreshButton = document.createElement('button')
  refreshButton.type = 'button'
  refreshButton.className = 'topbar-button'
  refreshButton.textContent = '重新提取职位'
  refreshButton.addEventListener('click', () => {
    onRefreshJobs?.()
  })

  actionRow.append(refreshButton)
  header.append(titleWrap, actionRow)

  const body = document.createElement('div')
  body.className = 'jobs-page-body'

  if (jobs.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'jobs-page-empty'
    empty.textContent =
      '还没有提取到职位数据。请先完成智联登录，并等待自动进入职位中心后再查看。'
    body.append(empty)
  } else {
    jobs.forEach((job) => {
      body.append(createJobItem(job))
    })
  }

  section.append(header, body)
  return section
}
