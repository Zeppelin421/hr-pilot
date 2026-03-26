function createSvg(markup, className = 'menu-icon') {
  const template = document.createElement('template')
  template.innerHTML = `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true">${markup}</svg>`
  return template.content.firstElementChild
}

export function createMenuIcon(type) {
  if (type === 'talent') {
    return createSvg(
      '<path d="M10.5 11a3.5 3.5 0 1 0-3.5-3.5 3.5 3.5 0 0 0 3.5 3.5Zm0 2c-3.59 0-6.5 1.79-6.5 4v1h9.1a6.42 6.42 0 0 1-.1-1.1 5.9 5.9 0 0 1 2.74-5A10.6 10.6 0 0 0 10.5 13Zm8.56 6.15 1.77 1.77-1.41 1.41-1.77-1.77a4.5 4.5 0 1 1 1.41-1.41ZM17 19a2.5 2.5 0 1 0-2.5-2.5A2.5 2.5 0 0 0 17 19Z"></path>'
    )
  }

  if (type === 'list') {
    return createSvg(
      '<path d="M4 6.5A1.5 1.5 0 1 1 5.5 8 1.5 1.5 0 0 1 4 6.5Zm4 1a1 1 0 0 1 1-1h10a1 1 0 1 1 0 2H9a1 1 0 0 1-1-1Zm-4 5A1.5 1.5 0 1 1 5.5 14 1.5 1.5 0 0 1 4 12.5Zm4 1a1 1 0 0 1 1-1h10a1 1 0 1 1 0 2H9a1 1 0 0 1-1-1Zm-4 5A1.5 1.5 0 1 1 5.5 20 1.5 1.5 0 0 1 4 18.5Zm4 1a1 1 0 0 1 1-1h10a1 1 0 1 1 0 2H9a1 1 0 0 1-1-1Z"></path>'
    )
  }

  if (type === 'user') {
    return createSvg(
      '<path d="M12 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4Zm0 2c-4.42 0-8 2.24-8 5v1h16v-1c0-2.76-3.58-5-8-5Z"></path>'
    )
  }

  return createSvg(
    '<path d="m12 2 1.55 4.62L18 8.17l-4.45 1.56L12 14.35l-1.55-4.62L6 8.17l4.45-1.55Z"></path><path d="M19 14.5 20 17l2.5 1-2.5 1L19 21.5l-1-2.5-2.5-1 2.5-1Z"></path><path d="M6 15.5 6.9 18 9.5 18.9 6.9 19.8 6 22.5l-.9-2.7-2.6-.9 2.6-.9Z"></path>'
    )
}
