/** 闪卡大厅补充短语流与额度说明，沿用既有卡组队列和路由。 */
import { isRecord } from '../bridge/assets';
import type { StudyBackend } from '../bridge/backend';
import { studyDay } from '../bridge/fsrs';
import {
  activateStream, availableDecks as baseDecks, categoryOf as baseCategory, deckEnabled as baseEnabled,
  defaultWordbookSource, dueDecks as baseDueDecks,
} from '../state/flashcard-decks';
import type { FlashcardDeck as BaseDeck, StreamDeck } from '../state/flashcard-decks';
import { matchesLanguage } from '../state/language';
import { STREAM_BOOK_PREFIX, vocabularyCourseId } from '../state/learning-preferences';
import type { AppStore } from '../state/store';
import type { PhraseEntry } from '../types/content';
import { cardIdFor, normalizeCardRef } from '../types/srs';
import type { Card, CardRef, DueQueue, Notebook } from '../types/srs';
import { dictionaryDeckSource } from './dict-view';

export {
  activateStream, combineDeckQueues, courseDeckId, defaultWordbookSource, importCourseGroups, notebookDeckId,
  openDeckNext, takePendingDeck,
} from '../state/flashcard-decks';
export type { DeckCategory } from '../state/flashcard-decks';

export const DECK_CATEGORIES = {
  all: '全部', courses: '课程句组', vocabulary: '单词本', phrases: '短语组', notebooks: '学习本',
} as const;

type KeyedDeck = Extract<BaseDeck, { key: string }>;
type ExistingDeck = StreamDeck | (Omit<KeyedDeck, 'source'> & { source: 'course' | 'notebook' });
type PhraseDeck = Omit<StreamDeck, 'source'> & { source: 'phrase'; packId: string; phrases: readonly PhraseEntry[] };
export type FlashcardDeck = ExistingDeck | PhraseDeck;
type DeckContext = { backend: StudyBackend; store: AppStore };

export function availableDecks(store: AppStore, books: Notebook[]): FlashcardDeck[] {
  const { cache, settings } = store.getState();
  const existing = baseDecks(store, books).filter((deck): deck is ExistingDeck => deck.source !== 'phrase');
  const phrases = [...cache.phrasePacks.values()].filter((pack) => matchesLanguage(pack.targetLang, settings.targetLang))
    .flatMap((pack) => pack.groups.map((group): PhraseDeck => ({
      source: 'phrase', id: `phrase:${pack.packId}:${group.id}`, packId: pack.packId,
      title: group.title, lang: pack.targetLang, phrases: group.phrases,
      detail: `${group.level} · ${group.phrases.length} 条`,
    })));
  return [...existing.filter((deck) => deck.source !== 'notebook'), ...phrases,
    ...existing.filter((deck) => deck.source === 'notebook')];
}

// 短语沿用流式词卡的隐式学习本。排程只依据引用 ID、学习本和实际评分。
const streamForPhrase = (deck: PhraseDeck): StreamDeck => ({
  id: deck.id, title: deck.title, lang: deck.lang, source: 'wordbook', detail: deck.detail,
});

export const categoryOf = (deck: FlashcardDeck) => deck.source === 'phrase' ? 'phrases' : baseCategory(deck);

export const deckEnabled = (store: AppStore, deck: FlashcardDeck) =>
  baseEnabled(store, deck.source === 'phrase' ? streamForPhrase(deck) : deck);

function* phraseReferences(deck: PhraseDeck): Iterable<CardRef> {
  const courseId = vocabularyCourseId(deck.lang);
  for (const { id, it, zh, note, exampleIt, exampleZh, register, level } of deck.phrases) {
    yield { courseId, moduleId: 'phrase', cardType: 'word', refId: `${deck.packId}:${id}`,
      meta: { kind: 'phrase', targetLang: deck.lang, it, zh, note, exampleIt, exampleZh, register, level } };
  }
}

export function activatePhraseDeck(
  context: DeckContext, deck: PhraseDeck, options: { now?: number; signal?: AbortSignal } = {},
): Promise<number> {
  return activateStream(context, streamForPhrase(deck), () => phraseReferences(deck), options);
}

export interface DeckQueue extends DueQueue {
  newLimit: number;
  todayNew: number;
  extraNew: number;
  skippedNew: number;
}

function snapshotRows(snapshot: unknown, table: string) {
  if (!isRecord(snapshot) || !isRecord(snapshot.tables)) throw new TypeError('无法读取新卡库存');
  const rows = snapshot.tables[table];
  if (!Array.isArray(rows)) throw new TypeError('无法读取新卡库存');
  return rows.filter(isRecord);
}

function siblingKey(card: Card): string | null {
  return card.siblingGroupId === null ? null : JSON.stringify([card.courseId, card.moduleId, card.siblingGroupId]);
}

