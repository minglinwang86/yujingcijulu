/** 用统一后端编辑一张卡在各学习本中的收录关系；锚定浮窗在 compact 下为底部抽屉，关闭经返回栈。 */
import type { AppStore } from '../state/store'
import { targetLanguage } from '../state/language'
import { notebookDisplayName, normalizeNotebookMode, STREAM_BOOK_PREFIX } from '../state/learning-preferences'
import { visibleNotebooks } from '../state/flashcard-decks'
import type { StudyBackend } from '../bridge/backend'
import { cardIdFor, normalizeCardRef, notebookAccepts, type CardRef, type Notebook, type NotebookMode } from '../types/srs'
import { createAnchoredPopover } from './anchored-popover'
import { iconButton } from './icons'

const modeLabels: Record<NotebookMode, string> = { mixed: '混合本', word: '纯词本', sentence: '句子本' }

export interface NotebookPopoverItem {
  reference: CardRef
  label?: string
  targetLang?: string
  onChange?: (inAnyNotebook: boolean) => void
}

export function createNotebookPopover(backend: Pick<StudyBackend,
  'listNotebooks' | 'listNotebookItems' | 'createNotebook' | 'addToNotebook' | 'removeFromNotebook'>, store?: AppStore) {
  const popup = createAnchoredPopover('notebook-popover', '收进本子')
  const heading = document.createElement('h2')
  heading.textContent = '收进本子'
  const closeButton = iconButton('close', '关闭学习本选择')
  closeButton.classList.add('nbp-x')
  closeButton.addEventListener('click', () => popup.close())
  const header = document.createElement('header')
  header.className = 'nbp-hd'
  header.append(heading, closeButton)

  const label = document.createElement('p')
  label.className = 'nbp-what'
  label.lang = 'it'
  const list = document.createElement('div')
  list.className = 'nbp-list'
  const error = document.createElement('p')
  error.className = 'form-error'
  error.setAttribute('role', 'alert')
  error.hidden = true

  const form = document.createElement('form')
  form.className = 'nbp-new'
  const name = document.createElement('input')
  name.className = 'txt'
  name.placeholder = '新本子名称'
  name.setAttribute('aria-label', name.placeholder)
  name.required = true
  const actions = document.createElement('div')
  actions.className = 'nbp-new-actions'
  const mode = document.createElement('select')
  mode.className = 'sel'
  mode.setAttribute('aria-label', '学习本模式')
  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.className = 'btn-s'
  submit.textContent = '新建并收入'
  actions.append(mode, submit)
  form.append(name, actions)
  popup.content.append(header, label, list, error, form)

  let generation = 0
  let item: NotebookPopoverItem | null = null
  let created: Notebook | null = null

  function showError(message = '') {
    error.textContent = message
    error.hidden = message.length === 0
    popup.schedulePlacement()
  }

  function showStatus(message: string) {
    const status = document.createElement('p')
    status.className = 'nbp-empty'
    status.setAttribute('role', 'status')
    status.textContent = message
    list.replaceChildren(status)
    popup.schedulePlacement()
  }

  function notifyMembership(target: NotebookPopoverItem) {
    target.onChange?.(list.querySelector('input:checked') !== null)
  }

  async function loadNotebooks(target: NotebookPopoverItem, current: number) {
    const reference = target.reference
    const cardId = cardIdFor(normalizeCardRef(reference))
    const raw = await backend.listNotebooks()
    const books = (store ? visibleNotebooks(store, raw, target.targetLang ?? store.getState().settings.targetLang)
      : raw.filter((book) => !book.name.startsWith(STREAM_BOOK_PREFIX)).map((book) =>
        ({ ...book, name: notebookDisplayName(book.name), mode: normalizeNotebookMode(book.mode) })))
      .filter((book) => notebookAccepts(book, reference))
    const memberships = await Promise.all(books.map(async (book) => (await backend.listNotebookItems(book.notebookId))
      .some((card) => card.cardId === cardId)))
    if (current !== generation) return
    if (!books.length) showStatus('还没有适用的学习本')
    else {
      const options = books.map((book, index) => {
        const row = document.createElement('label')
        row.className = 'nbp-row'
        const check = document.createElement('input')
        check.type = 'checkbox'
        check.checked = memberships[index] === true
        check.addEventListener('change', async () => {
          const add = check.checked
          check.disabled = true
          showError()
          try {
            if (add) await backend.addToNotebook(book.notebookId, reference, Date.now())
            else await backend.removeFromNotebook(book.notebookId, cardId)
            if (current === generation) notifyMembership(target)
          } catch {
            check.checked = !add
            if (current === generation) showError('收录状态保存失败，请重试。')
          } finally {
            check.disabled = false
          }
        })
        const title = document.createElement('span')
        title.className = 'nbp-name'
        title.textContent = book.name
        const tag = document.createElement('span')
        tag.className = 'nbp-mode'
        tag.textContent = modeLabels[normalizeNotebookMode(book.mode)]
        row.append(check, title, tag)
        return row
      })
      list.replaceChildren(...options)
    }
    popup.schedulePlacement()
    notifyMembership(target)
  }

  async function refresh(target: NotebookPopoverItem, current: number) {
    try {
      await loadNotebooks(target, current)
    } catch {
      if (current === generation) showStatus('学习本列表读取失败，重新打开可重试。')
    }
  }

  async function open(anchor: HTMLElement, target: NotebookPopoverItem) {
    if (popup.anchor === anchor) {
      popup.close()
      return
    }
    popup.close(false)
    const current = ++generation
    item = target
    created = null
    label.textContent = target.label ?? target.reference.refId
    label.lang = targetLanguage(target.targetLang ?? store?.getState().settings.targetLang)
    name.value = ''
    name.disabled = mode.disabled = submit.disabled = false
    const modes: NotebookMode[] = ['mixed']
    if (target.reference.cardType !== 'group') modes.push(target.reference.cardType)
    mode.replaceChildren(...modes.map((value) => new Option(modeLabels[value], value)))
    showError()
    showStatus('正在加载学习本…')
    popup.open(anchor, () => { generation++; item = null })
    await refresh(target, current)
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const target = item
    const title = name.value.trim()
    if (!target || !title || submit.disabled) return
    const current = generation
    const selected = mode.value as NotebookMode
    name.disabled = mode.disabled = submit.disabled = true
    showError()
    let book = created?.name === title && created.mode === selected ? created : null
    try {
      if (!book) {
        book = await backend.createNotebook(title, selected, null)
        store?.learning.updateBook(book.notebookId, { lang: label.lang })
      }
      if (current === generation) created = book
      await backend.addToNotebook(book.notebookId, target.reference, Date.now())
      if (current !== generation) return
      name.value = ''
      created = null
    } catch {
      if (current === generation) showError(book ? '本子已新建，卡片收入失败，可重试收入。' : '新建学习本失败，请重试。')
    } finally {
      if (current === generation) {
        await refresh(target, current)
        if (current === generation) name.disabled = mode.disabled = submit.disabled = false
      }
    }
  })

  return { element: popup.element, open, close: popup.close }
}
