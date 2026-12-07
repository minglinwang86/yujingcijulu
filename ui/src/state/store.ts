/** Observable navigation, preferences, and in-memory asset caches. */
import { asCourseManifest, asDictPack, asGrammarBook } from '../bridge/assets';
import type { StudyBackend } from '../bridge/backend';
import { defaultStorage } from '../bridge/web-storage';
import type { StorageAdapter } from '../bridge/web-storage';
import type { CourseManifest, DictPack, GrammarBook, ModuleData, PhrasePack, WordbookPack } from '../types/content';
import type { Package } from '../types/srs';
import { DEFAULT_TARGET_LANG, languageOptions, matchesLanguage, targetLanguage } from './language';
import type { TocLevel } from './language';
import { LearningPreferences, isVocabularyCourse } from './learning-preferences';
import { StudyProgress } from './study-progress';

export const VIEWS = ['dict', 'courses', 'study', 'review', 'notebooks', 'grammar'] as const;
export type View = (typeof VIEWS)[number];
export const VIEW_TITLES: Readonly<Record<View, string>> = {
  dict: '词典', courses: '课程库', study: '精读', review: '闪卡', notebooks: '学习本', grammar: '语法书',
};
export const AUDIO_RATES = [0.75, 0.85, 1.0, 1.15] as const;
export type AudioRate = (typeof AUDIO_RATES)[number];
export type Theme = 'auto' | 'light' | 'dark';

export const CARD_DENSITIES = ['compact', 'comfortable'] as const;
export type CardDensity = (typeof CARD_DENSITIES)[number];
export const READER_BARS = ['hidden', 'basic', 'extended'] as const;
export type ReaderBar = (typeof READER_BARS)[number];
export const CARD_DIRECTIONS = ['recall', 'recognize', 'listen'] as const;
export type CardDirection = (typeof CARD_DIRECTIONS)[number];
export const AUTO_PLAY_MODES = ['off', 'front', 'back', 'both'] as const;
export type AutoPlay = (typeof AUTO_PLAY_MODES)[number];
export const RATING_MODES = [2, 4] as const;
export type RatingMode = (typeof RATING_MODES)[number];
export const GROUP_LAYOUTS = ['paged', 'focus'] as const;
export type GroupLayout = (typeof GROUP_LAYOUTS)[number];
/** 音量步进 0.05。 */
export const AUDIO_VOLUME_STEP = 0.05;

/** UiSettings v2：沿用 SETTINGS_KEY，validatedSettings 逐字段兜底，向后兼容 v1 数据。 */
export interface UiSettings {
  theme: Theme;
  targetLang: string;
  startView: View;
  audioRate: AudioRate;
  audioVolume: number;
  audioMuted: boolean;
  cardDensity: CardDensity;
  readerBar: ReaderBar;
  breakdownDefaultOpen: boolean;
  showChinese: boolean;
  showNotes: boolean;
  tocExpandLevel: TocLevel;
  vocabCollapsed: boolean;
  autoReadOnStep: boolean;
  cardDirection: CardDirection;
  autoPlay: AutoPlay;
  ratingMode: RatingMode;
  showIntervals: boolean;
  groupLayout: GroupLayout;
}

/**
 * 临时兼容（UI-2 改写 study-view 后删除）：旧精读浮岛仍读写已删除的 `playbackStep`。
 * 读取恒为 'scene'，写入被忽略，不会持久化。
 */
export interface LegacySettings {
  /** @deprecated V0.2 已删除，« » 固定按场景跳。 */
  readonly playbackStep: 'scene';
}
export type SettingsPatch = Partial<UiSettings> & { /** @deprecated 被忽略 */ playbackStep?: 'scene' | 'module' };

export const SETTINGS_KEY = 'itpk.ui.settings.v1';
export const DEFAULT_SETTINGS: Readonly<UiSettings> = {
  theme: 'auto', targetLang: DEFAULT_TARGET_LANG, startView: 'dict',
  audioRate: 1.0, audioVolume: 1, audioMuted: false,
  cardDensity: 'compact', readerBar: 'basic',
  breakdownDefaultOpen: false, showChinese: true, showNotes: true,
  tocExpandLevel: 2, vocabCollapsed: false, autoReadOnStep: true,
  cardDirection: 'recall', autoPlay: 'back', ratingMode: 4, showIntervals: true, groupLayout: 'paged',
};

