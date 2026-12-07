import { audioPath } from '../bridge/assets';
import type { StudyBackend } from '../bridge/backend';
import { studyDay } from '../bridge/fsrs';
import type { CourseManifest, DictEntry, GroupData, ModuleData, SceneData, WordbookEntry } from '../types/content';
import { cardIdFor, normalizeCardRef, normalizeGroupRef, sentenceRef } from '../types/srs';
import type { Card, CardRef, DueQueue, GroupInput, Notebook, QueueFilter } from '../types/srs';
import { matchesLanguage } from './language';
import { STREAM_BOOK_PREFIX, cardLanguage, notebookForLanguage, vocabularyCourseId } from './learning-preferences';
import { studyProgressKey } from './study-progress';
import type { AppStore } from './store';

export const DECK_CATEGORIES = {
  all: '全部', courses: '课程句子组', vocabulary: '单词本（A1/A2/B1/词典）', phrases: '短语组', notebooks: '我的学习本',
} as const;
export type DeckCategory = keyof typeof DECK_CATEGORIES;
export type StreamDeck = { id: string; title: string; lang: string; source: 'wordbook' | 'dictionary'; detail: string };
export type FlashcardDeck = StreamDeck | { id: string; title: string; lang: string; source: 'course' | 'notebook' | 'phrase'; key: string };
type DeckContext = { backend: StudyBackend; store: AppStore };

export const courseDeckId = (id: string) => 'course:' + id;
export const notebookDeckId = (id: string) => 'notebook:' + id;
export const wordbookDeckId = (packId: string, id: string, lang: string) => 'wordbook:' + JSON.stringify([lang, packId, id]);
const streamName = (id: string) => STREAM_BOOK_PREFIX + id;
const scopeBookName = (id: string) => STREAM_BOOK_PREFIX + 'course-scope:' + id;
const scopedBooks = new WeakMap<StudyBackend, Map<string, Promise<string>>>();

async function courseScopeBook(backend: StudyBackend, courseId: string): Promise<string> {
  let pending = scopedBooks.get(backend);
  if (!pending) scopedBooks.set(backend, pending = new Map());
  const existing = pending.get(courseId);
  if (existing) return existing;
  const name = scopeBookName(courseId);
  const request = backend.listNotebooks().then(async (books) =>
    (books.find((book) => book.name === name) ?? await backend.createNotebook(name, 'mixed', courseId)).notebookId);
  pending.set(courseId, request);
  try { return await request; }
  finally { if (pending.get(courseId) === request) pending.delete(courseId); }
}

export function categoryOf(deck: FlashcardDeck): Exclude<DeckCategory, 'all'> {
  if (deck.source === 'course') return 'courses';
  if (deck.source === 'notebook') return 'notebooks';
  if (deck.source === 'phrase') return 'phrases';
  return 'vocabulary';
}

export function visibleNotebooks(store: AppStore, books: Notebook[], lang = store.getState().settings.targetLang): Notebook[] {
  return books.flatMap((book) => notebookForLanguage(book, store.learning, lang,
    (id) => store.getState().cache.courses.get(id)?.manifest.targetLang));
}

export function cardInLanguage(store: AppStore, card: Card, lang: string): boolean {
  return matchesLanguage(cardLanguage(card, (id) => store.getState().cache.courses.get(id)?.manifest.targetLang), lang);
}

export function currentWordbooks(store: AppStore) {
  const { cache, settings } = store.getState();
  return [...cache.wordbookPacks.values()].filter((pack) => matchesLanguage(pack.targetLang, settings.targetLang))
    .flatMap((pack) => pack.wordbooks.map((book) => ({ pack, book, id: wordbookDeckId(pack.packId, book.id, pack.targetLang) })));
}

