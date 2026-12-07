/** FSRS-6 复习工作台与复习、学习本共享的卡片内容解析。 */
import { asDictPack, audioPath, httpAudioUrl, isRecord } from '../bridge/assets';
import { createPlayButton, type AudioRequest } from '../components/audio-player';
import { createBreakdownPanel } from '../components/breakdown-panel';
import { btn, el, isShortcutBlocked, segmented, status, uiSwitch } from '../components/dom';
import { inlineNote } from '../components/inline-note';
import { openMenu, type MenuHandle, type MenuItem } from '../components/menu';
import { createNotebookPopover } from '../components/notebook-popover';
import { openSheet } from '../components/sheet';
import { showToast } from '../components/toast';
import { createWordPopover, renderWords, wordKey, type WordContext } from '../components/word-popover';
import { matchesLanguage } from '../state/language';
import { cardLanguage, isVocabularyCourse } from '../state/learning-preferences';
import { openStudyAt } from '../state/study-progress';
import type { CardDirection } from '../state/store';
import {
  activatePhraseDeck, activateStream, addExtraNew, availableDecks, categoryOf, courseDeckId, DECK_CATEGORIES, deckEnabled,
  defaultWordbookSource, dueDecks, importCourseGroups, notebookDeckId, openDeckNext, restoreExpiredExtraNew, takePendingDeck,
  type DeckCategory, type DeckQueue, type FlashcardDeck,
} from './flashcard-decks';
import { dictionaryDeckSource } from './dict-view';
import type { AppContext, ViewRenderer } from '../main';
import type { BreakdownChunk, DictEntry, DictPack, GroupData, ModuleData, SentenceData, VocabRow } from '../types/content';
import {
  RATINGS, normalizeGroupRef, sentenceRef, type Card, type CardRef, type DailyReviews,
  type GroupProgress, type IntervalPreviews, type Notebook, type Rating,
} from '../types/srs';

export { groupInputsForModule } from '../state/flashcard-decks';

const ratingLabels: Record<Rating, string> = { 1: '重来', 2: '困难', 3: '良好', 4: '简单' };
const directionLabels: Record<CardDirection, string> = { recall: '看中文，说意语', recognize: '看意语，想中文', listen: '盲听' };
const dayMs = 86_400_000;

/** 兼容公开的学习本跳转接口，统一使用一次性卡组路由。 */
export function setPendingReviewNotebook(notebookId: string): void {
  const id = notebookId.trim();
  if (id) openDeckNext(notebookDeckId(id));
  else consumePendingReviewNotebook();
}

export function consumePendingReviewNotebook(): string | null {
  const deck = takePendingDeck();
  const prefix = notebookDeckId('');
  if (deck?.startsWith(prefix)) return deck.slice(prefix.length);
  if (deck) openDeckNext(deck);
  return null;
}

export interface NormalizedDailyReview extends DailyReviews {
  ratio: number;
}

function dateTimestamp(date: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const timestamp = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) return undefined;
  return timestamp;
}

/** 使用后端学习日的日期标签，避免浏览器时区和换日时间改变统计窗口。 */
export function normalizeDailyReviews(days: readonly DailyReviews[], today?: string): NormalizedDailyReview[] {
  const counts = new Map<number, number>();
  for (const { date, count } of days) {
    const time = dateTimestamp(date);
    if (time === undefined || !Number.isFinite(count) || count < 0) continue;
    counts.set(time, Math.max(counts.get(time) ?? 0, Math.floor(count)));
  }
  const last = today ? dateTimestamp(today) : undefined;
  const end = last ?? (counts.size ? Math.max(...counts.keys()) : Math.floor(Date.now() / dayMs) * dayMs);
  const window = Array.from({ length: 14 }, (_, index) => {
    const time = end - (13 - index) * dayMs;
    return { date: new Date(time).toISOString().slice(0, 10), count: counts.get(time) ?? 0 };
  });
  const maxCount = Math.max(1, ...window.map(({ count }) => count));
  return window.map((day) => ({ ...day, ratio: day.count / maxCount }));
}

export function partitionGroupSentences(
  sentences: readonly SentenceData[], remainingIds: readonly string[], moduleId: string,
): { remaining: SentenceData[]; passed: SentenceData[] } {
  const ids = new Set(remainingIds.map((id) => sentenceRef(moduleId, id)));
  const remaining: SentenceData[] = [];
  const passed: SentenceData[] = [];
  for (const sentence of sentences) {
    (ids.has(sentenceRef(moduleId, sentence.id)) ? remaining : passed).push(sentence);
  }
  return { remaining, passed };
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const text = value.filter((item): item is string => typeof item === 'string' && !!item.trim()).join('；');
      if (text) return text;
    }
  }
  return '';
}

function metadataAudio(value: unknown): string | null {
  if (typeof value === 'string') return value || null;
  return isRecord(value) && typeof value.src === 'string' && value.present !== false ? value.src || null : null;
}

function audioRequest(card: CardRef, text: string, path: string | null, lang: string): AudioRequest | null {
  if (!text && !path) return null;
  const url = path ? httpAudioUrl(path) : null;
  return { text, courseId: card.courseId, lang, url, relativePath: url ? null : path };
}

function metadataSentence(meta: Record<string, unknown>, id: string): SentenceData {
  const nested = isRecord(meta.sentence) ? meta.sentence : {};
  const value = { ...meta, ...nested };
  const breakdown: BreakdownChunk[] = Array.isArray(value.breakdown)
    ? value.breakdown.flatMap((chunk) => isRecord(chunk) && typeof chunk.text === 'string' && typeof chunk.note === 'string'
      ? [{ text: chunk.text, note: chunk.note }] : [])
    : [];
  return {
    id,
    it: firstText(value.it, value.italian, value.text, value.exampleIt),
    zh: firstText(value.zh, value.chinese, value.translation, value.exampleZh),
    note: firstText(value.note, value.tip),
    audio: metadataAudio(value.audio ?? value.audioRel ?? value.audioPath),
    breakdown,
  };
}

type ContentContext = Pick<AppContext, 'backend' | 'store'>;

export interface ResolvedCardContent {
  title: string;
  italian: string;
  chinese: string;
  audio: AudioRequest | null;
  searchText?: string;
  sentence?: SentenceData;
  groupSentences?: SentenceData[];
  ipa?: string;
  pos?: string;
  gloss?: string;
  note?: string;
  sceneId?: string;
  phrase?: { register: string; level: string; exampleIt: string; exampleZh: string };
  wordContext: Omit<WordContext, 'word'>;
}

const dictionaryIndexes = new WeakMap<DictPack, Map<string, DictEntry[]>>();
function lookupWord(pack: DictPack, key: string): DictEntry[] {
  let index = dictionaryIndexes.get(pack);
  if (!index) {
    index = new Map();
    for (const entry of pack.entries) {
      const entryKey = wordKey(entry.word);
      const senses = index.get(entryKey);
      if (senses) senses.push(entry);
      else index.set(entryKey, [entry]);
    }
    dictionaryIndexes.set(pack, index);
  }
  return index.get(key) ?? [];
}

interface ModuleContent {
  vocabulary: VocabRow[];
  groups: Map<string, GroupData>;
  sentences: Map<string, SentenceData>;
  sentenceScenes: Map<string, string>;
  dictionary: DictPack | null;
}

