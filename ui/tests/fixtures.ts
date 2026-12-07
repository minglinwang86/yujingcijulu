import { DEFAULT_PARAMS } from '../src/bridge/fsrs';
import type { CourseManifest, WordbookPack } from '../src/types/content';

export const readingCourse: CourseManifest = {
  format: 'itpk.course', schemaVersion: 1, courseId: 'it_daily_b1_example', title: '日常例句',
  targetLang: 'it-IT', nativeLang: 'zh-CN', version: '1.0',
  modules: Array.from({ length: 10 }, (_, index) => {
    const id = 'm' + String(index + 1).padStart(2, '0');
    return { id, title: '模块 ' + (index + 1), order: index + 1,
      dataPath: 'modules/' + id + '.json', sceneCount: 1, sentenceCount: 3, groupCount: 1 };
  }),
  stats: { modules: 10, scenes: 10, sentences: 30, vocab: 20 },
};

export const legacyBackup = JSON.stringify({
  version: 1, nextNotebookId: 2, params: { ...DEFAULT_PARAMS, dailyNewLimit: 10, desiredRetention: 0.94 },
  srs_cards: [
    { type: 'group', id: 'm03:g:U3.1:1', moduleKey: 'm03', refId: 'U3.1:1', meta: { title: '场景' },
      sentenceIds: ['s1', 's2'], status: 'graduated', resumeStatus: 'relearning', stepIndex: 0,
      lastReviewAt: 1768045200000, dueAt: 1768045800000, stability: 3, difficulty: 4 },
    { type: 'sentence', id: 'm03:s:s1', moduleKey: 'm03', refId: 's1', meta: { it: 'Compriamo il pane.' },
      sentenceIds: [], status: 'new', stability: 0, difficulty: 0 },
    { type: 'word', id: 'm03:w:pane', moduleKey: 'm03', refId: 'pane', meta: { zh: '面包' },
      sentenceIds: [], status: 'new', stability: 0, difficulty: 0 },
  ],
  sentence_pass: ['s1', 's2', 'unindexed-sentence'],
  notebooks: [{ id: 'nb_1', name: '混合本', mode: 'mixed', items: ['m03:g:U3.1:1', 'm03:s:s1', 'm03:w:pane'] },
    { id: 'nb_sentences', name: '句子本', mode: 'quote', items: ['m03:s:s1'] }],
  revlog: [
    { cardId: 'm03:g:U3.1:1', ts: 1768034400000, rating: 1, scheduledDays: 1 / 1440, stateBefore: 'new', stateAfter: 'learning', isNew: true },
    { cardId: 'm03:g:U3.1:1', ts: 1768035000000, rating: 3, scheduledDays: 10 / 1440, stateBefore: 'learning', stateAfter: 'learning', isNew: false },
    { cardId: 'm03:g:U3.1:1', ts: 1768035600000, rating: 3, scheduledDays: 1, stateBefore: 'learning', stateAfter: 'review', isNew: false },
    { cardId: 'm03:g:U3.1:1', ts: 1768045200000, rating: 1, scheduledDays: 10 / 1440, stateBefore: 'review', stateAfter: 'relearning', isNew: false },
  ],
});

export function wordbookPack(targetLang = 'it-IT', packId = 'levels'): WordbookPack {
  return {
    format: 'itpk.wordbook-pack', schemaVersion: 1, packId, targetLang, nativeLang: 'zh-CN', title: '分级词汇',
    wordbooks: (['A1', 'A2', 'B1'] as const).map((level) => ({
      id: level, level, title: level + ' 单词本', description: '常用词', targetLang,
      entries: Array.from({ length: 7 }, (_, index) => ({
        word: level + ' parola ' + index, lemma: 'parola', pos: 'noun', ipa: null, zh: '词 ' + index,
        note: null, audio: null, moduleId: 'm01', sceneId: 'intro',
      })),
    })),
  };
}
