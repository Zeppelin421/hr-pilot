const path = require('node:path')
const fs = require('node:fs/promises')
const { BrowserWindow, session } = require('electron')

const ZHAOPIN_PARTITION = 'persist:zhaopin'
const ZHAOPIN_LOGIN_URL =
  'https://passport.zhaopin.com/org/login?bkurl=https%3A%2F%2Frd6.zhaopin.com%2F'
const ZHAOPIN_HOME_URL = 'https://rd6.zhaopin.com/'
const ZHAOPIN_SEARCH_URL = 'https://rd6.zhaopin.com/app/search'
const EXTRACTION_POLL_INTERVAL = 1200
const EXTRACTION_MAX_ATTEMPTS = 15
const DETAIL_EXTRACTION_POLL_INTERVAL = 800
const DETAIL_EXTRACTION_MAX_ATTEMPTS = 8
const TALENT_OPTION_WAIT_INTERVAL = 500
const TALENT_OPTION_WAIT_ATTEMPTS = 20
const TALENT_SELECTION_SETTLE_MS = 1200
const TALENT_SEARCH_POLL_INTERVAL = 1500
const TALENT_SEARCH_MAX_ATTEMPTS = 20
const TALENT_SEARCH_MIN_EMPTY_ATTEMPTS = 6
const TALENT_AUTOGREET_URL = 'http://aiservice-ihr-autogreet.zpidc.com/autogreet/modelInvocation/generate'
const TALENT_PROCESS_LIMIT = 5
const TALENT_STEP_WAIT_MS = 800
const TALENT_POPUP_SETTLE_MS = 1000
const TALENT_SEND_SETTLE_MS = 1200

let getMainWindow = null
let snapshotFilePath = ''
let jobsSnapshotFilePath = ''
let talentsSnapshotFilePath = ''
let debugDirPath = ''
let operationLogFilePath = ''
let loginWindow = null
let cookiesListenerAttached = false
let refreshTimer = null
let extractionInFlight = false
let logWriteQueue = Promise.resolve()
let lastBroadcastStateSignature = ''

const NOISY_COOKIE_NAMES = new Set(['L9rq6Iona6ASP', 'L9rq6Iona6ASO'])

function summarizeJob(job) {
  if (!job) {
    return null
  }

  return {
    title: job.title || null,
    jobNumber: job.jobNumber || null,
    salary: job.salaryRange || job.salary || null,
    experience: job.experienceRequirement || job.experience || null,
    jobCategory: job.jobCategory || null,
    jobNature: job.jobNature || null,
    educationRequirement: job.educationRequirement || null,
    keywordCount: Array.isArray(job.keywords) ? job.keywords.length : 0,
    hasDescription: Boolean(job.description),
    href: job.href || null,
    detailPageUrl: job.detailPageUrl || null
  }
}

function summarizeJobs(jobs) {
  if (!Array.isArray(jobs)) {
    return {
      count: 0,
      jobs: []
    }
  }

  return {
    count: jobs.length,
    jobs: jobs.slice(0, 20).map(summarizeJob)
  }
}

function summarizeTalent(talent) {
  if (!talent) {
    return null
  }

  return {
    name: talent.name || null,
    cardIndex: Number.isInteger(talent.cardIndex) ? talent.cardIndex : null,
    expectedPosition: talent.expectedPosition || null,
    currentPosition: talent.currentPosition || null,
    currentCompany: talent.currentCompany || null,
    experience: talent.experience || null,
    education: talent.education || null,
    age: talent.age || null,
    location: talent.location || null,
    salary: talent.salary || null,
    activeTime: talent.activeTime || null,
    resumeId: talent.resumeId || null,
    avatar: talent.avatar || null,
    interviewStatus: talent.interviewStatus || null,
    greetingStatus: talent.greetingStatus || null,
    detailTagCount: Array.isArray(talent.detailTags) ? talent.detailTags.length : 0,
    detailFieldCount: talent.detailFields ? Object.keys(talent.detailFields).length : 0,
    detailSectionCount: Array.isArray(talent.detailSections) ? talent.detailSections.length : 0,
    hasDetailRawText: Boolean(talent.detailRawText)
  }
}

function summarizeTalents(talents) {
  if (!Array.isArray(talents)) {
    return {
      count: 0,
      talents: []
    }
  }

  return {
    count: talents.length,
    talents: talents.slice(0, 20).map(summarizeTalent)
  }
}

function normalizeDetailText(value) {
  if (value == null) {
    return ''
  }

  if (typeof value === 'object') {
    return ''
  }

  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const nextValue = normalizeDetailText(value)
    if (nextValue) {
      return nextValue
    }
  }
  return null
}

function toDetailArray(value) {
  return Array.isArray(value) ? value : value ? [value] : []
}

function formatTalentDetailDate(value) {
  if (value == null || value === '') {
    return null
  }

  if (typeof value === 'number') {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) {
      return null
    }

    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    return `${year}.${month}`
  }

  const text = normalizeDetailText(value)
  if (!text) {
    return null
  }

  const match = text.match(/(\d{4})[-./年](\d{1,2})/)
  if (match) {
    return `${match[1]}.${String(match[2]).padStart(2, '0')}`
  }

  return text
}

function formatTalentDetailPeriod(item) {
  const start = formatTalentDetailDate(
    item?.startDate || item?.startTime || item?.beginDate || item?.beginTime || item?.fromDate
  )
  const end = formatTalentDetailDate(
    item?.endDate || item?.endTime || item?.finishDate || item?.finishTime || item?.toDate
  )
  const duration = firstNonEmpty(
    item?.duration,
    item?.durationLabel,
    item?.workLong,
    item?.period,
    item?.timeDesc
  )

  const period = [start, end ? `-${end}` : start ? '-至今' : null].filter(Boolean).join(' ')
  return [period || null, duration ? `(${duration})` : null].filter(Boolean).join(' ') || null
}

function joinTalentDetailParts(parts, separator = ' | ') {
  return parts.map((item) => normalizeDetailText(item)).filter(Boolean).join(separator) || null
}

function buildTalentDetailPayload(rawCandidate, fallbackTalent, domDetail = {}) {
  if (!rawCandidate || typeof rawCandidate !== 'object') {
    return null
  }

  const domWorkDescriptions = toDetailArray(domDetail.jobExperiences)
    .map((item) => firstNonEmpty(item?.name, item?.duration))
    .filter(Boolean)

  const workDescriptions = [...new Set(
    [
      ...domWorkDescriptions,
      ...toDetailArray(rawCandidate.workDescriptions),
      ...toDetailArray(rawCandidate.workExpFeatures),
      ...toDetailArray(rawCandidate.positionExperiences),
      ...toDetailArray(rawCandidate.jobFeatures)
    ]
      .map((item) => {
        if (typeof item === 'string') {
          return normalizeDetailText(item)
        }

        return firstNonEmpty(item?.name, item?.label, item?.title, item?.content)
      })
      .filter(Boolean)
  )].slice(0, 10)

  const desiredCity = firstNonEmpty(domDetail.desiredCity, rawCandidate.desiredCity, rawCandidate.desiredCityLabel)
  const desiredJobType = firstNonEmpty(
    domDetail.desiredJobType,
    rawCandidate.desiredJobType,
    rawCandidate.desiredJobTypeLabel
  )
  const desiredSalary = firstNonEmpty(
    domDetail.desiredSalary,
    rawCandidate.desiredSalary,
    rawCandidate.desiredSalaryLabel
  )
  const desiredIndustry = [...new Set(
    [
      firstNonEmpty(domDetail.desiredIndustry),
      firstNonEmpty(rawCandidate.desiredIndustry, rawCandidate.desiredIndustryLabel),
      ...toDetailArray(rawCandidate.purposes).map((item) =>
        firstNonEmpty(item?.industryName, item?.industryLabel, item?.desiredIndustry)
      )
    ].filter(Boolean)
  )]

  const educationExperiences = (
    Array.isArray(domDetail.educationExperiences) && domDetail.educationExperiences.length > 0
      ? domDetail.educationExperiences
      : toDetailArray(rawCandidate.educationExperiences)
  )
    .map((item) => {
      const school = firstNonEmpty(item?.schoolName, item?.educationSchool, item?.school)
      const major = firstNonEmpty(item?.majorName, item?.major, item?.speciality, item?.discipline)
      const degree = firstNonEmpty(
        item?.educationLevel,
        item?.education,
        item?.degree,
        item?.degreeName,
        item?.qualification
      )
      const studyType = firstNonEmpty(item?.studyType, item?.educationType, item?.admissionType)
      const period = firstNonEmpty(item?.timeText, item?.periodText, formatTalentDetailPeriod(item))

      return {
        school,
        major,
        degree,
        studyType,
        period
      }
    })
    .filter((item) => item.school || item.major || item.degree)
    .slice(0, 5)

  const workExperiences = (
    Array.isArray(domDetail.workExperiences) && domDetail.workExperiences.length > 0
      ? domDetail.workExperiences
      : toDetailArray(rawCandidate.workExperiences)
  )
    .map((item) => {
      const company = firstNonEmpty(item?.companyName, item?.corpName, item?.orgName, item?.company)
      const position = firstNonEmpty(item?.jobName, item?.positionName, item?.title, item?.jobTitle)
      const salary = firstNonEmpty(item?.salary, item?.salaryLabel, item?.monthlySalary)
      const description = firstNonEmpty(
        item?.description,
        item?.jobDescription,
        item?.workContent,
        item?.responsibility,
        item?.duty
      )
      const period = firstNonEmpty(item?.timeText, item?.periodText, formatTalentDetailPeriod(item))

      return {
        title: joinTalentDetailParts([company, position, salary], ' · '),
        content: joinTalentDetailParts([period, description], '\n')
      }
    })
    .filter((item) => item.title || item.content)
    .slice(0, 8)

  const projectExperiences = (
    Array.isArray(domDetail.projectExperiences) && domDetail.projectExperiences.length > 0
      ? domDetail.projectExperiences
      : toDetailArray(rawCandidate.projectExperiences)
  )
    .map((item) => {
      const name = firstNonEmpty(item?.projectName, item?.name, item?.title)
      const role = firstNonEmpty(item?.roleName, item?.role, item?.position)
      const description = firstNonEmpty(item?.description, item?.projectDescription, item?.content)
      const period = firstNonEmpty(item?.timeText, item?.periodText, formatTalentDetailPeriod(item))

      return {
        title: joinTalentDetailParts([name, role], ' · '),
        content: joinTalentDetailParts([period, description], '\n')
      }
    })
    .filter((item) => item.title || item.content)
    .slice(0, 6)

  const detailFields = {}
  const avatar = firstNonEmpty(domDetail.avatar, rawCandidate.avatar, fallbackTalent?.avatar)
  const birthday = firstNonEmpty(
    domDetail.birthday,
    rawCandidate.birthday,
    rawCandidate.birthDate,
    rawCandidate.birthDay,
    rawCandidate.userBirthday
  )
  const age = firstNonEmpty(
    domDetail.age,
    rawCandidate.age ? `${rawCandidate.age}岁` : null,
    rawCandidate.ageLabel
  )
  const educationLevel = firstNonEmpty(
    domDetail.educationLevel,
    rawCandidate.educationLevel,
    rawCandidate.degreeName,
    educationExperiences[0]?.degree,
    fallbackTalent?.education
  )
  const residence = firstNonEmpty(
    domDetail.currentResidence,
    rawCandidate.cityLabel,
    rawCandidate.currentCityLabel,
    rawCandidate.liveCityLabel,
    rawCandidate.location,
    fallbackTalent?.location
  )
  const household = firstNonEmpty(
    domDetail.household,
    rawCandidate.hukouLabel,
    rawCandidate.householdLabel,
    rawCandidate.registeredResidence,
    rawCandidate.householdRegister,
    rawCandidate.nativePlace
  )
  const personalAdvantage = firstNonEmpty(
    domDetail.personalAdvantage,
    rawCandidate.personalAdvantage,
    rawCandidate.advantage,
    rawCandidate.selfEvaluation,
    rawCandidate.personalSummary
  )
  const activeStatus = firstNonEmpty(
    domDetail.activeStatus,
    rawCandidate.userActiveTag,
    rawCandidate.newUserActiveTag,
    rawCandidate.activeTag,
    rawCandidate.activeTime ? `${rawCandidate.activeTime}活跃` : null,
    fallbackTalent?.activeTime ? `${fallbackTalent.activeTime}活跃` : null
  )
  const workYears = firstNonEmpty(domDetail.workYears, rawCandidate.workYearsLabel, fallbackTalent?.experience)

  if (activeStatus) detailFields['活跃状态'] = activeStatus
  if (age) detailFields['年龄'] = age
  if (birthday) detailFields['出生日期'] = birthday
  if (workYears) detailFields['工作年限'] = workYears
  if (educationLevel) detailFields['学历'] = educationLevel
  if (rawCandidate.careerStatus) detailFields['求职状态'] = rawCandidate.careerStatus
  if (residence) detailFields['现居地'] = residence
  if (household) detailFields['户口'] = household
  if (desiredCity || desiredJobType || desiredSalary) {
    detailFields['求职期望'] = joinTalentDetailParts(
      [desiredCity ? `[${desiredCity}]` : null, desiredJobType, desiredSalary],
      ' '
    )
  }
  if (desiredIndustry.length > 0) detailFields['期望行业'] = desiredIndustry.join('、')

  const detailSections = []
  if (desiredCity || desiredJobType || desiredSalary || desiredIndustry.length > 0) {
    detailSections.push({
      title: '求职期望',
      content: joinTalentDetailParts(
        [
          desiredCity ? `工作地：${desiredCity}` : null,
          desiredJobType ? `职位：${desiredJobType}` : null,
          desiredSalary ? `薪资：${desiredSalary}` : null,
          desiredIndustry.length > 0 ? `行业：${desiredIndustry.join('、')}` : null
        ],
        '\n'
      )
    })
  }
  if (workDescriptions.length > 0) {
    detailSections.push({
      title: '岗位经验',
      content: workDescriptions.join(' | ')
    })
  }
  workExperiences.forEach((item) => {
    detailSections.push({
      title: item.title || '工作经历',
      content: item.content || ''
    })
  })
  projectExperiences.forEach((item) => {
    detailSections.push({
      title: item.title || '项目经历',
      content: item.content || ''
    })
  })
  educationExperiences.forEach((item) => {
    detailSections.push({
      title: item.school || '教育经历',
      content: joinTalentDetailParts([item.period, item.major, item.degree, item.studyType], '\n') || ''
    })
  })
  if (personalAdvantage) {
    detailSections.push({
      title: '个人优势',
      content: personalAdvantage
    })
  }

  return {
    avatar,
    resumeId: firstNonEmpty(
      rawCandidate.resumeId,
      rawCandidate.resumeNumber,
      rawCandidate.detailResumeId,
      rawCandidate.id,
      fallbackTalent?.resumeId
    ),
    name: firstNonEmpty(domDetail.name, rawCandidate.userName, rawCandidate.resumeName, fallbackTalent?.name),
    age,
    workYears,
    educationLevel,
    careerStatus: firstNonEmpty(domDetail.careerStatus, rawCandidate.careerStatus, fallbackTalent?.careerStatus),
    currentResidence: residence,
    desiredCity,
    desiredJobType,
    desiredSalary,
    desiredIndustry,
    workExperiences,
    projectExperiences,
    educationExperiences,
    personalAdvantage,
    detailTitle: firstNonEmpty(domDetail.name, rawCandidate.userName, rawCandidate.resumeName, fallbackTalent?.name),
    detailTags: workDescriptions,
    detailFields,
    detailSections,
    detailRawText: null
  }
}

function buildJobDescriptionSummary(job) {
  const title = firstNonEmpty(job?.title, '未命名职位')
  const location = firstNonEmpty(job?.location, '未填写')
  const salary = firstNonEmpty(job?.salaryRange, job?.salary, '未填写')
  const education = firstNonEmpty(job?.educationRequirement, '未填写')
  const experience = firstNonEmpty(job?.experienceRequirement, job?.experience, '未填写')
  const description = normalizeDetailText(job?.description).replace(/\s+/g, '')

  return [
    `岗位名称：${title}`,
    `工作城市：${location}`,
    `薪资：${salary}`,
    `学历：${education}`,
    `工作经验：${experience}`,
    `职位描述${description}`
  ].join(',')
}

function extractTalentSummaryText(item) {
  const content = normalizeDetailText(item?.content)
  if (content) {
    const lines = content
      .split(/\n+/)
      .map((line) => normalizeDetailText(line))
      .filter(Boolean)
    return lines[lines.length - 1] || content
  }

  return normalizeDetailText(item?.title)
}

function buildResumeDescriptionSummary(talent) {
  const workSummary = toDetailArray(talent?.workExperiences)
    .map(extractTalentSummaryText)
    .filter(Boolean)
    .map((text, index) => `#${index + 1}. ${text}`)
    .join('')

  const projectSummary = toDetailArray(talent?.projectExperiences)
    .map(extractTalentSummaryText)
    .filter(Boolean)
    .map((text, index) => `#${index + 1}. ${text}`)
    .join('')

  return `工作经历：【${workSummary}】 项目经历：【${projectSummary}】`
}

function parseInterviewDecision(output) {
  const text = normalizeDetailText(output)
  if (/<判断结果>\s*是\s*<\/判断结果>/.test(text) || text.includes('<判断结果>是</判断结果>')) {
    return true
  }

  if (/<判断结果>\s*否\s*<\/判断结果>/.test(text) || text.includes('<判断结果>否</判断结果>')) {
    return false
  }

  return null
}

async function invokeInterviewDecision(talent, job) {
  const resumeDesc = buildResumeDescriptionSummary(talent)
  const jobDescription = buildJobDescriptionSummary(job)

  await appendOperationLog('talentInterview.invoke.start', {
    talent: summarizeTalent(talent),
    job: summarizeJob(job),
    resumeDesc,
    jobDescription
  })

  const response = await fetch(TALENT_AUTOGREET_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      key: 'interview',
      params: {
        resumeDesc,
        jobDescription
      },
      tags: ['interview']
    })
  })

  const result = await response.json()
  const output = result?.data?.output || ''
  const decision = parseInterviewDecision(output)

  await appendOperationLog('talentInterview.invoke.result', {
    talent: summarizeTalent(talent),
    job: summarizeJob(job),
    httpStatus: response.status,
    code: result?.code ?? null,
    success: Boolean(result?.data?.success),
    decision,
    output,
    reasoningContent: result?.data?.reasoningContent ?? null,
    errorMessage: result?.data?.errorMessage ?? null
  })

  return {
    ok: response.ok && result?.code === 200 && result?.data?.success !== false,
    decision,
    output,
    reasoningContent: result?.data?.reasoningContent ?? null,
    errorMessage: result?.data?.errorMessage ?? null,
    resumeDesc,
    jobDescription,
    raw: result
  }
}