export function availableDecks(store: AppStore, books: Notebook[]): FlashcardDeck[] {
  const lang = store.getState().settings.targetLang;
  return [
    ...store.availableCourses().map(({ title, courseId }): FlashcardDeck =>
      ({ source: 'course', id: courseDeckId(courseId), key: courseId, title, lang })),
    ...currentWordbooks(store).map(({ book, id }): FlashcardDeck =>
      ({ source: 'wordbook', id, title: book.title, detail: book.level + ' · ' + book.entries.length + ' 词', lang })),
    ...store.learning.dictionaries(lang).map(({ id, title }): FlashcardDeck =>
      ({ source: 'dictionary', id, title, detail: '词典刷词', lang })),
    ...visibleNotebooks(store, books, lang).map(({ notebookId, name }): FlashcardDeck =>
      ({ source: 'notebook', id: notebookDeckId(notebookId), key: notebookId, title: name, lang })),
  ];
}

export function deckEnabled(store: AppStore, deck: FlashcardDeck): boolean {
  return store.learning.isEnabled(deck.id, deck.source === 'course' || deck.source === 'notebook');
}

export function wordbookReference(entry: WordbookEntry, lang: string, audioCourseId?: string): CardRef {
  return vocabularyReference({
    word: entry.word, lemma: entry.lemma ?? entry.word, pos: entry.pos ?? '', ipa: entry.ipa ?? '',
    zh: typeof entry.zh === 'string' ? [entry.zh] : entry.zh, note: entry.note ?? '',
    audio: audioPath(entry.audio) ?? '',
  }, lang, audioCourseId, entry.moduleId, entry.sceneId);
}

export function vocabularyReference(
  entry: DictEntry, lang: string, audioCourseId?: string, moduleId?: string | null, sceneId?: string | null,
): CardRef {
  return {
    courseId: vocabularyCourseId(lang), moduleId: 'vocabulary', cardType: 'word',
    refId: entry.word.trim().toLowerCase().normalize('NFC').replaceAll('’', "'"),
    meta: {
      targetLang: lang, word: entry.word, lemma: entry.lemma ?? entry.formOf ?? entry.word,
      ...(entry.pos ? { pos: entry.pos } : {}), ...(entry.ipa ? { ipa: entry.ipa } : {}),
      ...(entry.zh?.length ? { zh: entry.zh } : {}), ...(entry.en?.length ? { en: entry.en } : {}),
      ...(entry.note ? { note: entry.note } : {}), ...(entry.audio ? { audio: entry.audio } : {}),
      ...(audioCourseId ? { audioCourseId } : {}), ...(moduleId ? { sourceModuleId: moduleId } : {}),
      ...(sceneId ? { sceneId } : {}),
    },
  };
}

export async function ensureVocabularyCourse(backend: StudyBackend, lang: string): Promise<string> {
  const courseId = vocabularyCourseId(lang);
  if (!(await backend.listCourses()).some(({ manifest }) =>
    typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest) && manifest.courseId === courseId)) {
    await backend.registerCourse({
      format: 'itpk.course', schemaVersion: 1, courseId, title: '个人词汇', targetLang: lang,
      nativeLang: 'zh-CN', version: '1.0', modules: [],
    }, Date.now());
  }
  return courseId;
}

const streamLocks = new WeakMap<StudyBackend, Promise<unknown>>();

