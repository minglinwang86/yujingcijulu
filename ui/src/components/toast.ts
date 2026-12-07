/** Toast（可带一个动作按钮）、可放入任意 DOM 内容的 Modal 与确认对话框。Modal 登记进返回栈。 */
import { back } from '../shell/back-stack'
import { iconButton } from './icons'

let region: HTMLElement | undefined
let modalId = 0

export interface ToastOptions {
  kind?: 'info' | 'success' | 'error'
  duration?: number
  action?: { label: string; run: () => void }
}

export function showToast(message: string, { kind = 'info', duration, action }: ToastOptions = {}): () => void {
  if (!region?.isConnected) {
    region = document.createElement('div')
    region.className = 'toast-region'
    document.body.append(region)
  }
  const toast = document.createElement('div')
  toast.className = 'toast'
  toast.dataset.kind = kind
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status')
  region.append(toast)
  const text = document.createElement('span')
  text.textContent = message
  toast.append(text)
  const dismiss = () => {
    window.clearTimeout(timer)
    toast.remove()
  }
  if (action) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'toast-action'
    button.textContent = action.label
    button.addEventListener('click', () => { dismiss(); action.run() })
    toast.append(button)
  }
  // 带动作的 Toast 停留更久，留出点按时间。
  const timer = window.setTimeout(() => toast.remove(), duration ?? (action ? 6000 : 3200))
  return dismiss
}

export interface ModalOptions {
  title: string
  body: Node | string
  closeLabel?: string
  /** 视图切换时不随之关闭（例如全局设置）。 */
  persistent?: boolean
}

export function showModal({ title, body, closeLabel = '关闭', persistent = false }: ModalOptions) {
  const previouslyFocused = document.activeElement
  const element = document.createElement('dialog')
  element.className = 'modal'
  const header = document.createElement('header')
  header.className = 'modal-header'
  const heading = document.createElement('h2')
  heading.id = `study-modal-title-${++modalId}`
  heading.textContent = title
  element.setAttribute('aria-labelledby', heading.id)
  const closeButton = iconButton('close', closeLabel)
  header.append(heading, closeButton)
  element.append(header, body)

  const close = (value = '') => element.close(value)
  let release: () => void = () => undefined
  const closed = new Promise<string>((resolve) => {
    element.addEventListener('close', () => {
      release()
      element.remove()
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus({ preventScroll: true })
      }
      resolve(element.returnValue)
    }, { once: true })
  })
  closeButton.addEventListener('click', () => close())
  let startedOutside = false
  element.addEventListener('pointerdown', (event) => { startedOutside = event.target === element })
  element.addEventListener('click', (event) => {
    if (!startedOutside || event.target !== element) return
    const rect = element.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
  })
  document.body.append(element)
  element.showModal()
  release = back.push({ id: heading.id, close: () => close(), dialog: true, persistent })
  return { element, close, closed }
}

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
}

export async function confirmDialog({ title, message, confirmLabel = '确认', cancelLabel = '取消' }: ConfirmOptions): Promise<boolean> {
  const body = document.createElement('div')
  const description = document.createElement('p')
  description.textContent = message
  const actions = document.createElement('footer')
  actions.className = 'modal-actions'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'btn-s ghost'
  cancel.textContent = cancelLabel
  cancel.autofocus = true
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.className = 'btn-s'
  confirm.textContent = confirmLabel
  actions.append(cancel, confirm)
  body.append(description, actions)
  const modal = showModal({ title, body })
  cancel.addEventListener('click', () => modal.close())
  confirm.addEventListener('click', () => modal.close('confirmed'))
  return (await modal.closed) === 'confirmed'
}
