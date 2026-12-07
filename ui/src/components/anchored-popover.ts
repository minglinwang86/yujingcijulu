/** 词卡、收录面板与菜单共享的视口定位和焦点；compact（≤740px）下渲染为底部抽屉。关闭顺序由返回栈统一处理。 */
import { back } from '../shell/back-stack'
import { layout } from '../shell/layout'

let popoverId = 0
const stack: HTMLElement[] = []

export function createAnchoredPopover(className: string, label: string, preventDismiss = () => false) {
  const element = document.createElement('section')
  element.id = `study-popover-${++popoverId}`
  element.className = `anchored-popover ${className}`
  element.hidden = true
  element.tabIndex = -1
  element.setAttribute('role', 'dialog')
  element.setAttribute('aria-label', label)
  const handle = document.createElement('div')
  handle.className = 'popover-sheet-handle'
  handle.setAttribute('aria-hidden', 'true')
  const content = document.createElement('div')
  content.className = 'popover-sheet-content'
  element.append(handle, content)

  let anchor: HTMLElement | null = null
  let events: AbortController | null = null
  let resizeObserver: ResizeObserver | null = null
  let onClose: (() => void) | undefined
  let frame: number | null = null
  let revealFocus = false
  let position: { left: number; top: number } | null = null
  let pull: { id: number; start: number } | null = null
  let release: (() => void) | null = null
  let unsubscribeLayout: (() => void) | null = null

  function resetPull() {
    pull = null
    element.classList.remove('is-pulling-sheet')
    element.style.removeProperty('--popover-pull')
  }

  handle.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || !layout.compact) return
    event.preventDefault()
    pull = { id: event.pointerId, start: event.clientY }
    handle.setPointerCapture(event.pointerId)
    element.classList.add('is-pulling-sheet')
  })
  handle.addEventListener('pointermove', (event) => {
    if (pull?.id === event.pointerId) {
      element.style.setProperty('--popover-pull', `${Math.max(0, event.clientY - pull.start)}px`)
    }
  })
  handle.addEventListener('pointerup', (event) => {
    if (pull?.id !== event.pointerId) return
    const dismiss = event.clientY - pull.start >= 72
    resetPull()
    if (dismiss) close()
  })
  handle.addEventListener('lostpointercapture', resetPull)

  function close(restoreFocus = true) {
    if (!anchor) return
    const previous = anchor
    anchor = null
    previous.setAttribute('aria-expanded', 'false')
    previous.removeAttribute('aria-controls')
    events?.abort()
    release?.()
    release = null
    unsubscribeLayout?.()
    unsubscribeLayout = null
    resizeObserver?.disconnect()
    resetPull()
    if (frame !== null) window.cancelAnimationFrame(frame)
    frame = null
    revealFocus = false
    stack.splice(stack.indexOf(element), 1)
    element.hidden = true
    element.remove()
    if (restoreFocus && previous.isConnected) previous.focus({ preventScroll: true })
    onClose?.()
    onClose = undefined
  }

  function place() {
    frame = null
    const revealFocusedField = revealFocus
    revealFocus = false
    if (!anchor || (!position && !anchor.isConnected)) {
      close(false)
      return
    }
    const rect = anchor.getBoundingClientRect()
    const { clientWidth, clientHeight } = document.documentElement
    const visual = window.visualViewport
    const width = Math.min(clientWidth, visual?.width ?? clientWidth)
    const height = Math.min(clientHeight, visual?.height ?? clientHeight)
    const leftOffset = visual?.offsetLeft ?? 0
    const topOffset = visual?.offsetTop ?? 0
    if (layout.compact) {
      // On-screen keyboards can shrink the visual viewport while fixed elements still use the layout viewport.
      element.style.left = ''
      element.style.top = ''
      element.style.maxWidth = ''
      element.style.minWidth = ''
      element.style.maxHeight = ''
      element.style.setProperty('--popover-viewport-bottom', `${Math.max(0, clientHeight - height - topOffset)}px`)
      element.style.setProperty('--popover-viewport-height', `${height}px`)
      element.style.setProperty('--popover-viewport-width', `${width}px`)
      element.style.setProperty('--popover-viewport-left', `${leftOffset}px`)
      const focused = document.activeElement
      if (revealFocusedField && focused && content.contains(focused)) {
        const field = focused.getBoundingClientRect()
        const area = content.getBoundingClientRect()
        if (field.bottom > area.bottom) content.scrollTop += field.bottom - area.bottom
        else if (field.top < area.top) content.scrollTop -= area.top - field.top
      }
      return
    }
    const margin = 12
    const gap = 8
    const availableWidth = Math.max(1, width - 2 * margin)
    // The visual viewport can be narrower after zoom or with a classic scrollbar.
    element.style.maxWidth = `${availableWidth}px`
    element.style.minWidth = ''
    if (Number.parseFloat(getComputedStyle(element).minWidth) > availableWidth) {
      element.style.minWidth = '0'
    }
    element.style.maxHeight = `min(540px, ${Math.max(1, height - 2 * margin)}px)`
    const { offsetWidth, offsetHeight } = element
    const left = position?.left ?? rect.left + (rect.width - offsetWidth) / 2
    const below = rect.bottom + gap
    const above = rect.top - gap - offsetHeight
    const fitsBelow = below + offsetHeight <= topOffset + height - margin
    const top = position?.top ?? (fitsBelow || above < topOffset + margin ? below : above)
    element.style.left = `${Math.max(leftOffset + margin, Math.min(left, leftOffset + width - offsetWidth - margin))}px`
    element.style.top = `${Math.max(topOffset + margin, Math.min(top, topOffset + height - offsetHeight - margin))}px`
  }

  function schedulePlacement() {
    if (anchor && frame === null) frame = window.requestAnimationFrame(place)
  }

  function scheduleFocusPlacement() {
    revealFocus = true
    schedulePlacement()
  }

  function open(nextAnchor: HTMLElement, callback?: () => void) {
    close(false)
    anchor = nextAnchor
    onClose = callback
    anchor.setAttribute('aria-haspopup', 'dialog')
    anchor.setAttribute('aria-expanded', 'true')
    anchor.setAttribute('aria-controls', element.id)
    document.body.append(element)
    element.hidden = false
    stack.push(element)
    release = back.push({ id: element.id, close: () => close(), modal: layout.compact })
    place()
    element.focus({ preventScroll: true })

    events = new AbortController()
    const { signal } = events
    document.addEventListener('pointerdown', (event) => {
      if (stack.at(-1) !== element || preventDismiss()) return
      const target = event.target
      if (target instanceof Node && !element.contains(target) && !anchor?.contains(target)) close(false)
    }, { capture: true, signal })
    window.addEventListener('resize', scheduleFocusPlacement, { signal })
    unsubscribeLayout = layout.subscribe(schedulePlacement)
    element.addEventListener('focusin', scheduleFocusPlacement, { signal })
    window.addEventListener('scroll', schedulePlacement, { capture: true, passive: true, signal })
    window.visualViewport?.addEventListener('resize', scheduleFocusPlacement, { signal })
    window.visualViewport?.addEventListener('scroll', scheduleFocusPlacement, { signal })
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(schedulePlacement)
      resizeObserver.observe(element)
    }
  }

  function retarget(next: HTMLElement) {
    anchor?.setAttribute('aria-expanded', 'false')
    anchor?.removeAttribute('aria-controls')
    anchor = next
    next.setAttribute('aria-expanded', 'true')
    next.setAttribute('aria-controls', element.id)
  }

  return { element, content, open, close, schedulePlacement, retarget, get anchor() { return anchor },
    get isSheet() { return layout.compact },
    setPosition(next: typeof position) { position = next; if (anchor) place() } }
}