const moduleIndexes = new WeakMap<ModuleData, ModuleContent>();
function indexModule(module: ModuleData, courseId: string, moduleId: string): ModuleContent {
  const cached = moduleIndexes.get(module);
  if (cached) return cached;
  const groups = module.scenes.flatMap(({ groups }) => groups ?? []);
  const index = {
    vocabulary: module.scenes.flatMap(({ vocab }) => vocab ?? []),
    groups: new Map(groups.map((group) => [normalizeGroupRef(group.id), group])),
    sentences: new Map(groups.flatMap((group) => (group.sentences ?? [])
      .map((sentence) => [sentenceRef(moduleId, sentence.id), sentence] as const))),
    sentenceScenes: new Map(module.scenes.flatMap((scene) => scene.groups.flatMap((group) => group.sentences
      .map(({ id }) => [sentenceRef(moduleId, id), scene.id] as const)))),
    dictionary: asDictPack(module.dict, courseId),
  };
  moduleIndexes.set(module, index);
  return index;
}

/** 兼容来源不同的卡片元数据，优先使用课程中的句子与音频。 */
export async function resolveCardContent(card: Card, { backend, store }: ContentContext): Promise<ResolvedCardContent> {
  const { courseId, moduleId, refId } = card;
  const meta = isRecord(card.meta) ? card.meta : {};
  const synthetic = isVocabularyCourse(courseId);
  const module = moduleId && !synthetic && !['dict', 'notebook'].includes(moduleId) ? await store.loadModule(backend, courseId, moduleId).catch(() => null) : null;
  const index = module && indexModule(module, courseId, moduleId);
  const vocabulary = index?.vocabulary ?? [];
  const { courses, dictPacks } = store.getState().cache;
  const targetLang = cardLanguage(card, (id) => courses.get(id)?.manifest.targetLang);
  const wordContext: ResolvedCardContent['wordContext'] = { courseId, moduleId, targetLang, vocabulary };
  if (card.cardType === 'group') {
    const group = index?.groups.get(normalizeGroupRef(refId));
    const snapshots = new Map((Array.isArray(meta.sentences) ? meta.sentences : []).flatMap((value) =>
      isRecord(value) && typeof value.id === 'string'
        ? [[sentenceRef(moduleId, value.id), metadataSentence(value, value.id)] as const] : []));
    const ids = card.sentenceIds.length ? card.sentenceIds : (group?.sentences?.map(({ id }) => id) ?? [...snapshots.keys()]);
    const groupSentences = ids.map((id) => {
      const key = sentenceRef(moduleId, id);
      return index?.sentences.get(key) ?? snapshots.get(key) ?? { id: key, it: '', zh: '' };
    });
    const first = groupSentences.find((item) => item.it || item.zh);
    const audible = groupSentences.find((item) => item.it || audioPath(item.audio));
    return {
      title: firstText(group?.title, meta.groupTitle, meta.title, refId),
      italian: firstText(first?.it, meta.it),
      chinese: firstText(first?.zh, meta.zh, meta.sceneTitle),
      searchText: groupSentences.flatMap((sentence) => [sentence.it, sentence.zh]).join(' '),
      audio: audible ? audioRequest(card, audible.it, audioPath(audible.audio), targetLang) : null,
      groupSentences,
      sceneId: firstText(meta.sceneId, first && index?.sentenceScenes.get(sentenceRef(moduleId, first.id))),
      wordContext,
    };
  }

  if (card.cardType === 'sentence') {
    const id = sentenceRef(moduleId, firstText(meta.sentenceId, refId));
    const snapshot = metadataSentence(meta, id);
    const original = index?.sentences.get(id) ?? index?.sentences.get(sentenceRef(moduleId, refId));
    const sentence: SentenceData = original ? {
      ...original,
      it: firstText(original.it, snapshot.it),
      zh: firstText(original.zh, snapshot.zh),
      note: firstText(original.note, original.tip, snapshot.note),
      audio: audioPath(original.audio) ?? audioPath(snapshot.audio),
      breakdown: original.breakdown?.length ? original.breakdown : snapshot.breakdown ?? null,
    } : snapshot;
    return {
      title: firstText(meta.title),
      italian: sentence.it, chinese: sentence.zh, sentence, wordContext,
      sceneId: firstText(index?.sentenceScenes.get(sentenceRef(moduleId, sentence.id)), meta.sceneId),
      audio: audioRequest(card, sentence.it, audioPath(sentence.audio), targetLang),
    };
  }

  if (meta.kind === 'phrase') {
    const italian = firstText(meta.it, refId);
    const phrase = {
      register: firstText(meta.register), level: firstText(meta.level),
      exampleIt: firstText(meta.exampleIt), exampleZh: firstText(meta.exampleZh),
    };
    const note = firstText(meta.note);
    return {
      title: '短语', italian, chinese: firstText(meta.zh), note, phrase, wordContext,
      searchText: [phrase.exampleIt, phrase.exampleZh, phrase.register, note].join(' '),
      audio: audioRequest(card, italian, metadataAudio(meta.audio), targetLang),
    };
  }

  const italian = firstText(meta.word, meta.it, meta.term, refId);
  const key = wordKey(italian);
  const vocab = vocabulary.find((item) => wordKey(item.term) === key)
    ?? vocabulary.find((item) => wordKey(item.lemma) === key);
  const loadedOverlay = synthetic ? null : await store.loadCourseDict(backend, courseId).catch(() => null);
  const overlay = loadedOverlay && matchesLanguage(loadedOverlay.targetLang, targetLang) ? loadedOverlay : null;
  const compact = index?.dictionary ?? null;
  const packs = [...dictPacks.values()].map(({ manifest }) => manifest)
    .filter((pack) => (!pack.courseId || pack.courseId === courseId)
      && matchesLanguage(pack.targetLang, targetLang));
  const dictionaries = [overlay, compact, ...packs].filter((pack): pack is DictPack => pack !== null);
  const entries = dictionaries.flatMap((pack) => lookupWord(pack, key));
  const lemma = firstText(meta.lemma, vocab?.lemma, entries.find((entry) => entry.formOf)?.formOf,
    entries.find((entry) => entry.lemma)?.lemma);
  const lemmaEntries = lemma && wordKey(lemma) !== key ? dictionaries.flatMap((pack) => lookupWord(pack, wordKey(lemma))) : [];
  const senses = [...entries, ...lemmaEntries];
  const chinese = firstText(meta.zh, meta.translation, meta.meaning, meta.exampleZh, vocab?.zh,
    [...new Set(senses.flatMap((entry) => entry.zh ?? []))]);
  const gloss = firstText(meta.gloss, meta.en, [...new Set(senses.flatMap((entry) => entry.en ?? []))]);
  const audio = metadataAudio(meta.audio ?? meta.audioRel ?? meta.audioPath)
    ?? audioPath(vocab?.audio) ?? entries.find((entry) => entry.audio)?.audio ?? null;
  return {
    title: firstText(meta.title), italian, chinese, gloss,
    ipa: firstText(meta.ipa, senses.find((entry) => entry.ipa)?.ipa),
    pos: firstText(meta.pos, vocab?.pos, senses.find((entry) => entry.pos)?.pos),
    note: firstText(meta.note, vocab?.tip, senses.find((entry) => entry.note)?.note),
    searchText: [lemma, gloss].filter(Boolean).join(' '),
    wordContext: { ...wordContext, dictionary: overlay ?? compact, dictionaryPacks: packs },
    audio: audioRequest({ ...card, courseId: firstText(meta.audioCourseId, courseId) }, italian, audio, targetLang),
  };
}

function reviewChart(days: readonly DailyReviews[]): HTMLElement {
  const figure = el('figure', 'fc-chart');
  const recent = normalizeDailyReviews(days);
  const total = recent.reduce((sum, { count }) => sum + count, 0);
  figure.append(el('figcaption', '', '近 14 天 · 共 ' + total + ' 次'));
  const chart = el('ol', 'fc-bars');
  for (const [index, { date, count, ratio }] of recent.entries()) {
    const label = date + ' · ' + count + ' 次';
    const item = el('li', 'fc-bar-day');
    item.title = label;
    item.tabIndex = 0;
    item.style.setProperty('--fc-count', (100 * ratio) + '%');
    if (index === recent.length - 1) item.dataset.today = '';
    const fill = el('span', 'fc-bar-fill');
    fill.setAttribute('aria-hidden', 'true');
    const stamp = el('time', 'fc-bar-date', date.slice(5).replace('-', '/'));
    stamp.dateTime = date;
    stamp.setAttribute('aria-hidden', 'true');
    item.append(fill, stamp, el('span', 'sr-only', label));
    chart.append(item);
  }
  figure.append(chart);
  return figure;
}