async function clickActionInVisibleDialog(window, matcherSource, step) {
  const result = await window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const matcher = ${matcherSource}
      const candidates = [...document.querySelectorAll('button, a, span, div')]
        .filter(isVisible)
        .map((node) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const className = typeof node.className === 'string' ? node.className : ''
          const rect = node.getBoundingClientRect()
          return {
            node,
            text,
            className,
            rect
          }
        })
        .filter((item) => matcher(item.text, item.className))
        .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)

      const target = candidates[0] || null
      if (!target) {
        return {
          ok: false,
          reason: 'target_not_found',
          candidateCount: candidates.length
        }
      }

      const clickX = Math.round(target.rect.left + target.rect.width / 2)
      const clickY = Math.round(target.rect.top + target.rect.height / 2)

      target.node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }))
      target.node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }))
      target.node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }))
      target.node.click?.()

      return {
        ok: true,
        text: target.text || null,
        className: target.className || null,
        rect: {
          top: target.rect.top,
          left: target.rect.left,
          width: target.rect.width,
          height: target.rect.height
        }
      }
    })()
  `)

  await appendOperationLog(step, result)
  return result
}

async function clickByNativeMouse(window, point) {
  const x = Math.round(Number(point?.x) || 0)
  const y = Math.round(Number(point?.y) || 0)

  if (x <= 0 || y <= 0) {
    return {
      ok: false,
      reason: 'invalid_click_point',
      x,
      y
    }
  }

  await window.webContents.sendInputEvent({
    type: 'mouseMove',
    x,
    y
  })
  await window.webContents.sendInputEvent({
    type: 'mouseDown',
    x,
    y,
    button: 'left',
    clickCount: 1
  })
  await window.webContents.sendInputEvent({
    type: 'mouseUp',
    x,
    y,
    button: 'left',
    clickCount: 1
  })

  return {
    ok: true,
    x,
    y
  }
}

async function dispatchSyntheticClickAtPoint(window, point) {
  const x = Math.round(Number(point?.x) || 0)
  const y = Math.round(Number(point?.y) || 0)

  if (x <= 0 || y <= 0) {
    return {
      ok: false,
      reason: 'invalid_click_point',
      x,
      y
    }
  }

  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const x = ${x}
      const y = ${y}
      const stack = (document.elementsFromPoint?.(x, y) || [])
      const target = stack[0] || document.elementFromPoint(x, y)
      if (!target) {
        return {
          ok: false,
          reason: 'target_not_found',
          x,
          y
        }
      }

      const events = [
        new MouseEvent('mouseenter', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
        new MouseEvent('mouseover', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
        new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }),
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
        new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }),
        new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
        new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })
      ]

      for (const event of events) {
        target.dispatchEvent(event)
      }
      target.click?.()

      return {
        ok: true,
        x,
        y,
        targetTag: target.tagName?.toLowerCase?.() || null,
        targetClassName: typeof target.className === 'string' ? target.className : null,
        targetText: normalizeText(target.innerText || target.textContent || '') || null,
        stack: stack.slice(0, 5).map((node) => ({
          tag: node.tagName?.toLowerCase?.() || null,
          className: typeof node.className === 'string' ? node.className : null,
          text: normalizeText(node.innerText || node.textContent || '') || null
        }))
      }
    })()
  `)
}

async function clickGoCommunicate(window) {
  return clickActionInVisibleDialog(
    window,
    `(text, className) => (
      text.includes('去沟通') ||
      text.includes('立即沟通') ||
      /communicate|chat|greet|talk/i.test(className)
    ) && !text.includes('打招呼') && !text.includes('要附件简历')`,
    'talentInterview.communicate.click'
  )
}

async function clickSayHelloByIndex(window, talent, index = 0) {
  const targetIndex = Number.isInteger(index) ? index : 0
  const locateResult = await window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const targetName = normalizeText(${JSON.stringify(String(talent?.name ?? ''))})
      const targetResumeId = normalizeText(${JSON.stringify(String(talent?.resumeId ?? ''))})
      const targetAge = normalizeText(${JSON.stringify(String(talent?.age ?? ''))})
      const targetExperience = normalizeText(${JSON.stringify(String(talent?.experience ?? ''))})
      const targetEducation = normalizeText(${JSON.stringify(String(talent?.education ?? ''))})
      const targetExpectedPosition = normalizeText(${JSON.stringify(String(talent?.desiredJobType || talent?.expectedPosition || ''))})
      const targetCardIndex = ${Number.isInteger(talent?.cardIndex) ? talent.cardIndex : null}

      const collectButtonCandidates = (scope) =>
        [...scope.querySelectorAll('button.small-screen-btn.resume-btn-small, button.resume-btn-small, button')]
          .filter(isVisible)
          .map((node) => {
            const text = normalizeText(node.innerText || node.textContent || '')
            const clickable =
              node.closest?.('button.small-screen-btn.resume-btn-small, button.resume-btn-small, button') ||
              node.closest?.('button, [role="button"]') ||
              node
            const rect = clickable.getBoundingClientRect()
            const className = typeof node.className === 'string' ? node.className : ''
            const clickableClassName = typeof clickable.className === 'string' ? clickable.className : ''
            const samplePoints = [
              [0.5, 0.5],
              [0.35, 0.5],
              [0.65, 0.5],
              [0.5, 0.35],
              [0.5, 0.65]
            ]
            const matchesClickable = (candidateNode) =>
              Boolean(
                candidateNode &&
                (
                  candidateNode === clickable ||
                  clickable.contains?.(candidateNode) ||
                  candidateNode.closest?.('button, [role="button"], .resume-button') === clickable
                )
              )
            const hitPoint =
              samplePoints
                .map(([px, py]) => ({
                  x: Math.round(rect.left + rect.width * px),
                  y: Math.round(rect.top + rect.height * py)
                }))
                .map((point) => {
                  const hitNode = document.elementFromPoint(point.x, point.y)
                  return {
                    ...point,
                    hitTarget: matchesClickable(hitNode)
                  }
                })
                .find((item) => item.hitTarget) || null
            return {
              node,
              text,
              className,
              clickable,
              clickableTag: clickable.tagName?.toLowerCase?.() || null,
              clickableClassName,
              rect,
              isExactTextButton: clickable.tagName?.toLowerCase?.() === 'button' && /resume-btn-small|small-screen-btn/.test(clickableClassName) && text === '打招呼',
              modalAncestor: clickable.closest?.('.km-modal--open, .km-modal__wrapper.new-shortcut-resume__modal, .km-modal__wrapper') || null,
              hitTarget: Boolean(hitPoint),
              preferredPoint: hitPoint ? { x: hitPoint.x, y: hitPoint.y } : null
            }
          })
          .filter((item) => item.text === '打招呼')
          .filter((item) => item.clickableTag === 'button')
          .filter((item) => /resume-btn-small|small-screen-btn/.test(item.clickableClassName))
          .filter((item) => !/is-fullwidth/.test(item.clickableClassName))
          .sort((a, b) => {
            const aScore = (a.hitTarget ? 1000 : 0) + (a.isExactTextButton ? 100 : 0)
            const bScore = (b.hitTarget ? 1000 : 0) + (b.isExactTextButton ? 100 : 0)
            return bScore - aScore || a.rect.top - b.rect.top || a.rect.left - b.rect.left
          })

      const rowCandidates = [
        ...document.querySelectorAll('.search-resume-item-wrap, .search-resume-item')
      ]
        .filter((node) => !node.parentElement?.closest?.('.search-resume-item-wrap, .search-resume-item'))
        .filter(isVisible)
        .map((node, rowIndex) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const rect = node.getBoundingClientRect()
          let score = 0
          if (targetName && text.includes(targetName)) score += 5000
          if (targetResumeId && text.includes(targetResumeId)) score += 4000
          if (targetAge && text.includes(targetAge)) score += 900
          if (targetExperience && text.includes(targetExperience)) score += 900
          if (targetEducation && text.includes(targetEducation)) score += 900
          if (targetExpectedPosition && text.includes(targetExpectedPosition)) score += 1200
          if (text.includes('打电话') && text.includes('打招呼')) score += 1200
          if (Number.isInteger(targetCardIndex)) {
            score += Math.max(0, 600 - Math.abs(rowIndex - targetCardIndex) * 150)
          }
          return { node, text, rect, score }
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.rect.top - b.rect.top || a.rect.left - b.rect.left)

      const targetRow = rowCandidates[0]?.node || null
      const rowActionRoots = targetRow
        ? [
            ...targetRow.querySelectorAll('.search-resume-item__action, .resume-action, .resume-action__inner')
          ].filter(isVisible)
        : []

      const actionRoots = rowActionRoots
      const candidates = rowActionRoots
        .flatMap((root) => collectButtonCandidates(root))

      const target = candidates[0] || null
      if (!target) {
        return {
          ok: false,
          reason: 'say_hello_not_found',
          buttonCount: candidates.length,
          popupFound: false,
          popupClassName: null,
          popupName: targetName || null,
          matchedRowText: rowCandidates[0]?.text?.slice(0, 200) || null,
          matchedRowScore: rowCandidates[0]?.score ?? null,
          actionRootCount: actionRoots.length,
          targetIndex: ${targetIndex}
        }
      }

      const samplePoints = [
        [0.5, 0.5],
        [0.35, 0.5],
        [0.65, 0.5],
        [0.5, 0.35],
        [0.5, 0.65],
        [0.25, 0.5],
        [0.75, 0.5]
      ]
      const matchesTarget = (node) =>
        Boolean(
          node &&
          (
            node === target.clickable ||
            target.clickable.contains?.(node) ||
            node.closest?.('button, [role="button"], .resume-button') === target.clickable
          )
        )

      const hitPoint =
        samplePoints
          .map(([px, py]) => ({
            x: Math.round(target.rect.left + target.rect.width * px),
            y: Math.round(target.rect.top + target.rect.height * py)
          }))
          .map((point) => {
            const hitNode = document.elementFromPoint(point.x, point.y)
            const hitClassName = typeof hitNode?.className === 'string' ? hitNode.className : ''
            return {
              ...point,
              hitTag: hitNode?.tagName?.toLowerCase?.() || null,
              hitClassName: hitClassName || null,
              hitText: normalizeText(hitNode?.innerText || hitNode?.textContent || '') || null,
              hitTarget: matchesTarget(hitNode)
            }
          })
          .find((item) => item.hitTarget) ||
        (() => {
          const centerX = Math.round(target.rect.left + target.rect.width / 2)
          const centerY = Math.round(target.rect.top + target.rect.height / 2)
          const hitNode = document.elementFromPoint(centerX, centerY)
          const hitClassName = typeof hitNode?.className === 'string' ? hitNode.className : ''
          return {
            x: centerX,
            y: centerY,
            hitTag: hitNode?.tagName?.toLowerCase?.() || null,
            hitClassName: hitClassName || null,
            hitText: normalizeText(hitNode?.innerText || hitNode?.textContent || '') || null,
            hitTarget: matchesTarget(hitNode)
          }
        })()

      return {
        ok: true,
        text: target.text || null,
        className: target.className || null,
        rect: {
          top: target.rect.top,
          left: target.rect.left,
          width: target.rect.width,
          height: target.rect.height
        },
        buttonCount: candidates.length,
        targetIndex: ${targetIndex},
        popupFound: false,
        popupClassName: null,
        popupName: targetName || null,
        matchedRowText: rowCandidates[0]?.text?.slice(0, 200) || null,
        matchedRowScore: rowCandidates[0]?.score ?? null,
        actionRootCount: actionRoots.length,
        clickableTag: target.clickableTag,
        clickableClassName: target.clickableClassName || null,
        nativeClickPoint: {
          x: target.preferredPoint?.x ?? hitPoint.x,
          y: target.preferredPoint?.y ?? hitPoint.y
        },
        hitTest: hitPoint,
        score: null
      }
    })()
  `)

  let result = locateResult
  if (locateResult?.ok && locateResult?.nativeClickPoint) {
    const nativeClickResult = await clickByNativeMouse(window, locateResult.nativeClickPoint)
    result = {
      ...locateResult,
      nativeClickResult
    }

    if (locateResult?.hitTest?.hitTarget === false) {
      const syntheticFallbackResult = await dispatchSyntheticClickAtPoint(
        window,
        locateResult.nativeClickPoint
      )
      result = {
        ...result,
        syntheticFallbackResult
      }
    }
  }

  await appendOperationLog('talentInterview.sayHello.click', result)
  return result
}

async function clickSendMessage(window) {
  const locateResult = await window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const dialogs = [...document.querySelectorAll('.km-modal__wrapper, .km-modal, [role="dialog"], .km-dialog')]
        .filter(isVisible)
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          return { node, rect, text }
        })
        .filter((item) => item.text.includes('选择打招呼语') || item.text.includes('发送'))
        .sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))

      const dialog = dialogs[0]?.node || null
      if (!dialog) {
        return {
          ok: false,
          reason: 'send_dialog_not_found',
          dialogCount: dialogs.length
        }
      }

      const candidates = [...dialog.querySelectorAll('button, a, span, div')]
        .filter(isVisible)
        .map((node) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const className = typeof node.className === 'string' ? node.className : ''
          const clickable =
            node.closest?.('button, a, [role="button"], [class*="button"], [class*="btn"]') ||
            node
          const rect = clickable.getBoundingClientRect()
          return { text, className, clickable, rect }
        })
        .filter((item) => item.text === '发送' || /send|submit/i.test(item.className))
        .filter((item) => item.rect.width > 40 && item.rect.width < 220)
        .filter((item) => item.rect.height > 20 && item.rect.height < 80)
        .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)

      const target = candidates[0] || null
      if (!target) {
        return {
          ok: false,
          reason: 'send_button_not_found',
          candidateCount: candidates.length
        }
      }

      const samplePoints = [
        [0.5, 0.5],
        [0.35, 0.5],
        [0.65, 0.5],
        [0.5, 0.35],
        [0.5, 0.65]
      ]
      const matchesTarget = (node) =>
        Boolean(
          node &&
          (
            node === target.clickable ||
            target.clickable.contains?.(node) ||
            node.closest?.('button, [role="button"], [class*="button"], [class*="btn"]') === target.clickable
          )
        )

      const hitPoint =
        samplePoints
          .map(([px, py]) => ({
            x: Math.round(target.rect.left + target.rect.width * px),
            y: Math.round(target.rect.top + target.rect.height * py)
          }))
          .map((point) => {
            const hitNode = document.elementFromPoint(point.x, point.y)
            const hitClassName = typeof hitNode?.className === 'string' ? hitNode.className : ''
            return {
              ...point,
              hitTag: hitNode?.tagName?.toLowerCase?.() || null,
              hitClassName: hitClassName || null,
              hitText: normalizeText(hitNode?.innerText || hitNode?.textContent || '') || null,
              hitTarget: matchesTarget(hitNode)
            }
          })
          .find((item) => item.hitTarget) ||
        (() => {
          const centerX = Math.round(target.rect.left + target.rect.width / 2)
          const centerY = Math.round(target.rect.top + target.rect.height / 2)
          const hitNode = document.elementFromPoint(centerX, centerY)
          const hitClassName = typeof hitNode?.className === 'string' ? hitNode.className : ''
          return {
            x: centerX,
            y: centerY,
            hitTag: hitNode?.tagName?.toLowerCase?.() || null,
            hitClassName: hitClassName || null,
            hitText: normalizeText(hitNode?.innerText || hitNode?.textContent || '') || null,
            hitTarget: matchesTarget(hitNode)
          }
        })()

      return {
        ok: true,
        text: target.text || null,
        className: target.className || null,
        rect: {
          top: target.rect.top,
          left: target.rect.left,
          width: target.rect.width,
          height: target.rect.height
        },
        nativeClickPoint: {
          x: hitPoint.x,
          y: hitPoint.y
        },
        hitTest: hitPoint
      }
    })()
  `)

  let result = locateResult
  if (locateResult?.ok && locateResult?.nativeClickPoint) {
    const nativeClickResult = await clickByNativeMouse(window, locateResult.nativeClickPoint)
    result = {
      ...locateResult,
      nativeClickResult
    }
  }

  await appendOperationLog('talentInterview.send.click', result)
  return result
}

