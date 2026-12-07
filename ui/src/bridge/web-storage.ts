/** Browser persistence and the SQLite/HTML snapshot wire formats. */
import { checkTime, DAY, DEFAULT_PARAMS as FSRS_DEFAULT_PARAMS, validateParams } from './fsrs';
import { notebookDisplayName } from '../state/learning-preferences';
import { cardIdFor, CARD_TYPES, LEGACY_COURSE_ID, notebookAccepts, NOTEBOOK_MODES, RATINGS } from '../types/srs';
import type {
  Card, CardStatus, CardType, ChapterState, JsonValue, LinkedSentence,
  Notebook, NotebookMode, Package, Rating, SrsParams, Timestamp,
} from '../types/srs';

export const STORAGE_KEY = 'itpk.study-web.v1';
export const DEFAULT_PARAMS: SrsParams = { ...FSRS_DEFAULT_PARAMS, dailyNewLimit: 20 };
const LEGACY_KEY = 'itpk.srs.v1';
const NATIVE_FORMAT = 'itpk.study-backup';
const ACTIVE_STATES = ['new', 'learning', 'review', 'relearning'] as const;
const CARD_STATES = [...ACTIVE_STATES, 'graduated'] as const;
const REVIEW_STATES = ['learning', 'review', 'relearning'] as const;
const NATIVE_ROW_WIDTHS = {
  courses: 7, course_sentences_index: 9, grammar_books: 6, grammar_chapter_state: 4,
  dict_packs: 6, custom_word_notes: 4, srs_cards: 11, sentence_pass: 5, notebooks: 4,
  notebook_items: 3, revlog: 10, srs_settings: 2,
} as const;

export type StorageAdapter = Pick<Storage, 'getItem' | 'setItem'>;

export interface PassFlag {
  courseId: string;
  moduleId: string;
  sentenceId: string;
  passed: boolean;
  passedAt: Timestamp | null;
}

export interface ReviewEvent {
  eventId: string;
  cardId: string;
  rating: Rating;
  elapsedDays: number | null;
  scheduledDays: number;
  reviewedAt: Timestamp;
  stateBefore: CardStatus;
  stateAfter: CardStatus;
  isNew: boolean;
  result: Card | null;
}

export interface WebState {
  courses: Package[];
  grammarBooks: Package[];
  dictPacks: Package[];
  sentences: LinkedSentence[];
  chapterStates: (ChapterState & { bookId: string; chapterId: string })[];
  wordNotes: { targetLang: string; word: string; userNote: string; updatedAt: Timestamp }[];
  cards: Card[];
  passes: PassFlag[];
  notebooks: Notebook[];
  notebookItems: { notebookId: string; cardId: string; addedAt: Timestamp }[];
  reviews: ReviewEvent[];
  reviewUndo?: { eventId: string; previous: Card };
  params: SrsParams;
  removedBuiltins: string[];
}

export function createState(): WebState {
  return {
    courses: [], grammarBooks: [], dictPacks: [], sentences: [], chapterStates: [],
    wordNotes: [], cards: [], passes: [], notebookItems: [], reviews: [],
    params: structuredClone(DEFAULT_PARAMS), removedBuiltins: [],
    notebooks: [
      { notebookId: 'nb_words', name: '生词本', mode: 'word', courseId: null },
      { notebookId: 'nb_sentences', name: '句子本', mode: 'sentence', courseId: null },
    ],
  };
}

export function createMemoryStorage(): StorageAdapter {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

export function defaultStorage(): StorageAdapter {
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      storage.getItem(STORAGE_KEY);
      return storage;
    }
  } catch {
    // Sandboxed documents may deny access to the localStorage getter.
  }
  return createMemoryStorage();
}

