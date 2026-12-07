/**
 * 播放本地 MP3，资源缺失或无法播放时使用所选语言的系统朗读。
 * 系统没有匹配的语音包时不朗读（避免用错误语种的声音误读），按语言每个会话只提示一次。
 */
import type { StudyBackend } from '../bridge/backend'
import { targetLanguage } from '../state/language'
import type { AudioRate } from '../state/store'
import { iconButton } from './icons'
import { showToast } from './toast'

export interface AudioRequest {
  text: string
  courseId?: string
  relativePath?: string | null
  url?: string | null
  lang?: string
}

export type AudioResult = 'mp3' | 'speech' | 'unavailable' | 'cancelled'

export interface PlaybackState {
  status: 'idle' | 'loading' | 'mp3' | 'speech' | 'paused'
  request: AudioRequest | null
  trigger: HTMLElement | null
}

export interface AudioPlayer {
  play(request: AudioRequest, trigger?: HTMLElement): Promise<AudioResult>
  stop(): void
  pause?(): void
  resume?(): Promise<void>
  setRate(rate: AudioRate): void
  getRate(): AudioRate
  getPlayback(): Readonly<PlaybackState>
  setLoop?(loop: boolean): void
  /** 0–1，同时作用于 MP3 与系统朗读。 */
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  /** 最近一次 'unavailable' 的原因：'voice' 表示缺少该语言的系统语音包（已单独提示）。 */
  unavailableReason(): 'voice' | 'speech' | null
  subscribe(listener: (state: Readonly<PlaybackState>) => void): () => void
}

export interface AudioPlayerOptions {
  rate?: AudioRate
  volume?: number
  muted?: boolean
  targetLang?: () => string
  /** 缺少语音包时的提示；默认使用 Toast。 */
  notify?: (message: string) => void
  /** 首次读取语音列表为空时，等待 voiceschanged 的最长毫秒数。 */
  voiceWaitMs?: number
}

const warnedLanguages = new Set<string>()

function languageName(lang: string): string {
  try { return new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(lang.split('-')[0] ?? lang) ?? lang }
  catch { return lang }
}

function clampVolume(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1
}

/** 语音列表常在首次调用时为空，等待 voiceschanged，最多 waitMs 毫秒。 */
function loadVoices(synth: SpeechSynthesis, waitMs: number): Promise<SpeechSynthesisVoice[]> {
  const voices = synth.getVoices()
  if (voices.length || typeof synth.addEventListener !== 'function' || waitMs <= 0) return Promise.resolve(voices)
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      synth.removeEventListener?.('voiceschanged', done)
      resolve(synth.getVoices())
    }
    const timer = setTimeout(done, waitMs)
    synth.addEventListener('voiceschanged', done)
  })
}