async function collectGreetingDialogDebugSnapshot(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const truncate = (value, max = 40000) =>
        typeof value === 'string' && value.length > max ? value.slice(0, max) : value

      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const dialogCandidates = [
        ...document.querySelectorAll(
          '.km-modal__wrapper, .km-modal, [role="dialog"], .km-dialog, .km-drawer, [class*="dialog"], [class*="drawer"], [class*="popup"]'
        )
      ]
        .filter(isVisible)
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          return {
            tag: node.tagName?.toLowerCase?.() || null,
            className: typeof node.className === 'string' ? node.className : null,
            rect: {
              top: Math.round(rect.top),
              left: Math.round(rect.left),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            },
            text: truncate(text, 6000),
            outerHTML: truncate(node.outerHTML || '', 20000)
          }
        })
        .sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))
        .slice(0, 20)

      const actionNodes = [...document.querySelectorAll('button, a, span, div')]
        .filter(isVisible)
        .map((node) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const className = typeof node.className === 'string' ? node.className : ''
          const clickable =
            node.closest?.('button, a, [role="button"], .resume-button, [class*="button"], [class*="btn"]') ||
            node
          const rect = clickable.getBoundingClientRect()
          return {
            tag: node.tagName?.toLowerCase?.() || null,
            text: text || null,
            className: className || null,
            clickableTag: clickable.tagName?.toLowerCase?.() || null,
            clickableClassName: typeof clickable.className === 'string' ? clickable.className : null,
            rect: {
              top: Math.round(rect.top),
              left: Math.round(rect.left),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            }
          }
        })
        .filter((item) =>
          item.text?.includes('打招呼') ||
          item.text?.includes('发送') ||
          item.text?.includes('附件简历') ||
          item.text?.includes('沟通') ||
          /greet|chat|send|resume-button|button|btn/i.test(item.className || '') ||
          /greet|chat|send|resume-button|button|btn/i.test(item.clickableClassName || '')
        )
        .slice(0, 120)

      return {
        url: location.href,
        title: document.title,
        bodyClassName: typeof document.body?.className === 'string' ? document.body.className : null,
        bodyText: truncate(normalizeText(document.body?.innerText || ''), 30000),
        bodyOuterHTML: truncate(document.body?.outerHTML || '', 120000),
        dialogCandidates,
        actionNodes
      }
    })()
  `)
}

function sanitizeLogPayload(payload) {
  if (payload == null) {
    return null
  }

  if (Array.isArray(payload)) {
    return payload.map(sanitizeLogPayload)
  }

  if (typeof payload === 'object') {
    const next = {}

    for (const [key, value] of Object.entries(payload)) {
      if (typeof value === 'string' && value.length > 1200) {
        next[key] = `${value.slice(0, 1200)}...[truncated]`
        continue
      }

      next[key] = sanitizeLogPayload(value)
    }

    return next
  }

  return payload
}

async function appendOperationLog(step, payload = {}) {
  if (!operationLogFilePath) {
    return
  }

  const line = JSON.stringify(
    sanitizeLogPayload({
      timestamp: new Date().toISOString(),
      step,
      payload
    })
  )

  logWriteQueue = logWriteQueue
    .then(async () => {
      await fs.mkdir(path.dirname(operationLogFilePath), { recursive: true })
      await fs.appendFile(operationLogFilePath, `${line}\n`, 'utf8')
    })
    .catch(() => {})

  return logWriteQueue
}

function getOperationLogFilePath() {
  return operationLogFilePath
}

function getWindowContext(window) {
  if (!window || window.isDestroyed()) {
    return {
      exists: false
    }
  }

  return {
    exists: true,
    destroyed: false,
    visible: window.isVisible(),
    focused: window.isFocused(),
    title: window.getTitle(),
    webContentsUrl: window.webContents.getURL(),
    loading: window.webContents.isLoading(),
    loadingMainFrame: window.webContents.isLoadingMainFrame()
  }
}

function getStateSignature(state) {
  return JSON.stringify({
    connected: Boolean(state?.connected),
    cookieCount: state?.cookieCount ?? 0,
    loginWindowOpen: Boolean(state?.loginWindowOpen),
    lastDetectedUrl: state?.lastDetectedUrl ?? null,
    updatedAt: state?.updatedAt ?? null,
    extractingJobs: Boolean(state?.extractingJobs),
    jobCount: state?.jobCount ?? 0,
    jobsUpdatedAt: state?.jobsUpdatedAt ?? null,
    lastWorkflowMessage: state?.lastWorkflowMessage ?? null
  })
}

function shouldSuppressCookieNoise(cookie) {
  return NOISY_COOKIE_NAMES.has(cookie?.name ?? '')
}

function getListRootCardsScript() {
  return `
    const rootCards = (() => {
      const localIsVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()

        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const directCards = [...document.querySelectorAll('.job-list > .job-item, .job-list > div.job-item')]
        .filter(localIsVisible)

      const fallbackCards = [
        ...new Set(
          [...document.querySelectorAll('.job-item.job-item, .job-item__top')]
            .map((node) => node.closest?.('.job-item.job-item') || node)
            .filter(Boolean)
        )
      ]
        .filter(localIsVisible)
        .filter((node) => !node.parentElement?.closest?.('.job-item.job-item'))

      return (directCards.length > 0 ? directCards : fallbackCards)
        .filter((element) => {
          const rect = element.getBoundingClientRect()
          const titleNode = element.querySelector('.job-item__title--jobname, .job-item__title a, [class*="jobname"]')
          const tagsNode = element.querySelector('.job-item__tags')
          const statusNode = element.querySelector('.job-item__status--filter, .job-item__status')

          if (rect.top < 120 || rect.width < 700 || rect.height < 100) {
            return false
          }

          return Boolean(titleNode && tagsNode && statusNode)
        })
        .sort((left, right) => {
          const leftRect = left.getBoundingClientRect()
          const rightRect = right.getBoundingClientRect()

          if (leftRect.top !== rightRect.top) {
            return leftRect.top - rightRect.top
          }

          return leftRect.left - rightRect.left
        })
    })()
  `
}

function getZhaopinSession() {
  return session.fromPartition(ZHAOPIN_PARTITION)
}

function getSnapshotPayload(cookies, sourceUrl) {
  return {
    connected: true,
    updatedAt: new Date().toISOString(),
    lastDetectedUrl: sourceUrl,
    cookieCount: cookies.length,
    cookieDomains: [...new Set(cookies.map((cookie) => cookie.domain))].sort()
  }
}

function isZhaopinCookie(cookie) {
  return typeof cookie?.domain === 'string' && cookie.domain.includes('zhaopin.com')
}

function isAuthenticatedZhaopinUrl(urlString) {
  try {
    const url = new URL(urlString)
    const isZhaopinHost = url.hostname.endsWith('zhaopin.com')
    const isLoginPage =
      url.hostname === 'passport.zhaopin.com' && url.pathname.startsWith('/org/login')

    return isZhaopinHost && !isLoginPage
  } catch {
    return false
  }
}

function extractJobNumberFromUrl(urlString) {
  if (!urlString) {
    return null
  }

  try {
    return new URL(urlString).searchParams.get('jobNumber')
  } catch {
    return null
  }
}

function buildJobDetailUrl(job) {
  if (job?.href) {
    return job.href
  }

  if (!job?.jobNumber) {
    return null
  }

  return `${ZHAOPIN_HOME_URL}job/detail?jobNumber=${encodeURIComponent(job.jobNumber)}`
}

async function readSnapshot() {
  try {
    const content = await fs.readFile(snapshotFilePath, 'utf8')
    const snapshot = JSON.parse(content)
    await appendOperationLog('snapshot.read.success', {
      path: snapshotFilePath,
      connected: snapshot?.connected ?? null,
      lastDetectedUrl: snapshot?.lastDetectedUrl ?? null,
      cookieCount: snapshot?.cookieCount ?? null
    })
    return snapshot
  } catch {
    await appendOperationLog('snapshot.read.empty', {
      path: snapshotFilePath
    })
    return null
  }
}

async function getPreferredOpenUrl() {
  const [authSnapshot, jobsSnapshot] = await Promise.all([
    readSnapshot(),
    readJobsSnapshot()
  ])

  return jobsSnapshot?.pageUrl || authSnapshot?.lastDetectedUrl || ZHAOPIN_HOME_URL
}

async function writeSnapshot(payload) {
  await fs.mkdir(path.dirname(snapshotFilePath), { recursive: true })
  await fs.writeFile(snapshotFilePath, JSON.stringify(payload, null, 2), 'utf8')
  await appendOperationLog('snapshot.write', {
    path: snapshotFilePath,
    connected: payload?.connected ?? null,
    lastDetectedUrl: payload?.lastDetectedUrl ?? null,
    cookieCount: payload?.cookieCount ?? null
  })
}

async function writeJobsSnapshot(payload) {
  await fs.mkdir(path.dirname(jobsSnapshotFilePath), { recursive: true })
  await fs.writeFile(jobsSnapshotFilePath, JSON.stringify(payload, null, 2), 'utf8')
  await appendOperationLog('jobsSnapshot.write', {
    path: jobsSnapshotFilePath,
    extractingJobs: payload?.extractingJobs ?? null,
    jobCount: payload?.jobCount ?? null,
    pageUrl: payload?.pageUrl ?? null,
    lastWorkflowMessage: payload?.lastWorkflowMessage ?? null,
    jobs: summarizeJobs(payload?.jobs)
  })
}

async function writeTalentsSnapshot(payload) {
  await fs.mkdir(path.dirname(talentsSnapshotFilePath), { recursive: true })
  await fs.writeFile(talentsSnapshotFilePath, JSON.stringify(payload, null, 2), 'utf8')
  await appendOperationLog('talentsSnapshot.write', {
    path: talentsSnapshotFilePath,
    jobTitle: payload?.jobTitle ?? null,
    jobNumber: payload?.jobNumber ?? null,
    updatedAt: payload?.updatedAt ?? null,
    talents: summarizeTalents(payload?.talents)
  })
}

async function writeDebugSnapshot(filename, payload) {
  await fs.mkdir(debugDirPath, { recursive: true })
  const filePath = path.join(debugDirPath, filename)
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8')
  await appendOperationLog('debugSnapshot.write', {
    filePath,
    reason: filename,
    url: payload?.url ?? null,
    title: payload?.title ?? null
  })
  return filePath
}

async function clearSnapshot() {
  try {
    await fs.unlink(snapshotFilePath)
    await appendOperationLog('snapshot.clear', {
      path: snapshotFilePath
    })
  } catch {
    // Ignore missing snapshot files.
  }
}

async function readJobsSnapshot() {
  try {
    const content = await fs.readFile(jobsSnapshotFilePath, 'utf8')
    const snapshot = JSON.parse(content)
    await appendOperationLog('jobsSnapshot.read.success', {
      path: jobsSnapshotFilePath,
      extractingJobs: snapshot?.extractingJobs ?? null,
      jobCount: snapshot?.jobCount ?? null,
      pageUrl: snapshot?.pageUrl ?? null,
      jobs: summarizeJobs(snapshot?.jobs)
    })
    return snapshot
  } catch {
    await appendOperationLog('jobsSnapshot.read.empty', {
      path: jobsSnapshotFilePath
    })
    return null
  }
}

async function readTalentsSnapshot() {
  try {
    const content = await fs.readFile(talentsSnapshotFilePath, 'utf8')
    const snapshot = JSON.parse(content)
    await appendOperationLog('talentsSnapshot.read.success', {
      path: talentsSnapshotFilePath,
      jobTitle: snapshot?.jobTitle ?? null,
      jobNumber: snapshot?.jobNumber ?? null,
      updatedAt: snapshot?.updatedAt ?? null,
      talents: summarizeTalents(snapshot?.talents)
    })
    return snapshot
  } catch {
    await appendOperationLog('talentsSnapshot.read.empty', {
      path: talentsSnapshotFilePath
    })
    return null
  }
}

async function clearJobsSnapshot() {
  try {
    await fs.unlink(jobsSnapshotFilePath)
    await appendOperationLog('jobsSnapshot.clear', {
      path: jobsSnapshotFilePath
    })
  } catch {
    // Ignore missing snapshot files.
  }
}

async function clearTalentsSnapshot() {
  try {
    await fs.unlink(talentsSnapshotFilePath)
    await appendOperationLog('talentsSnapshot.clear', {
      path: talentsSnapshotFilePath
    })
  } catch {
    // Ignore missing snapshot files.
  }
}

async function getExtractedJobs() {
  const snapshot = await readJobsSnapshot()
  const jobs = snapshot?.jobs ?? []
  await appendOperationLog('jobs.getExtracted', {
    jobCount: jobs.length,
    jobs: summarizeJobs(jobs)
  })
  return jobs
}

async function getExtractedTalents() {
  const snapshot = await readTalentsSnapshot()
  const talents = snapshot?.talents ?? []
  await appendOperationLog('talents.getExtracted', {
    jobTitle: snapshot?.jobTitle ?? null,
    jobNumber: snapshot?.jobNumber ?? null,
    talents: summarizeTalents(talents)
  })
  return snapshot ?? {
    jobTitle: null,
    jobNumber: null,
    updatedAt: null,
    talents: []
  }
}

async function clearZhaopinSession() {
  await appendOperationLog('session.clear.start', {
    logFilePath: operationLogFilePath
  })
  extractionInFlight = false

  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.close()
  }

  const zhaopinSession = getZhaopinSession()
  const cookies = await zhaopinSession.cookies.get({})

  await Promise.all(
    cookies.map((cookie) => {
      const protocol = cookie.secure ? 'https://' : 'http://'
      const normalizedDomain = cookie.domain.startsWith('.')
        ? cookie.domain.slice(1)
        : cookie.domain
      const url = `${protocol}${normalizedDomain}${cookie.path}`

      return zhaopinSession.cookies.remove(url, cookie.name).catch(() => {})
    })
  )

  await Promise.all([
    zhaopinSession.clearStorageData(),
    zhaopinSession.clearCache(),
    clearSnapshot(),
    clearJobsSnapshot(),
    clearTalentsSnapshot()
  ])

  await zhaopinSession.flushStorageData()
  const state = await getZhaopinState()
  broadcastState(state)
  await appendOperationLog('session.clear.success', {
    state
  })
  return state
}

async function getZhaopinCookies() {
  const cookies = await getZhaopinSession().cookies.get({})
  return cookies.filter(isZhaopinCookie)
}

async function getZhaopinState(options = {}) {
  const [cookies, snapshot, jobsSnapshot] = await Promise.all([
    getZhaopinCookies(),
    readSnapshot(),
    readJobsSnapshot()
  ])

  const state = {
    connected: Boolean(snapshot?.connected && cookies.length > 0),
    cookieCount: cookies.length,
    loginWindowOpen: Boolean(loginWindow && !loginWindow.isDestroyed()),
    lastDetectedUrl: snapshot?.lastDetectedUrl ?? null,
    updatedAt: snapshot?.updatedAt ?? null,
    extractingJobs: Boolean(jobsSnapshot?.extractingJobs),
    jobCount: jobsSnapshot?.jobCount ?? 0,
    jobsUpdatedAt: jobsSnapshot?.updatedAt ?? null,
    lastWorkflowMessage: jobsSnapshot?.lastWorkflowMessage ?? null
  }

  if (!options.skipLog) {
    await appendOperationLog('state.read', state)
  }
  return state
}

function broadcastState(state) {
  const mainWindow = getMainWindow?.()

  if (!mainWindow || mainWindow.isDestroyed()) {
    return
  }

  lastBroadcastStateSignature = getStateSignature(state)
  mainWindow.webContents.send('platform:state-changed', {
    platformId: 'zhilian',
    state
  })
}

function queueStateRefresh() {
  if (refreshTimer) {
    clearTimeout(refreshTimer)
  }

  refreshTimer = setTimeout(async () => {
    const cookies = await getZhaopinCookies()

    if (cookies.length === 0) {
      await clearSnapshot()
      await clearJobsSnapshot()
      await clearTalentsSnapshot()
    }

    const nextState = await getZhaopinState({ skipLog: true })
    const nextSignature = getStateSignature(nextState)

    if (nextSignature === lastBroadcastStateSignature) {
      return
    }

    await appendOperationLog('state.refresh.queued', {
      cookieCount: cookies.length,
      state: nextState
    })

    broadcastState(nextState)
  }, 250)
}

function attachCookieListener() {
  if (cookiesListenerAttached) {
    return
  }

  getZhaopinSession().cookies.on('changed', (_event, cookie, cause, removed) => {
    if (!isZhaopinCookie(cookie)) {
      return
    }

    if (shouldSuppressCookieNoise(cookie)) {
      return
    }

    void appendOperationLog('cookies.changed', {
      name: cookie?.name ?? null,
      domain: cookie?.domain ?? null,
      path: cookie?.path ?? null,
      cause: cause ?? null,
      removed: Boolean(removed)
    })
    queueStateRefresh()
  })

  cookiesListenerAttached = true
  void appendOperationLog('cookies.listener.attached', {
    partition: ZHAOPIN_PARTITION
  })
}

async function persistAuthenticatedState(sourceUrl) {
  const cookies = await getZhaopinCookies()

  if (cookies.length === 0) {
    return
  }

  await writeSnapshot(getSnapshotPayload(cookies, sourceUrl))
  await getZhaopinSession().flushStorageData()
  broadcastState(await getZhaopinState())
  await appendOperationLog('auth.persisted', {
    sourceUrl,
    cookieCount: cookies.length
  })
}

async function updateJobsSnapshot(patch) {
  const current = (await readJobsSnapshot()) ?? {}
  const next = {
    ...current,
    ...patch
  }

  await writeJobsSnapshot(next)
  broadcastState(await getZhaopinState())
  await appendOperationLog('jobsSnapshot.updated', {
    patch: {
      extractingJobs: patch?.extractingJobs ?? null,
      updatedAt: patch?.updatedAt ?? null,
      pageUrl: patch?.pageUrl ?? null,
      pageTitle: patch?.pageTitle ?? null,
      jobCount: patch?.jobCount ?? null,
      lastWorkflowMessage: patch?.lastWorkflowMessage ?? null,
      jobs: summarizeJobs(patch?.jobs)
    }
  })
}

async function clickPositionCenter(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const keywords = ['职位中心', '职位管理']
      const selectors = [
        'a',
        'button',
        '[role="button"]',
        '[role="menuitem"]',
        '.menu-item',
        '.nav-item',
        '.sidebar-item',
        '.ant-menu-item',
        '[class*="menu"]',
        '[class*="nav"]'
      ]

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()

        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const nodes = [...new Set(selectors.flatMap((selector) => [...document.querySelectorAll(selector)]))]
      const target = nodes.find((node) => {
        if (!isVisible(node)) {
          return false
        }

        const text = (node.innerText || node.textContent || '').replace(/\\s+/g, '')
        return keywords.some((keyword) => text.includes(keyword))
      })

      if (!target) {
        return {
          clicked: false,
          url: location.href
        }
      }

      target.click()

      return {
        clicked: true,
        text: (target.innerText || target.textContent || '').trim(),
        url: location.href
      }
    })()
  `)
}

async function clickOnlineJobsTab(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()

        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const normalizeText = (value) => (value || '').replace(/\\s+/g, '')
      const candidates = [
        ...document.querySelectorAll('.job-status-bar li, .job-status-bar li span')
      ]
        .filter(isVisible)
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')

          return {
            node,
            text,
            rect,
            priority: node.matches('li') ? 0 : 1
          }
        })
        .filter((item) => item.text.includes('在线中') && item.rect.top < 140 && item.rect.left < 320)
        .sort((left, right) => {
          if (left.priority !== right.priority) {
            return left.priority - right.priority
          }

          const leftArea = left.rect.width * left.rect.height
          const rightArea = right.rect.width * right.rect.height
          return leftArea - rightArea
        })

      const target = candidates[0]?.node || null

      if (!target) {
        return {
          clicked: false
        }
      }

      const clickable = target.closest('li, button, a, [role="tab"], [role="button"]') || target
      clickable.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      clickable.click?.()

      return {
        clicked: true,
        text: (clickable.innerText || clickable.textContent || '').trim()
      }
    })()
  `)
}

async function extractJobsFromPage(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const ACTION_LABELS = [
        '群发邀约',
        '置顶',
        '提曝光',
        '刷新',
        '简历速推',
        '简历透推',
        '协作',
        '分享',
        '修改',
        '下线',
        '复制'
      ]

      const textOf = (element) =>
        (element?.innerText || element?.textContent || '')
          .split(/\\n+/)
          .map((item) => item.trim())
          .filter(Boolean)

      const compactText = (value) => value.replace(/\\s+/g, '')

      const getHref = (element) => {
        const anchor = element.matches?.('a[href]') ? element : element.querySelector?.('a[href]')
        return anchor?.href || null
      }

      const getJobNumber = (element, href) => {
        const tryGetFromUrl = (value) => {
          if (!value) {
            return null
          }

          try {
            return new URL(value, location.origin).searchParams.get('jobNumber')
          } catch {
            return null
          }
        }

        const fromHref = tryGetFromUrl(href)
        if (fromHref) {
          return fromHref
        }

        const candidates = [
          element,
          ...element.querySelectorAll('[data-job-number], [data-jobnumber], a[href*="jobNumber="]')
        ]

        for (const candidate of candidates) {
          const datasetValue =
            candidate?.dataset?.jobNumber ||
            candidate?.dataset?.jobnumber ||
            candidate?.getAttribute?.('data-job-number') ||
            candidate?.getAttribute?.('data-jobnumber')

          if (datasetValue) {
            return datasetValue.trim()
          }

          const candidateHref = candidate?.getAttribute?.('href')
          const fromCandidateHref = tryGetFromUrl(candidateHref)
          if (fromCandidateHref) {
            return fromCandidateHref
          }
        }

        return null
      }

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()

        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const getOnlineCount = () => {
        const onlineNode = [...document.querySelectorAll('.job-status-bar li span, .job-status-bar li')]
          .filter(isVisible)
          .find((node) => compactText(node.innerText || node.textContent || '').includes('在线中'))

        if (!onlineNode) {
          return null
        }

        const text = compactText(onlineNode.innerText || onlineNode.textContent || '')
        const match = text.match(/在线中[·•.]?(\\d+)/)
        return match ? Number(match[1]) : null
      }

      const normalize = (element, cardIndex) => {
        const lines = textOf(element)

        if (lines.length < 8) {
          return null
        }

        const hasOfflineMarker = lines.some((line) =>
          /(未上线|审核中|未过审|已下线|暂停|关闭)/.test(line)
        )

        if (hasOfflineMarker) {
          return null
        }

        const title =
          element.querySelector('.job-item__title--jobname, .job-item__title a, [class*="jobname"]')
            ?.textContent?.trim() || ''

        if (!title) {
          return null
        }

        const summaryParts = [...element.querySelectorAll('.job-item__tags span')]
          .map((node) => (node.textContent || '').trim())
          .filter(Boolean)

        const greetingCount =
          element.querySelector('.job-item__status--filter .job-item__data')
            ?.textContent?.replace(/\\s+/g, '') ||
          lines.find((line) => /\\d+\\s*新招呼/.test(line))?.match(/(\\d+)/)?.[1] ||
          null

        const footerTitle = element.querySelector('.job-item__footer-title')
        const footerSpans = footerTitle
          ? [...footerTitle.querySelectorAll(':scope > span')]
              .map((node) => (node.textContent || '').trim())
              .filter(Boolean)
          : []
        const recruiter = footerSpans[0] || lines.find((line) => /(先生|女士|经理|总监|主管)/.test(line)) || null
        const publishTime =
          element.querySelector('.job-item__footer-title__time')?.textContent?.trim() ||
          lines.find((line) => /\\d{4}[./-]\\d{1,2}[./-]\\d{1,2}/.test(line)) ||
          null
        const actionLabels = [...element.querySelectorAll('button, a, span, div')]
          .map((node) => (node.textContent || '').trim())
          .filter((text) => ACTION_LABELS.includes(text))

        const href = getHref(element)

        return {
          cardIndex,
          title,
          href,
          jobNumber: getJobNumber(element, href),
          rawLines: lines,
          rawText: lines.join(' | '),
          status: '在线中',
          salary: summaryParts[0] || null,
          experience: summaryParts[1] || null,
          location: summaryParts.slice(2).join(' | ') || null,
          recruiter,
          publishTime,
          greetingCount,
          actions: [...new Set(actionLabels)]
        }
      }

      ${getListRootCardsScript()}

      const loadingNode = document.querySelector('.job-list__loading, .job-list .km-skeleton')
      const emptyNode = document.querySelector('.job-list__empty, .job-list .km-empty')
      const loadingVisible = isVisible(loadingNode)
      const emptyVisible = isVisible(emptyNode)

      const onlineCount = getOnlineCount()
      const jobs = rootCards.map((element, index) => normalize(element, index)).filter(Boolean)
      const normalizedJobs =
        typeof onlineCount === 'number' && onlineCount > 0
          ? jobs.slice(0, onlineCount)
          : jobs

      return {
        url: location.href,
        title: document.title,
        onlineCount,
        jobs: normalizedJobs,
        listState: {
          loadingVisible,
          emptyVisible,
          rootCardCount: rootCards.length
        }
      }
    })()
  `)
}

