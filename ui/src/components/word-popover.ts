/** 可点词形、词典详卡、原形导航及个人词条笔记。 */
import { asDictPack, audioPath, httpAudioUrl } from '../bridge/assets'
import type { StudyBackend } from '../bridge/backend'
import type { DictEntry, DictPack, VocabRow } from '../types/content'
import { createAnchoredPopover } from './anchored-popover'
import { createPlayButton, type AudioPlayer } from './audio-player'
import { el as node } from './dom'
import { inlineNote } from './inline-note'
import { matchesLanguage, targetLanguage } from '../state/language'
import { iconButton } from './icons'
import { createNotebookPopover } from './notebook-popover'

/** 意语词形：po'/be'/mo' 截略、连字符复合词、省音（l’ + acqua），并允许组合附加符（\p{M}）。 */
const italianToken = /(?<!\p{L})(?:po|be|mo)['’](?!\p{L})|(?:\p{Script=Latin}\p{M}*)+(?:-(?:\p{Script=Latin}\p{M}*)+)*(?:['’](?=\p{Script=Latin}))?/giu
const partsOfSpeech: Record<string, string> = {
  noun: '名词', verb: '动词', adj: '形容词', adv: '副词', pron: '代词', det: '限定词',
  article: '冠词', prep: '介词', conj: '连词', intj: '感叹词', num: '数词', contraction: '缩合词',
  phrase: '短语', name: '专名', particle: '小品词', prep_phrase: '介词短语', abbrev: '缩写',
}
const genders: Record<string, string> = { m: '阳性', f: '阴性', mf: '阳性／阴性', mp: '阳性复数', fp: '阴性复数' }

export function wordKey(word: string): string {
  return word.trim().normalize('NFC').replaceAll('’', "'").toLowerCase()
}

export interface WordContext {
  courseId: string
  moduleId: string
  targetLang?: string
  word?: string
  vocabulary?: readonly VocabRow[]
  dictionary?: DictPack | null
  dictionaryPacks?: readonly DictPack[]
}

interface WordPopoverOptions {
  backend: Pick<StudyBackend, 'getWordNote' | 'upsertWordNote' | 'loadCourseDict' | 'listDictPacks'
    | 'listNotebooks' | 'listNotebookItems' | 'createNotebook' | 'addToNotebook' | 'removeFromNotebook'>
  audioPlayer: AudioPlayer
  notebookPopover?: ReturnType<typeof createNotebookPopover>
}

function textButton(className: string, text: string, callback: () => void): HTMLButtonElement {
  const button = node('button', className, text)
  button.type = 'button'
  button.addEventListener('click', callback)
  return button
}

function glosses(values: readonly string[], lang: string): HTMLOListElement {
  const list = node('ol', 'wp-gl')
  list.lang = lang
  for (const value of values) list.append(node('li', '', value))
  return list
}