function audioSource(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value, document.baseURI)
    return ['https:', 'http:', 'asset:', 'tauri:', 'blob:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

export function createAudioPlayer(
  backend: Pick<StudyBackend, 'resolveAudioUrl'>,
  {
    rate: initialRate = 1.0, volume: initialVolume = 1, muted: initialMuted = false, targetLang,
    notify = (message) => { showToast(message, { kind: 'error' }) }, voiceWaitMs = 1000,
  }: AudioPlayerOptions = {},
): AudioPlayer {
  let rate = initialRate
  let volume = clampVolume(initialVolume)
  let muted = initialMuted
  let lastUnavailable: 'voice' | 'speech' | null = null
  let loop = false
  let pausedFrom: 'mp3' | 'speech' | null = null
  let restartFrame: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let state: PlaybackState = { status: 'idle', request: null, trigger: null }
  let media: HTMLAudioElement | null = null
  let utterance: SpeechSynthesisUtterance | null = null
  const listeners = new Set<(state: Readonly<PlaybackState>) => void>()

  function publish(next: PlaybackState) {
    state.trigger?.classList.remove('speaking')
    state = next
    if (state.status === 'mp3' || state.status === 'speech') state.trigger?.classList.add('speaking')
    for (const listener of listeners) listener(next)
  }

  function releaseMedia() {
    if (!media) return
    media.onended = null
    media.onerror = null
    media.pause()
    media.removeAttribute('src')
    media.load()
    media = null
  }

  function stop() {
    const wasSpeechPaused = pausedFrom === 'speech'
    pausedFrom = null
    generation++
    if (restartFrame !== undefined) clearTimeout(restartFrame)
    restartFrame = undefined
    releaseMedia()
    if (utterance) {
      utterance.onend = null
      utterance.onerror = null
      utterance = null
      globalThis.speechSynthesis?.cancel()
      if (wasSpeechPaused) globalThis.speechSynthesis?.resume?.()
    }
    if (state.status !== 'idle') publish({ status: 'idle', request: null, trigger: null })
  }

  const effectiveVolume = () => muted ? 0 : volume

  async function useSpeech(request: AudioRequest, trigger: HTMLElement | null, current: number): Promise<AudioResult> {
    if (current !== generation) return 'cancelled'
    const synth = globalThis.speechSynthesis
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined' || !request.text.trim()) {
      stop()
      lastUnavailable = 'speech'
      return 'unavailable'
    }
    const lang = targetLanguage(request.lang ?? targetLang?.())
    const voices = await loadVoices(synth, voiceWaitMs)
    if (current !== generation) return 'cancelled'
    const language = lang.toLowerCase()
    const prefix = language.split('-')[0]
    const voice = voices.find((item) => item.lang.toLowerCase().replace('_', '-') === language)
      ?? voices.find((item) => item.lang.toLowerCase().replace('_', '-').split('-')[0] === prefix)
    if (!voice) {
      stop()
      lastUnavailable = 'voice'
      if (!warnedLanguages.has(prefix ?? language)) {
        warnedLanguages.add(prefix ?? language)
        notify(`系统未安装〈${languageName(lang)}〉语音包，无法朗读；可在系统设置中添加该语言的文字转语音。`)
      }
      return 'unavailable'
    }
    try {
      const speech = new SpeechSynthesisUtterance(request.text)
      speech.lang = lang
      // 已确认存在匹配语音；个别环境不接受赋值时仅凭 lang 选择同一语种的语音。
      try { speech.voice = voice } catch { /* lang 已足够 */ }
      speech.rate = rate
      speech.volume = effectiveVolume()
      speech.onend = () => {
        if (current !== generation) return
        if (!loop) stop()
        else restartFrame = setTimeout(() => {
          if (current === generation && loop) void useSpeech(request, trigger, current)
          else if (current === generation) stop()
        }, 0)
      }
      speech.onerror = () => {
        if (current !== generation) return
        stop()
        if (trigger) showToast('系统朗读不可用', { kind: 'error' })
      }
      utterance = speech
      synth.speak(speech)
      if (current === generation) publish({ status: 'speech', request, trigger })
      return 'speech'
    } catch {
      stop()
      lastUnavailable = 'speech'
      return 'unavailable'
    }
  }

  async function play(request: AudioRequest, trigger: HTMLElement | null = null): Promise<AudioResult> {
    stop()
    lastUnavailable = null
    const current = generation
    publish({ status: 'loading', request, trigger })
    let url = audioSource(request.url)
    if (!url && request.courseId && request.relativePath) {
      try {
        url = audioSource(await backend.resolveAudioUrl(request.courseId, request.relativePath))
      } catch {
        // 播放能力和资源可用性由系统朗读路径继续判断。
      }
    }
    if (current !== generation) return 'cancelled'
    if (url && typeof Audio !== 'undefined') {
      const player = new Audio(url)
      media = player
      try {
        player.playbackRate = rate
        player.volume = effectiveVolume()
        player.loop = loop
        player.onended = () => { if (current === generation) stop() }
        await player.play()
        if (current !== generation) return 'cancelled'
        player.onerror = () => {
          if (current !== generation) return
          releaseMedia()
          void useSpeech(request, trigger, current).then((result) => {
            if (result === 'unavailable' && lastUnavailable !== 'voice' && trigger) showToast('音频和系统朗读均不可用', { kind: 'error' })
          })
        }
        publish({ status: 'mp3', request, trigger })
        return 'mp3'
      } catch {
        if (current !== generation) return 'cancelled'
        releaseMedia()
      }
    }
    return useSpeech(request, trigger, current)
  }

  function pause() {
    if (state.status !== 'mp3' && state.status !== 'speech') return
    pausedFrom = state.status
    if (pausedFrom === 'mp3') media?.pause()
    else globalThis.speechSynthesis?.pause?.()
    publish({ ...state, status: 'paused' })
  }

  async function resume() {
    const source = pausedFrom
    if (state.status !== 'paused' || !source) return
    const current = generation
    try {
      if (source === 'mp3') await media?.play()
      else globalThis.speechSynthesis?.resume?.()
      if (current === generation && state.status === 'paused') {
        pausedFrom = null
        publish({ ...state, status: source })
      }
    } catch { if (current === generation) stop() }
  }

  return {
    play,
    stop,
    pause,
    resume,
    setRate(nextRate) {
      rate = nextRate
      if (media) media.playbackRate = nextRate
    },
    getRate: () => rate,
    setLoop(next) { loop = next; if (media) media.loop = next },
    setVolume(next) {
      volume = clampVolume(next)
      if (media) media.volume = effectiveVolume()
    },
    setMuted(next) {
      muted = next
      if (media) media.volume = effectiveVolume()
    },
    unavailableReason: () => lastUnavailable,
    getPlayback: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** 为 `.meta` 的拆句轴配对时，传入 `className: 'play lead'`。 */
export function createPlayButton(
  player: AudioPlayer,
  request: AudioRequest,
  { className = 'say', label = '朗读', showLabel = false, onPlay }: {
    className?: string; label?: string; showLabel?: boolean; onPlay?: () => void
  } = {},
): HTMLButtonElement {
  const button = iconButton(className.includes('play') ? 'play' : 'volume', label)
  button.className = className
  if (showLabel) button.append(document.createTextNode(label))
  button.addEventListener('click', () => {
    if (player.getPlayback().trigger === button) {
      player.stop()
      return
    }
    onPlay?.()
    void player.play(request, button).then((result) => {
      if (result === 'unavailable' && player.unavailableReason() !== 'voice') showToast('音频和系统朗读均不可用', { kind: 'error' })
    })
  })
  return button
}