async function clickJobTitleFromList(window, job) {
  return window.webContents.executeJavaScript(`
    (() => {
      ${getListRootCardsScript()}

      const titleText = ${JSON.stringify(job?.title ?? '')}
      const expectedCardIndex = ${Number.isInteger(job?.cardIndex) ? job.cardIndex : -1}
      const targetCard =
        (expectedCardIndex >= 0 ? rootCards[expectedCardIndex] : null) ||
        rootCards.find((node) => (node.innerText || node.textContent || '').includes(titleText)) ||
        null

      if (!targetCard) {
        return {
          clicked: false,
          reason: 'card_not_found',
          availableCount: rootCards.length
        }
      }

      const titleNode =
        targetCard.querySelector('.job-item__title--jobname, .job-item__title a, [class*="jobname"]') ||
        targetCard.querySelector('a, [role="link"], button, [role="button"]')

      if (!titleNode) {
        return {
          clicked: false,
          reason: 'title_node_not_found',
          availableCount: rootCards.length,
          cardText: (targetCard.innerText || targetCard.textContent || '').trim().slice(0, 400)
        }
      }

      const clickable = titleNode.closest('a, [role="link"], button, [role="button"]') || titleNode
      clickable.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      clickable.click?.()

      return {
        clicked: true,
        reason: null,
        availableCount: rootCards.length,
        titleText: (titleNode.innerText || titleNode.textContent || '').trim(),
        clickableTag: clickable.tagName?.toLowerCase?.() || null,
        clickableText: (clickable.innerText || clickable.textContent || '').trim(),
        href: clickable.getAttribute?.('href') || titleNode.getAttribute?.('href') || null
      }
    })()
  `)
}

function setRedirectingWindowOpenHandler(window) {
  window.webContents.setWindowOpenHandler(({ url }) => {
    void appendOperationLog('window.openHandler.redirect', {
      url
    })
    window.loadURL(url)
    return { action: 'deny' }
  })
}

async function ensureTalentSearchWindow() {
  const state = await getZhaopinState()

  if (!state.connected) {
    return {
      ok: false,
      reason: 'not_connected',
      window: null
    }
  }

  let targetWindow = loginWindow

  if (!targetWindow || targetWindow.isDestroyed()) {
    targetWindow = createLoginWindow()
    loginWindow = targetWindow
  }

  const currentUrl = targetWindow.webContents.getURL()
  if (!currentUrl.startsWith(ZHAOPIN_SEARCH_URL)) {
    await targetWindow.loadURL(ZHAOPIN_SEARCH_URL)
  } else {
    targetWindow.focus()
  }

  return {
    ok: true,
    reason: 'ready',
    window: targetWindow
  }
}

async function prepareSearchPage(window) {
  for (let attempt = 0; attempt < TALENT_SEARCH_MAX_ATTEMPTS; attempt += 1) {
    const readyState = await window.webContents.executeJavaScript(`
      (() => {
        const selector = document.querySelector('.keyword-panel-job-selector, .app-job-selector')
        return {
          ready: Boolean(selector),
          selectorFound: Boolean(selector),
          url: location.href,
          title: document.title
        }
      })()
    `)

    await appendOperationLog('talentSearch.pageReady.check', {
      attempt: attempt + 1,
      result: readyState
    })

    if (readyState?.ready) {
      return {
        ok: true,
        ...readyState
      }
    }

    await delay(TALENT_SEARCH_POLL_INTERVAL)
  }

  return {
    ok: false,
    reason: 'search_page_not_ready'
  }
}

async function selectJobAndTriggerTalentSearch(window, job) {
  return window.webContents.executeJavaScript(`
    (async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const targetTitle = ${JSON.stringify(String(job?.title ?? ''))}
      const targetJobNumber = ${JSON.stringify(job?.jobNumber ?? null)}
      const targetLocation = ${JSON.stringify(String(job?.location ?? ''))}
      const optionWaitAttempts = ${TALENT_OPTION_WAIT_ATTEMPTS}
      const optionWaitInterval = ${TALENT_OPTION_WAIT_INTERVAL}
      const selectionSettledMs = ${TALENT_SELECTION_SETTLE_MS}

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const compactText = (value) => normalizeText(value).replace(/\\s+/g, '')

      const dispatchNativeInput = (element, value) => {
        const nativeSetter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value'
        )?.set

        nativeSetter?.call(element, value)
        element.dispatchEvent(new Event('input', { bubbles: true }))
        element.dispatchEvent(new Event('change', { bubbles: true }))
        element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }))
      }

      const getClosestPopupContainer = (node) => {
        let current = node
        let depth = 0

        while (current && depth < 8) {
          if (isVisible(current)) {
            const text = normalizeText(current.innerText || current.textContent || '')
            const rect = current.getBoundingClientRect()
            if (rect.width > 220 && rect.height > 120 && text.length > 0) {
              return current
            }
          }

          current = current.parentElement
          depth += 1
        }

        return null
      }

      const getPopupRoot = (selectorRect = null) => {
        const popupCandidates = [
          ...document.querySelectorAll(
            '.km-popper, .km-select-dropdown, .el-select-dropdown, [role="listbox"], [class*="dropdown"], [class*="popper"]'
          )
        ]
          .filter(isVisible)
          .map((node) => {
            const rect = node.getBoundingClientRect()
            const text = normalizeText(node.innerText || node.textContent || '')
            const distanceScore = selectorRect
              ? Math.max(0, 400 - Math.abs(rect.left - selectorRect.left) - Math.abs(rect.top - selectorRect.bottom))
              : 0
            return {
              node,
              text,
              rect,
              score:
                distanceScore +
                (text.includes(targetTitle) ? 4 : 0) +
                (targetLocation && text.includes(targetLocation) ? 2 : 0) +
                (text.includes('不限') ? 1 : 0) +
                (node.querySelector('input') ? 2 : 0)
            }
          })
          .filter((item) => item.rect.top < window.innerHeight && item.rect.width > 180 && item.rect.height > 80)
          .filter((item) => {
            if (!selectorRect) {
              return true
            }

            const isNearSelector =
              item.rect.top >= selectorRect.top - 20 &&
              item.rect.top <= selectorRect.bottom + 220 &&
              Math.abs(item.rect.left - selectorRect.left) <= 220

            return isNearSelector
          })
          .sort((left, right) => right.score - left.score || left.rect.top - right.rect.top)

        return popupCandidates[0]?.node || null
      }

      const selector =
        document.querySelector('.keyword-panel-job-selector .km-input__custom') ||
        document.querySelector('.keyword-panel-job-selector') ||
        document.querySelector('.app-job-selector .km-input__custom') ||
        document.querySelector('.app-job-selector')

      if (!selector) {
        return {
          ok: false,
          reason: 'selector_not_found'
        }
      }

      selector.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      selector.click?.()
      await sleep(400)

      const selectorRect = selector.getBoundingClientRect()
      const popupSearchInputCandidates = [...document.querySelectorAll('input')]
        .filter(isVisible)
        .map((input) => {
          const rect = input.getBoundingClientRect()
          const placeholder = normalizeText(input.getAttribute('placeholder') || '')
          return {
            input,
            rect,
            placeholder,
            score:
              (placeholder.includes('职位') ? 5 : 0) +
              (placeholder.includes('发布地') ? 5 : 0) +
              (rect.top >= selectorRect.top ? 2 : 0) +
              (Math.abs(rect.left - selectorRect.left) < 220 ? 2 : 0)
          }
        })
        .filter((item) => item.score > 0)
        .sort((left, right) => right.score - left.score || left.rect.top - right.rect.top)

      const popupSearchInput = popupSearchInputCandidates[0]?.input || null
      const popupRoot =
        getClosestPopupContainer(popupSearchInput) ||
        getPopupRoot(selectorRect) ||
        null

      if (popupSearchInput) {
        popupSearchInput.focus?.()
        dispatchNativeInput(popupSearchInput, targetTitle)
        await sleep(350)
      }

      const anchorRect = popupSearchInput?.getBoundingClientRect?.() || selectorRect
      const optionScope =
        getClosestPopupContainer(popupSearchInput) ||
        getPopupRoot(selectorRect) ||
        popupRoot ||
        document.body
      const targetCompactTitle = compactText(targetTitle)
      const targetCompactLocation = compactText(targetLocation)
      const exactComposite = compactText(targetLocation ? targetTitle + targetLocation : targetTitle)
      const exactCompositeWithSlash = compactText(
        targetLocation ? targetTitle + '/' + targetLocation : targetTitle
      )
      const collectOptionCandidates = () =>
        [
          ...document.querySelectorAll(
            'li, [role="option"], button, [class*="option"], [class*="item"], [class*="dropdown"], [class*="select"], div, span, a'
          )
        ]
          .filter(isVisible)
          .map((node) => {
            const text = normalizeText(node.innerText || node.textContent || '')
            const compact = compactText(text)
            const rect = node.getBoundingClientRect()
            return {
              node,
              text,
              compact,
              top: rect.top,
              left: rect.left,
              width: rect.width,
              height: rect.height
            }
          })
          .filter((item) => item.text)
          .filter((item) => item.top < window.innerHeight * 0.95)
          .filter((item) => item.width > 40 && item.height > 18)
          .filter((item) => item.text.length <= 80)
          .filter((item) => !/职位名称\\/?发布地|搜公司|使用高级搜索|综合排序|搜索功能使用介绍/.test(item.text))
          .filter((item) => item.text !== '不限' || item.height > 28)
          .filter((item) => {
            const inDropdownZone =
              item.top >= anchorRect.top - 10 &&
              item.top <= anchorRect.bottom + 360 &&
              item.left >= anchorRect.left - 40 &&
              item.left <= anchorRect.left + Math.max(anchorRect.width, 260) + 80

            return inDropdownZone
          })
          .filter((item) => {
            const hasEquivalentChild = [...item.node.children].some((child) => {
              if (!isVisible(child)) {
                return false
              }

              return compactText(child.innerText || child.textContent || '') === item.compact
            })

            return !hasEquivalentChild
          })

      const rankCandidates = (candidates) =>
        candidates
          .map((item) => {
            let score = 0

            if (item.compact === exactComposite) {
              score += 10
            }
            if (item.compact === targetCompactTitle) {
              score += 9
            }
            if (targetCompactLocation && item.compact === exactCompositeWithSlash) {
              score += 8
            }
            if (item.compact.startsWith(targetCompactTitle)) {
              score += 6
            }
            if (item.compact.includes(targetCompactTitle)) {
              score += 4
            }
            if (targetCompactLocation && item.compact.includes(targetCompactLocation)) {
              score += 2
            }
            if (targetJobNumber && item.compact.includes(compactText(targetJobNumber))) {
              score += 3
            }
            if (item.compact === compactText('不限')) {
              score -= 5
            }

            return {
              ...item,
              score
            }
          })
          .filter((item) => item.score > 0)
          .sort((left, right) => right.score - left.score || left.top - right.top || left.left - right.left)

      let optionCandidates = []
      let rankedCandidates = []

      for (let attempt = 0; attempt < optionWaitAttempts; attempt += 1) {
        optionCandidates = collectOptionCandidates()
        rankedCandidates = rankCandidates(optionCandidates)

        if (rankedCandidates.length > 0) {
          break
        }

        await sleep(optionWaitInterval)
      }

      let selectionMode = 'click_option'
      const matchedOption = rankedCandidates[0] || null

      if (matchedOption) {
        const optionClickable =
          matchedOption.node.closest(
            'li, button, [role="option"], [role="button"], .km-select-dropdown__item, div, span'
          ) || matchedOption.node

        optionClickable.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        optionClickable.click?.()
        await sleep(selectionSettledMs)
      } else if (popupSearchInput) {
        popupSearchInput.focus?.()
        popupSearchInput.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', code: 'ArrowDown' })
        )
        popupSearchInput.dispatchEvent(
          new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowDown', code: 'ArrowDown' })
        )
        await sleep(200)
        popupSearchInput.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', code: 'Enter' })
        )
        popupSearchInput.dispatchEvent(
          new KeyboardEvent('keyup', { bubbles: true, key: 'Enter', code: 'Enter' })
        )
        await sleep(selectionSettledMs)
        selectionMode = 'keyboard_fallback'
      } else {
        return {
          ok: false,
          reason: 'job_option_not_found',
          popupFound: Boolean(optionScope && optionScope !== document.body),
          popupTag: optionScope?.tagName?.toLowerCase?.() || null,
          popupText: normalizeText(optionScope?.innerText || optionScope?.textContent || '').slice(0, 500),
          popupSearchInputPlaceholder: popupSearchInput?.getAttribute?.('placeholder') || null,
          anchorRect: {
            top: Math.round(anchorRect.top),
            left: Math.round(anchorRect.left),
            width: Math.round(anchorRect.width),
            height: Math.round(anchorRect.height)
          },
          visibleOptions: optionCandidates.slice(0, 30).map((item) => item.text)
        }
      }
      await sleep(500)

      return {
        ok: true,
        selectedText: matchedOption?.text || targetTitle,
        selectionMode
      }
    })()
  `)
}

function getTalentResultCardsScript() {
  return `
    const talentCards = (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const localIsVisible = (element) => {
        if (!element) return false
        const style = window.getComputedStyle(element)
        return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
      }

      // Use absolute document Y (rect.top + scrollY) so ordering is stable regardless of scroll position.
      const scrollY = window.scrollY || window.pageYOffset || 0

      const cards = [...document.querySelectorAll('article, li, div, section')]
        .filter(localIsVisible)
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          return {
            node,
            text,
            absTop: rect.top + scrollY,
            left: rect.left,
            width: rect.width,
            height: rect.height
          }
        })
        // Filter by size — keep cards that are wide/tall enough to be a talent card.
        // Do NOT filter by viewport-relative top, so off-screen cards are included.
        .filter((item) => item.width > 480 && item.height > 80)
        .filter((item) => /经验|学历|岁|活跃|简历|期望|从事/.test(item.text))
        .filter((item) => !/搜索功能使用介绍|综合排序|活跃优先|匹配优先|距离优先/.test(item.text))
        // Remove wrapper nodes whose sole visible child has identical text (keep the leaf card).
        .filter((item) => {
          return ![...item.node.children].some((child) => {
            if (!localIsVisible(child)) return false
            const childRect = child.getBoundingClientRect()
            if (childRect.width < 480 || childRect.height < 80) return false
            return normalizeText(child.innerText || child.textContent || '') === item.text
          })
        })
        // Sort by absolute document position — stable across any scroll state.
        .sort((a, b) => a.absTop - b.absTop || a.left - b.left)
        .map((item) => item.node)

      return cards.slice(0, 20)
    })()
  `
}

async function openTalentDetailByResumeId(window, talent) {
  const resumeId = String(talent?.resumeId || '').trim()
  if (!resumeId) {
    return {
      ok: false,
      reason: 'missing_resume_id'
    }
  }

  const detailUrl = `${ZHAOPIN_SEARCH_URL}?resumeNumber=${encodeURIComponent(resumeId)}`
  await appendOperationLog('talentDetail.openByResumeId.start', {
    talent: summarizeTalent(talent),
    detailUrl
  })

  try {
    await window.loadURL(detailUrl)
    await appendOperationLog('talentDetail.openByResumeId.success', {
      talent: summarizeTalent(talent),
      detailUrl,
      window: getWindowContext(window)
    })
    return {
      ok: true,
      mode: 'resumeId',
      detailUrl
    }
  } catch (error) {
    await appendOperationLog('talentDetail.openByResumeId.failed', {
      talent: summarizeTalent(talent),
      detailUrl,
      error: error instanceof Error ? error.message : String(error)
    })
    return {
      ok: false,
      reason: 'load_failed',
      detailUrl,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

async function openNextTalentFromPopup(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const popupCandidates = [
        ...document.querySelectorAll(
          '.km-modal__wrapper, .km-modal, [role="dialog"], .km-dialog, .km-drawer, [class*="dialog"], [class*="drawer"], [class*="popup"], [class*="resume"]'
        )
      ]
        .filter(isVisible)
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          return { node, rect, text }
        })
        .filter((item) => item.rect.width > 480 && item.rect.height > 320 && item.text.length > 80)
        .filter((item) => item.text.includes('工作经历') || item.text.includes('教育经历') || item.text.includes('要附件简历'))
        .sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))

      const popup = popupCandidates[0]?.node || null
      if (!popup) {
        return {
          ok: false,
          reason: 'popup_not_found'
        }
      }

      const popupRect = popup.getBoundingClientRect()
      const candidates = [...popup.querySelectorAll('button, a, span, i, div')]
        .filter(isVisible)
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          const className = typeof node.className === 'string' ? node.className : ''
          let score = 0

          if (text.includes('下一') || text.includes('下一个') || text.includes('下一位')) score += 2000
          if (/next|right|arrow-right|icon-right|chevron-right|pagination-next/i.test(className)) score += 1400
          if (rect.left >= popupRect.right - 120) score += 900
          if (rect.left >= popupRect.left + popupRect.width * 0.75) score += 600
          if (rect.top >= popupRect.top + popupRect.height * 0.2 && rect.bottom <= popupRect.bottom - popupRect.height * 0.2) score += 400
          if (rect.width <= 80 && rect.height <= 80) score += 200
          if (text === '>' || text === '›' || text === '→' || text === '⟩') score += 1200
          if (text.includes('上一') || /prev|left|arrow-left|icon-left|chevron-left/i.test(className)) score -= 1500
          if (text.includes('关闭') || text === 'X' || text === '×' || /close|icon-close|guanbi/i.test(className)) score -= 2500
          if (text.includes('打电话') || text.includes('打招呼') || text.includes('要附件简历')) score -= 3000

          return {
            node,
            text,
            className,
            rect,
            score
          }
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)

      const target = candidates[0] || null
      if (!target) {
        return {
          ok: false,
          reason: 'next_button_not_found',
          candidateCount: candidates.length
        }
      }

      const clickX = Math.round(target.rect.left + target.rect.width / 2)
      const clickY = Math.round(target.rect.top + target.rect.height / 2)

      target.node.dispatchEvent(new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        clientX: clickX,
        clientY: clickY
      }))
      target.node.dispatchEvent(new MouseEvent('mouseup', {
        bubbles: true,
        cancelable: true,
        clientX: clickX,
        clientY: clickY
      }))
      target.node.dispatchEvent(new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        clientX: clickX,
        clientY: clickY
      }))
      target.node.click?.()

      return {
        ok: true,
        mode: 'popup_next',
        text: target.text || null,
        className: target.className || null,
        rect: {
          top: target.rect.top,
          left: target.rect.left,
          width: target.rect.width,
          height: target.rect.height
        }
      }
    })()
  `)
}

async function clickTalentCardByResultIndex(window, index = 0) {
  const targetIndex = Number.isInteger(index) ? index : 0

  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) return false
        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          style.opacity !== '0' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const sayHelloButtons = [...document.querySelectorAll('button, a, span, div')]
        .filter(isVisible)
        .map((node) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const rect = node.getBoundingClientRect()
          return { node, text, rect }
        })
        .filter((item) => item.text === '打招呼' || item.text.includes('打招呼'))
        .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)

      const targetButton = sayHelloButtons[${targetIndex}] || null
      if (!targetButton) {
        return {
          ok: false,
          reason: 'say_hello_button_not_found',
          buttonCount: sayHelloButtons.length
        }
      }

      const ancestorCandidates = []
      let current = targetButton.node
      while (current && current !== document.body) {
        current = current.parentElement
        if (!current || !isVisible(current)) {
          continue
        }

        const rect = current.getBoundingClientRect()
        const text = normalizeText(current.innerText || current.textContent || '')
        if (rect.width < 480 || rect.height < 100) {
          continue
        }

        let score = 0
        if (text.includes('打电话') && text.includes('打招呼')) score += 2000
        if (/岁/.test(text)) score += 600
        if (/本科|大专|硕士|博士|学历/.test(text)) score += 600
        if (/期望/.test(text)) score += 500
        if (/现居|居住|城市|地区/.test(text)) score += 300
        score -= Math.round((rect.width * rect.height) / 1000)

        ancestorCandidates.push({
          node: current,
          rect,
          text,
          score
        })
      }

      ancestorCandidates.sort((a, b) => b.score - a.score)
      const targetCard = ancestorCandidates[0]?.node || null

      if (!targetCard) {
        return {
          ok: false,
          reason: 'result_row_not_found',
          buttonCount: sayHelloButtons.length
        }
      }

      targetCard.scrollIntoView({ block: 'center', behavior: 'instant' })
      const rect = targetCard.getBoundingClientRect()
      const clickX = Math.round(rect.left + Math.max(80, rect.width * 0.28))
      const clickY = Math.round(rect.top + Math.max(40, Math.min(rect.height * 0.4, rect.height - 20)))

      targetCard.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }))
      targetCard.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }))
      targetCard.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }))
      targetCard.click?.()

      return {
        ok: true,
        mode: 'result_index',
        buttonCount: sayHelloButtons.length,
        targetIndex: ${targetIndex},
        cardText: normalizeText(targetCard.innerText || targetCard.textContent || '').slice(0, 220),
        clickPoint: { x: clickX, y: clickY }
      }
    })()
  `)
}