interface ReviewCard {
  card: Card;
  content: ResolvedCardContent;
  progress: GroupProgress | null;
  previews: IntervalPreviews | null;
  revealed: boolean;
  expanded: string | null;
  page: number;
}

interface ReviewEvent {
  eventId: string;
  cardId: string;
  rating: Rating;
  now: number;
}

interface RefreshOptions {
  keepGraduated?: boolean;
  focus?: boolean;
  restore?: Card;
}

const PAGER_HEIGHT = 32;

export const renderReviewView: ViewRenderer = (container, context) => {
  const { backend, store, signal, audioPlayer, chrome, back, layout } = context;
  if (signal.aborted) return;
  chrome.setTopbar({ title: '闪卡' });
  const notebookPopover = createNotebookPopover(backend, store);
  const wordPopover = createWordPopover({ backend, audioPlayer, notebookPopover });
  const hall = el('section', 'fc-hall');
  const statsLine = el('div', 'fc-statline');
  const statText = el('span', '', '今日 — 次 · 连续 — 天');
  const stats = el('details', 'fc-stats');
  const statsToggle = el('summary', '', '📊 统计');
  const chartHost = el('div', 'fc-chart-host');
  stats.append(statsToggle);
  statsLine.append(statText, stats);
  const today = el('div', 'fc-today');
  const todayCount = status('— 待复习 · — 新卡');
  const startAll = btn('开始今日复习', () => void start(null), 'btn-s');
  today.append(todayCount, startAll);
  let category: DeckCategory = 'all';
  const categories = segmented('卡组分类', Object.entries(DECK_CATEGORIES) as [DeckCategory, string][], category,
    (id) => { category = id; renderDecks(); });
  categories.classList.add('fc-cats');
  const deckList = el('ul', 'fc-decks');
  hall.append(statsLine, chartHost, today, categories, deckList);
  chartHost.hidden = true;
  stats.addEventListener('toggle', () => { chartHost.hidden = !stats.open; });

  const session = el('section', 'fc-stage');
  session.hidden = true;
  const sessionHead = el('header', 'fc-bar');
  const sessionTitle = el('strong');
  sessionTitle.tabIndex = -1;
  const titleBox = el('div', 'fc-bar-title');
  const passCount = el('span');
  const progressLine = el('i', 'fc-bar-progress');
  progressLine.setAttribute('aria-hidden', 'true');
  titleBox.append(sessionTitle, passCount);
  const returnToHall = btn('← 返回', endSession, 'icon-btn');
  returnToHall.dataset.act = 'exit';
  const undo = btn('↩ 撤销', () => void undoReview(), 'icon-btn');
  undo.dataset.act = 'undo';
  const more = btn('⋯', () => showSessionMenu(), 'icon-btn');
  more.dataset.act = 'menu';
  more.setAttribute('aria-label', '刷卡选项');
  more.setAttribute('aria-haspopup', 'menu');
  sessionHead.append(returnToHall, titleBox, undo, more, progressLine);
  const cardHost = el('div', 'fc-body');
  const dock = el('footer', 'fc-dock');
  session.append(sessionHead, cardHost, dock);
  container.replaceChildren(hall, session);

  let selectedDeck: FlashcardDeck | null = null;
  let inSession = false;
  let preparing = false;
  let queue: DeckQueue | null = null;
  let active: ReviewCard | null = null;
  let playKey: string | null = null;
  let pendingReview: ReviewEvent | null = null;
  let lastReview: ReviewEvent | null = null;
  let ratingReadyAt = 0;
  let generation = 0;
  let statsGeneration = 0;
  let listGeneration = 0;
  let hallGeneration = 0;
  let loading = false;
  let writing = false;
  let refreshAfterWrite = false;
  let books: Notebook[] = [];
  let catalogLoaded = false;
  let phrasesLoaded = false;
  let extraNew = 0;
  let directionOverride: CardDirection | null = null;
  let releaseBack: (() => void) | null = null;
  let menu: MenuHandle | null = null;
  let passedSheet: ReturnType<typeof openSheet> | null = null;
  const breakdowns: ReturnType<typeof createBreakdownPanel>[] = [];
  const rowButtons = new Map<string, { prompt: HTMLButtonElement; pass: HTMLButtonElement; play: HTMLButtonElement | null }>();
  const ratingButtons = new Map<Rating, HTMLButtonElement>();
  let singlePlay: HTMLButtonElement | null = null;
  let rowHeight = 48;
  let bodyHeight = 0;
  let perPage = 1;

  function shortcut(button: HTMLElement, label: string, keys: string): void {
    button.title = layout.compact ? label : label + '（' + keys + '）';
  }

  function showError(message: string): void {
    if (!signal.aborted) showToast(message, { kind: 'error' });
  }

  async function refreshHallCount(decks: readonly FlashcardDeck[]) {
    const request = ++hallGeneration;
    try {
      const result = await dueDecks(context, decks, Date.now());
      if (request === hallGeneration && !signal.aborted && !inSession) {
        todayCount.textContent = (result.dueCount - result.newCount) + ' 待复习 · ' + result.newCount + ' 新卡';
      }
    } catch {
      if (request === hallGeneration && !signal.aborted) todayCount.textContent = '— 待复习 · — 新卡';
    }
  }

  function renderDecks() {
    if (signal.aborted || inSession) return;
    const decks = availableDecks(store, books);
    const enabled = decks.filter((deck) => deckEnabled(store, deck));
    startAll.disabled = preparing || !enabled.length;
    const matching = decks.filter((deck) => category === 'all' || categoryOf(deck) === category);
    deckList.replaceChildren(...matching.map((deck, index) => {
      const enabled = deckEnabled(store, deck);
      const kind = categoryOf(deck);
      const row = el('li', 'fc-deck');
      row.dataset.enabled = String(enabled);
      row.dataset.category = kind;
      const title = el('strong');
      title.append(inlineNote(deck.title));
      const info = el('div', 'fc-deck-main');
      const detail = 'detail' in deck ? deck.detail + ' · ' : '';
      info.append(title, el('small', '', DECK_CATEGORIES[kind] + ' · ' + detail + (enabled ? '已加入每日队列' : '已暂停')));
      const toggle = uiSwitch('推送到闪卡 · ' + deck.title, enabled, (next) => {
        store.learning.setEnabled(deck.id, next);
        renderDecks();
        deckList.querySelectorAll<HTMLButtonElement>('.ui-switch')[index]?.focus({ preventScroll: true });
      });
      const go = btn('▶', () => void start(deck), 'fc-deck-go icon-btn');
      go.disabled = preparing;
      go.title = '开始刷卡 · ' + deck.title;
      go.setAttribute('aria-label', go.title);
      row.append(toggle, info, go);
      if (deck.source === 'course') {
        const options = btn('⋯', () => {
          menu?.close();
          menu = openMenu(options, [
            { label: '同步整课', run: () => void syncCourse(deck) },
            { label: '已毕业句组', run: () => void showGraduated(deck) },
          ]);
        }, 'icon-btn');
        options.disabled = preparing;
        options.setAttribute('aria-label', '卡组管理 · ' + deck.title);
        options.setAttribute('aria-haspopup', 'menu');
        row.append(options);
      } else row.append(el('span'));
      return row;
    }));
    if (!matching.length) {
      const ready = category === 'phrases' ? phrasesLoaded : catalogLoaded;
      deckList.append(el('li', 'fc-deck-empty', ready ? '当前语言暂无此类卡组。' : '正在读取卡组…'));
    }
    void refreshHallCount(enabled);
  }

  async function syncCourse(deck: FlashcardDeck): Promise<void> {
    if (deck.source !== 'course' || preparing) return;
    const course = store.availableCourses().find(({ courseId }) => courseId === deck.key);
    if (!course) return;
    preparing = true;
    renderDecks();
    try {
      const { groups } = await importCourseGroups(context, course, { signal });
      if (!signal.aborted) showToast(groups ? '已同步 ' + groups + ' 个课程句组' : '课程暂无可同步句组');
    } catch { showError('课程同步未完成，可重试'); }
    finally { preparing = false; renderDecks(); }
  }

  async function showGraduated(deck: FlashcardDeck): Promise<void> {
    if (deck.source !== 'course') return;
    const body = el('div', 'fc-sheet-content');
    const message = status('正在读取已毕业句组…');
    const list = el('ul', 'fc-decks');
    body.append(message, list);
    const close = () => sheet.close();
    const sheet = openSheet({ title: deck.title.replace(/\x60/g, '') + ' · 已毕业句组',
      side: 'full', body, onClose: () => signal.removeEventListener('abort', close) });
    signal.addEventListener('abort', close, { once: true });
    try {
      const snapshot: unknown = JSON.parse(await backend.exportBackupJson());
      if (!isRecord(snapshot) || !isRecord(snapshot.tables) || !Array.isArray(snapshot.tables.srs_cards)) {
        throw new TypeError('无法读取卡组');
      }
      if (signal.aborted || !sheet.element.isConnected) return;
      const ids = store.learning.groupScope(deck.id);
      const rows = snapshot.tables.srs_cards.flatMap((card) =>
        isRecord(card) && card.course_id === deck.key && card.card_type === 'group' && card.status === 'graduated'
        && typeof card.card_id === 'string' && (!ids || ids.includes(card.card_id)) ? [card] : []);
      function updateCount() {
        const count = list.childElementCount;
        message.textContent = count ? count + ' 个已毕业句组' : '此卡组暂无已毕业句组。';
      }
      for (const card of rows) {
        const id = String(card.card_id);
        const meta: unknown = typeof card.meta_json === 'string' ? JSON.parse(card.meta_json) : card.meta_json;
        const row = el('li', 'fc-sheet-row');
        const title = el('strong');
        title.append(inlineNote(firstText(isRecord(meta) && meta.title, card.ref_id, id)));
        const reset = btn('重置本组 Pass', async () => {
          reset.disabled = true;
          try {
            await backend.resetGroupPass(id);
            row.remove();
            updateCount();
            await refresh();
          } catch {
            reset.disabled = false;
            showError('重置 Pass 失败，请重试。');
          }
        });
        row.append(title, reset);
        list.append(row);
      }
      updateCount();
    } catch { if (!signal.aborted) message.textContent = '已毕业句组暂时无法读取。'; }
  }

  async function stage(deck: FlashcardDeck, taskSignal = signal): Promise<number> {
    if (deck.source === 'phrase') return activatePhraseDeck(context, deck, { signal: taskSignal });
    if (deck.source === 'wordbook') return activateStream(context, deck, () => defaultWordbookSource(store, deck.id), { signal: taskSignal });
    if (deck.source !== 'dictionary') return 0;
    const saved = store.learning.dictionaries(deck.lang).find(({ id }) => id === deck.id);
    return saved ? activateStream(context, deck, () => dictionaryDeckSource(context, deck.lang, saved.scope, taskSignal),
      { signal: taskSignal }) : 0;
  }

  let sessionController: AbortController | null = null;

  async function start(deck: FlashcardDeck | null) {
    if (signal.aborted || preparing || writing || inSession) return;
    preparing = true;
    inSession = true;
    menu?.close();
    const controller = new AbortController();
    sessionController = controller;
    selectedDeck = deck;
    hall.hidden = true;
    session.hidden = false;
    chrome.setImmersive(true);
    function closeSession() {
      if (!inSession || signal.aborted) return;
      if (writing) releaseBack = back.push({ id: 'fc-session', close: closeSession });
      else endSession();
    }
    releaseBack = back.push({ id: 'fc-session', close: closeSession });
    rowHeight = parseFloat(getComputedStyle(session).getPropertyValue('--h-row')) || rowHeight;
    loading = true;
    renderCard(true);
    try {
      if (deck) store.learning.setEnabled(deck.id, true);
      if (deck?.source === 'course' && store.learning.groupScope(deck.id) === undefined) {
        const course = store.availableCourses().find(({ courseId }) => courseId === deck.key);
        if (course) await importCourseGroups(context, course, { signal: controller.signal });
      }
      if (!controller.signal.aborted) await refresh({ focus: true });
    } catch {
      if (!controller.signal.aborted) {
        loading = false;
        renderCard(true);
        showError('卡组准备未完成，请返回卡组大厅重试。');
      }
    } finally {
      if (sessionController === controller) {
        preparing = false;
        updateButtons();
        if (refreshAfterWrite) {
          refreshAfterWrite = false;
          void refresh();
        }
      }
    }
  }

  function endSession(moveFocus = true): void {
    if (!inSession || writing) return;
    generation++;
    inSession = false;
    preparing = false;
    sessionController?.abort();
    sessionController = null;
    releaseBack?.();
    releaseBack = null;
    chrome.setImmersive(false);
    selectedDeck = null;
    directionOverride = null;
    active = null;
    queue = null;
    pendingReview = null;
    lastReview = null;
    playKey = null;
    ratingReadyAt = 0;
    refreshAfterWrite = false;
    loading = false;
    menu?.close();
    passedSheet?.close();
    closeCardUi();
    hall.hidden = false;
    session.hidden = true;
    renderDecks();
    void refreshStats(Date.now());
    if (moveFocus) startAll.focus({ preventScroll: true });
  }

  function updateButtons(): void {
    returnToHall.disabled = writing;
    undo.disabled = loading || writing || lastReview === null || pendingReview !== null;
    more.disabled = loading || writing;
    session.setAttribute('aria-busy', String(loading || writing));
    for (const button of session.querySelectorAll<HTMLButtonElement>('[data-fc-write]')) {
      button.disabled = loading || writing || pendingReview !== null;
    }
    for (const [rating, button] of ratingButtons) {
      button.disabled = loading || writing || (pendingReview !== null && pendingReview.rating !== rating);
    }
  }

  function closeCardUi(): void {
    wordPopover.close(false);
    notebookPopover.close(false);
    audioPlayer.stop();
    for (const breakdown of breakdowns.splice(0)) breakdown.destroy();
    rowButtons.clear();
    ratingButtons.clear();
    singlePlay = null;
  }

  function direction(): CardDirection {
    return directionOverride ?? store.getState().settings.cardDirection;
  }

  function maybePlay(button: HTMLButtonElement | null, face: 'front' | 'back' | 'row'): void {
    const mode = store.getState().settings.autoPlay;
    const shouldPlay = direction() === 'listen' ? face !== 'back'
      : mode === 'both' || mode === face || (face === 'row' && mode !== 'off');
    if (shouldPlay) button?.click();
  }

  function playButton(request: AudioRequest | null, front = false): HTMLButtonElement | null {
    if (!request) return null;
    const button = createPlayButton(audioPlayer, request, {
      className: 'play', label: front ? '听音回想' : '朗读',
    });
    shortcut(button, front ? '听音回想' : '朗读', 'P');
    return button;
  }

  function writeButton(label: string, onClick: () => void, className?: string): HTMLButtonElement {
    const button = btn(label, onClick, className);
    button.dataset.fcWrite = '';
    return button;
  }

  function addToNotebook(reference: CardRef, label: string): HTMLButtonElement {
    const button = btn('🔖', () => {
      wordPopover.close(false);
      void notebookPopover.open(button, { reference, label, onChange: () => void refreshNotebooks() });
    }, 'icon-btn');
    button.setAttribute('aria-label', '收进本子');
    button.setAttribute('aria-haspopup', 'dialog');
    button.title = '收进本子';
    return button;
  }

  function jumpToStudy(state: ReviewCard, sentence: SentenceData): void {
    const { card, content } = state;
    if (writing || !content.sceneId) return;
    const deckId = selectedDeck?.id;
    // 清理当前视图的返回层，保留这次跨视图导航产生的历史记录。
    back.clear();
    endSession(false);
    openStudyAt(context, {
      courseId: card.courseId, moduleId: card.moduleId, sceneId: content.sceneId,
      sentenceId: sentenceRef(card.moduleId, sentence.id),
    });
    const dismiss = showToast('来自闪卡', { action: { label: '返回闪卡', run: () => {
      if (deckId) openDeckNext(deckId);
      context.navigate('review');
    } } });
    const unsubscribe = store.subscribe((state) => {
      if (state.activeView === 'study') return;
      unsubscribe();
      dismiss();
    });
    window.setTimeout(unsubscribe, 6000);
  }

  function appendNote(target: HTMLElement, text: string | undefined): void {
    if (!text) return;
    const note = el('p', 'tip');
    note.append(inlineNote(text));
    target.append(note);
  }

  function sentenceRequest(state: ReviewCard, sentence: SentenceData): AudioRequest | null {
    return audioRequest(state.card, sentence.it, audioPath(sentence.audio),
      state.content.wordContext.targetLang ?? store.getState().settings.targetLang);
  }

  function renderAnswer(state: ReviewCard, sentence?: SentenceData, group = false): HTMLElement {
    const { card, content } = state;
    const { showChinese, showNotes } = store.getState().settings;
    const answer = el('div', group ? 'fc-row-answer' : 'fc-answer');
    const it = sentence?.it ?? content.italian;
    const zh = sentence?.zh ?? content.chinese;
    const translationFirst = direction() === 'recognize';
    if (translationFirst && zh) answer.append(el('p', 'zh', zh));
    const italian = el('p', 'it');
    renderWords(italian, it || '课程中未找到原句', { ...content.wordContext, popover: wordPopover });
    const text = el('div', 'fc-answer-line');
    if (!group) {
      singlePlay = playButton(content.audio);
      if (singlePlay) text.append(singlePlay);
    }
    text.append(italian);
    answer.append(text);
    if (!translationFirst && zh && (showChinese || direction() === 'listen')) answer.append(el('p', 'zh', zh));
    if (content.phrase) {
      const { exampleIt, exampleZh } = content.phrase;
      if (exampleIt) {
        const example = el('p', 'fc-example it');
        renderWords(example, exampleIt, { ...content.wordContext, popover: wordPopover });
        answer.append(example);
      }
      if (exampleZh && showChinese) answer.append(el('p', 'zh', exampleZh));
    }
    const pronunciation = [content.ipa, content.pos].filter(Boolean).join(' · ');
    if (pronunciation) answer.append(el('p', 'tip', pronunciation));
    if (content.gloss) answer.append(el('p', 'tip', content.gloss));
    if (showNotes) appendNote(answer, sentence ? firstText(sentence.note, sentence.tip) : content.note);
    const tools = el('div', 'fc-row-tools');
    const reference: CardRef = group && sentence ? {
      courseId: card.courseId, moduleId: card.moduleId, cardType: 'sentence', refId: sentenceRef(card.moduleId, sentence.id),
      meta: { it: sentence.it, zh: sentence.zh, audio: audioPath(sentence.audio),
        ...(content.sceneId ? { sceneId: content.sceneId } : {}) },
    } : card;
    const chunks = sentence && (sentence.breakdown ?? sentence.grammar_breakdown);
    if (sentence && chunks?.length) {
      const breakdown = createBreakdownPanel(store);
      breakdowns.push(breakdown);
      breakdown.setSentence({ id: sentence.id, breakdown: chunks });
      if (group) breakdown.setOpen(true);
      for (const node of breakdown.element.querySelectorAll('.cn')) {
        node.replaceChildren(inlineNote(node.textContent ?? ''));
      }
      tools.append(breakdown.toggleButton);
      answer.append(breakdown.element);
    }
    tools.append(addToNotebook(reference, it || card.refId));
    if (sentence && content.sceneId && !isVocabularyCourse(card.courseId) && card.moduleId !== 'notebook') {
      tools.append(btn('📖 回原场景', () => jumpToStudy(state, sentence)));
    }
    answer.append(tools);
    return answer;
  }

  function renderSingle(state: ReviewCard): HTMLElement {
    const face = el('article', 'fc-single');
    if (state.revealed) {
      face.append(renderAnswer(state, state.content.sentence));
      return face;
    }
    const { content } = state;
    const mode = direction();
    const text = mode === 'listen' ? '第 1 句'
      : mode === 'recognize' ? content.italian : content.chinese;
    const prompt = el('div', 'fc-prompt');
    singlePlay = playButton(content.audio, true);
    if (singlePlay) prompt.append(singlePlay);
    const words = el('p', mode === 'recognize' ? 'it' : 'zh', text || '听音回想');
    if (mode === 'recognize') words.lang = content.wordContext.targetLang ?? '';
    prompt.append(words);
    if (content.phrase && mode !== 'listen') {
      const hint = [content.phrase.level, content.phrase.register].filter(Boolean).join(' · ');
      if (hint) prompt.append(el('p', 'tip', hint));
    }
    face.append(prompt);
    return face;
  }

  function revealSingle(state: ReviewCard): void {
    if (active !== state || state.progress || state.revealed) return;
    state.revealed = true;
    renderCard(true);
    maybePlay(singlePlay, 'back');
  }

  function groupSentences(state: ReviewCard) {
    const sentences = state.content.groupSentences ?? [];
    const ids = state.progress?.total ? state.progress.remainingIds : sentences.map(({ id }) => id);
    return partitionGroupSentences(sentences, ids, state.card.moduleId);
  }

  function updatePageSize(state: ReviewCard, preserveFocus = false): void {
    const { groupLayout } = store.getState().settings;
    const count = groupSentences(state).remaining.length;
    const reserve = Math.max(160, Math.min(260, Math.round(bodyHeight * .45)));
    const fullPageRows = Math.max(1, Math.floor((bodyHeight - reserve) / rowHeight));
    const pager = count > (groupLayout === 'focus' ? 1 : fullPageRows) ? PAGER_HEIGHT : 0;
    const next = groupLayout === 'focus' ? 1 : Math.max(1, Math.floor((bodyHeight - pager - reserve) / rowHeight));
    if (preserveFocus && next !== perPage) {
      const { remaining } = groupSentences(state);
      const index = remaining.findIndex(({ id }) => sentenceRef(state.card.moduleId, id) === (state.expanded ?? playKey));
      state.page = Math.floor((index < 0 ? state.page * perPage : index) / next);
    }
    perPage = next;
    state.page = Math.min(state.page, Math.max(0, Math.ceil(count / next) - 1));
    const rows = Math.min(next, Math.max(1, count - next * state.page));
    const available = Math.max(0, bodyHeight - pager - rows * rowHeight);
    session.style.setProperty('--fc-answer-h', Math.min(available, groupLayout === 'focus' ? available : reserve + rowHeight - 8) + 'px');
  }

  function movePage(state: ReviewCard, page: number, focus = false): void {
    const pages = Math.ceil(groupSentences(state).remaining.length / perPage);
    if (page < 0 || page >= pages || page === state.page) return;
    state.page = page;
    state.expanded = null;
    playKey = null;
    renderCard(focus);
    if (focus) rowButtons.values().next().value?.prompt.focus({ preventScroll: true });
  }

  function toggleRow(state: ReviewCard, key: string): void {
    state.expanded = state.expanded === key ? null : key;
    playKey = key;
    renderCard();
    const row = rowButtons.get(key);
    row?.prompt.focus({ preventScroll: true });
    if (state.expanded) maybePlay(row?.play ?? null, 'row');
  }

  function renderGroup(state: ReviewCard): HTMLElement {
    const { card, content, progress } = state;
    const group = el('div', 'fc-group');
    const { remaining, passed } = groupSentences(state);
    if (!remaining.length) {
      const message = progress?.allPassed ? '本组已毕业 🎉' : '课程中未找到本组例句。';
      const empty = el('div', 'fc-empty');
      empty.append(status(message));
      if (passed.length) empty.append(btn('复看已 Pass（' + passed.length + '）', () => showPassed(state)));
      group.append(empty);
      return group;
    }
    const pages = Math.ceil(remaining.length / perPage);
    const start = state.page * perPage;
    const list = el('ol', 'fc-list');
    for (const sentence of remaining.slice(start, start + perPage)) {
      const key = sentenceRef(card.moduleId, sentence.id);
      const index = content.groupSentences?.indexOf(sentence) ?? -1;
      const row = el('li', 'fc-row');
      row.dataset.key = key;
      const line = el('div', 'fc-row-line');
      const opened = state.expanded === key;
      const play = playButton(sentenceRequest(state, sentence), !opened);
      const mode = direction();
      const text = mode === 'listen' ? '第 ' + (index + 1) + ' 句'
        : mode === 'recognize' ? sentence.it : sentence.zh;
      const prompt = btn(text || '听音回想', () => toggleRow(state, key), 'fc-row-prompt');
      prompt.setAttribute('aria-expanded', String(opened));
      shortcut(prompt, text || '听音回想', 'Enter');
      if (mode === 'recognize') prompt.lang = content.wordContext.targetLang ?? '';
      const pass = writeButton('✓', () => void updateGroup(state, key, row), 'fc-row-pass icon-btn');
      pass.setAttribute('aria-label', 'Pass 第 ' + (index + 1) + ' 句');
      pass.setAttribute('aria-pressed', 'false');
      shortcut(pass, 'Pass', 'X');
      rowButtons.set(key, { prompt, pass, play });
      line.append(play ?? el('span'), prompt, pass);
      line.addEventListener('click', (event) => {
        if (event.target === line) toggleRow(state, key);
      });
      row.addEventListener('focusin', () => { playKey = key; });
      row.addEventListener('pointerdown', () => { playKey = key; });
      row.append(line);
      if (opened) {
        const answer = renderAnswer(state, sentence, true);
        answer.id = 'fc-row-answer-' + index;
        prompt.setAttribute('aria-controls', answer.id);
        row.append(answer);
      }
      list.append(row);
    }
    group.append(list);
    if (pages > 1) {
      const pager = el('nav', 'fc-pager');
      pager.setAttribute('aria-label', '组卡分页');
      const prev = btn('‹', () => movePage(state, state.page - 1, true), 'icon-btn');
      const next = btn('›', () => movePage(state, state.page + 1, true), 'icon-btn');
      prev.setAttribute('aria-label', '上一页');
      next.setAttribute('aria-label', '下一页');
      shortcut(prev, '上一页', '←');
      shortcut(next, '下一页', '→');
      prev.disabled = state.page === 0;
      next.disabled = state.page + 1 === pages;
      pager.append(prev, el('span', '', (state.page + 1) + '/' + pages), next);
      group.append(pager);
    }
    return group;
  }

  function showPassed(state: ReviewCard): void {
    passedSheet?.close();
    const list = el('ul', 'fc-decks');
    for (const sentence of groupSentences(state).passed) {
      const row = el('li', 'fc-sheet-row');
      const play = playButton(sentenceRequest(state, sentence));
      const text = el('div', 'fc-deck-main');
      const italian = el('p', 'it', sentence.it);
      italian.lang = state.content.wordContext.targetLang ?? '';
      text.append(italian, el('p', 'zh', sentence.zh));
      const cancel = btn('取消 Pass', () => {
        passedSheet?.close();
        void updateGroup(state, sentenceRef(state.card.moduleId, sentence.id));
      });
      if (play) row.append(play);
      row.append(text, cancel);
      list.append(row);
    }
    passedSheet = openSheet({ side: 'full', title: '复看已 Pass', body: list,
      onClose: () => { passedSheet = null; } });
  }

  function showSessionMenu(): void {
    menu?.close();
    const state = active;
    const counts = queue ? '剩 ' + queue.dueCount + ' · 新卡 ' + queue.newCount + ' · 学习中 ' + queue.learningCount
      + ' · 复习 ' + queue.reviewCount : '暂无队列';
    const items: MenuItem[] = [{ node: el('p', 'fc-menu-count', counts) }];
    if (state?.progress) {
      const { passed } = groupSentences(state);
      const focus = store.getState().settings.groupLayout === 'focus';
      const course = availableDecks(store, books).find(({ id }) => id === courseDeckId(state.card.courseId));
      items.push(
        { label: focus ? '布局 · 分页列表' : '布局 · 单句专注',
          run: () => store.updateSettings({ groupLayout: focus ? 'paged' : 'focus' }) },
        { label: '复看已 Pass（' + passed.length + '）', disabled: !passed.length, run: () => showPassed(state) },
        { label: '重置本组 Pass', disabled: !passed.length, run: () => void updateGroup(state) },
      );
      if (course) items.push({ label: '已毕业句组', run: () => void showGraduated(course) });
    }
    for (const [key, label] of Object.entries(directionLabels) as [CardDirection, string][]) {
      items.push({ label, ...(direction() === key ? { icon: '✓' } : {}), run: () => {
        directionOverride = key;
        renderCard(true);
        if (active && !active.progress && !active.revealed) maybePlay(singlePlay, 'front');
      } });
    }
    menu = openMenu(more, items, '刷卡选项');
  }

  function renderRatings(state: ReviewCard): HTMLElement {
    if (state.progress?.allPassed) {
      return writeButton('下一张', () => void refresh({ keepGraduated: false, focus: true }), 'btn-s');
    }
    if (!state.progress && !state.revealed) {
      const reveal = btn('显示答案', () => revealSingle(state), 'btn-s');
      shortcut(reveal, '显示答案', '空格');
      return reveal;
    }
    if (!state.previews) return btn('重试间隔预览', () => void refresh(), 'btn-s');
    const { ratingMode, showIntervals } = store.getState().settings;
    const ratings = el('div', 'fc-ratings');
    ratings.setAttribute('role', 'group');
    ratings.setAttribute('aria-label', 'FSRS-6 评分');
    // 未确认的旧评分保留原快捷键和重试入口，直至同一事件确认。
    const two = ratingMode === 2 && (!pendingReview || pendingReview.rating === 1 || pendingReview.rating === 3);
    const choices: readonly Rating[] = two ? [1, 3] : RATINGS;
    for (const [index, rating] of choices.entries()) {
      const label = two ? rating === 1 ? '忘了' : '记住了' : ratingLabels[rating];
      const preview = state.previews.find((item) => item.rating === rating);
      if (!preview) continue;
      const button = btn('', () => void submitRating(state, rating), 'fc-rating');
      button.dataset.rating = String(rating);
      button.append(el('span', '', label));
      if (showIntervals) button.append(el('small', '', preview.text));
      const description = showIntervals ? label + ' · 下次 ' + preview.text : label;
      button.setAttribute('aria-label', description);
      shortcut(button, description, String(index + 1) + (rating === 3 ? two ? ' / 空格 / Enter' : ' / 空格' : ''));
      ratingButtons.set(rating, button);
      ratings.append(button);
    }
    return ratings;
  }

  function renderEmpty(): HTMLElement {
    const empty = el('div', 'fc-empty');
    const actions = el('div', 'btns');
    if (loading) empty.append(status('正在读取复习队列…'));
    else if (!queue) {
      empty.append(status('复习队列暂时无法加载。'));
      actions.append(btn('刷新队列', () => void refresh({ focus: true }), 'btn-s'));
    } else if (queue.todayNew >= queue.newLimit && queue.skippedNew > 0) {
      empty.append(status('今日新卡额度已用完（' + queue.todayNew + '/' + queue.newLimit + '） · 还有 '
        + queue.skippedNew + ' 张新卡未学'));
      actions.append(writeButton('临时多学 10 张', () => void write(async () => {
        extraNew = await addExtraNew(backend);
        await refresh({ focus: true });
      }, '暂时无法增加新卡额度。'), 'btn-s'), btn('打开设置', () => context.openSettings('srs')));
    } else {
      empty.append(status('今日任务已完成 🎉'));
      actions.append(btn('返回大厅', () => endSession(), 'btn-s'));
    }
    if (actions.childElementCount) empty.append(actions);
    return empty;
  }

  function renderCard(focus = false): void {
    if (!inSession) return;
    const state = active;
    closeCardUi();
    const progress = state?.progress;
    session.dataset.type = state?.card.cardType ?? 'empty';
    session.dataset.face = state?.revealed ? 'back' : 'front';
    const title = progress && state ? state.content.title : selectedDeck?.title ?? '今日复习';
    sessionTitle.replaceChildren(inlineNote(title));
    sessionTitle.title = sessionTitle.textContent ?? '';
    passCount.textContent = progress ? progress.passedCount + '/' + progress.total : '';
    progressLine.style.setProperty('--p', (progress?.total ? 100 * progress.passedCount / progress.total : 0) + '%');
    shortcut(undo, '撤销上一张', 'Z / Ctrl+Z');
    if (state?.progress) updatePageSize(state);
    cardHost.replaceChildren(state ? (state.progress ? renderGroup(state) : renderSingle(state)) : renderEmpty());
    dock.replaceChildren(...(state ? [renderRatings(state)] : []));
    updateButtons();
    if (focus) sessionTitle.focus({ preventScroll: true });
  }

  cardHost.addEventListener('click', (event) => {
    if (!active || active.progress || active.revealed || !(event.target instanceof Element)) return;
    if (event.target.closest('button, a[href], input, textarea, select')) return;
    revealSingle(active);
  });

  async function refreshStats(now: number): Promise<void> {
    if (inSession) return;
    const request = ++statsGeneration;
    try {
      const result = await backend.getStats(now);
      if (signal.aborted || inSession || request !== statsGeneration) return;
      statText.textContent = '今日 ' + result.todayReviewed + ' 次 · 连续 ' + result.streak + ' 天';
      chartHost.replaceChildren(reviewChart(result.dailyReviews));
    } catch {
      if (signal.aborted || inSession || request !== statsGeneration) return;
      statText.textContent = '今日 — 次 · 连续 — 天';
      chartHost.replaceChildren(status('统计暂时无法加载'));
    }
  }

  async function refreshNotebooks(): Promise<void> {
    const request = ++listGeneration;
    try {
      const next = await backend.listNotebooks();
      if (signal.aborted || request !== listGeneration) return;
      books = next;
      catalogLoaded = true;
      renderDecks();
    } catch {
      if (request === listGeneration) showError('学习本列表暂时无法加载');
    }
  }

  async function sessionContent(card: Card, decks: readonly FlashcardDeck[]): Promise<ResolvedCardContent> {
    const content = await resolveCardContent(card, context);
    const book = decks.length === 1 && decks[0]?.source === 'notebook' ? decks[0].key : null;
    const edited = book ? store.learning.itemEdit(book, card.cardId) : undefined;
    if (!edited) return content;
    const lang = content.wordContext.targetLang ?? store.getState().settings.targetLang;
    return { ...content, italian: edited.text, chinese: edited.translation, note: edited.note,
      audio: edited.text === content.italian ? content.audio : audioRequest(card, edited.text, null, lang),
      ...(content.sentence ? { sentence: { ...content.sentence, it: edited.text, zh: edited.translation, note: edited.note,
        ...(edited.text !== content.italian ? { audio: null, breakdown: null, grammar_breakdown: null } : {}) } } : {}),
    };
  }

  async function refresh({ keepGraduated = true, focus = false, restore }: RefreshOptions = {}): Promise<void> {
    if (signal.aborted) return;
    if (!inSession) { renderDecks(); void refreshStats(Date.now()); return; }
    const request = ++generation;
    const taskSignal = sessionController?.signal ?? signal;
    const stale = () => signal.aborted || taskSignal.aborted || request !== generation;
    const decks = availableDecks(store, books).filter((deck) => selectedDeck
      ? deck.id === selectedDeck.id : deckEnabled(store, deck));
    const now = Date.now();
    loading = true;
    if (!active && !queue) renderCard();
    updateButtons();
    try {
      extraNew = await restoreExpiredExtraNew(backend, now);
      for (const deck of decks) {
        if (stale()) return;
        try { await stage(deck, taskSignal); }
        catch { if (!stale()) showError(deck.title + ' 暂时无法推送新卡'); }
      }
      if (stale()) return;
      const result = await dueDecks(context, decks, now, { includeQuotaDetails: true, extraNew, signal: taskSignal });
      if (stale()) return;
      queue = result;
      const previous = active;
      const current = previous ? result.cards.find((card) => card.cardId === previous.card.cardId) : undefined;
      const pinned = keepGraduated && previous?.progress?.allPassed ? previous.card : undefined;
      const next = restore ?? current ?? pinned ?? result.cards[0];
      if (pendingReview && pendingReview.cardId !== next?.cardId) pendingReview = null;
      let updated: ReviewCard | null = null;
      let newFront = false;
      if (next) {
        const sameCard = previous?.card.cardId === next.cardId;
        const [content, progress] = await Promise.all([
          sameCard && previous.card.revision === next.revision ? previous.content : sessionContent(next, decks),
          next.cardType === 'group' ? backend.getGroupProgress(next.cardId) : null,
        ]);
        if (stale()) return;
        const previews = progress?.allPassed ? null : await backend.previewIntervals(next.cardId, Date.now()).catch(() => null);
        if (stale()) return;
        updated = {
          card: next, content, progress, previews, revealed: !!restore || (sameCard && previous.revealed),
          expanded: sameCard ? previous.expanded : null, page: sameCard ? previous.page : 0,
        };
        if (!sameCard) playKey = null;
        newFront = !sameCard && !progress && !updated.revealed;
        if (progress && progress.total && updated.expanded && !progress.remainingIds.some(
          (id) => sentenceRef(next.moduleId, id) === updated?.expanded,
        )) updated.expanded = null;
      }
      active = updated;
      loading = false;
      renderCard(focus);
      if (newFront) maybePlay(singlePlay, 'front');
    } catch {
      if (stale()) return;
      queue = null;
      active = null;
      loading = false;
      showError('无法读取复习队列，请刷新重试。');
      renderCard(focus);
    }
  }

  function requestRefresh(): void {
    if (!inSession) { void refresh(); return; }
    if (writing || preparing) refreshAfterWrite = true;
    else void refresh();
  }

  async function write(run: () => Promise<void>, failure: string, allowPendingRating = false): Promise<void> {
    if (signal.aborted || !inSession || loading || writing || (pendingReview && !allowPendingRating)) return;
    writing = true;
    updateButtons();
    try {
      await run();
    } catch {
      showError(failure);
    } finally {
      writing = false;
      if (!signal.aborted && inSession) {
        updateButtons();
        if (refreshAfterWrite) {
          refreshAfterWrite = false;
          void refresh();
        }
      }
    }
  }

  async function submitRating(state: ReviewCard, rating: Rating): Promise<void> {
    if (active !== state || (!state.revealed && !state.progress) || !state.previews || performance.now() < ratingReadyAt
      || (pendingReview && pendingReview.rating !== rating)) return;
    await write(async () => {
      const review = pendingReview ?? { eventId: crypto.randomUUID(), cardId: state.card.cardId, rating, now: Date.now() };
      pendingReview = review;
      await backend.reviewCard(review.eventId, review.cardId, review.rating, review.now);
      if (signal.aborted) return;
      lastReview = review;
      ratingReadyAt = performance.now() + 300;
      pendingReview = null;
      active = null;
      await refresh({ keepGraduated: false, focus: true });
    }, '评分未确认，请重试原评分。', true);
  }

  async function undoReview(): Promise<void> {
    const review = lastReview;
    if (!review) return;
    await write(async () => {
      const restored = await backend.undoLastReview();
      if (signal.aborted) return;
      lastReview = null;
      if (!restored) { showError('上一张的评分暂时无法撤销。'); return; }
      pendingReview = null;
      ratingReadyAt = 0;
      await refresh({ restore: restored, focus: true });
      if (!signal.aborted) showToast('已撤销：' + ratingLabels[review.rating] + ' → 重新评分');
    }, '撤销失败，请重试。');
  }

  async function updateGroup(state: ReviewCard, id?: string, row?: HTMLElement): Promise<void> {
    if (active !== state || !state.progress) return;
    await write(async () => {
      const { card } = state;
      if (id !== undefined) {
        const passed = await backend.toggleSentencePass(card.courseId, card.moduleId, id, Date.now());
        if (signal.aborted) return;
        if (passed) {
          if (state.expanded === id) state.expanded = null;
          if (playKey === id) playKey = null;
          if (row?.isConnected) {
            row.dataset.leaving = '';
            try { await Promise.allSettled(row.getAnimations().map((animation) => animation.finished)); }
            finally { delete row.dataset.leaving; }
          }
        }
        state.progress = await backend.getGroupProgress(card.cardId);
      } else {
        state.progress = await backend.resetGroupPass(card.cardId);
        state.expanded = null;
        state.page = 0;
      }
      if (signal.aborted) return;
      await refresh({ keepGraduated: true, focus: true });
    }, id === undefined ? '重置 Pass 失败，请重试。' : 'Pass 状态暂时无法更新，请刷新队列。');
  }

  function shortcutBlocked(event: KeyboardEvent): boolean {
    const allowCtrl = event.key.toLowerCase() === 'z';
    const html = document.documentElement;
    // 冻结返回栈也给会话本身标记 popover。只在它是唯一层时放行公共守卫。
    if (back.size !== 1 || back.top !== 'fc-session' || html.dataset.overlay !== 'popover') {
      return isShortcutBlocked(event, { allowCtrl });
    }
    delete html.dataset.overlay;
    try { return isShortcutBlocked(event, { allowCtrl }); }
    finally { html.dataset.overlay = 'popover'; }
  }

  function handleShortcut(event: KeyboardEvent): void {
    if (!inSession || event.repeat || shortcutBlocked(event)) return;
    const key = event.key.toLowerCase();
    if (key === 'z') {
      if (!undo.disabled) { event.preventDefault(); undo.click(); }
      return;
    }
    const state = active;
    if (!state || loading || writing) return;
    const target = event.target instanceof Element ? event.target : null;
    const interactive = !!target?.closest('button, a[href], summary');
    const rows = [...rowButtons.keys()];
    const currentKey = playKey && rowButtons.has(playKey) ? playKey : rows[0];
    const row = currentKey ? rowButtons.get(currentKey) : undefined;
    const two = ratingButtons.size === 2;
    let control: HTMLButtonElement | null | undefined;
    if (key === 'p') control = row?.play ?? singlePlay;
    else if (key === 'x') control = row?.pass;
    else if (/^[1-4]$/.test(key)) control = ratingButtons.get((two ? [1, 3][Number(key) - 1] : Number(key)) as Rating);
    else if ((event.code === 'Space' || key === ' ') && !interactive) {
      if (!state.progress && !state.revealed) {
        event.preventDefault();
        revealSingle(state);
        return;
      }
      control = ratingButtons.get(3);
    } else if (key === 'enter' && !interactive) control = row?.prompt ?? (two ? ratingButtons.get(3) : undefined);
    else if (state.progress && (key === 'arrowleft' || key === 'arrowright')) {
      event.preventDefault();
      movePage(state, state.page + (key === 'arrowright' ? 1 : -1), true);
    } else if (state.progress && currentKey && (key === 'j' || key === 'k')) {
      event.preventDefault();
      const position = rows.indexOf(currentKey) + (key === 'j' ? 1 : -1);
      const next = rows[position];
      if (next) rowButtons.get(next)?.prompt.focus({ preventScroll: true });
      else movePage(state, state.page + (key === 'j' ? 1 : -1), true);
    }
    if (control && !control.disabled) {
      event.preventDefault();
      control.click();
    }
  }

  const observer = new ResizeObserver(() => {
    if (!inSession) return;
    const height = cardHost.clientHeight;
    if (height === bodyHeight) return;
    bodyHeight = height;
    if (active?.progress) {
      updatePageSize(active, true);
      renderCard();
    }
  });
  observer.observe(cardHost);

  const unsubscribe = store.subscribe((state, previous) => {
    const settings = state.settings;
    const before = previous.settings;
    if (inSession && (settings.cardDirection !== before.cardDirection || settings.groupLayout !== before.groupLayout
      || settings.ratingMode !== before.ratingMode || settings.showIntervals !== before.showIntervals
      || settings.showChinese !== before.showChinese || settings.showNotes !== before.showNotes
      || settings.breakdownDefaultOpen !== before.breakdownDefaultOpen)) {
      if (active?.progress && settings.groupLayout !== before.groupLayout) updatePageSize(active, true);
      renderCard(true);
    }
    if (state.cache.courses !== previous.cache.courses || state.cache.wordbookPacks !== previous.cache.wordbookPacks
      || state.cache.phrasePacks !== previous.cache.phrasePacks) {
      renderDecks();
    }
  });
  signal.addEventListener('abort', () => {
    unsubscribe();
    observer.disconnect();
    sessionController?.abort();
    releaseBack?.();
    chrome.setImmersive(false);
    menu?.close();
    passedSheet?.close();
    closeCardUi();
  }, { once: true });
  document.addEventListener('keydown', handleShortcut, { signal });
  window.addEventListener('itpk:srs-params-changed', requestRefresh, { signal });
  window.addEventListener('itpk:srs-backup-restored', () => {
    active = null;
    pendingReview = null;
    lastReview = null;
    void refreshNotebooks();
    requestRefresh();
  }, { signal });
  const requestedDeck = takePendingDeck();
  const lang = store.getState().settings.targetLang;
  const repairQuota = restoreExpiredExtraNew(backend).then((value) => { extraNew = value; }).catch(() => undefined);
  void repairQuota.then(() => {
    if (signal.aborted) return;
    renderDecks();
    void refreshStats(Date.now());
  });
  void Promise.allSettled([
    repairQuota,
    refreshNotebooks(),
    store.loadWordbooks(backend, lang),
    store.loadPhrasePacks(backend, lang).catch(() => showError('短语组暂时无法读取。'))
      .finally(() => { phrasesLoaded = true; renderDecks(); }),
    store.getState().cache.courses.size ? Promise.resolve() : store.refreshCourses(backend),
  ]).then(() => {
    if (signal.aborted || !requestedDeck) return;
    const deck = availableDecks(store, books).find(({ id }) => id === requestedDeck);
    if (deck) void start(deck);
  });
};