export function activateStream(
  ctx: DeckContext, deck: StreamDeck, source: () => Iterable<CardRef> | Promise<Iterable<CardRef>>,
  options: { now?: number; signal?: AbortSignal } = {},
): Promise<number> {
  const { backend, store } = ctx;
  const run = async () => {
    const { signal, now = Date.now() } = options;
    if (signal?.aborted || !store.learning.isEnabled(deck.id)) return 0;
    const [params, stats, books] = await Promise.all([backend.getParams(), backend.getStats(now), backend.listNotebooks()]);
    const day = studyDay(now, params.rolloverHour);
    const book = books.find(({ name }) => name === streamName(deck.id));
    const existing = book ? await backend.listNotebookItems(book.notebookId) : [];
    const unstudied = existing.filter((card) => card.lastReviewAt === null && card.status === 'new').length;
    const limit = Math.min(params.dailyNewLimit - store.learning.activated(day), params.dailyNewLimit - stats.todayNew - unstudied);
    if (limit <= 0 || signal?.aborted) return 0;
    const existingIds = new Set(existing.map(({ cardId }) => cardId));
    let notebookId = book?.notebookId;
    let count = 0;
    let linked = 0;
    for (const reference of await source()) {
      if (count >= limit || linked >= limit * 2 || signal?.aborted || !store.learning.isEnabled(deck.id)) break;
      const id = cardIdFor(normalizeCardRef(reference));
      if (existingIds.has(id)) continue;
      if (!notebookId) {
        const courseId = await ensureVocabularyCourse(backend, deck.lang);
        notebookId = (await backend.createNotebook(streamName(deck.id), 'word', courseId)).notebookId;
      }
      const card = await backend.addToNotebook(notebookId, reference, now);
      existingIds.add(id);
      linked++;
      if (card.lastReviewAt === null) {
        store.learning.recordActivation(day);
        count++;
      }
      // Yield between writes, including when a word already has a schedule in another deck.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    return count;
  };
  const request = (streamLocks.get(backend) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request('itpk.v1.vocabulary-stream', run) : run();
  });
  streamLocks.set(backend, request);
  const cleanup = () => { if (streamLocks.get(backend) === request) streamLocks.delete(backend); };
  void request.then(cleanup, cleanup);
  return request;
}

export function defaultWordbookSource(store: AppStore, id: string): Iterable<CardRef> {
  const entry = currentWordbooks(store).find((wordbook) => wordbook.id === id);
  const courses = store.availableCourses();
  return (function* () {
    if (!entry) return;
    for (const word of entry.book.entries) {
      const course = word.moduleId ? courses.find((candidate) =>
        candidate.modules?.some(({ id }) => id === word.moduleId)) : undefined;
      yield wordbookReference(word, entry.book.targetLang, course?.courseId ?? courses[0]?.courseId);
    }
  })();
}

export function groupInputsForScenes(
  moduleId: string, scenes: readonly SceneData[], progress?: (sentenceId: string) => { count: number; lastAt: number } | undefined,
): GroupInput[] {
  return scenes.flatMap((scene) => scene.groups.filter((group) => group.sentences.length > 0).map((group) => ({
    moduleId, groupId: normalizeGroupRef(group.id),
    sentenceIds: group.sentences.map(({ id }) => sentenceRef(moduleId, id)),
    meta: { title: group.title, sceneId: scene.id, sceneTitle: scene.title, ...(progress ? {
      studyProgress: Object.fromEntries(group.sentences.flatMap(({ id }) => {
        const entry = progress(id);
        return entry ? [[sentenceRef(moduleId, id), entry]] : [];
      })),
    } : {}) },
  })));
}

export function courseGroupId(courseId: string, moduleId: string, group: Pick<GroupData, 'id'>): string {
  return cardIdFor({ courseId, moduleId, cardType: 'group', refId: normalizeGroupRef(group.id) });
}

export function groupInputsForModule(moduleId: string, module: ModuleData): GroupInput[] {
  return groupInputsForScenes(moduleId, module.scenes);
}

