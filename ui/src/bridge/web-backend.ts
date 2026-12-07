/** Browser StudyService using atomic localStorage snapshots and deterministic FSRS-6. */
import type { DictPack, ModuleData, PhrasePack, WordbookPack } from '../types/content';
import {
  CARD_TYPES, LEGACY_COURSE_ID, NOTEBOOK_MODES, RATINGS, cardIdFor, normalizeCardRef, notebookAccepts, sentenceRef,
} from '../types/srs';
import type {
  Card, CardRef, ChapterState, GroupInput, IndexedSentenceInput, IntervalPreviews, JsonValue, LinkedSentence,
  Notebook, NotebookMode, Package, QueueFilter, Rating, SrsParamsPatch, Timestamp,
} from '../types/srs';
import {
  BUILTIN_GRAMMAR_PATH, COURSE_DICT_FILE, COURSE_MANIFEST_FILE, asCourseManifest, asDictPack, asGrammarBook,
  asModuleData, courseAssetPath, fetchAssetJson, isRecord, parseWordbookPacks, webAudioUrl,
} from './assets';
import type { StudyBackend } from './backend';
import { parsePhrasePacks } from './backend';
import { DAY, checkTime, schedule, validateParams } from './fsrs';
import { compareText, dueQueue, groupProgress, isPassed, passIndex, refreshGroup, refreshModuleGroups, setPass, studyStats } from './web-scheduling';
import { DEFAULT_PARAMS, STORAGE_KEY, defaultStorage, exportBackup, importBackup, readState, writeState } from './web-storage';
import type { StorageAdapter, WebState } from './web-storage';

export { createMemoryStorage } from './web-storage';
export type { StorageAdapter } from './web-storage';

export interface WebBackendOptions {
  storage?: StorageAdapter;
  fetch?: typeof fetch;
  now?: () => Timestamp;
  bootstrap?: boolean;
  baseUrl?: string;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`Missing or invalid ${label}`);
  return value;
}

function identifier(value: unknown, label: string): string {
  const id = requiredText(value, label);
  if (!/^[\w.-]+$/.test(id)) throw new TypeError(`Invalid ${label}: ${id}`);
  return id;
}

function packageId(entry: Package, idKey: string): string {
  return isRecord(entry.manifest) ? String(entry.manifest[idKey]) : '';
}

function validatePackage(manifest: JsonValue, format: string, idKey: string, now: Timestamp): Record<string, unknown> {
  checkTime(now);
  if (!isRecord(manifest) || manifest.format !== format || manifest.schemaVersion !== 1) {
    throw new TypeError(`Expected ${format} schema version 1`);
  }
  identifier(manifest[idKey], idKey);
  requiredText(manifest.title, 'title');
  for (const key of ['targetLang', 'nativeLang']) {
    if (Object.hasOwn(manifest, key) || key === 'nativeLang' && format !== 'itpk.dict-pack') identifier(manifest[key], key);
  }
  return manifest;
}

function upsertPackage(packages: Package[], entry: Package, idKey: string): Package {
  const id = packageId(entry, idKey);
  const index = packages.findIndex((previous) => packageId(previous, idKey) === id);
  if (index < 0) packages.push(entry);
  else packages[index] = entry;
  return entry;
}

function sortedPackages(packages: Package[], idKey: string): Package[] {
  return [...packages].sort((a, b) => compareText(packageId(a, idKey), packageId(b, idKey)));
}

function requireCourse(state: WebState, courseId: string): Package {
  const entry = state.courses.find((item) => packageId(item, 'courseId') === courseId);
  if (!entry) throw new RangeError(`Unknown course: ${courseId}`);
  return entry;
}

function requireNotebook(state: WebState, notebookId: string): Notebook {
  const entry = state.notebooks.find((item) => item.notebookId === notebookId);
  if (!entry) throw new RangeError(`Unknown notebook: ${notebookId}`);
  return entry;
}

function requireCard(state: WebState, cardId: string): Card {
  const entry = state.cards.find((item) => item.cardId === cardId);
  if (!entry) throw new RangeError(`Unknown card: ${cardId}`);
  return entry;
}