export function readState(storage: StorageAdapter): WebState {
  const raw = storage.getItem(STORAGE_KEY);
  if (raw !== null) {
    const data = record(JSON.parse(raw), '本地学习数据');
    const state = createState();
    for (const key of Object.keys(state) as (keyof WebState)[]) {
      if (key === 'params') validateParams(data[key]);
      else if (!Array.isArray(data[key])) invalid(key);
    }
    // Only the app writes this state envelope; user-supplied backups use importBackup().
    const loaded = data as unknown as WebState;
    loaded.notebooks = loaded.notebooks.map((book) =>
      ({ ...book, mode: normalizeStoredNotebookMode(book.mode), name: notebookDisplayName(book.name) }));
    return loaded;
  }

  const state = createState();
  const legacy = storage.getItem(LEGACY_KEY);
  return legacy === null ? state : importBackup(legacy, state);
}

export function writeState(storage: StorageAdapter, state: WebState): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(state));
}

type Row = Record<string, unknown>;

function normalizeStoredNotebookMode(mode: unknown): NotebookMode {
  return mode === 'quote' ? 'sentence' : oneOf(mode, NOTEBOOK_MODES, 'mode');
}

function invalid(label: string): never {
  throw new TypeError(`无效的学习数据：${label}`);
}

function record(value: unknown, label: string): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(label);
  return value as Row;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) invalid(label);
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') invalid(label);
  return value;
}

function nonblank(value: unknown, label: string): string {
  const result = text(value, label);
  if (!result.trim()) invalid(label);
  return result;
}

function identifier(value: unknown, label: string): string {
  const id = nonblank(value, label);
  if (!/^[\w.-]+$/.test(id)) invalid(label);
  return id;
}

function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(label);
  return value;
}

function integer(value: unknown, label: string, minimum = Number.MIN_SAFE_INTEGER): number {
  const result = number(value, label);
  if (!Number.isSafeInteger(result) || result < minimum) invalid(label);
  return result;
}

function time(value: unknown, label: string): Timestamp {
  const result = integer(value, label);
  checkTime(result);
  return result;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') invalid(label);
  return value;
}

function sqlBoolean(value: unknown, label: string): boolean {
  if (value !== 0 && value !== 1) invalid(label);
  return value === 1;
}

function oneOf<T extends string | number>(value: unknown, allowed: readonly T[], label: string): T {
  const result = allowed.find((entry) => entry === value);
  if (result === undefined) invalid(label);
  return result;
}

function unique<T>(values: T[], keyOf: (value: T) => string, label: string): T[] {
  const seen = new Set<string>();
  for (const value of values) {
    const key = keyOf(value);
    if (seen.has(key)) invalid(`${label}：重复的 ${key}`);
    seen.add(key);
  }
  return values;
}

const tuple = (...parts: string[]) => JSON.stringify(parts);

