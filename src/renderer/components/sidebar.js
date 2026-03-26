import { createMenuIcon } from './icons.js'

function createNavItem(item, isActive) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `menu-item${isActive ? ' is-active' : ''}`
  button.dataset.navId = item.id

  const icon = createMenuIcon(item.icon)
  const text = document.createElement('span')
  text.textContent = item.label

  button.append(icon, text)
  return button
}

export function createSidebar({ items, activeId, onNavigate }) {
  const aside = document.createElement('aside')
  aside.className = 'sidebar'

  const brand = document.createElement('div')
  brand.className = 'brand'

  const brandLogo = document.createElement('img')
  brandLogo.className = 'brand-logo'
  brandLogo.src = './assets/brand-logo.svg'
  brandLogo.alt = 'HRPilot Logo'

  const brandMeta = document.createElement('div')
  brandMeta.className = 'brand-meta'

  const brandTitle = document.createElement('strong')
  brandTitle.textContent = 'HRPilot'

  const brandSubtitle = document.createElement('span')
  brandSubtitle.textContent = 'AI 招聘助手'

  brandMeta.append(brandTitle, brandSubtitle)
  brand.append(brandLogo, brandMeta)

  const nav = document.createElement('nav')
  nav.className = 'sidebar-nav'
  nav.setAttribute('aria-label', '主页导航')
  const buttons = new Map()

  items.forEach((item) => {
    const button = createNavItem(item, item.id === activeId)
    button.addEventListener('click', () => {
      onNavigate?.(item.id)
    })
    buttons.set(item.id, button)
    nav.append(button)
  })

  aside.append(brand, nav)
  return {
    element: aside,
    setActive(nextActiveId) {
      buttons.forEach((button, navId) => {
        button.classList.toggle('is-active', navId === nextActiveId)
      })
    }
  }
}
