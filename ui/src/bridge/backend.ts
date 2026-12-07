/** Shared frontend API with the positional arguments of Rust StudyService. */
import type { DictPack, ModuleData, PhrasePack, WordbookPack } from '../types/content';
import { isRecord } from './assets';
import type {
  Card, CardRef, ChapterState, DueQueue, GroupInput, GroupProgress, IndexedSentenceInput,
  IntervalPreviews, JsonValue, LinkedSentence, Notebook, NotebookMode, Package, QueueFilter,
  Rating, SrsParams, SrsParamsPatch, Stats, Timestamp,
} from '../types/srs';
import { TauriBackend } from './tauri-backend';
import { WebLocalBackend } from './web-backend';
import type { WebBackendOptions } from './web-backend';

export interface StudyBackend {
  readonly isTauri: boolean;
  registerCourse(manifest: JsonValue, now: Timestamp): Promise<Package>;
  listCourses(): Promise<Package[]>;
  removeCourse(courseId: string, keepProgress: boolean): Promise<boolean>;
  indexCourseSentences(courseId: string, moduleId: string, sentences: IndexedSentenceInput[]): Promise<number>;
  registerGrammarBook(manifest: JsonValue, now: Timestamp): Promise<Package>;
  listGrammarBooks(): Promise<Package[]>;
  getChapterState(bookId: string, chapterId: string): Promise<ChapterState>;
  setChapterStudied(bookId: string, chapterId: string, studied: boolean): Promise<void>;
  saveChapterNote(bookId: string, chapterId: string, note: string): Promise<void>;
  findLinkedSentences(courseId: string | null, grammarTags: string[], limit: number): Promise<LinkedSentence[]>;
  registerDictPack(manifest: JsonValue, now: Timestamp): Promise<Package>;
  listDictPacks(): Promise<Package[]>;
  upsertWordNote(targetLang: string, word: string, note: string, now: Timestamp): Promise<void>;
  getWordNote(targetLang: string, word: string): Promise<string | null>;
  syncCourseGroups(courseId: string, groups: GroupInput[]): Promise<number>;
  getCard(cardId: string): Promise<Card>;
  getGroupProgress(cardId: string): Promise<GroupProgress>;
  isSentencePassed(courseId: string, moduleId: string, sentenceId: string): Promise<boolean>;
  toggleSentencePass(courseId: string, moduleId: string, sentenceId: string, now: Timestamp): Promise<boolean>;
  resetGroupPass(cardId: string): Promise<GroupProgress>;
  createNotebook(name: string, mode: NotebookMode, courseId: string | null): Promise<Notebook>;
  listNotebooks(): Promise<Notebook[]>;
  listNotebookItems(notebookId: string): Promise<Card[]>;
  addToNotebook(notebookId: string, reference: CardRef, now: Timestamp): Promise<Card>;
  removeFromNotebook(notebookId: string, cardId: string): Promise<boolean>;
  getParams(): Promise<SrsParams>;
  updateParams(patch: SrsParamsPatch): Promise<SrsParams>;
  resetParams(): Promise<SrsParams>;
  previewIntervals(cardId: string, now: Timestamp): Promise<IntervalPreviews>;
  reviewCard(eventId: string, cardId: string, rating: Rating, now: Timestamp): Promise<Card>;
  undoLastReview(): Promise<Card | null>;
  getDueQueue(filter: QueueFilter, now: Timestamp): Promise<DueQueue>;
  getStats(now: Timestamp): Promise<Stats>;
  exportBackupJson(): Promise<string>;
  importBackupJson(json: string): Promise<void>;

  loadModuleData(courseId: string, moduleId: string): Promise<ModuleData>;
  loadCourseDict(courseId: string): Promise<DictPack | null>;
  loadDefaultWordbooks(targetLang?: string): Promise<WordbookPack[]>;
  loadDefaultPhrases(targetLang?: string): Promise<PhrasePack[]>;
  resolveAudioUrl(courseId: string, relativePath: string): Promise<string | null>;
}

function isPhrasePack(value: unknown): value is PhrasePack {
  return isRecord(value) && value.format === 'itpk.phrase-pack' && value.schemaVersion === 1
    && ['packId', 'targetLang', 'nativeLang', 'title'].every((key) => typeof value[key] === 'string')
    && Array.isArray(value.groups) && value.groups.every((group) =>
      isRecord(group) && ['id', 'title', 'level'].every((key) => typeof group[key] === 'string')
      && Array.isArray(group.phrases) && group.phrases.every((entry) =>
        isRecord(entry) && /^[ABC][12]$/.test(String(entry.level))
        && ['id', 'it', 'zh', 'register', 'exampleIt', 'exampleZh', 'note']
          .every((key) => typeof entry[key] === 'string')));
}

export function parsePhrasePacks(value: unknown, targetLang?: string): PhrasePack[] {
  const lang = targetLang?.trim().toLowerCase();
  return (Array.isArray(value) ? value : [value]).filter(isPhrasePack)
    .filter((pack) => !lang || pack.targetLang.toLowerCase() === lang);
}

export function createBackend(webOptions?: WebBackendOptions): StudyBackend {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && window.__TAURI_INTERNALS__
    ? new TauriBackend()
    : new WebLocalBackend(webOptions);
}