function readCard(data: Row, legacy = false): Card {
  const cardType: CardType = oneOf(legacy ? data.type : data.cardType, CARD_TYPES, 'cardType');
  const moduleId = identifier(legacy ? data.moduleKey : data.moduleId, 'moduleId');
  if (legacy && !/^m\d+$/.test(moduleId)) invalid('moduleKey');
  const courseId = legacy ? LEGACY_COURSE_ID : identifier(data.courseId, 'courseId');
  const refId = nonblank(data.refId, 'refId');
  const cardId = cardIdFor({ courseId, moduleId, cardType, refId });
  const savedId = legacy ? `${courseId}:${text(data.id, 'id')}` : data.cardId;
  if (savedId !== cardId) invalid('cardId');
  const siblingGroupId = legacy
    ? (cardType === 'sentence' ? refId : null)
    : (data.siblingGroupId == null ? null : nonblank(data.siblingGroupId, 'siblingGroupId'));
  const meta = record(data.meta === undefined && !legacy ? {} : data.meta, 'meta') as JsonValue;
  const sentenceIds = unique(
    array(data.sentenceIds, 'sentenceIds').map((id) => nonblank(id, 'sentenceId')),
    (id) => id, 'sentenceIds',
  );
  const status = oneOf(data.status, CARD_STATES, 'status');
  const resumeStatus = data.resumeStatus == null ? null : oneOf(data.resumeStatus, ACTIVE_STATES, 'resumeStatus');
  const stepIndex = data.stepIndex == null ? null : integer(data.stepIndex, 'stepIndex', 0);
  const stepMode = data.stepMode == null ? null : oneOf(data.stepMode, ['relearning'] as const, 'stepMode');
  const dueAt = data.dueAt == null ? null : time(data.dueAt, 'dueAt');
  const lastReviewAt = data.lastReviewAt == null ? null : time(data.lastReviewAt, 'lastReviewAt');
  const stability = number(data.stability, 'stability');
  const difficulty = number(data.difficulty, 'difficulty');
  const revision = legacy ? 0 : integer(data.revision, 'revision', 0);

  if (cardType !== 'group' && (sentenceIds.length || status === 'graduated')) invalid('sentenceIds');
  if ((status === 'graduated') !== (resumeStatus !== null)) invalid('resumeStatus');
  const active = resumeStatus ?? status;
  if (stepMode !== null && (active !== 'learning' || lastReviewAt === null)) invalid('stepMode');
  if (lastReviewAt === null) {
    if ((active !== 'new' && active !== 'learning') || dueAt !== null ||
        stepIndex !== null || stability !== 0 || difficulty !== 0) invalid('新卡状态');
  } else {
    const usesStep = active === 'learning' || active === 'relearning';
    if (active === 'new' || dueAt === null || dueAt <= lastReviewAt ||
        (stepIndex !== null) !== usesStep || stability < 0.001 || stability > 36_500 ||
        difficulty < 1 || difficulty > 10) invalid('复习卡状态');
  }
  return {
    cardId, courseId, moduleId, cardType, refId, meta, siblingGroupId, sentenceIds,
    status, resumeStatus, stepIndex, stepMode, dueAt, lastReviewAt, stability, difficulty, revision,
  };
}

function validateGraduation(cards: Card[], passes: PassFlag[]): void {
  const flags = new Map(passes.map((flag) => [tuple(flag.courseId, flag.moduleId, flag.sentenceId), flag.passed]));
  for (const card of cards) {
    if (card.cardType !== 'group') continue;
    const graduated = card.sentenceIds.length > 0 && card.sentenceIds.every((id) =>
      flags.get(tuple(card.courseId, card.moduleId, id)) ?? flags.get(tuple(card.courseId, '', id)) ?? false);
    if ((card.status === 'graduated') !== graduated) invalid('组卡毕业状态和 Pass 标记不符');
  }
}

const packageIds = { courseId: 'course_id', bookId: 'book_id', packId: 'pack_id' } as const;

function readPackage(row: Row, idKey: keyof typeof packageIds): Package {
  const manifest = record(row.manifest_json, 'manifest_json');
  const id = identifier(manifest[idKey], idKey);
  const title = nonblank(manifest.title, 'title');
  const defaultLang = idKey === 'packId';
  const targetLang = identifier(defaultLang ? manifest.targetLang ?? 'it-IT' : manifest.targetLang, 'targetLang');
  const nativeLang = identifier(defaultLang ? manifest.nativeLang ?? 'zh-CN' : manifest.nativeLang, 'nativeLang');
  if (row[packageIds[idKey]] !== id || row.title !== title || row.target_lang !== targetLang ||
      row.native_lang !== nativeLang ||
      (idKey === 'courseId' && row.version !== nonblank(manifest.version, 'version'))) invalid('包目录列');
  return { manifest: manifest as JsonValue, installedAt: time(row.installed_at, 'installedAt') };
}

const manifestOf = (entry: Package) => record(entry.manifest, 'manifest');