export function createWordPopover({ backend, audioPlayer, notebookPopover = createNotebookPopover(backend) }: WordPopoverOptions) {
  let pinned = false
  let position: { left: number; top: number } | null = null
  const positionKey = 'itpk.v1.wordPopoverPosition'
  try {
    const saved = JSON.parse(localStorage.getItem(positionKey) ?? 'null')
    if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) position = saved
  } catch { /* The popup can still use its anchor. */ }
  const popup = createAnchoredPopover('word-popover', '单词详情', () => pinned)
  popup.setPosition(position)
  let drag: { id: number; x: number; y: number } | null = null
  popup.element.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId || popup.isSheet) return
    popup.setPosition({ left: event.clientX - drag.x, top: event.clientY - drag.y })
    const rect = popup.element.getBoundingClientRect()
    position = { left: rect.left, top: rect.top }
  })
  function endDrag(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return
    drag = null
    popup.element.classList.remove('is-dragging')
    if (position) {
      try { localStorage.setItem(positionKey, JSON.stringify(position)) } catch { /* Keep it for this view. */ }
    }
  }
  popup.element.addEventListener('pointerup', endDrag)
  popup.element.addEventListener('pointercancel', endDrag)
  popup.element.addEventListener('lostpointercapture', endDrag)
  const indexed = new Map<string, DictEntry[]>()
  let context: WordContext | null = null
  let words: string[] = []
  let session = 0
  let renderId = 0
  let isLoading = false
  let dictionaryError = false

  function navigate(word: string) {
    notebookPopover.close(false)
    words.push(word)
    render()
    popup.element.focus({ preventScroll: true })
  }

  function goBack() {
    notebookPopover.close(false)
    words.pop()
    render()
    popup.element.focus({ preventScroll: true })
  }

  function linkedLemma(entry: DictEntry, key: string): string | undefined {
    return [entry.formOf, entry.lemma, entry.alternativeOf].find((lemma) => lemma && wordKey(lemma) !== key)
  }

  function entrySection(entry: DictEntry, key: string): HTMLElement {
    const section = node('div', 'wp-ent')
    const labels = [entry.pos && (partsOfSpeech[entry.pos] ?? entry.pos), entry.gender && (genders[entry.gender] ?? entry.gender)]
      .filter(Boolean)
    if (labels.length) section.append(node('div', 'wp-pos', labels.join(' · ')))
    const lemma = linkedLemma(entry, key)
    if (lemma) {
      const line = node('div', 'wp-forms')
      const jump = textButton('wp-jump', lemma, () => navigate(lemma))
      jump.lang = targetLanguage(context?.targetLang)
      line.append('原形 ', jump)
      const details = entry.formDescription || entry.formDescriptionEn
      if (details) line.append(` · ${details}`)
      section.append(line)
    }
    if (entry.zh?.length) section.append(glosses(entry.zh, 'zh'))
    if (entry.en?.length) section.append(glosses(entry.en, 'en'))
    if (entry.forms?.length) section.append(node('div', 'wp-forms', entry.forms.join(' · ')))
    if (entry.note) {
      const note = node('div', 'wp-forms')
      note.append(inlineNote(entry.note))
      section.append(note)
    }
    return section
  }

  function render() {
    const target = context
    const shown = words.at(-1)
    if (!target || !shown) return
    const key = wordKey(shown)
    const entries = indexed.get(key) ?? []
    const currentRender = ++renderId
    const language = targetLanguage(target.targetLang)
    const lemma = entries.map((entry) => linkedLemma(entry, key)).find(Boolean)
    const lemmaEntries = lemma ? indexed.get(wordKey(lemma)) ?? [] : []
    const exactVocab = target.vocabulary?.find((row) => [row.term, row.lemma].some((value) => wordKey(value) === key))
    const matchedVocab = exactVocab ?? target.vocabulary?.find((row) => lemma && wordKey(row.lemma) === wordKey(lemma))
    const wordAudio = audioPath(exactVocab?.audio) ?? entries.find((entry) => entry.audio)?.audio
    // 词形和原形可能有不同发音。原形音频仅在跳转到原形后使用。
    const remoteAudio = wordAudio ? httpAudioUrl(wordAudio) : null
    const play = createPlayButton(audioPlayer, {
      text: shown, courseId: target.courseId, lang: language,
      relativePath: remoteAudio ? null : wordAudio ?? null,
      url: remoteAudio,
    }, { label: `朗读 ${shown}` })
    const ipa = entries.find((entry) => entry.ipa)?.ipa
    const close = iconButton('close', '关闭单词卡')
    close.classList.add('wp-x')
    close.addEventListener('click', () => popup.close())
    const title = node('h2', 'wp-word', shown)
    title.lang = language
    const titleWrap = node('div', 'wp-word-wrap')
    titleWrap.append(title)
    if (ipa) titleWrap.append(node('span', 'wp-ipa', ipa))
    const header = node('header', 'wp-hd')
    const pin = textButton('btn-s ghost wp-pin', '📌 固定', () => {
      pinned = !pinned
      if (pinned) {
        const { left, top } = popup.element.getBoundingClientRect()
        popup.setPosition({ left, top })
      }
      pin.setAttribute('aria-pressed', String(pinned))
    })
    pin.setAttribute('aria-pressed', String(pinned))
    pin.title = '固定后点击其他单词不会关闭本卡'
    header.title = '按住标题栏可拖动'
    header.append(play, titleWrap, pin, close)
    header.addEventListener('pointerdown', (event) => {
      if (popup.isSheet || event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) return
      event.preventDefault()
      const rect = popup.element.getBoundingClientRect()
      drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top }
      popup.element.classList.add('is-dragging')
      popup.element.setPointerCapture(event.pointerId)
    })
    const children: HTMLElement[] = [header]
    const previous = words.at(-2)
    if (previous) children.push(textButton('wp-back', `← 返回 ${previous}`, goBack))

    const body = node('div', 'wp-body')
    const chinese = [...new Set(entries.flatMap((entry) => entry.zh ?? []))]
    const lemmaChinese = lemmaEntries.flatMap((entry) => entry.zh ?? [])
    if (matchedVocab?.zh) body.append(node('p', 'wp-vocab', `${matchedVocab.term} · ${matchedVocab.zh}`))
    if (entries.length) {
      for (const entry of entries) body.append(entrySection(entry, key))
      if (lemma && !chinese.length && lemmaChinese.length) {
        const preview = node('div', 'wp-ent')
        preview.append(node('div', 'wp-pos', `${lemma} · 原形释义`), glosses([...new Set(lemmaChinese)], 'zh'))
        body.append(preview)
      }
    } else if (isLoading || dictionaryError || !matchedVocab) {
      const message = isLoading ? '正在查词…' : dictionaryError ? '词典读取失败' : '离线词典未收录该词形'
      const status = node('p', 'wp-none', message)
      status.setAttribute('role', 'status')
      body.append(status)
    }
    children.push(body)

    // 等词典到齐后补充释义，避免在输入过程中替换编辑框。
    if (!isLoading) {
      const editor = createWordNoteEditor(backend, key, language, { id: `${popup.element.id}-note`, isCurrent: () => currentRender === renderId })
      const bookmark = textButton('btn-s ghost wp-nb', '收进本子', () => {
        const definitions = chinese.length ? chinese : matchedVocab?.zh ? [matchedVocab.zh] : lemmaChinese
        void notebookPopover.open(bookmark, {
          label: shown,
          targetLang: language,
          reference: {
            courseId: target.courseId, moduleId: target.moduleId, cardType: 'word', refId: key,
            meta: { word: shown, zh: definitions.join('；'), ipa: ipa ?? '', ...(lemma ? { lemma } : {}) },
          },
          onChange: (collected) => bookmark.dataset.collected = String(collected),
        })
      })
      editor.querySelector('.wp-ft')?.insertBefore(bookmark, editor.querySelector('[role=status]'))
      children.push(editor)
    }
    popup.content.replaceChildren(...children)
    popup.schedulePlacement()
  }

  async function open(anchor: HTMLElement, target: WordContext) {
    const shown = (target.word ?? anchor.textContent ?? '').trim()
    if (!shown) return
    if (popup.element.contains(audioPlayer.getPlayback().trigger)) audioPlayer.stop()
    if (!pinned && popup.anchor === anchor && words.length === 1) {
      popup.close()
      return
    }
    const reuse = pinned && !popup.element.hidden
    if (reuse) { notebookPopover.close(false); popup.retarget(anchor) }
    else popup.close(false)
    const current = ++session
    context = target
    words = [shown]
    indexed.clear()
    isLoading = true
    dictionaryError = false
    render()
    if (!reuse) popup.open(anchor, () => {
      pinned = false
      popup.setPosition(position)
      session++
      renderId++
      context = null
      notebookPopover.close(false)
    })

    const [course, installed] = await Promise.allSettled([
      target.dictionary === undefined ? backend.loadCourseDict(target.courseId) : target.dictionary,
      target.dictionaryPacks ?? backend.listDictPacks().then((items) => items.map(({ manifest }) => asDictPack(manifest)).filter((pack) => pack !== null)),
    ])
    if (current !== session) return
    const packs = new Map<string, DictPack>()
    if (course.status === 'fulfilled' && course.value
      && matchesLanguage(course.value.targetLang, targetLanguage(target.targetLang))) packs.set(course.value.packId, course.value)
    if (installed.status === 'fulfilled') {
      for (const pack of installed.value) {
        if (packs.has(pack.packId) || (pack.courseId && pack.courseId !== target.courseId)
          || !matchesLanguage(pack.targetLang, targetLanguage(target.targetLang))) continue
        packs.set(pack.packId, pack)
      }
    }
    for (const pack of packs.values()) {
      for (const entry of pack.entries) {
        const key = wordKey(entry.word)
        const entries = indexed.get(key)
        if (entries) entries.push(entry)
        else indexed.set(key, [entry])
      }
    }
    dictionaryError = course.status === 'rejected' || installed.status === 'rejected'
    isLoading = false
    render()
  }

  return { element: popup.element, open, close: popup.close, get pinned() { return pinned } }
}