async function clickTalentCardFromList(window, talent) {
  const cardIndex = Number.isInteger(talent?.cardIndex) ? talent.cardIndex : 0
  const targetName = String(talent?.name ?? '')
  const targetResumeId = talent?.resumeId ?? null
  const targetExpectedPosition = String(talent?.expectedPosition ?? '')

  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()
      const compactText = (value) => normalizeText(value).replace(/\\s+/g, '')

      const isVisible = (element) => {
        if (!element) return false
        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          style.opacity !== '0' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const expectedIndex = ${cardIndex}
      const targetName = ${JSON.stringify(targetName)}
      const targetExpectedPosition = ${JSON.stringify(targetExpectedPosition)}
      const targetResumeId = ${JSON.stringify(targetResumeId)}

      const rows = [
        ...document.querySelectorAll('.search-resume-item-wrap, .search-resume-item')
      ]
        .filter((node) => !node.parentElement?.closest?.('.search-resume-item-wrap, .search-resume-item'))
        .filter(isVisible)
        .map((node, index) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          return { node, text, rect, index }
        })

      const targetRow =
        expectedIndex >= 0 && expectedIndex < rows.length
          ? rows[expectedIndex]
          : null
      if (!targetRow) {
        return {
          ok: false,
          reason: 'card_not_found',
          cardCount: rows.length,
          matchedByText: false,
          expectedIndex,
          targetName: targetName || null,
          targetResumeId: targetResumeId || null
        }
      }

      targetRow.node.scrollIntoView({ block: 'center', behavior: 'instant' })

      const refreshedRect = targetRow.node.getBoundingClientRect()

      const actionKeywords = ['打电话', '打招呼', '要附件简历', '收藏', '转给同事', '打印', '举报', '不合适']
      const isActionNode = (node) => {
        if (!isVisible(node)) return false
        const text = compactText(node.innerText || node.textContent || '')
        const className = typeof node.className === 'string' ? node.className : ''
        return (
          actionKeywords.some((kw) => text.includes(compactText(kw))) ||
          /button|btn|action|operate|call|chat/i.test(className)
        )
      }

      const contentRoot =
        targetRow.node.querySelector(
          '.search-resume-item__bd, .search-resume-item__content, .search-resume-item__info, .resume-info, [class*="resume-item__content"], [class*="resume-item__bd"]'
        ) ||
        targetRow.node

      const preferredClickable =
        contentRoot.querySelector(
          'a[href], [class*="name"], [class*="title"], h3, h4, strong, img, [class*="avatar"], [class*="info"]'
        ) ||
        [...contentRoot.querySelectorAll('a, [role="link"], div, span, img')]
          .filter(isVisible)
          .find((node) => {
            if (isActionNode(node)) return false
            const text = normalizeText(node.innerText || node.textContent || '')
            return (targetName && text.includes(targetName)) || (targetExpectedPosition && text.includes(targetExpectedPosition))
          }) ||
        contentRoot

      const clickable =
        preferredClickable.closest?.('a[href], [role="link"]') ||
        preferredClickable

      clickable.scrollIntoView?.({ block: 'center', behavior: 'instant' })
      clickable.click?.()

      return {
        ok: true,
        cardCount: rows.length,
        matchedByText: false,
        usedIndex: true,
        rowIndex: targetRow.index,
        cardText: normalizeText(targetRow.node.innerText || targetRow.node.textContent || '').slice(0, 200),
        clickableTag: clickable.tagName?.toLowerCase?.() || null,
        clickableText: normalizeText(clickable.innerText || clickable.textContent || '').slice(0, 80),
        expectedIndex,
        targetName: targetName || null,
        targetResumeId: targetResumeId || null,
        targetRect: {
          top: Math.round(refreshedRect.top),
          left: Math.round(refreshedRect.left),
          width: Math.round(refreshedRect.width),
          height: Math.round(refreshedRect.height)
        }
      }
    })()
  `)
}

async function extractTalentDetailFromPopup(window, talent) {
  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const targetResumeId = ${JSON.stringify(talent?.resumeId ?? null)}
      const targetName = ${JSON.stringify(String(talent?.name ?? ''))}
      const targetCardIndex = ${Number.isInteger(talent?.cardIndex) ? talent.cardIndex : -1}
      const isPageShell = (node) => {
        if (!node) {
          return false
        }

        const tag = node.tagName?.toLowerCase?.() || ''
        const className = typeof node.className === 'string' ? node.className : ''
        return (
          tag === 'html' ||
          tag === 'body' ||
          node.id === 'root' ||
          className.includes('app-layout') ||
          className.includes('app-main') ||
          className.includes('page-view')
        )
      }

      const popupCandidates = [
        ...document.querySelectorAll(
          '.km-modal__wrapper, .km-modal, [role="dialog"], .km-dialog, .km-drawer, [class*="dialog"], [class*="drawer"], [class*="popup"], [class*="resume"]'
        )
      ]
        .filter(isVisible)
        .filter((node) => !isPageShell(node))
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          return {
            node,
            text,
            rect,
            score:
              Math.max(0, 900000 - rect.width * rect.height) +
              (targetName && text.includes(targetName) ? 200000 : 0) +
              (targetResumeId && text.includes(String(targetResumeId)) ? 200000 : 0) +
              (text.includes('要附件简历') ? 120000 : 0) +
              (text.includes('工作经历') ? 60000 : 0) +
              (text.includes('教育经历') ? 60000 : 0) +
              (text.includes('项目经历') ? 40000 : 0) +
              (text.includes('个人优势') ? 40000 : 0)
          }
        })
        .filter((item) => item.rect.width > 480 && item.rect.height > 320 && item.text.length > 80)
        .filter((item) => item.text.includes('工作经历') || item.text.includes('教育经历') || item.text.includes('要附件简历'))
        .sort((left, right) => right.score - left.score)

      const popup = popupCandidates[0]?.node || null

      if (!popup) {
        return {
          found: false
        }
      }

      const unique = (values) => [...new Set(values.filter(Boolean))]
      const firstText = (...values) => {
        for (const value of values) {
          const nextValue = normalizeText(value)
          if (nextValue) {
            return nextValue
          }
        }
        return null
      }

      const state = window.$store?.state || window.__INITIAL_STATE__ || {}
      const indexedCandidateSources = [
        {
          rootKey: 'search.searchList',
          value: Array.isArray(state.search?.searchList) ? state.search.searchList : null
        },
        {
          rootKey: 'candidate.candidates',
          value: Array.isArray(state.candidate?.candidates) ? state.candidate.candidates : null
        },
        {
          rootKey: 'recommend.candidates',
          value: Array.isArray(state.recommend?.candidates) ? state.recommend.candidates : null
        }
      ].filter((item) => Array.isArray(item.value))

      let matchedState = null
      let matchedCandidate = null

      if (targetCardIndex >= 0) {
        for (const source of indexedCandidateSources) {
          const candidate = source.value[targetCardIndex]
          if (!candidate || typeof candidate !== 'object') {
            continue
          }

          matchedCandidate = candidate
          matchedState = {
            rootKey: \`\${source.rootKey}[\${targetCardIndex}]\`,
            keys: Object.keys(candidate).slice(0, 40),
            preview: Object.fromEntries(
              Object.entries(candidate)
                .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
                .slice(0, 30)
            ),
            matchedBy: 'cardIndex'
          }
          break
        }
      }

      const queue = Object.entries(state).map(([key, value]) => ({ key, value, depth: 0 }))
      const visited = new Set()

      while (queue.length > 0 && !matchedCandidate) {
        const current = queue.shift()
        if (!current || !current.value || typeof current.value !== 'object') {
          continue
        }

        if (visited.has(current.value) || current.depth > 3) {
          continue
        }
        visited.add(current.value)

        const candidate = current.value
        const candidateResumeId =
          candidate.resumeId || candidate.resumeNumber || candidate.id || candidate.detailResumeId || null
        const candidateName =
          candidate.resumeName || candidate.userName || candidate.personName || candidate.name || null

        if (
          (targetResumeId && String(candidateResumeId || '') === String(targetResumeId)) ||
          (targetName && normalizeText(candidateName || '') === normalizeText(targetName))
        ) {
          matchedCandidate = candidate
          matchedState = {
            rootKey: current.key,
            keys: Object.keys(candidate).slice(0, 40),
            preview: Object.fromEntries(
              Object.entries(candidate)
                .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
                .slice(0, 30)
            ),
            matchedBy: 'fallback_scan'
          }
          break
        }

        for (const [key, value] of Object.entries(candidate)) {
          if (value && typeof value === 'object') {
            queue.push({
              key,
              value,
              depth: current.depth + 1
            })
          }
        }
      }

      if (!matchedCandidate) {
        return {
          found: false
        }
      }

      const textOf = (node) => normalizeText(node?.innerText || node?.textContent || '')
      const extractMetaValue = (prefix) => {
        const item = [...popup.querySelectorAll('.resume-basic-new__meta-item')]
          .map((node) => textOf(node))
          .find((text) => text.startsWith(prefix))
        return item ? normalizeText(item.replace(prefix, '')) : null
      }
      const basicMeta = [...popup.querySelectorAll('.resume-basic-new__meta-item')].map((node) => textOf(node))
      const visiblePurposeItem = [...popup.querySelectorAll('.new-resume-purposes__item')]
        .find((node) => isVisible(node) && window.getComputedStyle(node).display !== 'none')
      const rawDomDetail = {
        avatar:
          popup.querySelector('.resume-basic-new__portrait img, .resume-basic-new__portrait .km-image__inner')
            ?.getAttribute('src') || null,
        name: textOf(popup.querySelector('.resume-basic-new__name')),
        activeStatus: textOf(popup.querySelector('.global-active-tag')),
        age: firstText(...basicMeta.filter((text) => /岁/.test(text))),
        birthday: (() => {
          const ageText = firstText(...basicMeta.filter((text) => /岁/.test(text)))
          const match = ageText?.match(/\\(([^)]+)\\)/)
          return match ? normalizeText(match[1]) : null
        })(),
        workYears: firstText(...basicMeta.filter((text) => /年/.test(text) && !/岁/.test(text))),
        educationLevel: firstText(...basicMeta.filter((text) => /(本科|大专|硕士|博士|中专|高中)/.test(text))),
        careerStatus: firstText(...basicMeta.filter((text) => /(离职|在职|离校|在校|看看机会)/.test(text))),
        currentResidence: extractMetaValue('现居'),
        household: extractMetaValue('户口'),
        desiredCity: textOf(visiblePurposeItem?.querySelector('.new-resume-purposes__item-city')).replace(/[\\[\\]]/g, ''),
        desiredJobType: textOf(visiblePurposeItem?.querySelector('.new-resume-purposes__item-type')),
        desiredSalary: textOf(visiblePurposeItem?.querySelector('.new-resume-purposes__item-salary')).replace(/\\s+/g, ''),
        desiredIndustry: textOf(visiblePurposeItem?.querySelector('.new-resume-purposes__item-industry')),
        jobExperiences: [...popup.querySelectorAll('.job-experiences__item, .job-experiences-print__item')].map((node) => ({
          name: textOf(node.querySelector('.job-experiences__item-name, .job-experiences-print__item-name')),
          duration: textOf(node.querySelector('.job-experiences__item-time, .job-experiences-print__item-time'))
        })),
        workExperiences: [...popup.querySelectorAll('.new-work-experiences__item')].map((node) => ({
          companyName: textOf(node.querySelector('.new-work-experiences__work-name span[title], .new-work-experiences__work-name')),
          jobName: textOf(node.querySelector('.new-work-experiences__work-job-title')),
          salary: textOf(node.querySelector('.salary-dot')),
          startDate: textOf(node.querySelector('.new-work-experiences__work-time')),
          description: textOf(node.querySelector('.new-work-experiences__desc'))
        })),
        projectExperiences: [...popup.querySelectorAll('.new-project-experiences__item')].map((node) => ({
          projectName: textOf(node.querySelector('.new-project-experiences__item-name')),
          startDate: textOf(node.querySelector('.new-project-experiences__item-time')),
          description: textOf(node.querySelector('.new-project-experiences__item-desc'))
        })),
        educationExperiences: [...popup.querySelectorAll('.new-education-experiences__item')].map((node) => {
          const bottomSpans = [...node.querySelectorAll('.new-education-experiences__item-bottom span')].map((span) => textOf(span))
          return {
            schoolName: textOf(node.querySelector('.new-education-experiences__item-name')),
            startDate: textOf(node.querySelector('.new-education-experiences__item-time')),
            majorName: bottomSpans[0] || null,
            degreeName: bottomSpans[1] || null,
            studyType: bottomSpans[2] || null
          }
        }),
        personalAdvantage: textOf(popup.querySelector('.resume-section-self-evaluation'))
      }

      return {
        found: true,
        popupTitle: normalizeText(
          matchedCandidate.userName || matchedCandidate.resumeName || targetName || ''
        ) || null,
        rawDomDetail,
        rawCandidate: {
          resumeId: matchedCandidate.resumeId || null,
          resumeNumber: matchedCandidate.resumeNumber || null,
          detailResumeId: matchedCandidate.detailResumeId || null,
          id: matchedCandidate.id || null,
          userName: matchedCandidate.userName || null,
          resumeName: matchedCandidate.resumeName || null,
          activeTime: matchedCandidate.activeTime || null,
          userActiveTag: matchedCandidate.userActiveTag || null,
          newUserActiveTag: matchedCandidate.newUserActiveTag || null,
          activeTag: matchedCandidate.activeTag || null,
          age: matchedCandidate.age || null,
          ageLabel: matchedCandidate.ageLabel || null,
          birthday: matchedCandidate.birthday || null,
          birthDate: matchedCandidate.birthDate || null,
          birthDay: matchedCandidate.birthDay || null,
          userBirthday: matchedCandidate.userBirthday || null,
          workYearsLabel: matchedCandidate.workYearsLabel || null,
          careerStatus: matchedCandidate.careerStatus || null,
          educationLevel: matchedCandidate.educationLevel || null,
          degreeName: matchedCandidate.degreeName || null,
          cityLabel: matchedCandidate.cityLabel || null,
          currentCityLabel: matchedCandidate.currentCityLabel || null,
          liveCityLabel: matchedCandidate.liveCityLabel || null,
          location: matchedCandidate.location || null,
          hukouLabel: matchedCandidate.hukouLabel || null,
          householdLabel: matchedCandidate.householdLabel || null,
          registeredResidence: matchedCandidate.registeredResidence || null,
          householdRegister: matchedCandidate.householdRegister || null,
          nativePlace: matchedCandidate.nativePlace || null,
          desiredCity: matchedCandidate.desiredCity || null,
          desiredCityLabel: matchedCandidate.desiredCityLabel || null,
          desiredJobType: matchedCandidate.desiredJobType || null,
          desiredJobTypeLabel: matchedCandidate.desiredJobTypeLabel || null,
          desiredSalary: matchedCandidate.desiredSalary || null,
          desiredSalaryLabel: matchedCandidate.desiredSalaryLabel || null,
          desiredIndustry: matchedCandidate.desiredIndustry || null,
          desiredIndustryLabel: matchedCandidate.desiredIndustryLabel || null,
          purposes: Array.isArray(matchedCandidate.purposes) ? matchedCandidate.purposes : [],
          personalAdvantage: matchedCandidate.personalAdvantage || null,
          advantage: matchedCandidate.advantage || null,
          selfEvaluation: matchedCandidate.selfEvaluation || null,
          personalSummary: matchedCandidate.personalSummary || null,
          workDescriptions: Array.isArray(matchedCandidate.workDescriptions)
            ? matchedCandidate.workDescriptions
            : [],
          workExpFeatures: Array.isArray(matchedCandidate.workExpFeatures)
            ? matchedCandidate.workExpFeatures
            : [],
          positionExperiences: Array.isArray(matchedCandidate.positionExperiences)
            ? matchedCandidate.positionExperiences
            : [],
          jobFeatures: Array.isArray(matchedCandidate.jobFeatures)
            ? matchedCandidate.jobFeatures
            : [],
          educationExperiences: Array.isArray(matchedCandidate.educationExperiences)
            ? matchedCandidate.educationExperiences
            : [],
          workExperiences: Array.isArray(matchedCandidate.workExperiences)
            ? matchedCandidate.workExperiences
            : [],
          projectExperiences: Array.isArray(matchedCandidate.projectExperiences)
            ? matchedCandidate.projectExperiences
            : []
        },
        matchedState
      }
    })()
  `)
}