/** Match srs-core's table schema, JSON columns and integer booleans. */
export function exportBackup(state: WebState): string {
  const courses = state.courses.map((entry) => {
    const manifest = manifestOf(entry);
    return {
      course_id: manifest.courseId, title: manifest.title, target_lang: manifest.targetLang,
      native_lang: manifest.nativeLang, version: manifest.version, manifest_json: manifest,
      installed_at: entry.installedAt,
    };
  });
  const grammarBooks = state.grammarBooks.map((entry) => {
    const manifest = manifestOf(entry);
    return {
      book_id: manifest.bookId, title: manifest.title, target_lang: manifest.targetLang,
      native_lang: manifest.nativeLang, manifest_json: manifest, installed_at: entry.installedAt,
    };
  });
  const dictPacks = state.dictPacks.map((entry) => {
    const manifest = manifestOf(entry);
    return {
      pack_id: manifest.packId, title: manifest.title, target_lang: manifest.targetLang ?? 'it-IT',
      native_lang: manifest.nativeLang ?? 'zh-CN', manifest_json: manifest, installed_at: entry.installedAt,
    };
  });
  return JSON.stringify({
    format: NATIVE_FORMAT,
    schemaVersion: 1,
    // Rust accepts extra root metadata. This records the user's Web bootstrap preference.
    ...(state.removedBuiltins.length ? { removedBuiltins: state.removedBuiltins } : {}),
    tables: {
      courses,
      course_sentences_index: state.sentences.map((sentence) => ({
        course_id: sentence.courseId, module_id: sentence.moduleId, scene_id: sentence.sceneId,
        group_id: sentence.groupId, sentence_id: sentence.sentenceId, it: sentence.it, zh: sentence.zh,
        grammar_tags_json: sentence.grammarTags, audio: sentence.audio ?? null,
      })),
      grammar_books: grammarBooks,
      grammar_chapter_state: state.chapterStates.map((chapter) => ({
        book_id: chapter.bookId, chapter_id: chapter.chapterId, studied: Number(chapter.studied),
        user_note: chapter.userNote,
      })),
      dict_packs: dictPacks,
      custom_word_notes: state.wordNotes.map((note) => ({
        target_lang: note.targetLang, word: note.word, user_note: note.userNote, updated_at: note.updatedAt,
      })),
      srs_cards: state.cards.map((card) => ({
        card_id: card.cardId, course_id: card.courseId, module_id: card.moduleId, card_type: card.cardType,
        ref_id: card.refId, sibling_group_id: card.siblingGroupId, status: card.status, due_at: card.dueAt,
        last_review_at: card.lastReviewAt, fsrs_state_json: card, revision: card.revision,
      })),
      sentence_pass: state.passes.map((flag) => ({
        course_id: flag.courseId, module_id: flag.moduleId, sentence_id: flag.sentenceId,
        passed: Number(flag.passed), passed_at: flag.passedAt,
      })),
      notebooks: state.notebooks.map((book) => ({
        notebook_id: book.notebookId, name: book.name, mode: book.mode, course_id: book.courseId,
      })),
      notebook_items: state.notebookItems.map((item) => ({
        notebook_id: item.notebookId, card_id: item.cardId, added_at: item.addedAt,
      })),
      revlog: state.reviews.map((entry) => ({
        event_id: entry.eventId, card_id: entry.cardId, rating: entry.rating, elapsed_days: entry.elapsedDays,
        scheduled_days: entry.scheduledDays, reviewed_at: entry.reviewedAt, state_before: entry.stateBefore,
        state_after: entry.stateAfter, is_new: Number(entry.isNew), result_json: entry.result,
      })),
      srs_settings: [{ id: 1, params_json: state.params }],
    },
  }, null, 2);
}

