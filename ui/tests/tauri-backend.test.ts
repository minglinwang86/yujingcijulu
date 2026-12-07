import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackend } from '../src/bridge/backend';
import type { CardRef, GroupInput, JsonValue } from '../src/types/srs';

test('Tauri bridge forwards all service and asset command names with their Rust arguments', async () => {
  const calls: [string, unknown][] = [];
  const moduleData = { schemaVersion: 1, moduleId: 'm03', module: { key: 'm03' }, scenes: [] };
  const dict = { format: 'itpk.dict-pack', schemaVersion: 1, packId: 'default', title: 'Lessico', entries: [{ word: 'pane' }] };
  const audioPath = 'C:\\audio\\pane.mp3';
  const phrases = {
    format: 'itpk.phrase-pack', schemaVersion: 1, packId: 'default-phrases', title: 'Frasi',
    targetLang: 'it-IT', nativeLang: 'zh-CN', groups: [],
  };
  const assets: Record<string, unknown> = {
    load_module_data: moduleData, load_course_dict: dict, resolve_audio_path: audioPath,
    load_default_phrases: [phrases], undo_last_review: null,
  };
  const conversions: [string, string][] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { __TAURI_INTERNALS__: {
      invoke(command: string, args: unknown) {
        calls.push([command, args]);
        return Promise.resolve(assets[command]);
      },
      convertFileSrc(path: string, protocol: string) {
        conversions.push([path, protocol]);
        return 'asset://local/pane.mp3';
      },
    } },
  });
  try {
    const backend = createBackend({ bootstrap: false });
    assert.equal(backend.isTauri, true);
    const now = 123456;
    const courseId = 'cours';
    const moduleId = 'm03';
    const cardId = 'cours:m03:w:pane';
    const bookId = 'grammar';
    const chapterId = 'verbs';
    const notebookId = 'nb_words';
    const sentenceId = 's1';
    const eventId = 'event';
    const note = '我的笔记';
    const grammarTags = ['verbs'];
    const manifest: JsonValue = { format: 'course' };
    const reference: CardRef = { courseId, moduleId, cardType: 'word', refId: 'pane' };
    const groups: GroupInput[] = [{ moduleId, groupId: 'group', sentenceIds: [sentenceId] }];
    const filter = { courseId, notebookId };
    const patch = { maxIntervalDays: 99 };
    const relativePath = 'audio/pane.mp3';

    await backend.registerCourse(manifest, now);
    await backend.listCourses();
    await backend.removeCourse(courseId, true);
    await backend.indexCourseSentences(courseId, moduleId, []);
    await backend.registerGrammarBook(manifest, now);
    await backend.listGrammarBooks();
    await backend.getChapterState(bookId, chapterId);
    await backend.setChapterStudied(bookId, chapterId, true);
    await backend.saveChapterNote(bookId, chapterId, note);
    await backend.findLinkedSentences(null, grammarTags, 10);
    await backend.registerDictPack(manifest, now);
    await backend.listDictPacks();
    await backend.upsertWordNote('it-IT', 'pane', note, now);
    await backend.getWordNote('it-IT', 'pane');
    await backend.syncCourseGroups(courseId, groups);
    await backend.getCard(cardId);
    await backend.getGroupProgress(cardId);
    await backend.isSentencePassed(courseId, moduleId, sentenceId);
    await backend.toggleSentencePass(courseId, moduleId, sentenceId, now);
    await backend.resetGroupPass(cardId);
    await backend.createNotebook('Parole', 'mixed', null);
    await backend.listNotebooks();
    await backend.listNotebookItems(notebookId);
    await backend.addToNotebook(notebookId, reference, now);
    await backend.removeFromNotebook(notebookId, cardId);
    await backend.getParams();
    await backend.updateParams(patch);
    await backend.resetParams();
    await backend.previewIntervals(cardId, now);
    await backend.reviewCard(eventId, cardId, 3, now);
    assert.equal(await backend.undoLastReview(), null);
    await backend.getDueQueue(filter, now);
    await backend.getStats(now);
    await backend.exportBackupJson();
    await backend.importBackupJson('{}');
    assert.deepEqual(await backend.loadModuleData(courseId, moduleId), moduleData);
    assert.deepEqual(await backend.loadCourseDict(courseId), dict);
    assert.deepEqual(await backend.loadDefaultPhrases('it-IT'), [phrases]);
    assert.equal(await backend.resolveAudioUrl(courseId, relativePath), 'asset://local/pane.mp3');
    assert.deepEqual(conversions, [[audioPath, 'asset']]);

    assert.deepEqual(calls, [
      ['register_course', { manifest, now }], ['list_courses', {}],
      ['remove_course', { courseId, keepProgress: true }],
      ['index_course_sentences', { courseId, moduleId, sentences: [] }],
      ['register_grammar_book', { manifest, now }], ['list_grammar_books', {}],
      ['get_chapter_state', { bookId, chapterId }],
      ['set_chapter_studied', { bookId, chapterId, studied: true }],
      ['save_chapter_note', { bookId, chapterId, note }],
      ['find_linked_sentences', { courseId: null, grammarTags, limit: 10 }],
      ['register_dict_pack', { manifest, now }], ['list_dict_packs', {}],
      ['upsert_word_note', { targetLang: 'it-IT', word: 'pane', note, now }],
      ['get_word_note', { targetLang: 'it-IT', word: 'pane' }],
      ['sync_course_groups', { courseId, groups }], ['get_card', { cardId }], ['get_group_progress', { cardId }],
      ['is_sentence_passed', { courseId, moduleId, sentenceId }],
      ['toggle_sentence_pass', { courseId, moduleId, sentenceId, now }], ['reset_group_pass', { cardId }],
      ['create_notebook', { name: 'Parole', mode: 'mixed', courseId: null }],
      ['list_notebooks', {}], ['list_notebook_items', { notebookId }],
      ['add_to_notebook', { notebookId, reference, now }], ['remove_from_notebook', { notebookId, cardId }],
      ['get_params', {}], ['update_params', { patch }], ['reset_params', {}],
      ['preview_intervals', { cardId, now }], ['review_card', { eventId, cardId, rating: 3, now }],
      ['undo_last_review', {}],
      ['get_due_queue', { filter, now }], ['get_stats', { now }], ['export_backup_json', {}],
      ['import_backup_json', { json: '{}' }], ['load_module_data', { courseId, moduleId }],
      ['load_course_dict', { courseId }], ['load_default_phrases', { targetLang: 'it-IT' }],
      ['resolve_audio_path', { courseId, relativePath }],
    ]);
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
  }
  assert.equal(createBackend({ bootstrap: false }).isTauri, false);
});