async function closeTalentDetailPopup(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const closeButton = [
        ...document.querySelectorAll('button, i, span, div')
      ]
        .filter(isVisible)
        .find((node) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const className = typeof node.className === 'string' ? node.className : ''
          return (
            text === '关闭' ||
            text === 'X' ||
            text === '×' ||
            /close|guanbi|icon-close|icon-guanbi/i.test(className)
          )
        })

      if (closeButton) {
        closeButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        closeButton.click?.()
        return {
          closed: true,
          mode: 'click'
        }
      }

      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', code: 'Escape' }))
      document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Escape', code: 'Escape' }))

      return {
        closed: true,
        mode: 'escape'
      }
    })()
  `)
}

async function collectTalentPopupDebugSnapshot(window, talent) {
  return window.webContents.executeJavaScript(`
    (() => {
      const truncate = (value, max = 40000) =>
        typeof value === 'string' && value.length > max ? value.slice(0, max) : value

      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const targetName = ${JSON.stringify(String(talent?.name ?? ''))}
      const isPageShell = (node) => {
        if (!node) {
          return false
        }

        const tag = node.tagName?.toLowerCase?.() || ''
        const className = typeof node.className === 'string' ? node.className : ''
        return (
          tag === 'html' ||
          tag === 'body' ||
          node.id === 'root' ||
          className.includes('app-layout') ||
          className.includes('app-main') ||
          className.includes('page-view')
        )
      }
      const popupCandidates = [
        ...document.querySelectorAll(
          '.km-modal__wrapper, .km-modal, [role="dialog"], .km-dialog, .km-drawer, [class*="dialog"], [class*="drawer"], [class*="popup"], [class*="resume"]'
        )
      ]
        .filter(isVisible)
        .filter((node) => !isPageShell(node))
        .map((node) => {
          const rect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          return {
            node,
            text,
            rect,
            score:
              Math.max(0, 900000 - rect.width * rect.height) +
              (targetName && text.includes(targetName) ? 200000 : 0) +
              (text.includes('要附件简历') ? 120000 : 0) +
              (text.includes('工作经历') ? 60000 : 0) +
              (text.includes('教育经历') ? 60000 : 0) +
              (text.includes('项目经历') ? 40000 : 0) +
              (text.includes('个人优势') ? 40000 : 0)
          }
        })
        .filter((item) => item.rect.width > 480 && item.rect.height > 320 && item.text.length > 80)
        .filter((item) => item.text.includes('工作经历') || item.text.includes('教育经历') || item.text.includes('要附件简历'))
        .sort((left, right) => right.score - left.score)

      const popup = popupCandidates[0]?.node || null
      if (!popup) {
        return {
          found: false
        }
      }

      const rect = popup.getBoundingClientRect()
      const popupRect = popup.getBoundingClientRect()
      const navigationNodes = [...popup.querySelectorAll('button, a, span, i, div')]
        .filter(isVisible)
        .map((node) => {
          const nodeRect = node.getBoundingClientRect()
          const text = normalizeText(node.innerText || node.textContent || '')
          const className = typeof node.className === 'string' ? node.className : ''
          let score = 0

          if (text.includes('下一') || text.includes('下一个') || text.includes('下一位')) score += 2000
          if (text.includes('上一') || text.includes('上一个') || text.includes('上一位')) score += 1600
          if (/next|prev|left|right|arrow|icon-right|icon-left|chevron/i.test(className)) score += 1200
          if (nodeRect.left >= popupRect.right - 140 || nodeRect.left <= popupRect.left + 140) score += 600
          if (nodeRect.width <= 100 && nodeRect.height <= 100) score += 200

          return {
            tag: node.tagName?.toLowerCase?.() || null,
            text: text || null,
            className: className || null,
            rect: {
              top: Math.round(nodeRect.top),
              left: Math.round(nodeRect.left),
              width: Math.round(nodeRect.width),
              height: Math.round(nodeRect.height)
            },
            score
          }
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 20)

      return {
        found: true,
        url: location.href,
        title: document.title,
        popup: {
          tag: popup.tagName.toLowerCase(),
          className: typeof popup.className === 'string' ? popup.className : null,
          rect: {
            top: Math.round(rect.top),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          },
          text: truncate(normalizeText(popup.innerText || popup.textContent || ''), 40000),
          outerHTML: popup.outerHTML || ''
        },
        navigationNodes,
        page: {
          bodyClassName: typeof document.body?.className === 'string' ? document.body.className : null,
          bodyText: truncate(normalizeText(document.body?.innerText || ''), 30000),
          bodyOuterHTML: truncate(document.body?.outerHTML || '', 120000)
        }
      }
    })()
  `)
}

async function writeTalentProcessingSnapshot(job, processedTalents, pendingTalents) {
  const snapshot = {
    jobTitle: job?.title ?? null,
    jobNumber: job?.jobNumber ?? null,
    updatedAt: new Date().toISOString(),
    talents: [...processedTalents, ...pendingTalents]
  }
  await writeTalentsSnapshot(snapshot)
}

async function enrichTalentsWithDetails(window, talents, job) {
  if (!Array.isArray(talents) || talents.length === 0) {
    await appendOperationLog('talentDetail.enrich.skipped', {
      reason: 'empty_talents'
    })
    return talents
  }

  const processingTalents = talents.slice(0, TALENT_PROCESS_LIMIT)
  const untouchedTalents = talents.slice(TALENT_PROCESS_LIMIT)
  const enrichedTalents = []
  const matchedStateRegistry = new Map()
  await appendOperationLog('talentDetail.enrich.start', {
    talents: summarizeTalents(processingTalents),
    totalInputCount: talents.length,
    processingCount: processingTalents.length,
    skippedCount: untouchedTalents.length
  })

  for (let index = 0; index < processingTalents.length; index += 1) {
    const talent = processingTalents[index]
    await appendOperationLog('talentDetail.extract.start', {
      index: index + 1,
      total: processingTalents.length,
      talent: summarizeTalent(talent)
    })

    const openResult =
      talent?.name || talent?.resumeId || talent?.expectedPosition
        ? await clickTalentCardFromList(window, talent)
        : await clickTalentCardByResultIndex(
            window,
            Number.isInteger(talent?.cardIndex) ? talent.cardIndex : index
          )

    await appendOperationLog('talentDetail.open.result', {
      openResult,
      talent: summarizeTalent(talent)
    })

    if (!openResult?.ok) {
      enrichedTalents.push(talent)
      await writeTalentProcessingSnapshot(
        job,
        enrichedTalents,
        [...processingTalents.slice(index + 1), ...untouchedTalents]
      )
      continue
    }

    let popupClosed = false

    let detailResult = null
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (attempt > 0) {
        await delay(500)
      }

      detailResult = await extractTalentDetailFromPopup(window, talent)
      const detailPayload = buildTalentDetailPayload(
        detailResult?.rawCandidate,
        talent,
        detailResult?.rawDomDetail
      )
      await appendOperationLog('talentDetail.extract.poll', {
        attempt: attempt + 1,
        talent: summarizeTalent(talent),
        found: Boolean(detailResult?.found),
        popupTitle: detailResult?.popupTitle ?? null,
        detailFieldCount: detailPayload?.detailFields ? Object.keys(detailPayload.detailFields).length : 0,
        detailSectionCount: Array.isArray(detailPayload?.detailSections) ? detailPayload.detailSections.length : 0,
        detailTagCount: Array.isArray(detailPayload?.detailTags) ? detailPayload.detailTags.length : 0
      })

      if (
        detailResult?.found &&
        (
          (detailPayload?.detailFields && Object.keys(detailPayload.detailFields).length > 0) ||
          (Array.isArray(detailPayload?.detailSections) && detailPayload.detailSections.length > 0)
        )
      ) {
        break
      }
    }

    let enrichedTalent = detailResult?.found
      ? (() => {
          const detailPayload = buildTalentDetailPayload(
            detailResult.rawCandidate,
            talent,
            detailResult.rawDomDetail
          )
          return {
            ...talent,
            resumeId: detailPayload?.resumeId || talent.resumeId || null,
            avatar: detailPayload?.avatar || talent.avatar || null,
            name: detailPayload?.name || talent.name || null,
            age: detailPayload?.age || talent.age || null,
            experience: detailPayload?.workYears || talent.experience || null,
            education: detailPayload?.educationLevel || talent.education || null,
            careerStatus: detailPayload?.careerStatus || null,
            currentResidence: detailPayload?.currentResidence || talent.location || null,
            desiredCity: detailPayload?.desiredCity || null,
            desiredJobType: detailPayload?.desiredJobType || talent.expectedPosition || null,
            desiredSalary: detailPayload?.desiredSalary || talent.salary || null,
            desiredIndustry: detailPayload?.desiredIndustry || [],
            workExperiences: detailPayload?.workExperiences || [],
            projectExperiences: detailPayload?.projectExperiences || [],
            educationExperiences: detailPayload?.educationExperiences || [],
            personalAdvantage: detailPayload?.personalAdvantage || null,
            detailTitle: detailResult.popupTitle || detailPayload?.detailTitle || talent.name || null,
            detailTags: detailPayload?.detailTags || [],
            detailFields: detailPayload?.detailFields || {},
            detailSections: detailPayload?.detailSections || [],
            detailRawText: detailPayload?.detailRawText || null,
            detailStatePreview: detailResult.matchedState || null
          }
        })()
      : talent

    if (detailResult?.found) {
      await delay(TALENT_STEP_WAIT_MS)
      try {
        const interviewResult = await invokeInterviewDecision(enrichedTalent, job)
        enrichedTalent = {
          ...enrichedTalent,
          resumeSummary: interviewResult.resumeDesc,
          jobSummary: interviewResult.jobDescription,
          interviewDecision: interviewResult.decision,
          interviewStatus:
            interviewResult.decision === true
              ? '可面'
              : interviewResult.decision === false
                ? '不可面'
                : '判断失败',
          interviewOutput: interviewResult.output || null,
          interviewReasoningContent: interviewResult.reasoningContent || null,
          greetingStatus:
            interviewResult.decision === true
              ? '待发送'
              : interviewResult.decision === false
                ? '无需发送'
                : '判断失败',
          processedAt: new Date().toISOString()
        }

        if (interviewResult.ok && interviewResult.decision === true) {
          await delay(TALENT_POPUP_SETTLE_MS)
          const closeBeforeGreetResult = await closeTalentDetailPopup(window)
          popupClosed = Boolean(closeBeforeGreetResult?.closed || closeBeforeGreetResult?.ok)
          await appendOperationLog('talentDetail.popup.closeBeforeGreet', {
            closeResult: closeBeforeGreetResult,
            talent: summarizeTalent(enrichedTalent)
          })
          await delay(TALENT_POPUP_SETTLE_MS)

          const communicateResult = await clickSayHelloByIndex(window, enrichedTalent, index)
          await delay(TALENT_POPUP_SETTLE_MS)

          let sendResult = null
          if (communicateResult?.ok) {
            const beforeSendSnapshot = await collectGreetingDialogDebugSnapshot(window)
            const beforeSendTimestamp = new Date().toISOString().replace(/[:.]/g, '-')
            const beforeSendDebugFilePath = await writeDebugSnapshot(
              `zhaopin-talent-greet-dialog-before-send-${index + 1}-${beforeSendTimestamp}.json`,
              {
                talent: summarizeTalent(enrichedTalent),
                communicateResult,
                snapshot: beforeSendSnapshot
              }
            )
            await appendOperationLog('talentInterview.send.debug', {
              phase: 'before_send_click',
              talent: summarizeTalent(enrichedTalent),
              communicateResult,
              debugFilePath: beforeSendDebugFilePath
            })

            sendResult = await clickSendMessage(window)
            await delay(TALENT_SEND_SETTLE_MS)

            if (!sendResult?.ok) {
              const failedSendSnapshot = await collectGreetingDialogDebugSnapshot(window)
              const failedSendTimestamp = new Date().toISOString().replace(/[:.]/g, '-')
              const failedSendDebugFilePath = await writeDebugSnapshot(
                `zhaopin-talent-greet-dialog-send-failed-${index + 1}-${failedSendTimestamp}.json`,
                {
                  talent: summarizeTalent(enrichedTalent),
                  communicateResult,
                  sendResult,
                  snapshot: failedSendSnapshot
                }
              )
              await appendOperationLog('talentInterview.send.debug', {
                phase: 'after_send_click_failed',
                talent: summarizeTalent(enrichedTalent),
                communicateResult,
                sendResult,
                debugFilePath: failedSendDebugFilePath
              })
            }
          }

          enrichedTalent = {
            ...enrichedTalent,
            greetingStatus: sendResult?.ok ? '已发送' : communicateResult?.ok ? '发送失败' : '沟通失败',
            communicateResult: communicateResult || null,
            sendResult: sendResult || null
          }

          await appendOperationLog('talentInterview.autogreet.result', {
            talent: summarizeTalent(enrichedTalent),
            communicateResult,
            sendResult
          })
        } else {
          await appendOperationLog('talentInterview.autogreet.skipped', {
            talent: summarizeTalent(enrichedTalent),
            decision: interviewResult.decision,
            ok: interviewResult.ok
          })
        }
      } catch (error) {
        enrichedTalent = {
          ...enrichedTalent,
          resumeSummary: buildResumeDescriptionSummary(enrichedTalent),
          jobSummary: buildJobDescriptionSummary(job),
          interviewDecision: null,
          interviewStatus: '判断失败',
          interviewOutput: null,
          interviewReasoningContent: null,
          greetingStatus: '判断失败',
          processedAt: new Date().toISOString()
        }

        await appendOperationLog('talentInterview.invoke.failed', {
          talent: summarizeTalent(enrichedTalent),
          error: error instanceof Error ? error.message : String(error)
        })
      }
    } else {
      enrichedTalent = {
        ...enrichedTalent,
        interviewDecision: null,
        interviewStatus: '未处理',
        greetingStatus: '未处理'
      }
    }

    if (!detailResult?.found) {
      const failedSnapshot = await collectTalentPopupDebugSnapshot(window, talent)
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
      const debugFilePath = await writeDebugSnapshot(
        `zhaopin-talent-popup-extract-failed-${index + 1}-${timestamp}.json`,
        {
          ...(failedSnapshot || { found: false }),
          targetTalent: summarizeTalent(talent),
          openResult
        }
      )
      await appendOperationLog('talentDetail.popup.extractFailed.debug', {
        targetTalent: summarizeTalent(talent),
        found: Boolean(failedSnapshot?.found),
        debugFilePath
      })
    }

    let popupDebugFilePath = null
    if (detailResult?.found) {
      const popupDebugSnapshot = await collectTalentPopupDebugSnapshot(window, talent)
      if (popupDebugSnapshot?.found) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
        const resumeToken = (talent.resumeId || `card-${talent.cardIndex ?? index}`)
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 40)
        popupDebugFilePath = await writeDebugSnapshot(
          `zhaopin-talent-popup-${resumeToken}-${timestamp}.json`,
          {
            ...popupDebugSnapshot,
            talent: summarizeTalent(enrichedTalent),
            matchedState: detailResult.matchedState || null
          }
        )
        await appendOperationLog('talentDetail.popup.debug', {
          talent: summarizeTalent(enrichedTalent),
          popupDebugFilePath,
          popup: popupDebugSnapshot?.popup
            ? {
                tag: popupDebugSnapshot.popup.tag ?? null,
                className: popupDebugSnapshot.popup.className ?? null,
                rect: popupDebugSnapshot.popup.rect ?? null
              }
            : null
        })
      }
    }

    if (detailResult?.matchedState?.rootKey) {
      const previousHit = matchedStateRegistry.get(detailResult.matchedState.rootKey)
      if (
        previousHit &&
        (
          previousHit.resumeId !== (talent.resumeId || null) ||
          previousHit.cardIndex !== (talent.cardIndex ?? null)
        )
      ) {
        const popupDebugSnapshot = await collectTalentPopupDebugSnapshot(window, talent)
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
        const popupDebugFilePath = popupDebugSnapshot?.found
          ? await writeDebugSnapshot(
              `zhaopin-talent-popup-duplicate-${timestamp}.json`,
              popupDebugSnapshot
            )
          : null

        await appendOperationLog('talentDetail.duplicateMatchedState', {
          rootKey: detailResult.matchedState.rootKey,
          matchedBy: detailResult.matchedState.matchedBy ?? null,
          previousHit,
          currentHit: {
            cardIndex: talent.cardIndex ?? null,
            resumeId: talent.resumeId || null,
            name: talent.name || null
          },
          popupDebugFilePath
        })
      } else {
        matchedStateRegistry.set(detailResult.matchedState.rootKey, {
          cardIndex: talent.cardIndex ?? null,
          resumeId: talent.resumeId || null,
          name: talent.name || null
        })
      }
    }

    enrichedTalents.push(enrichedTalent)
    await writeTalentProcessingSnapshot(
      job,
      enrichedTalents,
      [...processingTalents.slice(index + 1), ...untouchedTalents]
    )

    if (!popupClosed) {
      const closeResult = await closeTalentDetailPopup(window)
      await appendOperationLog('talentDetail.popup.close', {
        closeResult,
        talent: summarizeTalent(enrichedTalent)
      })
      await delay(300)
    }
  }

  await appendOperationLog('talentDetail.enrich.success', {
    talents: summarizeTalents([...enrichedTalents, ...untouchedTalents])
  })
  return [...enrichedTalents, ...untouchedTalents]
}

async function extractTalentsFromSearchPage(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const mapStoreTalent = (item, index) => ({
        index: index + 1,
        cardIndex: index,
        name: normalizeText(
          item?.resumeName ||
            item?.userName ||
            item?.personName ||
            item?.name ||
            item?.resumeUserName ||
            item?.user?.name
        ),
        expectedPosition: normalizeText(
          item?.expectedPosition ||
            item?.expectJobTitle ||
            item?.expectPosition ||
            item?.jobIntension ||
            item?.desiredPosition
        ),
        currentPosition: normalizeText(
          item?.currentPosition ||
            item?.currentJobTitle ||
            item?.latestPositionName ||
            item?.workPosition ||
            item?.resumePosition
        ),
        currentCompany: normalizeText(
          item?.currentCompanyName ||
            item?.latestCompanyName ||
            item?.companyName ||
            item?.workCompany
        ),
        experience: normalizeText(
          item?.workYearsLabel || item?.workYears || item?.experienceLabel || item?.experience
        ),
        education: normalizeText(item?.educationLabel || item?.degreeName || item?.education),
        age: normalizeText(item?.ageLabel || (item?.age ? \`\${item.age}岁\` : '')),
        location: normalizeText(
          item?.currentCityLabel || item?.liveCityLabel || item?.cityLabel || item?.location
        ),
        salary: normalizeText(
          item?.expectedSalaryLabel || item?.expectSalary || item?.salaryLabel || item?.salary
        ),
        activeTime: normalizeText(
          item?.activeTimeLabel || item?.activeTime || item?.lastActiveTimeLabel || item?.refreshTime
        ),
        resumeId: item?.resumeId || item?.resumeNumber || item?.id || null
      })

      const state = window.$store?.state || window.__INITIAL_STATE__ || {}
      const searchState = state.search || {}
      const rawTalents = Array.isArray(searchState.searchList)
        ? searchState.searchList
        : Array.isArray(state.candidate?.candidates)
          ? state.candidate.candidates
          : []

      const storeTalents = rawTalents.map(mapStoreTalent).filter((item) => item.name)

      const domRows = [
        ...document.querySelectorAll('.search-resume-item-wrap, .search-resume-item')
      ]
        .filter((node) => !node.parentElement?.closest?.('.search-resume-item-wrap, .search-resume-item'))
        .filter(isVisible)
        .map((node, index) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const lines = text.split(/\\n+/).map((line) => normalizeText(line)).filter(Boolean)
          const storeTalent = storeTalents[index] || null
          return {
            index: index + 1,
            cardIndex: index,
            name: storeTalent?.name || lines[0] || null,
            expectedPosition: storeTalent?.expectedPosition || lines.find((line) => /期望|职位/.test(line)) || null,
            currentPosition: storeTalent?.currentPosition || lines.find((line) => /从事|就职|在职/.test(line)) || null,
            currentCompany: storeTalent?.currentCompany || lines.find((line) => /公司|企业/.test(line)) || null,
            experience: storeTalent?.experience || lines.find((line) => /经验|年/.test(line)) || null,
            education: storeTalent?.education || lines.find((line) => /本科|大专|硕士|博士|学历/.test(line)) || null,
            age: storeTalent?.age || lines.find((line) => /岁/.test(line)) || null,
            location: storeTalent?.location || lines.find((line) => /现居|居住|城市|地区/.test(line)) || null,
            salary: storeTalent?.salary || lines.find((line) => /薪|K|k|元\\/?月/.test(line)) || null,
            activeTime: storeTalent?.activeTime || lines.find((line) => /活跃|在线|更新|回复/.test(line)) || null,
            resumeId: storeTalent?.resumeId || null,
            rowText: text.slice(0, 300)
          }
        })
        .filter((item) => item.name)
        .slice(0, 10)

      if (domRows.length > 0) {
        return {
          source: storeTalents.length > 0 ? 'dom+store' : 'dom',
          searching: Boolean(searchState.isSearching),
          total: searchState.foundTotal ?? searchState.total ?? Math.max(rawTalents.length, domRows.length),
          talents: domRows,
          sampleKeys: rawTalents[0] ? Object.keys(rawTalents[0]).slice(0, 30) : []
        }
      }

      const talents = storeTalents.slice(0, 10)

      return {
        source: talents.length > 0 ? 'store' : 'empty',
        searching: Boolean(searchState.isSearching),
        total: searchState.foundTotal ?? searchState.total ?? rawTalents.length ?? talents.length,
        talents,
        sampleKeys: rawTalents[0] ? Object.keys(rawTalents[0]).slice(0, 30) : []
      }
    })()
  `)
}