function readNative(data: Row, current: WebState): WebState {
  const tables = record(data.tables, 'tables');
  if (data.schemaVersion !== 1 || Object.keys(tables).length !== Object.keys(NATIVE_ROW_WIDTHS).length) invalid('本机备份版本');
  const rows = (name: keyof typeof NATIVE_ROW_WIDTHS) => array(tables[name], name).map((value) => {
    const row = record(value, name);
    if (Object.keys(row).length !== NATIVE_ROW_WIDTHS[name]) invalid(name);
    return row;
  });
  const packages = (table: keyof typeof NATIVE_ROW_WIDTHS, idKey: keyof typeof packageIds) => unique(
    rows(table).map((row) => readPackage(row, idKey)), (entry) => String(manifestOf(entry)[idKey]), table,
  );

  const courses = packages('courses', 'courseId');
  const courseIds = new Set(courses.map((entry) => String(manifestOf(entry).courseId)));
  const grammarBooks = packages('grammar_books', 'bookId');
  const bookIds = new Set(grammarBooks.map((entry) => String(manifestOf(entry).bookId)));
  const dictPacks = packages('dict_packs', 'packId');

  const sentences = unique(rows('course_sentences_index').map((row): LinkedSentence => {
    const courseId = identifier(row.course_id, 'courseId');
    if (!courseIds.has(courseId)) invalid('例句所属课程');
    return {
      courseId,
      moduleId: identifier(row.module_id, 'moduleId'),
      sceneId: nonblank(row.scene_id, 'sceneId'),
      groupId: nonblank(row.group_id, 'groupId'),
      sentenceId: nonblank(row.sentence_id, 'sentenceId'),
      it: text(row.it, 'it'),
      zh: text(row.zh, 'zh'),
      grammarTags: array(row.grammar_tags_json, 'grammarTags').map((tag) => nonblank(tag, 'grammarTag')),
      ...(row.audio === null ? {} : { audio: text(row.audio, 'audio') }),
    };
  }), (sentence) => tuple(sentence.courseId, sentence.moduleId, sentence.sentenceId), '例句');

  const chapterStates = unique(rows('grammar_chapter_state').map((row) => {
    const bookId = identifier(row.book_id, 'bookId');
    if (!bookIds.has(bookId)) invalid('章节所属语法书');
    return {
      bookId, chapterId: identifier(row.chapter_id, 'chapterId'),
      studied: sqlBoolean(row.studied, 'studied'), userNote: text(row.user_note, 'userNote'),
    };
  }), (chapter) => tuple(chapter.bookId, chapter.chapterId), '章节');

  const wordNotes = unique(rows('custom_word_notes').map((row) => ({
    targetLang: identifier(row.target_lang, 'targetLang'), word: nonblank(row.word, 'word'),
    userNote: text(row.user_note, 'userNote'), updatedAt: time(row.updated_at, 'updatedAt'),
  })), (note) => tuple(note.targetLang, note.word), '生词笔记');

  const cards = unique(rows('srs_cards').map((row) => {
    const card = readCard(record(row.fsrs_state_json, 'fsrs_state_json'));
    if (row.card_id !== card.cardId || row.course_id !== card.courseId || row.module_id !== card.moduleId ||
        row.card_type !== card.cardType || row.ref_id !== card.refId || row.sibling_group_id !== card.siblingGroupId ||
        row.status !== card.status || row.due_at !== card.dueAt ||
        row.last_review_at !== card.lastReviewAt || row.revision !== card.revision) invalid('FSRS 卡片列');
    return card;
  }), (card) => card.cardId, '卡片');
  const cardsById = new Map(cards.map((card) => [card.cardId, card]));

  const passes = unique(rows('sentence_pass').map((row) => ({
    courseId: identifier(row.course_id, 'courseId'),
    moduleId: row.module_id === '' ? '' : identifier(row.module_id, 'moduleId'),
    sentenceId: nonblank(row.sentence_id, 'sentenceId'), passed: sqlBoolean(row.passed, 'passed'),
    passedAt: row.passed_at === null ? null : time(row.passed_at, 'passedAt'),
  })), (flag) => tuple(flag.courseId, flag.moduleId, flag.sentenceId), 'Pass 标记');
  validateGraduation(cards, passes);

  const notebooks = unique(rows('notebooks').map((row): Notebook => ({
    notebookId: nonblank(row.notebook_id, 'notebookId'), name: nonblank(row.name, 'name'),
    mode: normalizeStoredNotebookMode(row.mode),
    courseId: row.course_id === null ? null : identifier(row.course_id, 'courseId'),
  })), (book) => book.notebookId, '学习本');
  const notebooksById = new Map(notebooks.map((book) => [book.notebookId, book]));
  const notebookItems = unique(rows('notebook_items').map((row) => {
    const notebookId = nonblank(row.notebook_id, 'notebookId');
    const cardId = nonblank(row.card_id, 'cardId');
    const notebook = notebooksById.get(notebookId);
    const card = cardsById.get(cardId);
    if (!notebook || !card || !notebookAccepts(notebook, card)) invalid('学习本卡片');
    return { notebookId, cardId, addedAt: time(row.added_at, 'addedAt') };
  }), (item) => tuple(item.notebookId, item.cardId), '学习本卡片');

  const reviews = unique(rows('revlog').map((row): ReviewEvent => {
    const eventId = nonblank(row.event_id, 'eventId');
    const cardId = nonblank(row.card_id, 'cardId');
    if (!cardsById.has(cardId)) invalid('复习事件对应的卡片');
    const rating = oneOf(row.rating, RATINGS, 'rating');
    const elapsedDays = row.elapsed_days === null ? null : integer(row.elapsed_days, 'elapsedDays', 0);
    const scheduledDays = number(row.scheduled_days, 'scheduledDays');
    if (scheduledDays <= 0) invalid('scheduledDays');
    const reviewedAt = time(row.reviewed_at, 'reviewedAt');
    const stateBefore = oneOf(row.state_before, ACTIVE_STATES, 'stateBefore');
    const stateAfter = oneOf(row.state_after, REVIEW_STATES, 'stateAfter');
    const result = row.result_json === null ? null : readCard(record(row.result_json, 'result_json'));
    if (result && (result.cardId !== cardId || result.lastReviewAt !== reviewedAt || result.dueAt === null ||
        result.status !== stateAfter || (result.dueAt - reviewedAt) / DAY !== scheduledDays)) invalid('复习事件结果');
    return {
      eventId, cardId, rating, elapsedDays, scheduledDays, reviewedAt, stateBefore, stateAfter,
      isNew: sqlBoolean(row.is_new, 'isNew'), result,
    };
  }), (event) => event.eventId, '复习事件');

  const settings = rows('srs_settings');
  if (settings.length !== 1 || settings[0]?.id !== 1) invalid('srs_settings');
  const removedBuiltins = data.removedBuiltins === undefined
    ? current.removedBuiltins
    : unique(array(data.removedBuiltins, 'removedBuiltins')
      .map((id) => identifier(id, 'courseId')), (id) => id, 'removedBuiltins');
  return {
    courses, grammarBooks, dictPacks, sentences, chapterStates, wordNotes, cards, passes,
    notebooks, notebookItems, reviews, params: validateParams(settings[0].params_json),
    removedBuiltins: removedBuiltins.filter((id) => !courseIds.has(id)),
  };
}

