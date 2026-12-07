import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { legacyBackup } from './fixtures';
import test from 'node:test';
import { WebLocalBackend } from '../src/bridge/web-backend';
import type { CardRef, GroupInput, IndexedSentence } from '../src/types/srs';

const NOW = 1_768_046_400_000;
const MINUTE = 60_000;
const DAY = 86_400_000;
const BUILTIN = 'it_daily_b1_v01';
const ALL = { courseId: null, notebookId: null, cardType: null };

const manifest = (courseId: string) => ({
  format: 'itpk.course' as const, schemaVersion: 1 as const, courseId,
  title: courseId, targetLang: 'it-IT', nativeLang: 'zh-CN', version: '1.0', modules: [],
});

function reference(courseId: string, cardType: CardRef['cardType'], refId: string): CardRef {
  return { courseId, moduleId: 'm03', cardType, refId, meta: {}, siblingGroupId: null };
}

const GROUP: GroupInput = {
  moduleId: 'm03', groupId: 'scene-g1', sentenceIds: ['s1', 'm03:s:s2'], meta: { title: 'Mercato' },
};

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

async function setup(storage = memoryStorage()) {
  const backend = new WebLocalBackend({ storage, bootstrap: false });
  await backend.registerCourse(manifest('a'), NOW);
  return backend;
}

test('FSRS-6 previews agree with ratings, with deterministic learning and replay', async () => {
  const backend = await setup();
  const card = await backend.addToNotebook('nb_words', reference('a', 'word', 'cane'), NOW);
  const { cardId } = card;
  const previews = await backend.previewIntervals(cardId, NOW);
  assert.deepEqual(previews.map(({ rating }) => rating), [1, 2, 3, 4]);
  assert.deepEqual(previews.map(({ dueAt }) => dueAt - NOW), [MINUTE, 330_000, 10 * MINUTE, 8 * DAY]);
  assert.deepEqual(previews.map(({ stability }) => stability), [0.212, 1.2931, 2.3065, 8.2956]);
  assert.equal(previews[1].text, '5.5 分钟');
  assert.deepEqual(await backend.getCard(cardId), card);

  const [first, retry] = await Promise.all([
    backend.reviewCard('ev1', cardId, 1, NOW), backend.reviewCard('ev1', cardId, 1, NOW),
  ]);
  assert.deepEqual(retry, first);
  assert.equal(first.dueAt, previews[0].dueAt);
  assert.equal(first.stability, previews[0].stability);
  const second = await backend.reviewCard('ev2', cardId, 3, NOW + MINUTE);
  assert.equal(second.stepIndex, 1);
  const third = await backend.reviewCard('ev3', cardId, 3, NOW + 11 * MINUTE);
  assert.equal(third.status, 'review');
  assert.deepEqual(await backend.reviewCard('ev1', cardId, 1, NOW), first);
  assert.deepEqual(await backend.getCard(cardId), third);
  await assert.rejects(backend.reviewCard('ev1', cardId, 2, NOW));
  await assert.rejects(backend.reviewCard('old', cardId, 3, NOW));
  const [lapse] = await backend.previewIntervals(cardId, NOW + 2 * DAY);
  assert.equal(lapse.status, 'relearning');
  assert.equal(lapse.dueAt, NOW + 2 * DAY + 10 * MINUTE);
  assert.equal((await backend.getStats(NOW + DAY)).dailyReviews.reduce((sum, day) => sum + day.count, 0), 3);
});

test('Rust-default parameters produce expected FSRS-6 long-term recall and lapse', async () => {
  const backend = await setup();
  const defaults = await backend.getParams();
  assert.equal(defaults.dailyNewLimit, 20);
  assert.equal(defaults.weights.length, 21);
  const { cardId } = await backend.addToNotebook('nb_words', reference('a', 'word', 'pane'), NOW);
  await backend.reviewCard('easy', cardId, 4, NOW);
  const [again, , good] = await backend.previewIntervals(cardId, NOW + 5 * DAY);
  assert.ok(Math.abs(again.stability - 1.3250475899083893) < 1e-10);
  assert.ok(Math.abs(good.stability - 29.73356697281062) < 1e-10);
  assert.equal(good.scheduledDays, 30);

  const configured = await backend.updateParams({
    desiredRetention: 0.95, dailyNewLimit: 0, learningStepsMin: [0.25, 4], maxIntervalDays: 3,
  });
  const fresh = await backend.addToNotebook('nb_words', reference('a', 'word', 'bottiglia'), NOW);
  const tuned = await backend.previewIntervals(fresh.cardId, NOW);
  assert.equal(tuned[0].dueAt, NOW + 15_000);
  assert.equal(tuned[3].dueAt, NOW + 3 * DAY);
  await assert.rejects(backend.updateParams({ desiredRetention: 0.69, dailyNewLimit: 2 }));
  assert.deepEqual(await backend.getParams(), configured);
  assert.deepEqual(await backend.resetParams(), defaults);
});