async function getTalentSearchMeta(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const state = window.$store?.state || window.__INITIAL_STATE__ || {}
      const searchState = state.search || {}
      const rawTalents = Array.isArray(searchState.searchList)
        ? searchState.searchList
        : Array.isArray(state.candidate?.candidates)
          ? state.candidate.candidates
          : []

      const visibleGreetCount = [...document.querySelectorAll('button, a, span, div')]
        .map((node) => (node.innerText || node.textContent || '').replace(/\\s+/g, ' ').trim())
        .filter((text) => text === '打招呼' || text.includes('打招呼'))
        .length

      return {
        searching: Boolean(searchState.isSearching),
        total: searchState.foundTotal ?? searchState.total ?? rawTalents.length ?? 0,
        availableCount: Math.max(rawTalents.length || 0, visibleGreetCount || 0),
        source: rawTalents.length > 0 ? 'store-meta' : visibleGreetCount > 0 ? 'dom-meta' : 'empty'
      }
    })()
  `)
}

async function searchTalentsByJob(job) {
  await appendOperationLog('talentSearch.start', {
    job: summarizeJob(job)
  })

  if (!job || !job.title) {
    return {
      ok: false,
      reason: 'missing_job',
      message: '请选择一个有效职位后再查找人才。'
    }
  }

  const ensuredWindow = await ensureTalentSearchWindow()
  if (!ensuredWindow.ok || !ensuredWindow.window) {
    return {
      ok: false,
      reason: ensuredWindow.reason,
      message: '当前没有可复用的智联登录会话，请先打开智联并完成企业登录。'
    }
  }

  const targetWindow = ensuredWindow.window
  const pageReady = await prepareSearchPage(targetWindow)
  if (!pageReady.ok) {
    await appendOperationLog('talentSearch.pageReady.failed', pageReady)
    return {
      ok: false,
      reason: pageReady.reason,
      message: '搜索人才页面尚未准备好，请稍候重试。'
    }
  }

  const selectResult = await selectJobAndTriggerTalentSearch(targetWindow, job)
  await appendOperationLog('talentSearch.selectJob.result', {
    job: summarizeJob(job),
    result: selectResult
  })

  if (!selectResult.ok) {
    return {
      ok: false,
      reason: selectResult.reason,
      message: '在搜索人才页中选择职位失败，请查看日志。'
    }
  }

  let talentResult = null

  for (let attempt = 0; attempt < TALENT_SEARCH_MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await delay(TALENT_SEARCH_POLL_INTERVAL)
    }

    talentResult = await extractTalentsFromSearchPage(targetWindow)
    await appendOperationLog('talentSearch.extract.poll', {
      attempt: attempt + 1,
      job: summarizeJob(job),
      result: {
        source: talentResult?.source ?? null,
        searching: talentResult?.searching ?? null,
        total: talentResult?.total ?? null,
        talents: summarizeTalents(talentResult?.talents),
        sampleKeys: talentResult?.sampleKeys ?? []
      }
    })

    if (Array.isArray(talentResult?.talents) && talentResult.talents.length > 0) {
      break
    }

    if (
      attempt + 1 >= TALENT_SEARCH_MIN_EMPTY_ATTEMPTS &&
      talentResult &&
      talentResult.searching === false &&
      Number(talentResult.total || 0) === 0
    ) {
      break
    }
  }

  const listedTalents = Array.isArray(talentResult?.talents)
    ? talentResult.talents.slice(0, TALENT_PROCESS_LIMIT)
    : []

  const talentsWithDetails =
    listedTalents.length > 0
      ? await enrichTalentsWithDetails(targetWindow, listedTalents, job)
      : []

  // 1. 新提取列表自身去重（按 resumeId，无 resumeId 则跳过保留）
  const seenResumeIds = new Set()
  const dedupedNew = talentsWithDetails.filter((t) => {
    if (!t.resumeId) return true
    if (seenResumeIds.has(t.resumeId)) return false
    seenResumeIds.add(t.resumeId)
    return true
  })

  // 2. 和已有快照合并去重（保留已有详情数据，新人才追加到末尾）
  const existingSnapshot = await readTalentsSnapshot()
  const existingTalents = Array.isArray(existingSnapshot?.talents) ? existingSnapshot.talents : []

  const newResumeIds = new Set(dedupedNew.map((t) => t.resumeId).filter(Boolean))
  const keptExisting = existingTalents.filter(
    (t) => t.resumeId && !newResumeIds.has(t.resumeId)
  )

  const mergedTalents = [...dedupedNew, ...keptExisting]

  await appendOperationLog('talentSearch.dedup', {
    job: summarizeJob(job),
    newCount: talentsWithDetails.length,
    dedupedNewCount: dedupedNew.length,
    keptExistingCount: keptExisting.length,
    mergedCount: mergedTalents.length,
    removedDuplicates: talentsWithDetails.length - dedupedNew.length + (existingTalents.length - keptExisting.length)
  })

  const snapshot = {
    jobTitle: job?.title ?? null,
    jobNumber: job?.jobNumber ?? null,
    updatedAt: new Date().toISOString(),
    talents: mergedTalents
  }
  await writeTalentsSnapshot(snapshot)

  return {
    ok: true,
    reason: mergedTalents.length > 0 ? 'success' : 'no_talents_found',
    message:
      mergedTalents.length > 0
        ? `已为职位“${job?.title || '未命名职位'}”提取 ${dedupedNew.length} 位新人才（本次最多自动处理前 ${Math.min(TALENT_PROCESS_LIMIT, dedupedNew.length)} 位，共 ${mergedTalents.length} 位，已自动去重）。`
        : `已完成搜索，但当前没有为职位“${job?.title || '未命名职位'}”提取到人才。`,
    ...snapshot
  }
}

async function captureDetailUrlFromTitleClick(window, job) {
  await appendOperationLog('detail.captureFromTitle.start', {
    window: getWindowContext(window),
    job: summarizeJob(job),
    cardIndex: job?.cardIndex ?? null
  })

  if (!window || window.isDestroyed()) {
    await appendOperationLog('detail.captureFromTitle.skipped', {
      reason: 'missing_window'
    })
    return null
  }

  let timeoutId = null
  let resolved = false
  let resolveOpenedUrl = null
  const openedUrlPromise = new Promise((resolve) => {
    resolveOpenedUrl = resolve
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    void appendOperationLog('window.openHandler.capture', {
      url,
      job: summarizeJob(job)
    })

    if (!resolved) {
      resolved = true
      if (timeoutId) {
        clearTimeout(timeoutId)
      }
      resolveOpenedUrl(url)
    }

    return { action: 'deny' }
  })

  try {
    const clickResult = await clickJobTitleFromList(window, job)
    await appendOperationLog('detail.captureFromTitle.clickResult', {
      clickResult,
      job: summarizeJob(job)
    })

    if (!clickResult?.clicked) {
      return null
    }

    const openedUrl = await new Promise((resolve) => {
      timeoutId = setTimeout(() => {
        if (!resolved) {
          resolved = true
          resolveOpenedUrl(null)
        }
      }, 3000)

      openedUrlPromise.then(resolve)
    })

    await appendOperationLog('detail.captureFromTitle.finish', {
      openedUrl,
      job: summarizeJob(job)
    })

    return openedUrl
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId)
    }
    setRedirectingWindowOpenHandler(window)
  }
}

async function extractJobDetailFromPage(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const compactText = (value) => normalizeText(value).replace(/\\s+/g, '')

      const htmlToText = (html) => {
        if (!html) {
          return null
        }

        const container = document.createElement('div')
        container.innerHTML = html
        return normalizeText(container.innerText || container.textContent || '')
      }

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()

        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const textOf = (node) => normalizeText(node?.innerText || node?.textContent || '')

      const unique = (values) => [...new Set(values.filter(Boolean))]

      const stripLabelPrefix = (text, labels) => {
        let nextText = normalizeText(text)

        for (const label of labels) {
          const prefixPattern = new RegExp(\`^\${label}\\\\s*[：:]?\\\\s*\`)
          nextText = nextText.replace(prefixPattern, '').trim()
        }

        return nextText
      }

      const allVisibleNodes = [
        ...document.querySelectorAll(
          'h1, h2, h3, dt, dd, div, span, p, li, label, strong, b, td, th, section, article'
        )
      ].filter(isVisible)

      const stateJob =
        window.__INITIAL_STATE__?.jobDetail?.job ||
        window.$store?.state?.jobDetail?.job ||
        null

      if (stateJob) {
        return {
          pageUrl: location.href,
          pageTitle: document.title,
          title: normalizeText(stateJob.jobTitle),
          salaryRange: normalizeText(stateJob.salaryLabel || stateJob.salaryRangeShort),
          jobCategory: normalizeText(stateJob.jobSubTypeLabel),
          experienceRequirement: normalizeText(stateJob.workAgeLabel),
          jobNature: normalizeText(stateJob.employmentTypeLabel),
          educationRequirement: normalizeText(stateJob.educationLabel),
          keywords: Array.isArray(stateJob.skillTagsLabel)
            ? stateJob.skillTagsLabel
                .map((item) => normalizeText(item?.tagValue))
                .filter(Boolean)
            : [],
          description: htmlToText(stateJob.jobDescription || stateJob.summary || '')
        }
      }

      const pickTitle = () => {
        const candidates = [
          ...document.querySelectorAll(
            'h1, [class*="title"], [class*="jobName"], [class*="job-name"], [class*="name"]'
          )
        ]
          .filter(isVisible)
          .map((node) => {
            const rect = node.getBoundingClientRect()
            return {
              text: textOf(node),
              top: rect.top,
              area: rect.width * rect.height
            }
          })
          .filter((item) => item.text && item.text.length >= 2 && item.text.length <= 80)
          .filter((item) => !/[：:]/.test(item.text))
          .sort((left, right) => left.top - right.top || right.area - left.area)

        return candidates[0]?.text || null
      }

      const salaryPattern =
        /(?:\\d+(?:\\.\\d+)?(?:[kK千万元]|万\\/年|万\\/月|元\\/月|元\\/年))(?:\\s*[-~至]\\s*(?:\\d+(?:\\.\\d+)?(?:[kK千万元]|万\\/年|万\\/月|元\\/月|元\\/年)))?/

      const pickSalary = () => {
        const candidates = [
          ...document.querySelectorAll('[class*="salary"], [class*="pay"], .red, .orange, span, div, p')
        ]
          .filter(isVisible)
          .map((node) => textOf(node))
          .filter(Boolean)

        for (const text of candidates) {
          const match = text.match(salaryPattern)
          if (match) {
            return match[0]
          }
        }

        return null
      }

      const findValueByLabels = (labels, options = {}) => {
        const minLength = options.minLength ?? 1
        const maxLength = options.maxLength ?? 200
        const compactLabels = labels.map((label) => compactText(label))

        const readCandidates = (node) => {
          const parent = node.parentElement
          const values = []

          values.push(stripLabelPrefix(textOf(node), labels))
          values.push(textOf(node.nextElementSibling))

          if (parent) {
            values.push(
              normalizeText(
                [...parent.children]
                  .filter((child) => child !== node)
                  .map((child) => textOf(child))
                  .join(' ')
              )
            )
            values.push(textOf(parent.nextElementSibling))

            if (parent.parentElement) {
              values.push(
                normalizeText(
                  [...parent.parentElement.children]
                    .filter((child) => child !== parent)
                    .map((child) => textOf(child))
                    .join(' ')
                )
              )
            }
          }

          return unique(values)
            .map((value) => stripLabelPrefix(value, labels))
            .find((value) => {
              const compactValue = compactText(value)
              if (!value || value.length < minLength || value.length > maxLength) {
                return false
              }

              return !compactLabels.includes(compactValue)
            })
        }

        for (const node of allVisibleNodes) {
          const text = textOf(node)
          if (!text) {
            continue
          }

          const compact = compactText(text)
          const matched = compactLabels.some((label) => {
            return (
              compact === label ||
              compact === \`\${label}：\` ||
              compact === \`\${label}:\` ||
              compact.startsWith(\`\${label}：\`) ||
              compact.startsWith(\`\${label}:\`)
            )
          })

          if (!matched) {
            continue
          }

          const value = readCandidates(node)
          if (value) {
            return value
          }
        }

        return null
      }

      const findDescription = () => {
        const labels = ['职位描述', '岗位职责', '职位介绍', '工作内容', '任职要求']
        const value = findValueByLabels(labels, {
          minLength: 20,
          maxLength: 12000
        })

        if (value) {
          return value
        }

        const sections = [...document.querySelectorAll('section, article, div')]
          .filter(isVisible)
          .map((node) => {
            const text = textOf(node)
            return {
              text,
              compact: compactText(text)
            }
          })
          .filter((item) => item.text.length > 60)

        const target = sections.find((item) =>
          labels.some((label) => item.compact.includes(compactText(label)))
        )

        return target?.text || null
      }

      const keywordText = findValueByLabels(['职位关键词', '职位亮点', '关键词', '标签'], {
        minLength: 2,
        maxLength: 500
      })

      const keywords = keywordText
        ? unique(
            keywordText
              .split(/[|/、,，]/)
              .map((item) => normalizeText(item))
              .filter((item) => item && item.length <= 30)
          )
        : unique(
            [...document.querySelectorAll('.job-detail__skill .km-tag, .job-detail__item-content .km-tag')]
              .filter(isVisible)
              .map((node) => normalizeText(node.textContent || ''))
              .filter(Boolean)
          )

      return {
        pageUrl: location.href,
        pageTitle: document.title,
        title:
          normalizeText(
            document.querySelector('.job-detail__name')?.textContent ||
              document.querySelector('h1')?.textContent
          ) || pickTitle(),
        salaryRange:
          normalizeText(document.querySelector('.job-detail__salary')?.textContent) || pickSalary(),
        jobCategory:
          normalizeText(
            document.querySelector(
              '.job-detail__condition--item:nth-child(1) .job-detail__condition-label'
            )?.textContent
          ) ||
          findValueByLabels(['职位类别', '职位类型', '岗位类别'], {
          minLength: 2,
          maxLength: 120
        }),
        experienceRequirement:
          normalizeText(
            document.querySelector(
              '.job-detail__condition--item:nth-child(2) .job-detail__condition-label'
            )?.textContent
          ) ||
          findValueByLabels(['经验要求', '工作经验', '经验'], {
          minLength: 1,
          maxLength: 80
        }),
        jobNature:
          normalizeText(
            document.querySelector(
              '.job-detail__condition--item:nth-child(3) .job-detail__condition-label'
            )?.textContent
          ) ||
          findValueByLabels(['职位性质', '工作性质', '岗位性质'], {
          minLength: 1,
          maxLength: 80
        }),
        educationRequirement:
          normalizeText(
            document.querySelector(
              '.job-detail__condition--item:nth-child(4) .job-detail__condition-label'
            )?.textContent
          ) ||
          findValueByLabels(['学历要求', '最低学历', '学历'], {
          minLength: 1,
          maxLength: 80
        }),
        keywords,
        description:
          normalizeText(
            document.querySelector('.job-detail__item-content[style*="line-height"]')?.innerText
          ) || findDescription()
      }
    })()
  `)
}

function isMeaningfulDetailResult(detailResult) {
  if (!detailResult) {
    return false
  }

  const score = [
    detailResult.title,
    detailResult.salaryRange,
    detailResult.jobCategory,
    detailResult.experienceRequirement,
    detailResult.jobNature,
    detailResult.educationRequirement,
    Array.isArray(detailResult.keywords) && detailResult.keywords.length > 0 ? 'keywords' : null,
    detailResult.description
  ].filter(Boolean).length

  return score >= 3
}