export interface AppCache {
  readonly courses: ReadonlyMap<string, Package<CourseManifest>>;
  readonly modules: ReadonlyMap<string, ModuleData>;
  readonly grammarBooks: ReadonlyMap<string, Package<GrammarBook>>;
  readonly dictPacks: ReadonlyMap<string, Package<DictPack>>;
  readonly wordbookPacks: ReadonlyMap<string, WordbookPack>;
  readonly phrasePacks: ReadonlyMap<string, PhrasePack>;
  readonly courseDicts: ReadonlyMap<string, DictPack | null>;
}

export interface AppState {
  readonly activeView: View;
  readonly activeCourseId: string | null;
  readonly activeModuleId: string | null;
  readonly activeSceneId: string | null;
  readonly settings: Readonly<UiSettings> & LegacySettings;
  readonly cache: AppCache;
}

type Listener = (state: AppState, previous: AppState) => void;

function oneOf<T>(values: readonly T[], value: unknown, fallback: T): T {
  return values.includes(value as T) ? value as T : fallback;
}

function volumeOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS.audioVolume;
  const clamped = Math.min(1, Math.max(0, value));
  return Math.round(clamped / AUDIO_VOLUME_STEP) * AUDIO_VOLUME_STEP;
}

export function validatedSettings(value: unknown): UiSettings {
  const candidate = (value && typeof value === 'object' ? value : {}) as Record<keyof UiSettings, unknown>;
  const bool = (key: keyof UiSettings, fallback: boolean) => typeof candidate[key] === 'boolean' ? candidate[key] as boolean : fallback;
  return {
    theme: oneOf<Theme>(['auto', 'light', 'dark'], candidate.theme, 'auto'),
    targetLang: targetLanguage(candidate.targetLang),
    startView: oneOf<View>(VIEWS, candidate.startView, DEFAULT_SETTINGS.startView),
    audioRate: oneOf<AudioRate>(AUDIO_RATES, candidate.audioRate, 1),
    audioVolume: Number(volumeOf(candidate.audioVolume).toFixed(2)),
    audioMuted: bool('audioMuted', false),
    cardDensity: oneOf(CARD_DENSITIES, candidate.cardDensity, DEFAULT_SETTINGS.cardDensity),
    readerBar: oneOf(READER_BARS, candidate.readerBar, DEFAULT_SETTINGS.readerBar),
    breakdownDefaultOpen: bool('breakdownDefaultOpen', false),
    showChinese: bool('showChinese', true),
    showNotes: bool('showNotes', true),
    tocExpandLevel: oneOf<TocLevel>([1, 2, 3], candidate.tocExpandLevel, 2),
    vocabCollapsed: candidate.vocabCollapsed === true,
    autoReadOnStep: candidate.autoReadOnStep !== false,
    cardDirection: oneOf(CARD_DIRECTIONS, candidate.cardDirection, DEFAULT_SETTINGS.cardDirection),
    autoPlay: oneOf(AUTO_PLAY_MODES, candidate.autoPlay, DEFAULT_SETTINGS.autoPlay),
    ratingMode: oneOf(RATING_MODES, candidate.ratingMode, DEFAULT_SETTINGS.ratingMode),
    showIntervals: bool('showIntervals', true),
    groupLayout: oneOf(GROUP_LAYOUTS, candidate.groupLayout, DEFAULT_SETTINGS.groupLayout),
  };
}

/** 状态快照附带只读的 playbackStep 兼容字段（不可枚举，不参与序列化）。 */
function snapshotSettings(settings: UiSettings): Readonly<UiSettings> & LegacySettings {
  return Object.defineProperty({ ...settings }, 'playbackStep', { value: 'scene', enumerable: false }) as UiSettings & LegacySettings;
}

export function moduleCacheKey(courseId: string, moduleId: string): string {
  return JSON.stringify([courseId, moduleId]);
}

export class AppStore {
  #state: AppState;
  #listeners = new Set<Listener>();
  #moduleLoads = new Map<string, Promise<ModuleData>>();
  #dictLoads = new Map<string, Promise<DictPack | null>>();
  #wordbookLoads = new Map<string, Promise<WordbookPack[]>>();
  #phraseLoads = new Map<string, Promise<PhrasePack[]>>();
  readonly learning: LearningPreferences;
  readonly studyProgress: StudyProgress;