export interface WordToken {
  text: string
  isWord: boolean
}

/** 统一分词：意语走专用正则（含 \p{M}），其他语言走 Intl.Segmenter；所有 token 拼接后等于原文。 */
export function splitTokens(text: string, lang?: string): WordToken[] {
  const language = targetLanguage(lang)
  const tokens: WordToken[] = []
  if (!language.startsWith('it') && typeof Intl.Segmenter === 'function') {
    for (const { segment, isWordLike } of new Intl.Segmenter(language, { granularity: 'word' }).segment(text)) {
      const last = tokens.at(-1)
      if (!isWordLike && last && !last.isWord) last.text += segment
      else tokens.push({ text: segment, isWord: !!isWordLike })
    }
    return tokens
  }
  let offset = 0
  for (const match of text.matchAll(italianToken)) {
    if (match.index > offset) tokens.push({ text: text.slice(offset, match.index), isWord: false })
    tokens.push({ text: match[0], isWord: true })
    offset = match.index + match[0].length
  }
  if (offset < text.length) tokens.push({ text: text.slice(offset), isWord: false })
  return tokens
}

export type RenderWordsContext = Omit<WordContext, 'word'> & {
  popover: Pick<ReturnType<typeof createWordPopover>, 'open'>
}

/** 将句子切成可键盘访问的单词按钮，保留标点与空格。 */
export function renderWords(target: HTMLElement, text: string, { popover, ...context }: RenderWordsContext): void {
  const fragment = document.createDocumentFragment()
  const language = targetLanguage(context.targetLang)
  for (const token of splitTokens(text, language)) {
    if (!token.isWord) {
      fragment.append(token.text)
      continue
    }
    const word = token.text
    const button = node('button', 'w word-trigger', word)
    button.type = 'button'
    button.lang = language
    button.setAttribute('aria-haspopup', 'dialog')
    button.setAttribute('aria-expanded', 'false')
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      void popover.open(button, { ...context, word })
    })
    fragment.append(button)
  }
  target.lang = language
  target.replaceChildren(fragment)
}

