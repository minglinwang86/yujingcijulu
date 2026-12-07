/** 本地 SVG 图标，按钮的可访问名称由调用方提供。 */
const paths = {
  courses: 'M3 9.5 12 3l9 6.5V21h-6v-7H9v7H3z',
  study: 'M12 5c-2-2-5-2-9-2v16c4 0 7 0 9 2 2-2 5-2 9-2V3c-4 0-7 0-9 2zm0 0v16',
  review: 'M20 11a8 8 0 1 1-3.1-6.3L20 7m0-4v4h-4M12 7v5l3 2',
  notebooks: 'M18 3H7a3 3 0 0 0-3 3v13a2 2 0 0 0 2 2h12V3zM4 17h14m-9-9h5m-5 4h5',
  grammar: 'M3 18 8.5 5 14 18m-9-4h7m3-2h6m-2 0v6m-3 0h6',
  dict: 'M3 19a2 2 0 0 0 2 2h6M3 19V5a2 2 0 0 1 2-2h12v5M3 19a2 2 0 0 1 2-2h5m-3-7h4m8 7 3 3m-2-5a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  settings: 'M4 7h16M4 17h16M8 5v4m8 6v4M4 12h16m-8-2v4',
  play: 'M8 4.5v15l12-7.5z',
  pause: 'M9 5v14m6-14v14',
  volume: 'M3.5 9v6H7l5 4V5L7 9zM15 9a4 4 0 0 1 0 6m2.5-8a7 7 0 0 1 0 10',
  more: 'M5 11h2v2H5zm6 0h2v2h-2zm6 0h2v2h-2z',
  close: 'M6 6l12 12M18 6 6 18',
  bookmark: 'M6 4h12v16l-6-4-6 4z',
  check: 'm4 12 5 5L20 6',
  chevron: 'm9 6 6 6-6 6',
  search: 'm16 16 4 4m-2-9a7 7 0 1 1-14 0 7 7 0 0 1 14 0z',
  back: 'M20 12H4m7-7-7 7 7 7',
  info: 'M12 11v5m0-8h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  muted: 'M3.5 9v6H7l5 4V5L7 9zM16 9.5l5 5m0-5-5 5',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
} as const

export type IconName = keyof typeof paths

export function icon(name: IconName): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(namespace, 'svg')
  const path = document.createElementNS(namespace, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('class', `ico ico-${name}`)
  path.setAttribute('d', paths[name])
  path.setAttribute('fill', name === 'play' || name === 'more' ? 'currentColor' : 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', name === 'more' ? '0' : '1.8')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

export function iconButton(name: IconName, label: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'icon-btn'
  button.title = label
  button.setAttribute('aria-label', label)
  button.append(icon(name))
  return button
}