test('Undo persists across adapters and reverses the latest review and quota in one write', async () => {
  const memory = memoryStorage();
  let failWrite = false;
  const storage = {
    getItem: memory.getItem,
    setItem(key: string, value: string) {
      if (failWrite) throw new Error('Storage quota');
      memory.setItem(key, value);
    },
  };
  const backend = await setup(storage);
  assert.equal(await backend.undoLastReview(), null);
  const first = await backend.addToNotebook('nb_words', reference('a', 'word', 'pane'), NOW);
  const last = await backend.addToNotebook('nb_words', reference('a', 'word', 'cane'), NOW);
  const firstRated = await backend.reviewCard('first', first.cardId, 4, NOW);
  const lastRated = await backend.reviewCard('last', last.cardId, 1, NOW);
  assert.deepEqual(await backend.reviewCard('first', first.cardId, 4, NOW), firstRated);
  const reopened = new WebLocalBackend({ storage, bootstrap: false });
  failWrite = true;
  await assert.rejects(reopened.undoLastReview(), /Storage quota/);
  assert.deepEqual(await reopened.getCard(last.cardId), lastRated);
  assert.equal((await reopened.getStats(NOW)).todayReviewed, 2);
  failWrite = false;
  assert.deepEqual(await reopened.undoLastReview(), last);
  assert.equal(await reopened.undoLastReview(), null);
  assert.deepEqual(await reopened.getCard(last.cardId), last);
  assert.equal((await reopened.getStats(NOW)).todayNew, 1);
  assert.equal((await reopened.getStats(NOW)).todayReviewed, 1);
  assert.deepEqual(await reopened.getCard(first.cardId), firstRated);
  await reopened.reviewCard('last', last.cardId, 1, NOW);
  const changed = await reopened.addToNotebook('nb_words', { ...last, meta: { note: 'updated' } }, NOW);
  assert.equal(await reopened.undoLastReview(), null);
  assert.deepEqual(await reopened.getCard(last.cardId), changed);
});

test('Web bridge loads the 180 packaged phrases and filters languages', async () => {
  const json = await readFile(new URL('../../assets-built/phrases/it_phrases_a1_b1_v1.json', import.meta.url), 'utf8');
  const backend = new WebLocalBackend({
    bootstrap: false,
    fetch: async (url) => String(url) === '/phrases/it_phrases_a1_b1_v1.json'
      ? new Response(json) : new Response(null, { status: 404 }),
  });
  const [pack] = await backend.loadDefaultPhrases(' it-it ');
  assert.equal(pack?.packId, 'it_phrases_a1_b1_v1');
  assert.equal(pack.groups.reduce((total, group) => total + group.phrases.length, 0), 180);
  assert.deepEqual(await backend.loadDefaultPhrases('en-US'), []);
  assert.deepEqual(await new WebLocalBackend({ bootstrap: false }).loadDefaultPhrases(), []);
});

test('Pass reports only remaining sentences, graduates a group, and restores its review state', async () => {
  const backend = await setup();
  await backend.registerCourse(manifest('b'), NOW);
  assert.equal(await backend.syncCourseGroups('a', [GROUP]), 1);
  await backend.syncCourseGroups('b', [GROUP]);
  const a = 'a:m03:g:scene:1';
  const b = 'b:m03:g:scene:1';
  const reviewed = await backend.reviewCard('group-easy', a, 4, NOW);
  assert.equal(await backend.toggleSentencePass('a', 'm03', 's1', NOW), true);
  assert.deepEqual(await backend.getGroupProgress(a), {
    total: 2, passedCount: 1, remainingIds: ['s2'], allPassed: false,
  });
  assert.equal(await backend.isSentencePassed('b', 'm03', 's1'), false);
  assert.equal(await backend.toggleSentencePass('a', 'm03', 'm03:s:s2', NOW), true);
  assert.equal((await backend.getCard(a)).status, 'graduated');
  assert.equal((await backend.getCard(a)).resumeStatus, 'review');
  await assert.rejects(backend.previewIntervals(a, NOW));
  const due = NOW + 30 * DAY;
  assert.deepEqual((await backend.getDueQueue(ALL, due)).cards.map(({ cardId }) => cardId), [b]);

  const progress = await backend.resetGroupPass(a);
  assert.deepEqual(progress.remainingIds, ['s1', 's2']);
  const restored = await backend.getCard(a);
  assert.deepEqual([restored.status, restored.dueAt, restored.stability], [reviewed.status, reviewed.dueAt, reviewed.stability]);
  assert.equal(await backend.removeCourse('a', true), true);
  assert.deepEqual(await backend.getCard(a), restored);
  assert.equal((await backend.getDueQueue(ALL, due)).dueCount, 1);
  await backend.registerCourse(manifest('a'), NOW);
  assert.equal((await backend.getCard(a)).dueAt, restored.dueAt);
  assert.equal(await backend.removeCourse('a', false), true);
  await assert.rejects(backend.getCard(a));
  assert.equal((await backend.getCard(b)).status, 'new');
});