function requireGroup(state: WebState, cardId: string): Card {
  const entry = requireCard(state, cardId);
  if (entry.cardType !== 'group') throw new TypeError(`Card is not a group: ${cardId}`);
  return entry;
}

function chapterState(state: WebState, bookId: string, chapterId: string) {
  const value = state.grammarBooks.find((item) => packageId(item, 'bookId') === bookId)?.manifest;
  const book = asGrammarBook(value);
  if (!book?.chapters.some((chapter) => chapter.id === chapterId)) {
    throw new RangeError(`Unknown chapter: ${bookId}/${chapterId}`);
  }
  return state.chapterStates.find((chapter) => chapter.bookId === bookId && chapter.chapterId === chapterId);
}

function updateChapter(state: WebState, bookId: string, chapterId: string, patch: Partial<ChapterState>): void {
  const existing = chapterState(state, bookId, chapterId);
  if (existing) Object.assign(existing, patch);
  else state.chapterStates.push({ bookId, chapterId, studied: false, userNote: '', ...patch });
}

function prepareReference(reference: CardRef): Required<CardRef> {
  identifier(reference.courseId, 'course ID');
  identifier(reference.moduleId, 'module ID');
  if (!CARD_TYPES.includes(reference.cardType)) throw new TypeError('Invalid card type');
  if (reference.siblingGroupId != null) requiredText(reference.siblingGroupId, 'sibling group ID');
  const normalized = normalizeCardRef(reference);
  requiredText(normalized.refId, 'card reference');
  if (!isRecord(normalized.meta)) throw new TypeError('Card metadata must be an object');
  return normalized;
}

function mergeCard(cards: Map<string, Card>, reference: Required<CardRef>): Card {
  const cardId = cardIdFor(reference);
  const existing = cards.get(cardId);
  if (existing) {
    if (!isRecord(existing.meta) || !isRecord(reference.meta)) throw new TypeError('Invalid card metadata');
    existing.meta = { ...existing.meta, ...reference.meta };
    existing.siblingGroupId = reference.siblingGroupId ?? existing.siblingGroupId;
    existing.revision++;
    return existing;
  }
  const card: Card = {
    ...reference, cardId, sentenceIds: [], status: 'new', resumeStatus: null,
    stepIndex: null, stepMode: null, dueAt: null, lastReviewAt: null, stability: 0, difficulty: 0, revision: 0,
  };
  cards.set(cardId, card);
  return card;
}

function newNotebookId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const parts = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [parts.slice(0, 8), parts.slice(8, 12), parts.slice(12, 16), parts.slice(16, 20), parts.slice(20)].join('-');
}

export class WebLocalBackend implements StudyBackend {
  readonly isTauri = false;
  readonly #storage: StorageAdapter;
  readonly #fetch: typeof fetch | undefined;
  readonly #now: () => Timestamp;
  readonly #baseUrl: string | undefined;
  readonly #loadBuiltins: boolean;
  #ready: Promise<void> | undefined;

  constructor(options: WebBackendOptions = {}) {
    this.#storage = options.storage ?? defaultStorage();
    this.#fetch = options.fetch ?? (typeof window !== 'undefined' ? window.fetch.bind(window) : undefined);
    this.#now = options.now ?? Date.now;
    this.#baseUrl = options.baseUrl;
    this.#loadBuiltins = options.bootstrap ?? !!this.#fetch;
  }

  #asset(path: string) {
    return fetchAssetJson(this.#fetch, path, this.#baseUrl);
  }