  constructor(private readonly storage: StorageAdapter = defaultStorage()) {
    this.learning = new LearningPreferences(storage);
    this.studyProgress = new StudyProgress(storage);
    let settings: UiSettings = { ...DEFAULT_SETTINGS };
    try {
      settings = validatedSettings(JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}'));
    } catch { /* Malformed preferences fall back field-by-field on the next save. */ }
    this.#state = {
      activeView: settings.startView, activeCourseId: null, activeModuleId: null, activeSceneId: null,
      settings: snapshotSettings(settings),
      cache: {
        courses: new Map(), modules: new Map(), grammarBooks: new Map(), dictPacks: new Map(),
        wordbookPacks: new Map(), phrasePacks: new Map(), courseDicts: new Map(),
      },
    };
  }

  getState(): AppState {
    return this.#state;
  }

  availableCourses(): CourseManifest[] {
    const { cache, settings } = this.#state;
    return [...cache.courses.values()].map(({ manifest }) => manifest)
      .filter((course) => !isVocabularyCourse(course.courseId) && matchesLanguage(course.targetLang, settings.targetLang));
  }

  availableGrammarBooks(): GrammarBook[] {
    return [...this.#state.cache.grammarBooks.values()].map(({ manifest }) => manifest)
      .filter((book) => matchesLanguage(book.targetLang, this.#state.settings.targetLang));
  }

  availableDictPacks(): DictPack[] {
    const { cache, settings } = this.#state;
    return [...cache.dictPacks.values()].map(({ manifest }) => manifest)
      .filter((pack) => matchesLanguage(pack.targetLang, settings.targetLang));
  }

  languageOptions(): [string, string][] {
    const { cache, settings } = this.#state;
    return languageOptions([settings.targetLang, ...[...cache.courses.values(), ...cache.grammarBooks.values(),
      ...cache.dictPacks.values()].map(({ manifest }) => manifest.targetLang),
      ...[...cache.wordbookPacks.values()].map((pack) => pack.targetLang)]);
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #publish(patch: Partial<AppState>): void {
    const previous = this.#state;
    this.#state = { ...previous, ...patch };
    for (const listener of [...this.#listeners]) listener(this.#state, previous);
  }

  #cache(patch: Partial<AppCache>): void {
    this.#publish({ cache: { ...this.#state.cache, ...patch } });
  }

  setActiveView(view: View): void {
    if (view !== this.#state.activeView) this.#publish({ activeView: view });
  }

  setActiveCourse(courseId: string | null): void {
    if (courseId !== this.#state.activeCourseId) {
      this.#publish({ activeCourseId: courseId, activeModuleId: null, activeSceneId: null });
    }
  }

  setActiveModule(moduleId: string | null): void {
    if (moduleId !== this.#state.activeModuleId) this.#publish({ activeModuleId: moduleId, activeSceneId: null });
  }

  setActiveScene(sceneId: string | null): void {
    if (sceneId !== this.#state.activeSceneId) this.#publish({ activeSceneId: sceneId });
  }

  updateSettings(patch: SettingsPatch): void {
    const { playbackStep: _ignored, ...fields } = patch;
    const validated = validatedSettings({ ...this.#state.settings, ...fields });
    this.storage.setItem(SETTINGS_KEY, JSON.stringify(validated));
    const settings = snapshotSettings(validated);
    if (settings.targetLang === this.#state.settings.targetLang) this.#publish({ settings });
    else this.#publish({ settings, activeCourseId: null, activeModuleId: null, activeSceneId: null });
  }

  async refreshCourses(backend: Pick<StudyBackend, 'listCourses'>) {
    const packages = await backend.listCourses();
    const courses = new Map<string, Package<CourseManifest>>();
    for (const { manifest, installedAt } of packages) {
      const course = asCourseManifest(manifest);
      if (course) courses.set(course.courseId, { manifest: course, installedAt });
    }
    const available = [...courses.values()].map(({ manifest }) => manifest)
      .filter((course) => !isVocabularyCourse(course.courseId) && matchesLanguage(course.targetLang, this.#state.settings.targetLang));
    const previous = this.#state.activeCourseId;
    const active = available.some((course) => course.courseId === previous) ? previous : available[0]?.courseId ?? null;
    this.#publish({ cache: { ...this.#state.cache, courses }, activeCourseId: active,
      ...(active === previous ? {} : { activeModuleId: null, activeSceneId: null }) });
    return courses;
  }

  async refreshGrammarBooks(backend: Pick<StudyBackend, 'listGrammarBooks'>) {
    const books = await backend.listGrammarBooks();
    const grammarBooks = new Map<string, Package<GrammarBook>>();
    for (const { manifest, installedAt } of books) {
      const book = asGrammarBook(manifest);
      if (book) grammarBooks.set(book.bookId, { manifest: book, installedAt });
    }
    this.#cache({ grammarBooks });
    return grammarBooks;
  }

  async refreshDictPacks(backend: Pick<StudyBackend, 'listDictPacks'>) {
    const packages = await backend.listDictPacks();
    const dictPacks = new Map<string, Package<DictPack>>();
    for (const { manifest, installedAt } of packages) {
      const pack = asDictPack(manifest);
      if (pack) dictPacks.set(pack.packId, { manifest: pack, installedAt });
    }
    this.#cache({ dictPacks });
    return dictPacks;
  }

  async loadWordbooks(backend: Pick<StudyBackend, 'loadDefaultWordbooks'>, lang?: string): Promise<WordbookPack[]> {
    const key = lang ?? '*';
    const pending = this.#wordbookLoads.get(key);
    if (pending) return pending;
    const request = backend.loadDefaultWordbooks(lang).then((packs) => {
      const merged = new Map(this.#state.cache.wordbookPacks);
      for (const pack of packs) merged.set(JSON.stringify([pack.targetLang, pack.packId]), pack);
      if (packs.length) this.#cache({ wordbookPacks: merged });
      else this.#wordbookLoads.delete(key);
      return packs;
    }, (error) => {
      this.#wordbookLoads.delete(key);
      throw error;
    });
    this.#wordbookLoads.set(key, request);
    return request;
  }

  /** 短语包（每个分组建一个闪卡卡组）；写法与 loadWordbooks 相同，按语言去重缓存。 */
  async loadPhrasePacks(backend: Pick<StudyBackend, 'loadDefaultPhrases'>, lang?: string): Promise<PhrasePack[]> {
    const key = lang ?? '*';
    const pending = this.#phraseLoads.get(key);
    if (pending) return pending;
    const request = backend.loadDefaultPhrases(lang).then((packs) => {
      const merged = new Map(this.#state.cache.phrasePacks);
      for (const pack of packs) merged.set(JSON.stringify([pack.targetLang, pack.packId]), pack);
      if (packs.length) this.#cache({ phrasePacks: merged });
      else this.#phraseLoads.delete(key);
      return packs;
    }, (error) => {
      this.#phraseLoads.delete(key);
      throw error;
    });
    this.#phraseLoads.set(key, request);
    return request;
  }

  async loadModule(backend: Pick<StudyBackend, 'loadModuleData'>, courseId: string, moduleId: string): Promise<ModuleData> {
    const key = moduleCacheKey(courseId, moduleId);
    const cached = this.#state.cache.modules.get(key);
    if (cached) return cached;
    const pending = this.#moduleLoads.get(key);
    if (pending) return pending;
    const request = backend.loadModuleData(courseId, moduleId).then((module) => {
      if (this.#moduleLoads.get(key) === request) {
        this.#cache({ modules: new Map(this.#state.cache.modules).set(key, module) });
      }
      return module;
    }).finally(() => {
      if (this.#moduleLoads.get(key) === request) this.#moduleLoads.delete(key);
    });
    this.#moduleLoads.set(key, request);
    return request;
  }

  async loadCourseDict(backend: Pick<StudyBackend, 'loadCourseDict'>, courseId: string): Promise<DictPack | null> {
    const cached = this.#state.cache.courseDicts.get(courseId);
    if (cached !== undefined) return cached;
    const pending = this.#dictLoads.get(courseId);
    if (pending) return pending;
    const request = backend.loadCourseDict(courseId).then((dict) => {
      if (this.#dictLoads.get(courseId) === request) {
        this.#cache({ courseDicts: new Map(this.#state.cache.courseDicts).set(courseId, dict) });
      }
      return dict;
    }).finally(() => {
      if (this.#dictLoads.get(courseId) === request) this.#dictLoads.delete(courseId);
    });
    this.#dictLoads.set(courseId, request);
    return request;
  }

  invalidateCourseAssets(courseId: string): void {
    const matchesCourse = (key: string) => key.startsWith(`[${JSON.stringify(courseId)},`);
    const modules = new Map([...this.#state.cache.modules].filter(([key]) => !matchesCourse(key)));
    const courseDicts = new Map(this.#state.cache.courseDicts);
    courseDicts.delete(courseId);
    this.#dictLoads.delete(courseId);
    for (const key of this.#moduleLoads.keys()) {
      if (matchesCourse(key)) this.#moduleLoads.delete(key);
    }
    this.#cache({ modules, courseDicts });
  }
}

export function createStore(storage?: StorageAdapter): AppStore {
  return new AppStore(storage);
}