/** Replace the legacy course's progress while keeping all other courses and language packs. */
function readLegacy(data: Row, current: WebState): WebState {
  if (data.version !== 1) invalid('HTML 备份版本');
  integer(data.nextNotebookId, 'nextNotebookId', 1);
  const params = validateParams(data.params);
  const courseId = LEGACY_COURSE_ID;
  const cards = unique(array(data.srs_cards, 'srs_cards')
    .map((value) => readCard(record(value, 'srs_cards'), true)), (card) => card.cardId, 'HTML 卡片');
  const cardsById = new Map(cards.map((card) => [card.cardId, card]));
  const marked = new Set(unique(array(data.sentence_pass, 'sentence_pass')
    .map((id) => nonblank(id, 'sentenceId')), (id) => id, 'HTML Pass 标记'));
  const matched = new Set<string>();
  const flags = new Map<string, PassFlag>();
  function addPass(moduleId: string, sentenceId: string) {
    flags.set(tuple(moduleId, sentenceId), { courseId, moduleId, sentenceId, passed: true, passedAt: null });
  }
  for (const card of cards) {
    const related = card.cardType === 'sentence' ? [card.refId] : card.sentenceIds;
    for (const id of related) {
      if (!marked.has(id)) continue;
      matched.add(id);
      addPass(card.moduleId, id);
    }
  }
  for (const id of marked) if (!matched.has(id)) addPass('', id);
  const passes = [...flags.values()];
  validateGraduation(cards, passes);

  const replacedIds = new Set(current.cards.filter((card) => card.courseId === courseId).map((card) => card.cardId));
  const notebooks = new Map(current.notebooks.map((book) => [book.notebookId, book]));
  const notebookItems = current.notebookItems.filter((item) => !replacedIds.has(item.cardId));
  const legacyBooks = unique(array(data.notebooks, 'notebooks').map((value) => {
    const row = record(value, 'notebooks');
    return { id: nonblank(row.id, 'notebookId'), row };
  }), ({ id }) => id, 'HTML 学习本');
  for (const { id, row } of legacyBooks) {
    const mode = normalizeStoredNotebookMode(row.mode);
    const defaultBook = (id === 'nb_words' && mode === 'word') || (id === 'nb_sentences' && mode === 'sentence');
    const notebookId = defaultBook ? id : `html:${id}`;
    const notebook = {
      notebookId, mode, name: nonblank(row.name, 'name'), courseId: notebooks.get(notebookId)?.courseId ?? null,
    };
    notebooks.set(notebookId, notebook);
    const items = unique(array(row.items, 'items').map((item) => nonblank(item, 'cardId')), (item) => item, 'HTML 学习本卡片');
    items.forEach((id, addedAt) => {
      const cardId = `${courseId}:${id}`;
      const card = cardsById.get(cardId);
      if (!card || !notebookAccepts(notebook, card)) invalid('HTML 学习本卡片');
      notebookItems.push({ notebookId, cardId, addedAt });
    });
  }

  const reviews = current.reviews.filter((entry) => !replacedIds.has(entry.cardId));
  const eventIds = new Set(reviews.map((entry) => entry.eventId));
  const lastReview = new Map<string, Timestamp>();
  for (const [index, value] of array(data.revlog, 'revlog').entries()) {
    const row = record(value, 'revlog');
    const cardId = `${courseId}:${nonblank(row.cardId, 'cardId')}`;
    if (!cardsById.has(cardId)) invalid('HTML 复习卡片');
    const reviewedAt = time(row.ts, 'ts');
    const scheduledDays = number(row.scheduledDays, 'scheduledDays');
    if (scheduledDays < 1 / DAY || scheduledDays > 8.64e15 / DAY) invalid('scheduledDays');
    const previous = lastReview.get(cardId);
    lastReview.set(cardId, reviewedAt);
    const baseId = `html:${courseId}:${index}`;
    let eventId = baseId;
    for (let suffix = 1; eventIds.has(eventId); suffix++) eventId = `${baseId}:${suffix}`;
    eventIds.add(eventId);
    reviews.push({
      eventId, cardId, reviewedAt, scheduledDays, result: null,
      rating: oneOf(row.rating, RATINGS, 'rating'),
      stateBefore: oneOf(row.stateBefore, ACTIVE_STATES, 'stateBefore'),
      stateAfter: oneOf(row.stateAfter, REVIEW_STATES, 'stateAfter'),
      isNew: boolean(row.isNew, 'isNew'),
      elapsedDays: previous === undefined || reviewedAt < previous ? null : Math.floor((reviewedAt - previous) / DAY),
    });
  }

  const courses = current.courses.some((entry) => manifestOf(entry).courseId === courseId)
    ? current.courses
    : [...current.courses, {
        manifest: {
          format: 'itpk.course', schemaVersion: 1, courseId, title: '日常意中实战学习包（A1→B1）',
          targetLang: 'it-IT', nativeLang: 'zh-CN', version: '0.1.0', modules: [],
        },
        installedAt: 0,
      }];
  return {
    ...current, courses, params, reviews, notebookItems, notebooks: [...notebooks.values()],
    removedBuiltins: current.removedBuiltins.filter((id) => id !== courseId),
    cards: [...current.cards.filter((card) => card.courseId !== courseId), ...cards],
    passes: [...current.passes.filter((flag) => flag.courseId !== courseId), ...passes],
  };
}

export function importBackup(json: string, current: WebState): WebState {
  const data = record(JSON.parse(json), '备份');
  const state = data.format === NATIVE_FORMAT ? readNative(data, current) : readLegacy(data, current);
  delete state.reviewUndo;
  return state;
}