test('mixed notebooks share cards and daily quotas while mode and course restrictions hold', async () => {
  const backend = await setup();
  await backend.registerCourse(manifest('b'), NOW);
  const { notebookId } = await backend.createNotebook('Mercato', 'mixed', null);
  const limited = await backend.createNotebook('Local', 'word', 'a');
  const group = await backend.addToNotebook(notebookId, reference('a', 'group', 'scene-g1'), NOW);
  const sentence = await backend.addToNotebook(notebookId, reference('a', 'sentence', 'm03:s:s1'), NOW + 1);
  const word = await backend.addToNotebook(notebookId, reference('b', 'word', 'pane'), NOW + 2);
  await backend.addToNotebook(notebookId, reference('b', 'word', 'pane'), NOW + 3);
  await assert.rejects(backend.addToNotebook(limited.notebookId, reference('b', 'word', 'pane'), NOW));
  await assert.rejects(backend.addToNotebook(limited.notebookId, reference('a', 'sentence', 's1'), NOW));
  assert.deepEqual((await backend.listNotebookItems(notebookId)).map(({ cardId }) => cardId), [group.cardId, sentence.cardId, word.cardId]);
  assert.equal(sentence.siblingGroupId, 's1');
  assert.equal((await backend.getDueQueue({ ...ALL, notebookId }, NOW)).newCount, 3);
  const sentenceOnly = { notebookId, courseId: 'a', cardType: 'sentence' as const };
  assert.deepEqual((await backend.getDueQueue(sentenceOnly, NOW)).cards, [sentence]);
  await backend.updateParams({ dailyNewLimit: 1 });
  await backend.reviewCard('word', word.cardId, 1, NOW);
  assert.equal((await backend.getDueQueue(sentenceOnly, NOW)).dueCount, 0);
  assert.equal((await backend.getDueQueue({ ...ALL, notebookId }, NOW + MINUTE)).learningCount, 1);
  assert.equal(await backend.removeFromNotebook(notebookId, word.cardId), true);
  assert.equal(await backend.removeFromNotebook(notebookId, word.cardId), false);
  assert.equal((await backend.getCard(word.cardId)).status, 'learning');
});

test('due queue buries sibling faces across filters through the civil learning-day rollover', async () => {
  const backend = await setup();
  await backend.updateParams({ rolloverHour: 4, maxIntervalDays: 1, dailyReviewLimit: 1 });
  const at = (day: number, hour: number) => new Date(2026, 0, day, hour).getTime();
  const start = at(10, 4);
  const front = await backend.addToNotebook('nb_sentences', { ...reference('a', 'sentence', 's1-audio'), siblingGroupId: 's1' }, start);
  const back = await backend.addToNotebook('nb_sentences', { ...reference('a', 'sentence', 's1-speaking'), siblingGroupId: 's1' }, start);
  assert.deepEqual((await backend.getDueQueue(ALL, start)).cards, [front]);
  await backend.reviewCard('first', front.cardId, 4, start);
  assert.equal((await backend.getDueQueue(ALL, at(11, 3))).dueCount, 0);
  const word = await backend.addToNotebook('nb_words', reference('a', 'word', 'pane'), start);
  await backend.reviewCard('word', word.cardId, 4, start);
  assert.equal((await backend.getDueQueue(ALL, at(11, 4))).reviewCount, 1);
  await backend.reviewCard('second', front.cardId, 4, at(11, 4));
  const queue = await backend.getDueQueue(ALL, at(11, 4));
  assert.equal(queue.reviewCount, 0);
  assert.ok(queue.cards.every(({ cardId }) => cardId !== back.cardId));
  const stats = await backend.getStats(at(12, 4));
  assert.equal(stats.streak, 2);
  assert.deepEqual(stats.dailyReviews.slice(-3).map(({ count }) => count), [2, 1, 0]);
});

