/** 单句拆句面板。更换句子或全局默认时应用新默认，其余时候保留单句开关；传入 store 时由组件自行订阅默认值。 */
import type { AppStore } from '../state/store'
import type { SentenceData } from '../types/content'
import { iconButton } from './icons'

let breakdownId = 0

export function createBreakdownPanel(store?: Pick<AppStore, 'getState' | 'subscribe'>) {
  const element = document.createElement('section')
  element.id = `study-breakdown-${++breakdownId}`
  element.className = 'bd'
  element.setAttribute('aria-label', '拆句语法')
  const inner = document.createElement('div')
  inner.className = 'bd-in'
  const chunks = document.createElement('div')
  chunks.className = 'chunks'
  inner.append(chunks)
  element.append(inner)

  const toggleButton = iconButton('more', '拆句语法')
  toggleButton.className = 'cbtn more lead'
  toggleButton.setAttribute('aria-controls', element.id)
  let defaultOpen = store?.getState().settings.breakdownDefaultOpen ?? false
  let opened = false
  let sentenceId: string | null = null

  function setOpen(next: boolean) {
    opened = next && chunks.childElementCount > 0
    element.classList.toggle('open', opened)
    inner.inert = !opened
    inner.setAttribute('aria-hidden', String(!opened))
    toggleButton.setAttribute('aria-expanded', String(opened))
    toggleButton.title = opened ? '收起拆句语法' : '展开拆句语法'
    toggleButton.setAttribute('aria-label', toggleButton.title)
  }

  function setDefaultOpen(next: boolean) {
    if (defaultOpen === next) return
    defaultOpen = next
    setOpen(next)
  }

  function setSentence(sentence: Pick<SentenceData, 'id' | 'breakdown'> | null) {
    const changed = sentenceId !== (sentence?.id ?? null)
    sentenceId = sentence?.id ?? null
    const nodes = (sentence?.breakdown ?? []).map(({ text, note }) => {
      const chunk = document.createElement('div')
      chunk.className = 'chunk'
      const italian = document.createElement('div')
      italian.className = 'ct'
      italian.lang = 'it'
      italian.textContent = text
      const explanation = document.createElement('div')
      explanation.className = 'cn'
      explanation.textContent = note
      chunk.append(italian, explanation)
      return chunk
    })
    chunks.replaceChildren(...nodes)
    element.hidden = nodes.length === 0
    toggleButton.disabled = element.hidden
    setOpen(changed ? defaultOpen : opened)
  }

  toggleButton.addEventListener('click', () => setOpen(!opened))
  const unsubscribe = store?.subscribe((snapshot) => setDefaultOpen(snapshot.settings.breakdownDefaultOpen))
  setSentence(null)
  return { element, toggleButton, setSentence, setDefaultOpen, setOpen, destroy() {
    unsubscribe?.()
    element.remove()
    toggleButton.remove()
  } }
}