  #writeLocked<T>(write: () => T): Promise<T> | T {
    // Keep read/modify/write together across tabs when the origin supports Web Locks.
    const locks = typeof window === 'undefined' ? undefined : window.navigator.locks;
    return locks ? locks.request(STORAGE_KEY, write) : write();
  }

  async #bootstrap(): Promise<void> {
    if (!this.#loadBuiltins) return;
    const paths = [
      courseAssetPath(LEGACY_COURSE_ID, COURSE_MANIFEST_FILE),
      BUILTIN_GRAMMAR_PATH,
      courseAssetPath(LEGACY_COURSE_ID, COURSE_DICT_FILE),
    ];
    const assets = await Promise.allSettled(paths.map((path) => this.#asset(path)));
    const [course, grammar, dict] = assets.map((result, index) => {
      if (result.status === 'fulfilled') return result.value;
      console.warn('暂时无法读取内置学习资源', paths[index], result.reason);
      return null;
    });
    const courseManifest = asCourseManifest(course);
    const book = asGrammarBook(grammar);
    const dictionary = asDictPack(dict, LEGACY_COURSE_ID);
    await this.#writeLocked(() => {
      const state = readState(this.#storage);
      const now = this.#now();
      let changed = false;
      if (courseManifest?.courseId === LEGACY_COURSE_ID && !state.removedBuiltins.includes(LEGACY_COURSE_ID)) {
        const installed = state.courses.find((entry) => packageId(entry, 'courseId') === LEGACY_COURSE_ID);
        if (!installed || (installed.installedAt === 0 && !asCourseManifest(installed.manifest)?.modules?.length)) {
          upsertPackage(state.courses, { manifest: courseManifest, installedAt: now }, 'courseId');
          changed = true;
        }
      }
      if (book && !state.grammarBooks.some((entry) => packageId(entry, 'bookId') === book.bookId)) {
        upsertPackage(state.grammarBooks, { manifest: book, installedAt: now }, 'bookId');
        changed = true;
      }
      if (dictionary?.entries.length && !state.dictPacks.some((entry) => packageId(entry, 'packId') === dictionary.packId)) {
        upsertPackage(state.dictPacks, { manifest: { ...dictionary, courseId: LEGACY_COURSE_ID }, installedAt: now }, 'packId');
        changed = true;
      }
      if (changed) {
        try {
          writeState(this.#storage, state);
        } catch (error) {
          // A full browser store must still allow reading and exporting existing progress.
          console.warn('暂时无法保存内置学习资源', error);
        }
      }
    });
  }

  async #read<T>(read: (state: WebState) => T): Promise<T> {
    await (this.#ready ??= this.#bootstrap());
    return read(readState(this.#storage));
  }

  async #write<T>(update: (state: WebState) => T): Promise<T> {
    await (this.#ready ??= this.#bootstrap());
    return this.#writeLocked(() => {
      const state = readState(this.#storage);
      const result = update(state);
      writeState(this.#storage, state);
      return result;
    });
  }

  registerCourse(manifest: JsonValue, now: Timestamp) {
    return this.#write((state) => {
      const header = validatePackage(manifest, 'itpk.course', 'courseId', now);
      requiredText(header.version, 'version');
      state.removedBuiltins = state.removedBuiltins.filter((id) => id !== header.courseId);
      return upsertPackage(state.courses, { manifest, installedAt: now }, 'courseId');
    });
  }

  listCourses() {
    return this.#read((state) => sortedPackages(state.courses, 'courseId'));
  }

  removeCourse(courseId: string, keepProgress: boolean) {
    return this.#write((state) => {
      const previous = state.courses.length;
      state.courses = state.courses.filter((entry) => packageId(entry, 'courseId') !== courseId);
      const removed = previous !== state.courses.length;
      state.sentences = state.sentences.filter((sentence) => sentence.courseId !== courseId);
      if (removed && courseId === LEGACY_COURSE_ID && !state.removedBuiltins.includes(courseId)) {
        state.removedBuiltins.push(courseId);
      }
      if (!keepProgress) {
        const cardIds = new Set(state.cards.filter((card) => card.courseId === courseId).map((card) => card.cardId));
        const bookIds = new Set(state.notebooks.filter((book) => book.courseId === courseId).map((book) => book.notebookId));
        state.cards = state.cards.filter((card) => !cardIds.has(card.cardId));
        state.notebooks = state.notebooks.filter((book) => !bookIds.has(book.notebookId));
        state.notebookItems = state.notebookItems.filter((item) => !bookIds.has(item.notebookId) && !cardIds.has(item.cardId));
        state.reviews = state.reviews.filter((event) => !cardIds.has(event.cardId));
        state.passes = state.passes.filter((flag) => flag.courseId !== courseId);
      }
      return removed;
    });
  }

  indexCourseSentences(courseId: string, moduleId: string, sentences: IndexedSentenceInput[]) {
    return this.#write((state) => {
      requireCourse(state, courseId);
      identifier(moduleId, 'module ID');
      const seen = new Set<string>();
      const indexed = sentences.map((sentence): LinkedSentence => {
        if (sentence.moduleId !== moduleId) throw new TypeError('Sentence module does not match the indexed module');
        const id = requiredText(sentence.sentenceId, 'sentence ID');
        if (seen.has(id)) throw new TypeError(`Duplicate sentence ID: ${id}`);
        seen.add(id);
        requiredText(sentence.sceneId, 'scene ID');
        requiredText(sentence.groupId, 'group ID');
        const { audio, grammarTags = [], ...fields } = sentence;
        for (const tag of grammarTags) requiredText(tag, 'grammar tag');
        return { ...fields, courseId, grammarTags, ...(audio == null ? {} : { audio }) };
      });
      state.sentences = state.sentences.filter((sentence) => sentence.courseId !== courseId || sentence.moduleId !== moduleId);
      state.sentences.push(...indexed);
      return indexed.length;
    });
  }

  registerGrammarBook(manifest: JsonValue, now: Timestamp) {
    return this.#write((state) => {
      const header = validatePackage(manifest, 'itpk.grammar-book', 'bookId', now);
      if (!Array.isArray(header.chapters)) throw new TypeError('Chapters must be an array');
      const chapterIds = new Set<string>();
      for (const chapter of header.chapters) {
        const id = identifier(isRecord(chapter) ? chapter.id : null, 'chapter ID');
        if (chapterIds.has(id)) throw new TypeError(`Duplicate chapter ID: ${id}`);
        chapterIds.add(id);
      }
      return upsertPackage(state.grammarBooks, { manifest, installedAt: now }, 'bookId');
    });
  }

  listGrammarBooks() {
    return this.#read((state) => sortedPackages(state.grammarBooks, 'bookId'));
  }

  getChapterState(bookId: string, chapterId: string) {
    return this.#read((state): ChapterState => {
      const chapter = chapterState(state, bookId, chapterId);
      return { studied: chapter?.studied ?? false, userNote: chapter?.userNote ?? '' };
    });
  }

  setChapterStudied(bookId: string, chapterId: string, studied: boolean) {
    return this.#write((state) => updateChapter(state, bookId, chapterId, { studied }));
  }

  saveChapterNote(bookId: string, chapterId: string, note: string) {
    return this.#write((state) => updateChapter(state, bookId, chapterId, { userNote: note }));
  }

  findLinkedSentences(courseId: string | null, grammarTags: string[], limit: number) {
    return this.#read((state) => {
      if (courseId !== null) requireCourse(state, courseId);
      if (!Number.isInteger(limit) || limit < 0 || limit > 0xffff_ffff) throw new RangeError('Invalid sentence limit');
      const wanted = new Set(grammarTags);
      return state.sentences.filter((sentence) => (courseId === null || sentence.courseId === courseId)
        && sentence.grammarTags.some((tag) => wanted.has(tag)))
        .sort((a, b) => compareText(a.courseId, b.courseId) || compareText(a.moduleId, b.moduleId)
          || compareText(a.sceneId, b.sceneId) || compareText(a.groupId, b.groupId) || compareText(a.sentenceId, b.sentenceId))
        .slice(0, limit);
    });
  }

  registerDictPack(manifest: JsonValue, now: Timestamp) {
    return this.#write((state) => {
      const header = validatePackage(manifest, 'itpk.dict-pack', 'packId', now);
      const entries = header.entries;
      if (!Array.isArray(entries) || entries.length < 1 || entries.length > 50_000) {
        throw new TypeError('Entries must contain between 1 and 50000 words');
      }
      for (const entry of entries) requiredText(isRecord(entry) ? entry.word : null, 'word');
      return upsertPackage(state.dictPacks, { manifest, installedAt: now }, 'packId');
    });
  }

  listDictPacks() {
    return this.#read((state) => sortedPackages(state.dictPacks, 'packId'));
  }

  upsertWordNote(targetLang: string, word: string, note: string, now: Timestamp) {
    return this.#write((state) => {
      identifier(targetLang, 'target language');
      requiredText(word, 'word');
      checkTime(now);
      const existing = state.wordNotes.find((entry) => entry.targetLang === targetLang && entry.word === word);
      if (existing) Object.assign(existing, { userNote: note, updatedAt: now });
      else state.wordNotes.push({ targetLang, word, userNote: note, updatedAt: now });
    });
  }

  getWordNote(targetLang: string, word: string) {
    return this.#read((state) => state.wordNotes.find((entry) => entry.targetLang === targetLang && entry.word === word)?.userNote ?? null);
  }

  syncCourseGroups(courseId: string, groups: GroupInput[]) {
    return this.#write((state) => {
      requireCourse(state, courseId);
      const cards = new Map(state.cards.map((card) => [card.cardId, card]));
      const flags = passIndex(state);
      const seen = new Set<string>();
      for (const group of groups) {
        const reference = prepareReference({
          courseId, moduleId: group.moduleId, cardType: 'group', refId: group.groupId,
          meta: group.meta === undefined ? {} : group.meta,
        });
        const id = cardIdFor(reference);
        if (seen.has(id)) throw new TypeError('Duplicate group in synchronization batch');
        seen.add(id);
        const card = mergeCard(cards, reference);
        card.sentenceIds = [...new Set(group.sentenceIds.map((sentenceId) => requiredText(sentenceRef(group.moduleId, sentenceId), 'sentence ID')))];
        refreshGroup(card, flags);
      }
      state.cards = [...cards.values()];
      return groups.length;
    });
  }

  getCard(cardId: string) {
    return this.#read((state) => requireCard(state, cardId));
  }

  getGroupProgress(cardId: string) {
    return this.#read((state) => groupProgress(requireGroup(state, cardId), passIndex(state)));
  }

  isSentencePassed(courseId: string, moduleId: string, sentenceId: string) {
    return this.#read((state) => isPassed(passIndex(state), courseId, moduleId, sentenceRef(moduleId, sentenceId)));
  }

  toggleSentencePass(courseId: string, moduleId: string, sentenceId: string, now: Timestamp) {
    return this.#write((state) => {
      requireCourse(state, courseId);
      checkTime(now);
      identifier(moduleId, 'module ID');
      const id = requiredText(sentenceRef(moduleId, sentenceId), 'sentence ID');
      const flags = passIndex(state);
      const passed = !isPassed(flags, courseId, moduleId, id);
      setPass(flags, { courseId, moduleId, sentenceId: id, passed, passedAt: passed ? now : null });
      state.passes = [...flags.values()];
      refreshModuleGroups(state, courseId, moduleId, flags);
      return passed;
    });
  }

  resetGroupPass(cardId: string) {
    return this.#write((state) => {
      const group = requireGroup(state, cardId);
      const { courseId, moduleId } = group;
      const flags = passIndex(state);
      for (const sentenceId of group.sentenceIds) {
        setPass(flags, { courseId, moduleId, sentenceId, passed: false, passedAt: null });
      }
      state.passes = [...flags.values()];
      refreshModuleGroups(state, courseId, moduleId, flags);
      return groupProgress(group, flags);
    });
  }

  createNotebook(name: string, mode: NotebookMode, courseId: string | null) {
    return this.#write((state) => {
      requiredText(name, 'notebook name');
      if (!NOTEBOOK_MODES.includes(mode)) throw new TypeError('Invalid notebook mode');
      if (courseId !== null) requireCourse(state, courseId);
      const notebook = { notebookId: newNotebookId(), name, mode, courseId };
      state.notebooks.push(notebook);
      return notebook;
    });
  }

  listNotebooks() {
    return this.#read((state) => state.notebooks.sort((a, b) => compareText(a.notebookId, b.notebookId)));
  }

  listNotebookItems(notebookId: string) {
    return this.#read((state) => {
      requireNotebook(state, notebookId);
      const cards = new Map(state.cards.map((card) => [card.cardId, card]));
      return state.notebookItems.filter((item) => item.notebookId === notebookId)
        .sort((a, b) => a.addedAt - b.addedAt)
        .flatMap((item) => {
          const card = cards.get(item.cardId);
          return card ? [card] : [];
        });
    });
  }

  addToNotebook(notebookId: string, reference: CardRef, now: Timestamp) {
    return this.#write((state) => {
      checkTime(now);
      const normalized = prepareReference(reference);
      requireCourse(state, normalized.courseId);
      const book = requireNotebook(state, notebookId);
      if (!notebookAccepts(book, normalized)) throw new TypeError('Card type or course does not match the notebook');
      const cards = new Map(state.cards.map((card) => [card.cardId, card]));
      const card = mergeCard(cards, normalized);
      refreshGroup(card, passIndex(state));
      state.cards = [...cards.values()];
      if (!state.notebookItems.some((item) => item.notebookId === notebookId && item.cardId === card.cardId)) {
        state.notebookItems.push({ notebookId, cardId: card.cardId, addedAt: now });
      }
      return card;
    });
  }

  removeFromNotebook(notebookId: string, cardId: string) {
    return this.#write((state) => {
      requireNotebook(state, notebookId);
      const index = state.notebookItems.findIndex((item) => item.notebookId === notebookId && item.cardId === cardId);
      if (index < 0) return false;
      state.notebookItems.splice(index, 1);
      return true;
    });
  }

  getParams() {
    return this.#read((state) => state.params);
  }

  updateParams(patch: SrsParamsPatch) {
    return this.#write((state) => {
      if (!isRecord(patch) || Object.keys(patch).some((key) => !Object.hasOwn(DEFAULT_PARAMS, key))) {
        throw new TypeError('Unknown or invalid SRS parameters');
      }
      state.params = validateParams({ ...state.params, ...patch });
      return state.params;
    });
  }

  resetParams() {
    return this.#write((state) => {
      state.params = structuredClone(DEFAULT_PARAMS);
      return state.params;
    });
  }

  previewIntervals(cardId: string, now: Timestamp) {
    return this.#read((state): IntervalPreviews => {
      const card = requireCard(state, cardId);
      requireCourse(state, card.courseId);
      return RATINGS.map((rating) => schedule(card, rating, now, state.params)) as IntervalPreviews;
    });
  }

  reviewCard(eventId: string, cardId: string, rating: Rating, now: Timestamp) {
    return this.#write((state) => {
      requiredText(eventId, 'event ID');
      checkTime(now);
      const existing = state.reviews.find((entry) => entry.eventId === eventId);
      const card = requireCard(state, cardId);
      if (existing) {
        if (existing.cardId !== cardId || existing.rating !== rating || existing.reviewedAt !== now) {
          throw new Error(`Conflicting review event: ${eventId}`);
        }
        return existing.result ?? card;
      }
      requireCourse(state, card.courseId);
      const { status, dueAt, stepIndex, stability, difficulty, scheduledDays } = schedule(card, rating, now, state.params);
      const updated: Card = {
        ...card, status, dueAt, stepIndex, stability, difficulty, lastReviewAt: now, stepMode: null, revision: card.revision + 1,
      };
      state.cards[state.cards.indexOf(card)] = updated;
      state.reviews.push({
        eventId, cardId, rating, elapsedDays: card.lastReviewAt === null ? null : Math.floor((now - card.lastReviewAt) / DAY),
        scheduledDays, reviewedAt: now, stateBefore: card.status, stateAfter: status,
        isNew: card.lastReviewAt === null, result: updated,
      });
      state.reviewUndo = { eventId, previous: card };
      return updated;
    });
  }

  undoLastReview(): Promise<Card | null> {
    return this.#write((state) => {
      const undo = state.reviewUndo;
      if (!undo) return null;
      const reviewIndex = state.reviews.findIndex((entry) => entry.eventId === undo.eventId);
      const review = state.reviews[reviewIndex];
      const cardIndex = state.cards.findIndex((card) => card.cardId === undo.previous.cardId);
      if (!review?.result || JSON.stringify(state.cards[cardIndex]) !== JSON.stringify(review.result)) return null;
      state.cards[cardIndex] = undo.previous;
      state.reviews.splice(reviewIndex, 1);
      delete state.reviewUndo;
      return undo.previous;
    });
  }

  getDueQueue(filter: QueueFilter, now: Timestamp) {
    return this.#read((state) => {
      if (filter.notebookId != null) requireNotebook(state, filter.notebookId);
      return dueQueue(state, filter, now, new Set(state.courses.map((entry) => packageId(entry, 'courseId'))));
    });
  }

  getStats(now: Timestamp) {
    return this.#read((state) => studyStats(state, now));
  }

  exportBackupJson() {
    return this.#read(exportBackup);
  }

  async importBackupJson(json: string): Promise<void> {
    await (this.#ready ??= this.#bootstrap());
    await this.#writeLocked(() => {
      const state = importBackup(json, readState(this.#storage));
      writeState(this.#storage, state);
    });
  }

  async loadModuleData(courseId: string, moduleId: string): Promise<ModuleData> {
    identifier(moduleId, 'module ID');
    const course = await this.#read((state) => asCourseManifest(requireCourse(state, courseId).manifest));
    const module = course?.modules?.find((entry) => entry.id === moduleId);
    if (course?.modules?.length && !module) throw new RangeError(`Unknown module: ${courseId}/${moduleId}`);
    const path = courseAssetPath(courseId, module?.dataPath ?? `modules/${moduleId}.json`);
    const value = await this.#asset(path);
    if (value === null) throw new RangeError(`Missing module data: ${courseId}/${moduleId}`);
    return asModuleData(value);
  }

  async loadCourseDict(courseId: string): Promise<DictPack | null> {
    const { course, overlay } = await this.#read((state) => ({
      course: asCourseManifest(requireCourse(state, courseId).manifest),
      overlay: state.dictPacks.find(({ manifest }) => isRecord(manifest) && manifest.courseId === courseId)?.manifest,
    }));
    return asDictPack(overlay, courseId)
      ?? asDictPack(await this.#asset(courseAssetPath(courseId, course?.dictPath ?? COURSE_DICT_FILE)), courseId);
  }

  async loadDefaultWordbooks(targetLang?: string): Promise<WordbookPack[]> {
    return this.#loadDefaultPacks('wordbooks', 'it_default_wordbooks_v1.json',
      (value) => parseWordbookPacks(value, targetLang));
  }

  async loadDefaultPhrases(targetLang?: string): Promise<PhrasePack[]> {
    return this.#loadDefaultPacks('phrases', 'it_phrases_a1_b1_v1.json',
      (value) => parsePhrasePacks(value, targetLang));
  }

  async #loadDefaultPacks<T extends { packId: string }>(
    directory: string, defaultFile: string, parse: (value: unknown) => T[],
  ): Promise<T[]> {
    const read = (file: string) => this.#asset(`${directory}/${file}`).catch(() => null);
    const index = await read('index.json');
    const files = Array.isArray(index) ? index : isRecord(index) ? index.packs : [];
    const paths = new Set([defaultFile]);
    if (Array.isArray(files)) {
      for (const file of files) {
        const path = isRecord(file) ? file.path : file;
        if (typeof path === 'string' && /^[\w-][\w.-]*\.json$/.test(path)) paths.add(path);
      }
    }
    const packs = (await Promise.all([...paths].map(read))).flatMap(parse);
    return [...new Map(packs.map((pack) => [pack.packId, pack])).values()];
  }

  async resolveAudioUrl(courseId: string, relativePath: string): Promise<string | null> {
    return webAudioUrl(courseId, relativePath, this.#baseUrl);
  }
}