test('course index, grammar state, and dictionary notes survive a fresh adapter and native JSON restore', async () => {
  const storage = memoryStorage();
  const backend = await setup(storage);
  await backend.registerCourse(manifest('b'), NOW);
  const tag = 'a2.passato_prossimo';
  await backend.registerGrammarBook({
    format: 'itpk.grammar-book', schemaVersion: 1, bookId: 'grammatica', title: 'Grammatica',
    targetLang: 'it-IT', nativeLang: 'zh-CN', chapters: [{ id: tag, title: 'Passato prossimo' }],
  }, NOW);
  await backend.saveChapterNote('grammatica', tag, '练习分词配合');
  await backend.setChapterStudied('grammatica', tag, true);
  await backend.registerDictPack({
    format: 'itpk.dict-pack', schemaVersion: 1, packId: 'local', title: 'Parole',
    entries: [{ word: 'pane', zh: ['面包'] }],
  }, NOW);
  await backend.upsertWordNote('it-IT', 'pane', '买面包', NOW);
  const sentence: IndexedSentence = {
    moduleId: 'm03', sceneId: 'scene', groupId: 'scene-g1', sentenceId: 's1',
    it: 'Ho comprato il pane.', zh: '我买了面包。', grammarTags: [tag], audio: 'audio/s1.mp3',
  };
  await backend.indexCourseSentences('a', 'm03', [sentence]);
  await backend.indexCourseSentences('b', 'm03', [sentence]);
  await assert.rejects(backend.indexCourseSentences('b', 'm03', [sentence, sentence]));
  const card = await backend.addToNotebook('nb_words', reference('a', 'word', 'pane'), NOW);
  const reviewed = await backend.reviewCard('native', card.cardId, 3, NOW);

  const reopened = new WebLocalBackend({ storage, bootstrap: false });
  assert.deepEqual(await reopened.getCard(card.cardId), reviewed);
  const backup = await reopened.exportBackupJson();
  const restored = new WebLocalBackend({ storage: memoryStorage(), bootstrap: false });
  await restored.importBackupJson(backup);
  assert.deepEqual(await restored.findLinkedSentences(null, [tag], 10), [
    { courseId: 'a', ...sentence }, { courseId: 'b', ...sentence },
  ]);
  assert.deepEqual(await restored.getChapterState('grammatica', tag), { studied: true, userNote: '练习分词配合' });
  assert.equal(await restored.getWordNote('it-IT', 'pane'), '买面包');
  assert.equal((await restored.listDictPacks()).length, 1);
  assert.deepEqual(await restored.reviewCard('native', card.cardId, 3, NOW), reviewed);
  const before = await restored.exportBackupJson();
  const broken = JSON.parse(before);
  assert.equal(broken.format, 'itpk.study-backup');
  broken.tables.srs_cards[0].due_at = NOW;
  await assert.rejects(restored.importBackupJson(JSON.stringify(broken)));
  assert.equal(await restored.exportBackupJson(), before);
});

test('legacy HTML backup imports course-scoped cards, pending Pass and notebook membership', async () => {
  const backend = await setup();
  const native = await backend.addToNotebook('nb_words', reference('a', 'word', 'native'), NOW);
  const backup = legacyBackup;
  await backend.importBackupJson(backup);
  assert.deepEqual(await backend.getCard(native.cardId), native);
  assert.equal((await backend.getParams()).dailyNewLimit, 10);
  assert.equal((await backend.getParams()).desiredRetention, 0.94);
  const groupId = `${BUILTIN}:m03:g:U3.1:1`;
  assert.equal((await backend.getCard(groupId)).resumeStatus, 'relearning');
  assert.equal((await backend.getGroupProgress(groupId)).passedCount, 2);
  assert.equal((await backend.listNotebooks()).find(({ notebookId }) => notebookId === 'nb_sentences')?.mode, 'sentence');
  assert.equal(await backend.isSentencePassed(BUILTIN, 'm03', 'unindexed-sentence'), true);
  assert.deepEqual((await backend.listNotebookItems('html:nb_1')).map(({ cardType }) => cardType), ['group', 'sentence', 'word']);
  assert.equal((await backend.resetGroupPass(groupId)).passedCount, 0);
  assert.equal((await backend.getCard(groupId)).stepMode, 'relearning');
  assert.equal((await backend.getStats(NOW + 10 * DAY)).passedCount, 1);
  await backend.importBackupJson(backup);
  assert.equal((await backend.getStats(NOW + 10 * DAY)).dailyReviews.reduce((sum, day) => sum + day.count, 0), 4);
});