export async function importCourseGroups(
  { backend, store }: DeckContext, course: CourseManifest, options: {
    moduleId?: string; sceneId?: string; signal?: AbortSignal;
  } = {},
): Promise<{ groups: number; rehearsed: number }> {
  const { courseId } = course;
  const progress = store.studyProgress.snapshot();
  const deckId = courseDeckId(courseId);
  let groups = 0;
  let rehearsed = 0;
  const scoped = !!options.moduleId && store.learning.groupScope(deckId) !== null;
  let scopeBook: string | undefined;
  for (const module of course.modules ?? []) {
    if (options.signal?.aborted) break;
    if (options.moduleId && options.moduleId !== module.id) continue;
    const data = await store.loadModule(backend, courseId, module.id);
    if (options.signal?.aborted) break;
    const scenes = options.sceneId ? data.scenes.filter(({ id }) => id === options.sceneId) : data.scenes;
    const lookup = (id: string) => progress[studyProgressKey(courseId, module.id, id)];
    const inputs = groupInputsForScenes(module.id, scenes, lookup);
    if (!inputs.length) continue;
    await backend.syncCourseGroups(courseId, inputs);
    if (scoped) {
      scopeBook ??= await courseScopeBook(backend, courseId);
      const known = new Set(store.learning.groupScope(deckId));
      const added: string[] = [];
      for (const { groupId } of inputs) {
        const cardId = courseGroupId(courseId, module.id, { id: groupId });
        if (!known.has(cardId)) {
          await backend.addToNotebook(scopeBook, { courseId, moduleId: module.id, cardType: 'group', refId: groupId }, Date.now());
        }
        added.push(cardId);
      }
      store.learning.includeCourseGroups(deckId, added);
    }
    groups += inputs.length;
    rehearsed += scenes.reduce((total, scene) => total + scene.groups.reduce((count, group) =>
      count + group.sentences.filter(({ id }) => lookup(id)).length, 0), 0);
  }
  if (groups) {
    if (!options.moduleId && !options.signal?.aborted) store.learning.includeCourseGroups(deckId, null);
    store.learning.setEnabled(deckId, true);
  }
  return { groups, rehearsed };
}

let pendingDeck: string | null = null;
export function openDeckNext(id: string): void { pendingDeck = id; }
export function takePendingDeck(): string | null {
  const id = pendingDeck;
  pendingDeck = null;
  return id;
}

export function combineDeckQueues(queues: readonly Card[][], limits: { new: number; review: number }): DueQueue {
  const unique = [...new Map(queues.flat().map((card) => [card.cardId, card])).values()];
  const priority = (card: Card) => card.lastReviewAt === null ? 2 : card.status === 'review' ? 1 : 0;
  unique.sort((a, b) => priority(a) - priority(b) || (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.cardId.localeCompare(b.cardId));
  const result: DueQueue = { cards: [], dueCount: 0, newCount: 0, learningCount: 0, reviewCount: 0 };
  const siblings = new Set<string>();
  for (const card of unique) {
    const fresh = card.lastReviewAt === null;
    const review = card.status === 'review';
    const sibling = card.siblingGroupId === null ? null : JSON.stringify([card.courseId, card.moduleId, card.siblingGroupId]);
    if (sibling && siblings.has(sibling) || fresh && result.newCount >= limits.new
      || review && result.reviewCount >= limits.review) continue;
    if (sibling) siblings.add(sibling);
    result.cards.push(card);
    if (fresh) result.newCount++;
    else if (review) result.reviewCount++;
    else result.learningCount++;
  }
  result.dueCount = result.cards.length;
  return result;
}

export async function dueDecks(
  { backend, store }: DeckContext, decks: readonly FlashcardDeck[], now: number,
): Promise<DueQueue> {
  if (!decks.length) return combineDeckQueues([], { new: 0, review: 0 });
  const [books, stats, params] = await Promise.all([backend.listNotebooks(), backend.getStats(now), backend.getParams()]);
  const queues = await Promise.all(decks.map(async (deck) => {
    const filter: QueueFilter = {};
    let ids: Set<string> | null = null;
    if (deck.source === 'course') {
      filter.courseId = deck.key;
      filter.cardType = 'group';
      const scope = store.learning.groupScope(deck.id);
      if (scope) {
        ids = new Set(scope);
        const scopeBook = books.find(({ name }) => name === scopeBookName(deck.key));
        if (scopeBook) filter.notebookId = scopeBook.notebookId;
      }
    } else {
      const notebookId = 'key' in deck ? deck.key : books.find(({ name }) => name === streamName(deck.id))?.notebookId;
      if (!notebookId) return [];
      filter.notebookId = notebookId;
    }
    const { cards } = await backend.getDueQueue(filter, now);
    return cards.filter((card) => cardInLanguage(store, card, deck.lang) && (ids === null || ids.has(card.cardId)));
  }));
  return combineDeckQueues(queues, { new: Math.max(0, params.dailyNewLimit - stats.todayNew),
    review: Math.max(0, params.dailyReviewLimit - stats.todayReviewCards) });
}