async function countFreshCards(
  context: DeckContext, decks: readonly FlashcardDeck[], now: number, rolloverHour: number, signal?: AbortSignal,
): Promise<number> {
  const { backend, store } = context;
  const snapshot: unknown = JSON.parse(await backend.exportBackupJson());
  if (signal?.aborted) return 0;
  const courses = new Map(snapshotRows(snapshot, 'courses').map((row) => [row.course_id, row.target_lang]));
  const bookIds = new Map(snapshotRows(snapshot, 'notebooks').map((row) => [row.name, row.notebook_id]));
  const cards = new Map(snapshotRows(snapshot, 'srs_cards').flatMap((row) => {
    if (typeof row.card_id !== 'string' || !isRecord(row.fsrs_state_json)) return [];
    return [[row.card_id, row.fsrs_state_json as unknown as Card] as const];
  }));
  const scopes = new Map(decks.flatMap((deck) => deck.source === 'course'
    ? [[deck.key, store.learning.groupScope(deck.id)] as const] : []));
  const includedBooks = new Set(decks.flatMap((deck) => deck.source === 'course' ? []
    : [deck.source === 'notebook' ? deck.key : bookIds.get(STREAM_BOOK_PREFIX + deck.id)]));
  const linkedCards = new Set(snapshotRows(snapshot, 'notebook_items')
    .filter((row) => typeof row.notebook_id === 'string' && includedBooks.has(row.notebook_id))
    .map((row) => row.card_id));

  const day = studyDay(now, rolloverHour);
  const blockedSiblings = new Set<string>();
  for (const review of snapshotRows(snapshot, 'revlog')) {
    if (typeof review.reviewed_at !== 'number' || typeof review.card_id !== 'string'
      || review.reviewed_at > now || studyDay(review.reviewed_at, rolloverHour) !== day) continue;
    const card = cards.get(review.card_id);
    const sibling = card ? siblingKey(card) : null;
    if (sibling !== null) blockedSiblings.add(sibling);
  }

  const lang = store.getState().settings.targetLang;
  const fresh = new Set<string>();
  function add(id: string) {
    const card = cards.get(id);
    if (!card) { fresh.add(id); return; } // 尚未流式推送的词卡。
    if (card.lastReviewAt !== null || card.status === 'graduated' || (card.dueAt !== null && card.dueAt > now)) return;
    if (!courses.has(card.courseId) || !matchesLanguage(courses.get(card.courseId), lang)) return;
    const sibling = siblingKey(card);
    if (sibling === null) fresh.add(id);
    else if (!blockedSiblings.has(sibling)) fresh.add(sibling);
  }

  for (const [id, card] of cards) {
    const scope = scopes.get(card.courseId);
    if (linkedCards.has(id) || (card.cardType === 'group' && scopes.has(card.courseId) && (!scope || scope.includes(id)))) add(id);
  }
  for (const deck of decks) {
    if (signal?.aborted) return 0;
    let source: Iterable<CardRef>;
    if (deck.source === 'phrase') source = phraseReferences(deck);
    else if (deck.source === 'wordbook') source = defaultWordbookSource(store, deck.id);
    else if (deck.source === 'dictionary') {
      const saved = store.learning.dictionaries(deck.lang).find(({ id }) => id === deck.id);
      if (!saved) continue;
      source = await dictionaryDeckSource(context, deck.lang, saved.scope, signal);
    } else continue;
    for (const reference of source) add(cardIdFor(normalizeCardRef(reference)));
  }
  return fresh.size;
}

export async function dueDecks(
  context: DeckContext, decks: readonly FlashcardDeck[], now: number,
  { includeQuotaDetails = false, extraNew = 0, signal }: {
    includeQuotaDetails?: boolean; extraNew?: number; signal?: AbortSignal;
  } = {},
): Promise<DeckQueue> {
  const { backend } = context;
  const [queue, params, stats] = await Promise.all([
    baseDueDecks(context, decks.map((deck) => deck.source === 'phrase' ? streamForPhrase(deck) : deck), now),
    backend.getParams(), backend.getStats(now),
  ]);
  // 桥接队列已按额度过滤，只有到达额度边界的空队列需要再读未排入的库存。
  const skippedNew = includeQuotaDetails && decks.length && !queue.dueCount && stats.todayNew >= params.dailyNewLimit
    ? await countFreshCards(context, decks, now, params.rolloverHour, signal) : 0;
  return { ...queue, newLimit: params.dailyNewLimit, todayNew: stats.todayNew, skippedNew, extraNew };
}

const EXTRA_NEW_KEY = 'itpk.ui.flashcard-extra-new.v1';
type ExtraNew = { day: number; base: number; applied: number };

function extraNewMarker(): ExtraNew | null {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(EXTRA_NEW_KEY) ?? 'null');
    if (!isRecord(value)) return null;
    const { day, base, applied } = value;
    if (typeof day === 'number' && typeof base === 'number' && typeof applied === 'number'
      && Number.isInteger(day) && Number.isInteger(base) && Number.isInteger(applied) && base >= 0 && applied > base) {
      return { day, base, applied };
    }
  } catch { /* 隐私模式下存储可能不可用。 */ }
  return null;
}

function saveExtraNew(marker: ExtraNew | null): void {
  try {
    if (marker) globalThis.localStorage?.setItem(EXTRA_NEW_KEY, JSON.stringify(marker));
    else globalThis.localStorage?.removeItem(EXTRA_NEW_KEY);
  } catch { /* 额度写入由后端负责。 */ }
}

export async function restoreExpiredExtraNew(backend: StudyBackend, now = Date.now()): Promise<number> {
  const marker = extraNewMarker();
  if (!marker) return 0;
  const params = await backend.getParams();
  if (params.dailyNewLimit === marker.applied) {
    if (studyDay(now, params.rolloverHour) === marker.day) return marker.applied - marker.base;
    await backend.updateParams({ dailyNewLimit: marker.base });
  }
  saveExtraNew(null);
  return 0;
}

export async function addExtraNew(backend: StudyBackend, now = Date.now()): Promise<number> {
  const extra = await restoreExpiredExtraNew(backend, now);
  const params = await backend.getParams();
  const { dailyNewLimit } = await backend.updateParams({ dailyNewLimit: params.dailyNewLimit + 10 });
  const base = params.dailyNewLimit - extra;
  saveExtraNew({ day: studyDay(now, params.rolloverHour), base, applied: dailyNewLimit });
  return dailyNewLimit - base;
}