async function collectDetailPageDebugSnapshot(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const truncate = (value, max = 4000) =>
        typeof value === 'string' && value.length > max ? value.slice(0, max) : value

      const normalizeText = (value) =>
        (value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\s+/g, ' ')
          .trim()

      const isVisible = (element) => {
        if (!element) {
          return false
        }

        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()

        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const describeElement = (element) => {
        const rect = element.getBoundingClientRect()
        return {
          tag: element.tagName.toLowerCase(),
          className: typeof element.className === 'string' ? element.className : null,
          text: truncate(normalizeText(element.innerText || element.textContent || ''), 800),
          rect: {
            top: Math.round(rect.top),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          },
          outerHTML: truncate(element.outerHTML || '', 6000)
        }
      }

      const labels = ['职位类别', '经验要求', '职位性质', '学历要求', '职位关键词', '职位描述']
      const labelCandidates = [...document.querySelectorAll('h1, h2, h3, dt, dd, div, span, p, li, label, strong, b')]
        .filter(isVisible)
        .map(describeElement)
        .filter((item) => labels.some((label) => item.text.includes(label)))
        .slice(0, 20)

      const detailCandidates = [
        ...document.querySelectorAll(
          '.job-detail, .job-detail__content, .job-detail__container, section, article, main, div'
        )
      ]
        .filter(isVisible)
        .map((node) => {
          const text = normalizeText(node.innerText || node.textContent || '')
          const rect = node.getBoundingClientRect()
          return {
            node,
            score: labels.filter((label) => text.includes(label)).length,
            area: rect.width * rect.height
          }
        })
        .filter((item) => item.score >= 2 && item.area > 60000)
        .sort((left, right) => right.score - left.score || left.area - right.area)
        .slice(0, 6)
        .map((item) => describeElement(item.node))

      return {
        exportedAt: new Date().toISOString(),
        url: location.href,
        title: document.title,
        initialStateKeys: Object.keys(window.__INITIAL_STATE__ || {}).slice(0, 20),
        visibleH1: [...document.querySelectorAll('h1')].filter(isVisible).map(describeElement),
        labelCandidates,
        detailCandidates,
        bodyTextPreview: truncate(normalizeText(document.body?.innerText || ''), 5000)
      }
    })()
  `)
}

function createDetailWindow() {
  return new BrowserWindow({
    show: false,
    webPreferences: {
      partition: ZHAOPIN_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  })
}

async function extractJobDetail(window, sourceWindow, job) {
  let detailUrl = null
  await appendOperationLog('detail.extract.start', {
    job: summarizeJob(job),
    detailUrl: buildJobDetailUrl(job)
  })

  detailUrl = await captureDetailUrlFromTitleClick(sourceWindow, job)

  if (!detailUrl) {
    detailUrl = buildJobDetailUrl(job)
  }

  if (!detailUrl) {
    await appendOperationLog('detail.extract.skipped', {
      reason: 'missing_detail_url',
      job: summarizeJob(job)
    })
    return job
  }

  await window.loadURL(detailUrl)

  const extractStartedAt = Date.now()
  let detailResult = null

  await appendOperationLog('detail.extract.execute.start', {
    detailUrl,
    window: getWindowContext(window)
  })

  try {
    for (let attempt = 0; attempt < DETAIL_EXTRACTION_MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await delay(DETAIL_EXTRACTION_POLL_INTERVAL)
      }

      detailResult = await extractJobDetailFromPage(window)

      if (isMeaningfulDetailResult(detailResult)) {
        break
      }
    }
  } catch (error) {
    await appendOperationLog('detail.extract.execute.error', {
      detailUrl,
      elapsedMs: Date.now() - extractStartedAt,
      window: getWindowContext(window),
      message: error.message,
      stack: error.stack
    })
      throw error
  }

  if (!isMeaningfulDetailResult(detailResult)) {
    const detailDebugSnapshot = await collectDetailPageDebugSnapshot(window)
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const detailDebugFilePath = await writeDebugSnapshot(
      `zhaopin-detail-debug-insufficient-fields-${timestamp}.json`,
      detailDebugSnapshot
    )

    await appendOperationLog('detail.extract.insufficientFields', {
      detailUrl,
      detailDebugFilePath,
      result: detailResult
    })
  }

  await appendOperationLog('detail.extract.execute.finish', {
      detailUrl,
    elapsedMs: Date.now() - extractStartedAt,
    window: getWindowContext(window),
    result: {
      title: detailResult?.title ?? null,
      salaryRange: detailResult?.salaryRange ?? null,
      jobCategory: detailResult?.jobCategory ?? null,
      experienceRequirement: detailResult?.experienceRequirement ?? null,
      jobNature: detailResult?.jobNature ?? null,
      educationRequirement: detailResult?.educationRequirement ?? null,
      keywordCount: Array.isArray(detailResult?.keywords) ? detailResult.keywords.length : 0,
      hasDescription: Boolean(detailResult?.description)
    }
  })

  const actualUrl = detailResult?.pageUrl || window.webContents.getURL()
  const actualJobNumber = extractJobNumberFromUrl(actualUrl)

  const enrichedJob = {
    ...job,
    href: detailUrl,
    jobNumber: job.jobNumber || actualJobNumber,
    title: detailResult?.title || job.title,
    salary: detailResult?.salaryRange || job.salary,
    salaryRange: detailResult?.salaryRange || job.salaryRange || null,
    experience: detailResult?.experienceRequirement || job.experience,
    experienceRequirement: detailResult?.experienceRequirement || null,
    jobCategory: detailResult?.jobCategory || null,
    jobNature: detailResult?.jobNature || null,
    educationRequirement: detailResult?.educationRequirement || null,
    keywords: detailResult?.keywords || [],
    description: detailResult?.description || null,
    detailPageUrl: actualUrl,
    detailPageTitle: detailResult?.pageTitle || null
  }

  await appendOperationLog('detail.extract.success', {
    detailUrl,
    job: summarizeJob(enrichedJob)
  })

  return enrichedJob
}

async function enrichJobsWithDetails(sourceWindow, jobs) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    await appendOperationLog('detail.enrich.skipped', {
      reason: 'empty_jobs'
    })
    return jobs
  }

  const detailWindow = createDetailWindow()
  const enrichedJobs = []
  await appendOperationLog('detail.enrich.start', {
    jobs: summarizeJobs(jobs)
  })

  try {
    for (let index = 0; index < jobs.length; index += 1) {
      const job = jobs[index]

      await updateJobsSnapshot({
        extractingJobs: true,
        jobCount: jobs.length,
        jobs: enrichedJobs,
        lastWorkflowMessage: `已提取职位列表，正在补充第 ${index + 1}/${jobs.length} 个职位详情：${job.title || job.jobNumber || '未命名职位'}`
      })

      enrichedJobs.push(await extractJobDetail(detailWindow, sourceWindow, job))
    }

    await appendOperationLog('detail.enrich.success', {
      jobs: summarizeJobs(enrichedJobs)
    })
    return enrichedJobs
  } finally {
    if (!detailWindow.isDestroyed()) {
      detailWindow.close()
    }
    await appendOperationLog('detail.window.closed', {})
  }
}

async function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function collectPageDebugSnapshot(window) {
  return window.webContents.executeJavaScript(`
    (() => {
      const ACTION_LABELS = [
        '群发邀约',
        '置顶',
        '提曝光',
        '刷新',
        '简历速推',
        '简历透推',
        '协作',
        '分享',
        '修改',
        '下线',
        '复制'
      ]

      const truncate = (value, max = 2000) =>
        typeof value === 'string' && value.length > max ? value.slice(0, max) : value

      const compactText = (value) => (value || '').replace(/\\s+/g, '')

      const linesOf = (element) =>
        (element?.innerText || element?.textContent || '')
          .split(/\\n+/)
          .map((item) => item.trim())
          .filter(Boolean)

      const isVisible = (element) => {
        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()

        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      }

      const describeElement = (element) => {
        const rect = element.getBoundingClientRect()
        return {
          tag: element.tagName.toLowerCase(),
          id: element.id || null,
          className: typeof element.className === 'string' ? element.className : null,
          text: truncate((element.innerText || element.textContent || '').trim(), 600),
          rect: {
            top: Math.round(rect.top),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          },
          outerHTML: truncate(element.outerHTML || '', 4000)
        }
      }

      const collectAncestorChain = (element, maxDepth = 8) => {
        const chain = []
        let current = element
        let depth = 0

        while (current && depth < maxDepth) {
          chain.push(describeElement(current))
          current = current.parentElement
          depth += 1
        }

        return chain
      }

      const statusCandidates = [
        ...document.querySelectorAll(
          'a, button, div, span, [role="tab"], [class*="tab"], [class*="status"], [class*="filter"]'
        )
      ]
        .filter(isVisible)
        .filter((node) => {
          const rect = node.getBoundingClientRect()
          return rect.top < 240 && rect.left < window.innerWidth * 0.5
        })
        .map(describeElement)
        .filter((item) => /(在线中|未上线|审核中|未过审)/.test(item.text))
        .slice(0, 20)

      const onlineCandidates = statusCandidates.filter((item) => item.text.includes('在线中'))

      const checkboxChains = [
        ...document.querySelectorAll(
          'input[type="checkbox"], [role="checkbox"], .ant-checkbox, .el-checkbox'
        )
      ]
        .filter(isVisible)
        .slice(0, 6)
        .map((node) => collectAncestorChain(node, 8))

      const actionChains = [...document.querySelectorAll('button, a, span, div')]
        .filter(isVisible)
        .filter((node) =>
          ACTION_LABELS.some((label) => compactText(node.innerText || node.textContent || '').includes(label))
        )
        .slice(0, 10)
        .map((node) => collectAncestorChain(node, 8))

      const cardCandidates = [...document.querySelectorAll('div, li, article, section')]
        .filter(isVisible)
        .map((node) => {
          const text = compactText(node.innerText || node.textContent || '')
          const rect = node.getBoundingClientRect()
          const actionMatches = ACTION_LABELS.filter((label) => text.includes(label))
          const hasSummary = text.includes('|')
          const hasGreeting = text.includes('新招呼')
          const hasCheckbox = Boolean(
            node.querySelector('input[type="checkbox"], [role="checkbox"], .ant-checkbox, .el-checkbox')
          )

          return {
            node,
            score:
              actionMatches.length + (hasSummary ? 1 : 0) + (hasGreeting ? 1 : 0) + (hasCheckbox ? 1 : 0),
            area: rect.width * rect.height
          }
        })
        .filter((item) => item.score >= 5 && item.area > 60000)
        .sort((left, right) => right.score - left.score || left.area - right.area)
        .slice(0, 8)
        .map((item) => {
          const element = item.node
          return {
            score: item.score,
            descriptor: describeElement(element),
            lines: linesOf(element).slice(0, 20)
          }
        })

      const jobListState = {
        loadingVisible: isVisible(document.querySelector('.job-list__loading, .job-list .km-skeleton')),
        emptyVisible: isVisible(document.querySelector('.job-list__empty, .job-list .km-empty')),
        directJobItems: [...document.querySelectorAll('.job-list > .job-item, .job-list > div.job-item')]
          .filter(isVisible)
          .slice(0, 10)
          .map((node) => ({
            descriptor: describeElement(node),
            lines: linesOf(node).slice(0, 20)
          }))
      }

      return {
        exportedAt: new Date().toISOString(),
        url: location.href,
        title: document.title,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight
        },
        statusCandidates,
        onlineCandidates,
        checkboxChains,
        actionChains,
        cardCandidates,
        jobListState
      }
    })()
  `)
}

async function exportDebugSnapshot(reason) {
  await appendOperationLog('debug.export.start', {
    reason
  })
  let targetWindow = loginWindow

  if (!targetWindow || targetWindow.isDestroyed()) {
    const state = await getZhaopinState()

    if (!state.connected) {
      return {
        ok: false,
        message: '当前没有可用的智联会话，无法导出页面结构。请先打开智联页面。'
      }
    }

    targetWindow = createLoginWindow()
    loginWindow = targetWindow
    await targetWindow.loadURL(await getPreferredOpenUrl())
    await delay(1800)
  }

  const snapshot = await collectPageDebugSnapshot(targetWindow)
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const filePath = await writeDebugSnapshot(
    `zhaopin-page-debug-${reason}-${timestamp}.json`,
    snapshot
  )

  return {
    ok: true,
    filePath
  }
}

async function runJobsExtractionWorkflow(window) {
  if (!window || window.isDestroyed()) {
    await appendOperationLog('workflow.start.skipped', {
      reason: 'missing_window'
    })
    return {
      ok: false,
      reason: 'missing_window'
    }
  }

  if (extractionInFlight) {
    await appendOperationLog('workflow.start.skipped', {
      reason: 'workflow_already_running'
    })
    return {
      ok: false,
      reason: 'workflow_already_running'
    }
  }

  extractionInFlight = true
  await appendOperationLog('workflow.start', {
    currentUrl: window.webContents.getURL(),
    title: window.getTitle()
  })
  await updateJobsSnapshot({
    extractingJobs: true,
    updatedAt: null,
    pageUrl: null,
    pageTitle: null,
    jobCount: 0,
    jobs: [],
    lastWorkflowMessage: '已清空旧职位快照，正在重新进入职位中心并提取在线中职位。'
  })

  try {
    const clickResult = await clickPositionCenter(window)
    await appendOperationLog('workflow.clickPositionCenter', clickResult)

    await updateJobsSnapshot({
      extractingJobs: true,
      lastWorkflowMessage: clickResult.clicked
        ? `已点击${clickResult.text || '职位中心'}，正在加载职位列表。`
        : '未定位到“职位中心”菜单，将继续尝试在当前页面提取职位信息。'
    })

    const onlineTabResult = await clickOnlineJobsTab(window)
    await appendOperationLog('workflow.clickOnlineJobsTab', onlineTabResult)

    await updateJobsSnapshot({
      extractingJobs: true,
      lastWorkflowMessage: onlineTabResult.clicked
        ? `已切换到${onlineTabResult.text || '在线中'}页签，正在提取在线中职位。`
        : '未定位到“在线中”页签，将继续按页面内容过滤在线中职位。'
    })

    if (window.isDestroyed()) {
      await appendOperationLog('workflow.aborted', {
        reason: 'window_destroyed_before_extract'
      })
      return {
        ok: false,
        reason: 'window_destroyed_before_extract'
      }
    }

    const extractStartedAt = Date.now()
    let extractionResult = null

    await appendOperationLog('workflow.extractJobs.execute.start', {
      window: getWindowContext(window)
    })

    try {
      for (let attempt = 0; attempt < EXTRACTION_MAX_ATTEMPTS; attempt += 1) {
        if (attempt > 0) {
          await delay(EXTRACTION_POLL_INTERVAL)
        }

        extractionResult = await extractJobsFromPage(window)
        await appendOperationLog('workflow.extractJobs.poll', {
          attempt: attempt + 1,
          pageUrl: extractionResult?.url ?? null,
          pageTitle: extractionResult?.title ?? null,
          onlineCount: extractionResult?.onlineCount ?? null,
          listState: extractionResult?.listState ?? null,
          jobs: summarizeJobs(extractionResult?.jobs)
        })

        if (extractionResult?.jobs?.length > 0) {
          break
        }
      }
    } catch (error) {
      await appendOperationLog('workflow.extractJobs.execute.error', {
        elapsedMs: Date.now() - extractStartedAt,
        window: getWindowContext(window),
        message: error.message,
        stack: error.stack
      })
      throw error
    }

    await appendOperationLog('workflow.extractJobs.execute.finish', {
      elapsedMs: Date.now() - extractStartedAt,
      window: getWindowContext(window)
    })

    await appendOperationLog('workflow.extractJobs.result', {
      pageUrl: extractionResult?.url ?? null,
      pageTitle: extractionResult?.title ?? null,
      onlineCount: extractionResult?.onlineCount ?? null,
      jobs: summarizeJobs(extractionResult?.jobs)
    })

    if (!extractionResult || extractionResult.jobs.length === 0) {
      const debugExport = await exportDebugSnapshot('extract-no-jobs')
      await appendOperationLog('workflow.extractJobs.empty', {
        debugExport
      })

      await updateJobsSnapshot({
        extractingJobs: false,
        updatedAt: new Date().toISOString(),
        jobCount: 0,
        jobs: [],
        lastWorkflowMessage:
          debugExport.ok
            ? `已尝试切换到在线中职位，但暂时没有提取到在线中的职位信息。已导出页面结构：${debugExport.filePath}`
            : '已尝试切换到在线中职位，但暂时没有提取到在线中的职位信息。建议检查智联后台页面结构后再补充精准选择器。'
      })
      return {
        ok: true,
        reason: 'no_jobs_extracted'
      }
    }

    const jobsWithDetails = await enrichJobsWithDetails(window, extractionResult.jobs)
    await appendOperationLog('workflow.detailsMerged', {
      listPage: {
        url: extractionResult.url,
        title: extractionResult.title,
        onlineCount: extractionResult.onlineCount ?? null
      },
      jobs: summarizeJobs(jobsWithDetails)
    })

    await updateJobsSnapshot({
      extractingJobs: false,
      updatedAt: new Date().toISOString(),
      jobCount: jobsWithDetails.length,
      jobs: jobsWithDetails,
      pageUrl: extractionResult.url,
      pageTitle: extractionResult.title,
      lastWorkflowMessage:
        typeof extractionResult.onlineCount === 'number'
          ? `在线中显示 ${extractionResult.onlineCount} 条，已成功提取 ${jobsWithDetails.length} 条职位，并补充详情页信息。`
          : `已提取 ${jobsWithDetails.length} 条在线中职位信息，并补充详情页信息。`
    })
    await appendOperationLog('workflow.success', {
      jobCount: jobsWithDetails.length,
      jobs: summarizeJobs(jobsWithDetails)
    })
    return {
      ok: true,
      reason: 'success'
    }
  } catch (error) {
    await appendOperationLog('workflow.error', {
      message: error.message,
      stack: error.stack
    })
    await updateJobsSnapshot({
      extractingJobs: false,
      updatedAt: new Date().toISOString(),
      lastWorkflowMessage: `自动提取失败：${error.message}`
    })
    return {
      ok: false,
      reason: 'workflow_error',
      message: error.message
    }
  } finally {
    extractionInFlight = false
    await appendOperationLog('workflow.finish', {
      extractingJobs: false
    })
  }
}

async function retriggerJobsExtraction() {
  const state = await getZhaopinState()
  await appendOperationLog('workflow.retrigger.requested', {
    state
  })

  if (!state.connected) {
    await appendOperationLog('workflow.retrigger.rejected', {
      reason: 'not_connected'
    })
    return {
      ok: false,
      message: '当前没有可复用的智联登录会话，请先完成一次企业登录。'
    }
  }

  let targetWindow = loginWindow

  if (!targetWindow || targetWindow.isDestroyed()) {
    targetWindow = createLoginWindow()
    loginWindow = targetWindow

    const targetUrl = await getPreferredOpenUrl()
    await targetWindow.loadURL(targetUrl)
  } else {
    targetWindow.focus()
  }

  const result = await runJobsExtractionWorkflow(targetWindow)
  await appendOperationLog('workflow.retrigger.result', {
    result
  })

  const messageByReason = {
    success: '已完成重新提取在线中职位列表。',
    no_jobs_extracted: '已完成重新提取，但当前没有拿到在线中职位。',
    workflow_already_running: '当前已有提取任务在进行中，请稍候再试。',
    missing_window: '当前智联窗口不可用，请重新打开智联页面后再试。',
    window_destroyed_before_extract: '智联窗口已关闭，无法继续提取，请重新打开后再试。',
    workflow_error: result.message
      ? `重新提取失败：${result.message}`
      : '重新提取失败，请查看日志。'
  }

  return {
    ok: result.ok,
    reason: result.reason,
    message: messageByReason[result.reason] || '重新提取未完成，请查看日志。',
    state: await getZhaopinState()
  }
}

function bindLoginWindowEvents(window) {
  const handleNavigation = async (_event, url) => {
    await appendOperationLog('window.navigation', {
      url
    })

    if (!isAuthenticatedZhaopinUrl(url)) {
      return
    }

    await persistAuthenticatedState(url)
    await appendOperationLog('workflow.autoTrigger.skipped', {
      reason: 'disabled_manual_only',
      url
    })
  }

  window.webContents.on('did-navigate', handleNavigation)
  window.webContents.on('did-redirect-navigation', handleNavigation)
  window.webContents.on('dom-ready', () => {
    void appendOperationLog('window.domReady', getWindowContext(window))
  })
  window.webContents.on('did-finish-load', () => {
    void appendOperationLog('window.didFinishLoad', getWindowContext(window))
  })
  window.webContents.on('did-stop-loading', () => {
    void appendOperationLog('window.didStopLoading', getWindowContext(window))
  })
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    void appendOperationLog('window.didFailLoad', {
      errorCode,
      errorDescription,
      validatedURL,
      window: getWindowContext(window)
    })
  })
  setRedirectingWindowOpenHandler(window)

  window.on('closed', () => {
    loginWindow = null
    void appendOperationLog('window.closed', {})
    queueStateRefresh()
  })
}

function createLoginWindow() {
  const window = new BrowserWindow({
    width: 1320,
    height: 920,
    minWidth: 1100,
    minHeight: 760,
    title: '智联招聘登录',
    autoHideMenuBar: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      partition: ZHAOPIN_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  })

  bindLoginWindowEvents(window)
  void appendOperationLog('window.created', {
    partition: ZHAOPIN_PARTITION
  })
  return window
}

function initializeZhaopinPlatform({ userDataPath, getMainAppWindow }) {
  snapshotFilePath = path.join(userDataPath, 'platform-auth', 'zhaopin-state.json')
  jobsSnapshotFilePath = path.join(userDataPath, 'platform-auth', 'zhaopin-jobs.json')
  talentsSnapshotFilePath = path.join(userDataPath, 'platform-auth', 'zhaopin-talents.json')
  debugDirPath = path.join(userDataPath, 'platform-auth', 'debug')
  operationLogFilePath = path.join(userDataPath, 'platform-auth', 'logs', 'zhaopin-operation.log')
  getMainWindow = getMainAppWindow
  attachCookieListener()
  void appendOperationLog('platform.initialized', {
    snapshotFilePath,
    jobsSnapshotFilePath,
    talentsSnapshotFilePath,
    debugDirPath,
    operationLogFilePath
  })
}

async function openZhaopinLoginWindow() {
  await appendOperationLog('platform.open.requested', {
    windowExists: Boolean(loginWindow && !loginWindow.isDestroyed())
  })

  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.focus()
    await appendOperationLog('platform.open.reused', {})
    return {
      ok: true,
      reused: true,
      message: '智联招聘登录窗口已打开。',
      state: await getZhaopinState()
    }
  }

  loginWindow = createLoginWindow()
  const state = await getZhaopinState()
  const targetUrl = state.connected ? await getPreferredOpenUrl() : ZHAOPIN_LOGIN_URL
  void loginWindow.loadURL(targetUrl)
  broadcastState(await getZhaopinState())
  await appendOperationLog('platform.open.created', {
    targetUrl,
    state
  })

  return {
    ok: true,
    reused: false,
    message: state.connected
      ? '已打开智联招聘后台窗口，沿用之前保存的登录会话。'
      : '已打开智联招聘登录窗口，请在新窗口完成登录。',
    state: await getZhaopinState()
  }
}

async function exportCurrentPageStructure() {
  await appendOperationLog('debug.export.manual.requested', {})
  return exportDebugSnapshot('manual')
}

module.exports = {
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
}
