/** Tauri command client. Command names track the snake_case Rust methods. */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import type {
  Card, CardRef, ChapterState, DueQueue, GroupInput, GroupProgress, IndexedSentenceInput,
  IntervalPreviews, JsonValue, LinkedSentence, Notebook, NotebookMode, Package, QueueFilter,
  Rating, SrsParams, SrsParamsPatch, Stats, Timestamp,
  ServiceRequest, ServiceResponse, StudyCommand,
} from '../types/srs';
import type { DictPack, ModuleData, PhrasePack, WordbookPack } from '../types/content';
import { parsePhrasePacks } from './backend';
import type { StudyBackend } from './backend';
import { asDictPack, asModuleData, httpAudioUrl, parseWordbookPacks } from './assets';

function call<T extends StudyCommand>(command: T, args: ServiceRequest<T>): Promise<ServiceResponse<T>> {
  return invoke<ServiceResponse<T>>(command, args);
}

export class TauriBackend implements StudyBackend {
  readonly isTauri = true;

  registerCourse(manifest: JsonValue, now: Timestamp): Promise<Package> {
    return call('register_course', { manifest, now });
  }

  listCourses(): Promise<Package[]> {
    return call('list_courses', undefined);
  }

  removeCourse(courseId: string, keepProgress: boolean): Promise<boolean> {
    return call('remove_course', { courseId, keepProgress });
  }

  indexCourseSentences(courseId: string, moduleId: string, sentences: IndexedSentenceInput[]): Promise<number> {
    return call('index_course_sentences', { courseId, moduleId, sentences });
  }

  registerGrammarBook(manifest: JsonValue, now: Timestamp): Promise<Package> {
    return call('register_grammar_book', { manifest, now });
  }

  listGrammarBooks(): Promise<Package[]> {
    return call('list_grammar_books', undefined);
  }

  getChapterState(bookId: string, chapterId: string): Promise<ChapterState> {
    return call('get_chapter_state', { bookId, chapterId });
  }

  setChapterStudied(bookId: string, chapterId: string, studied: boolean): Promise<void> {
    return call('set_chapter_studied', { bookId, chapterId, studied });
  }

  saveChapterNote(bookId: string, chapterId: string, note: string): Promise<void> {
    return call('save_chapter_note', { bookId, chapterId, note });
  }

  findLinkedSentences(courseId: string | null, grammarTags: string[], limit: number): Promise<LinkedSentence[]> {
    return call('find_linked_sentences', { courseId, grammarTags, limit });
  }

  registerDictPack(manifest: JsonValue, now: Timestamp): Promise<Package> {
    return call('register_dict_pack', { manifest, now });
  }

  listDictPacks(): Promise<Package[]> {
    return call('list_dict_packs', undefined);
  }

  upsertWordNote(targetLang: string, word: string, note: string, now: Timestamp): Promise<void> {
    return call('upsert_word_note', { targetLang, word, note, now });
  }

  getWordNote(targetLang: string, word: string): Promise<string | null> {
    return call('get_word_note', { targetLang, word });
  }

  syncCourseGroups(courseId: string, groups: GroupInput[]): Promise<number> {
    return call('sync_course_groups', { courseId, groups });
  }

  getCard(cardId: string): Promise<Card> {
    return call('get_card', { cardId });
  }

  getGroupProgress(cardId: string): Promise<GroupProgress> {
    return call('get_group_progress', { cardId });
  }

  isSentencePassed(courseId: string, moduleId: string, sentenceId: string): Promise<boolean> {
    return call('is_sentence_passed', { courseId, moduleId, sentenceId });
  }

  toggleSentencePass(courseId: string, moduleId: string, sentenceId: string, now: Timestamp): Promise<boolean> {
    return call('toggle_sentence_pass', { courseId, moduleId, sentenceId, now });
  }

  resetGroupPass(cardId: string): Promise<GroupProgress> {
    return call('reset_group_pass', { cardId });
  }

  createNotebook(name: string, mode: NotebookMode, courseId: string | null): Promise<Notebook> {
    return call('create_notebook', { name, mode, courseId });
  }

  listNotebooks(): Promise<Notebook[]> {
    return call('list_notebooks', undefined);
  }

  listNotebookItems(notebookId: string): Promise<Card[]> {
    return call('list_notebook_items', { notebookId });
  }

  addToNotebook(notebookId: string, reference: CardRef, now: Timestamp): Promise<Card> {
    return call('add_to_notebook', { notebookId, reference, now });
  }

  removeFromNotebook(notebookId: string, cardId: string): Promise<boolean> {
    return call('remove_from_notebook', { notebookId, cardId });
  }

  getParams(): Promise<SrsParams> {
    return call('get_params', undefined);
  }

  updateParams(patch: SrsParamsPatch): Promise<SrsParams> {
    return call('update_params', { patch });
  }

  resetParams(): Promise<SrsParams> {
    return call('reset_params', undefined);
  }

  previewIntervals(cardId: string, now: Timestamp): Promise<IntervalPreviews> {
    return call('preview_intervals', { cardId, now });
  }

  reviewCard(eventId: string, cardId: string, rating: Rating, now: Timestamp): Promise<Card> {
    return call('review_card', { eventId, cardId, rating, now });
  }

  undoLastReview(): Promise<Card | null> {
    return invoke<Card | null>('undo_last_review');
  }

  getDueQueue(filter: QueueFilter, now: Timestamp): Promise<DueQueue> {
    return call('get_due_queue', { filter, now });
  }

  getStats(now: Timestamp): Promise<Stats> {
    return call('get_stats', { now });
  }

  exportBackupJson(): Promise<string> {
    return call('export_backup_json', undefined);
  }

  importBackupJson(json: string): Promise<void> {
    return call('import_backup_json', { json });
  }

  async loadModuleData(courseId: string, moduleId: string): Promise<ModuleData> {
    return asModuleData(await invoke<unknown>('load_module_data', { courseId, moduleId }));
  }

  async loadCourseDict(courseId: string): Promise<DictPack | null> {
    return asDictPack(await invoke<unknown>('load_course_dict', { courseId }), courseId);
  }

  async loadDefaultWordbooks(targetLang?: string): Promise<WordbookPack[]> {
    try { return parseWordbookPacks(await invoke<unknown>('load_default_wordbooks', { targetLang }), targetLang); }
    catch { return []; }
  }

  async loadDefaultPhrases(targetLang?: string): Promise<PhrasePack[]> {
    try { return parsePhrasePacks(await invoke<unknown>('load_default_phrases', { targetLang }), targetLang); }
    catch { return []; }
  }

  async resolveAudioUrl(courseId: string, relativePath: string): Promise<string | null> {
    const remote = httpAudioUrl(relativePath);
    if (remote) return remote;
    if (!relativePath.trim()) return null;
    const path = await invoke<string | null>('resolve_audio_path', { courseId, relativePath });
    return path ? convertFileSrc(path) : null;
  }
}
