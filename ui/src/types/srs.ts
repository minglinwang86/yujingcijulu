/** The camelCase wire DTOs from srs-core/src/models.rs. Times are Unix milliseconds. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type Timestamp = number;
export const LEGACY_COURSE_ID = 'it_daily_b1_v01';

export type CardType = 'group' | 'sentence' | 'word';
export type CardStatus = 'new' | 'learning' | 'review' | 'relearning' | 'graduated';
export type NotebookMode = 'mixed' | 'word' | 'sentence';
export type Rating = 1 | 2 | 3 | 4;
export const RATINGS = [1, 2, 3, 4] as const;
export type FsrsWeights = [
  number, number, number, number, number, number, number,
  number, number, number, number, number, number, number,
  number, number, number, number, number, number, number,
];

export interface SrsParams {
  desiredRetention: number;
  dailyNewLimit: number;
  dailyReviewLimit: number;
  learningStepsMin: number[];
  relearningStepsMin: number[];
  maxIntervalDays: number;
  rolloverHour: number;
  weights: FsrsWeights;
}

export type SrsParamsPatch = Partial<SrsParams>;

export interface Package<T = JsonValue> {
  manifest: T;
  installedAt: Timestamp;
}

export interface IndexedSentence {
  moduleId: string;
  sceneId: string;
  groupId: string;
  sentenceId: string;
  it: string;
  zh: string;
  grammarTags: string[];
  audio?: string;
}

export type IndexedSentenceInput = Omit<IndexedSentence, 'grammarTags' | 'audio'> & {
  grammarTags?: string[];
  audio?: string | null;
};

export interface LinkedSentence extends IndexedSentence {
  courseId: string;
}

export interface ChapterState {
  studied: boolean;
  userNote: string;
}

export interface CardRef {
  courseId: string;
  moduleId: string;
  cardType: CardType;
  refId: string;
  meta?: JsonValue;
  siblingGroupId?: string | null;
}

export interface GroupInput {
  moduleId: string;
  groupId: string;
  sentenceIds: string[];
  meta?: JsonValue;
}

export interface Card extends CardRef {
  cardId: string;
  meta: JsonValue;
  siblingGroupId: string | null;
  sentenceIds: string[];
  status: CardStatus;
  resumeStatus: CardStatus | null;
  stepIndex: number | null;
  stepMode: CardStatus | null;
  dueAt: Timestamp | null;
  lastReviewAt: Timestamp | null;
  stability: number;
  difficulty: number;
  revision: number;
}

export interface IntervalPreview {
  rating: Rating;
  dueAt: Timestamp;
  intervalMinutes: number | null;
  scheduledDays: number;
  text: string;
  status: CardStatus;
  stepIndex: number | null;
  stability: number;
  difficulty: number;
}

export type IntervalPreviews = [IntervalPreview, IntervalPreview, IntervalPreview, IntervalPreview];

export interface GroupProgress {
  total: number;
  passedCount: number;
  remainingIds: string[];
  allPassed: boolean;
}

export interface Notebook {
  notebookId: string;
  name: string;
  mode: NotebookMode;
  courseId: string | null;
}

export interface QueueFilter {
  courseId?: string | null;
  notebookId?: string | null;
  cardType?: CardType | null;
}

export interface DueQueue {
  cards: Card[];
  dueCount: number;
  newCount: number;
  learningCount: number;
  reviewCount: number;
}

export interface DailyReviews {
  date: string;
  count: number;
}

export interface Stats {
  todayReviewed: number;
  todayNew: number;
  todayReviewCards: number;
  passedCount: number;
  streak: number;
  dailyReviews: DailyReviews[];
}

export const CARD_TYPES = ['group', 'sentence', 'word'] as const;
export const NOTEBOOK_MODES = ['mixed', 'word', 'sentence'] as const;

const cardCodes: Record<CardType, string> = { group: 'g', sentence: 's', word: 'w' };

export function normalizeGroupRef(id: string): string {
  return id.replace(/^(.*)-g(\d+)$/s, '$1:$2');
}

export function sentenceRef(moduleId: string, id: string): string {
  const prefix = `${moduleId}:s:`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

export function normalizeCardRef(reference: CardRef): Required<CardRef> {
  const { cardType, moduleId } = reference;
  let refId = reference.refId;
  if (cardType === 'group') refId = normalizeGroupRef(refId);
  if (cardType === 'sentence') refId = sentenceRef(moduleId, refId);
  return {
    ...reference, refId,
    meta: reference.meta === undefined ? {} : reference.meta,
    siblingGroupId: reference.siblingGroupId ?? (cardType === 'sentence' ? refId : null),
  };
}

export function cardIdFor(reference: Pick<CardRef, 'courseId' | 'moduleId' | 'cardType' | 'refId'>): string {
  const { courseId, moduleId, cardType, refId } = reference;
  return `${courseId}:${moduleId}:${cardCodes[cardType]}:${refId}`;
}

export function notebookAccepts(book: Pick<Notebook, 'mode' | 'courseId'>, card: Pick<CardRef, 'cardType' | 'courseId'>): boolean {
  return (book.mode === 'mixed' || book.mode === card.cardType)
    && (book.courseId === null || book.courseId === card.courseId);
}

/** Per-command request and response types used by the desktop adapter. */
export interface StudyServiceCommands {
  register_course: [{ manifest: JsonValue; now: Timestamp }, Package];
  list_courses: [undefined, Package[]];
  remove_course: [{ courseId: string; keepProgress: boolean }, boolean];
  index_course_sentences: [{ courseId: string; moduleId: string; sentences: IndexedSentenceInput[] }, number];
  register_grammar_book: [{ manifest: JsonValue; now: Timestamp }, Package];
  list_grammar_books: [undefined, Package[]];
  get_chapter_state: [{ bookId: string; chapterId: string }, ChapterState];
  set_chapter_studied: [{ bookId: string; chapterId: string; studied: boolean }, void];
  save_chapter_note: [{ bookId: string; chapterId: string; note: string }, void];
  find_linked_sentences: [{ courseId: string | null; grammarTags: string[]; limit: number }, LinkedSentence[]];
  register_dict_pack: [{ manifest: JsonValue; now: Timestamp }, Package];
  list_dict_packs: [undefined, Package[]];
  upsert_word_note: [{ targetLang: string; word: string; note: string; now: Timestamp }, void];
  get_word_note: [{ targetLang: string; word: string }, string | null];
  sync_course_groups: [{ courseId: string; groups: GroupInput[] }, number];
  get_card: [{ cardId: string }, Card];
  get_group_progress: [{ cardId: string }, GroupProgress];
  is_sentence_passed: [{ courseId: string; moduleId: string; sentenceId: string }, boolean];
  toggle_sentence_pass: [{ courseId: string; moduleId: string; sentenceId: string; now: Timestamp }, boolean];
  reset_group_pass: [{ cardId: string }, GroupProgress];
  create_notebook: [{ name: string; mode: NotebookMode; courseId: string | null }, Notebook];
  list_notebooks: [undefined, Notebook[]];
  list_notebook_items: [{ notebookId: string }, Card[]];
  add_to_notebook: [{ notebookId: string; reference: CardRef; now: Timestamp }, Card];
  remove_from_notebook: [{ notebookId: string; cardId: string }, boolean];
  get_params: [undefined, SrsParams];
  update_params: [{ patch: SrsParamsPatch }, SrsParams];
  reset_params: [undefined, SrsParams];
  preview_intervals: [{ cardId: string; now: Timestamp }, IntervalPreviews];
  review_card: [{ eventId: string; cardId: string; rating: Rating; now: Timestamp }, Card];
  get_due_queue: [{ filter: QueueFilter; now: Timestamp }, DueQueue];
  get_stats: [{ now: Timestamp }, Stats];
  export_backup_json: [undefined, string];
  import_backup_json: [{ json: string }, void];
}

export type StudyCommand = keyof StudyServiceCommands;
export type ServiceRequest<T extends StudyCommand> = StudyServiceCommands[T][0];
export type ServiceResponse<T extends StudyCommand> = StudyServiceCommands[T][1];