/** @deprecated 临时兼容：UI-3 改用 renderWords(target, text, { ...context, popover }) 后删除。 */
export function renderItalianWords(
  container: HTMLElement, text: string,
  popover: Pick<ReturnType<typeof createWordPopover>, 'open'>, context: Omit<WordContext, 'word'>,
): void {
  renderWords(container, text, { ...context, popover })
}

let noteEditorId = 0

/** 单词笔记编辑器（单词浮窗与词典页共用）：读取、保存并显示状态；`.wp-ft` 可追加其他按钮。 */
export function createWordNoteEditor(
  backend: Pick<StudyBackend, 'getWordNote' | 'upsertWordNote'>, entryKey: string, lang: string,
  { id = `word-note-${++noteEditorId}`, isCurrent = () => true }: { id?: string; isCurrent?: () => boolean } = {},
): HTMLFormElement {
  const language = targetLanguage(lang)
  const key = wordKey(entryKey)
  const editor = node('form', 'wp-note')
  const label = node('label', '', '我的笔记')
  const input = node('textarea', 'note-ta')
  input.rows = 2
  input.id = id
  label.htmlFor = input.id
  const footer = node('div', 'wp-ft')
  const save = node('button', 'btn-s ghost', '保存笔记')
  save.type = 'submit'
  const status = node('span', 'wp-status')
  status.setAttribute('role', 'status')
  footer.append(save, status)
  editor.append(label, input, footer)
  input.disabled = save.disabled = true
  void backend.getWordNote(language, key).then((note) => {
    if (!isCurrent()) return
    input.value = note ?? ''
    input.disabled = save.disabled = false
  }, () => { if (isCurrent()) status.textContent = '笔记读取失败' })
  editor.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (save.disabled) return
    input.disabled = save.disabled = true
    status.textContent = ''
    try {
      await backend.upsertWordNote(language, key, input.value, Date.now())
      status.textContent = '已保存'
    } catch {
      status.textContent = '保存失败，请重试'
    } finally {
      input.disabled = save.disabled = false
    }
  })
  return editor
}
