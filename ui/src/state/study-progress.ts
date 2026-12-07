/** 精读点读计数、阅读位置（按课程）与语法书最后阅读章节。 */
import type { StorageAdapter } from '../bridge/web-storage';
import type { AppContext } from '../main';

export const STUDY_PROGRESS_KEY = 'itpk.v1.studyProgress';
export const READING_POSITION_KEY = 'itpk.v1.readingPos';
export const GRAMMAR_CHAPTER_KEY = 'itpk.v1.grammarChapter';
/** 阅读位置写入节流间隔。 */
export const POSITION_THROTTLE_MS = 1000;

export interface ReadingPosition {
  courseId: string;
  moduleId: string;
  sceneId: string;
  groupId?: string;
  sentenceId?: string;
  at: number;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function readingPosition(value: unknown): ReadingPosition | null {
  if (!value || typeof value !== 'object') return null;
  const { courseId, moduleId, sceneId, groupId, sentenceId, at } = value as Record<string, unknown>;
  // sceneId 可为空串：只知道句子时由精读页按 sentenceId 反查场景。
  if (!text(courseId) || !text(moduleId) || typeof sceneId !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) return null;
  return { courseId, moduleId, sceneId, ...(text(groupId) ? { groupId } : {}), ...(text(sentenceId) ? { sentenceId } : {}), at };
}

export type StudyProgressEntry = { count: number; lastAt: number };

export function studyProgressKey(courseId: string, moduleId: string, sentenceId: string): string {
  return [courseId, moduleId, sentenceId].map(encodeURIComponent).join(':');
}

export class StudyProgress {
  #pending = new Map<string, ReadingPosition>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #lastWrite = -Infinity;

  constructor(private readonly storage: StorageAdapter) {}

  #readMap(key: string): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(this.storage.getItem(key) ?? '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch { /* Start from an empty record. */ }
    return {};
  }

  /** 该课程最近一次阅读位置（含尚未落盘的节流中写入）。 */
  position(courseId: string): ReadingPosition | null {
    return this.#pending.get(courseId) ?? readingPosition(this.#readMap(READING_POSITION_KEY)[courseId]);
  }

  /** 记录阅读位置；同一秒内的多次调用合并为一次写入（尾随写入保证最后一次不丢）。 */
  savePosition(position: ReadingPosition): void {
    const valid = readingPosition(position);
    if (!valid) return;
    this.#pending.set(valid.courseId, valid);
    if (this.#timer !== undefined) return;
    const wait = this.#lastWrite + POSITION_THROTTLE_MS - Date.now();
    if (wait <= 0) this.flushPositions();
    else this.#timer = setTimeout(() => this.flushPositions(), wait);
  }

  /** 立即写入所有待保存的位置（离开页面或跨视图跳转前调用）。 */
  flushPositions(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#pending.size) return;
    const entries = this.#readMap(READING_POSITION_KEY);
    for (const [courseId, position] of this.#pending) entries[courseId] = position;
    this.#pending.clear();
    this.#lastWrite = Date.now();
    this.storage.setItem(READING_POSITION_KEY, JSON.stringify(entries));
  }

  lastGrammarChapter(bookId: string): string | null {
    const chapter = this.#readMap(GRAMMAR_CHAPTER_KEY)[bookId];
    return text(chapter) ? chapter : null;
  }

  saveGrammarChapter(bookId: string, chapterId: string): void {
    if (!text(bookId) || !text(chapterId)) return;
    const entries = this.#readMap(GRAMMAR_CHAPTER_KEY);
    if (entries[bookId] === chapterId) return;
    entries[bookId] = chapterId;
    this.storage.setItem(GRAMMAR_CHAPTER_KEY, JSON.stringify(entries));
  }

  snapshot(): Record<string, StudyProgressEntry> {
    try {
      const value: unknown = JSON.parse(this.storage.getItem(STUDY_PROGRESS_KEY) ?? '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return Object.fromEntries(Object.entries(value).filter(([, entry]) =>
          Number.isSafeInteger(entry?.count) && entry.count > 0 && Number.isFinite(entry.lastAt)
          && Math.abs(entry.lastAt) <= 8.64e15));
      }
    } catch { /* Start with an empty progress record. */ }
    return {};
  }

  record(courseId: string, moduleId: string, sentenceId: string, now = Date.now()): StudyProgressEntry {
    const key = studyProgressKey(courseId, moduleId, sentenceId);
    const entries = this.snapshot();
    const previous = entries[key];
    const entry = { count: (previous?.count ?? 0) + 1, lastAt: Math.max(now, previous?.lastAt ?? now) };
    entries[key] = entry;
    this.storage.setItem(STUDY_PROGRESS_KEY, JSON.stringify(entries));
    return entry;
  }

  reset(courseId: string, moduleId?: string, sentenceIds?: readonly string[]): number {
    const entries = this.snapshot();
    const prefix = studyProgressKey(courseId, moduleId ?? '', '').replace(moduleId === undefined ? /::$/ : /:$/, '');
    const selected = moduleId !== undefined && sentenceIds !== undefined
      ? new Set(sentenceIds.map((id) => studyProgressKey(courseId, moduleId, id))) : null;
    const keys = Object.keys(entries).filter((key) => selected ? selected.has(key) : key.startsWith(prefix + ':'));
    for (const key of keys) delete entries[key];
    this.storage.setItem(STUDY_PROGRESS_KEY, JSON.stringify(entries));
    return keys.length;
  }
}

/**
 * 跳到精读的指定位置（闪卡「📖 回原场景」、词典/课程库「继续上次精读」）：
 * 立即落盘位置、切换当前课程/模块/场景，再导航到精读页；精读页按 position() 定位并高亮。
 */
export function openStudyAt(
  context: Pick<AppContext, 'store' | 'navigate'>,
  position: Omit<ReadingPosition, 'at' | 'sceneId'> & { sceneId?: string },
): void {
  const { store } = context;
  const progress = store.studyProgress;
  const previous = progress.position(position.courseId);
  const sceneId = position.sceneId
    ?? (previous?.moduleId === position.moduleId && !position.sentenceId ? previous.sceneId : '');
  progress.savePosition({ ...position, sceneId, at: Date.now() });
  progress.flushPositions();
  store.setActiveCourse(position.courseId);
  store.setActiveModule(position.moduleId);
  if (sceneId) store.setActiveScene(sceneId);
  context.navigate('study');
}
