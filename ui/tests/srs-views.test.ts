import assert from 'node:assert/strict';
import { legacyBackup } from './fixtures';
import test from 'node:test';
import { DEFAULT_PARAMS } from '../src/bridge/web-storage';
import { createMemoryStorage, WebLocalBackend } from '../src/bridge/web-backend';
import { createStore } from '../src/state/store';
import type { ModuleData } from '../src/types/content';
import { filterNotebookItems } from '../src/views/notebooks-view';
import {
  consumePendingReviewNotebook, groupInputsForModule, normalizeDailyReviews, partitionGroupSentences,
  resolveCardContent, setPendingReviewNotebook,
} from '../src/views/review-view';
import { parseContentPackage, parseFsrsParams, validateBackupJson } from '../src/views/settings-modal';

const now = Date.UTC(2026, 11, 7, 12);
const course = {
  format: 'itpk.course', schemaVersion: 1, courseId: 'mercato', version: '1',
  title: 'Al mercato', targetLang: 'it-IT', nativeLang: 'zh-CN',
};
const grammar = {
  format: 'itpk.grammar-book', schemaVersion: 1, bookId: 'grammatica',
  title: 'Grammatica', targetLang: 'it-IT', nativeLang: 'zh-CN', chapters: [{ id: 'presente' }],
};
const dictionary = {
  format: 'itpk.dict-pack', schemaVersion: 1, packId: 'mercato-dict', courseId: 'mercato',
  title: 'Dizionario', entries: [{ word: 'perché', ipa: '/perˈke/', pos: 'conj', zh: ['因为'] }],
};
const moduleId = 'm01';
const sentences = [
  { id: 'one', it: 'Vorrei un chilo.', zh: '我想要一公斤。', audio: 'audio/one.mp3' },
  { id: 'two', it: 'Quanto costa?', zh: '多少钱？' },
];
const moduleData: ModuleData = {
  schemaVersion: 1,
  scenes: [{ id: 'market', title: '市场', vocab: [], groups: [{ id: 'market-g1', title: '买水果', sentences }] }],
};

function makeBackend() {
  return new WebLocalBackend({
    bootstrap: false,
    storage: createMemoryStorage(),
    fetch: async (url) => new Response(
      String(url).endsWith('/modules/m01.json') ? JSON.stringify(moduleData) : null,
      { status: String(url).endsWith('/modules/m01.json') ? 200 : 404 },
    ),
  });
}

test('review chart fills a trailing 14-day window and scales against its highest count', () => {
  const days = normalizeDailyReviews([
    { date: '2026-12-05', count: 8 },
    { date: '2026-12-03', count: 2 },
    { date: '2026-11-23', count: 20 },
  ], '2026-12-07');
  assert.equal(days.length, 14);
  assert.equal(days[0]?.date, '2026-11-24');
  assert.deepEqual(days.at(-1), { date: '2026-12-07', count: 0, ratio: 0 });
  assert.equal(days.find((day) => day.date === '2026-12-05')?.ratio, 1);
  assert.equal(days.find((day) => day.date === '2026-12-03')?.ratio, 0.25);
  const rolloverDays = normalizeDailyReviews([{ date: '2026-12-06', count: 3 }]);
  assert.equal(rolloverDays.at(-1)?.date, '2026-12-06');
  assert.ok(normalizeDailyReviews([], '2026-12-07').every((day) => day.ratio === 0));
});

test('group import, Pass partition, graduation, reset, and rating follow the same backend state', async () => {
  const backend = makeBackend();
  const store = createStore(createMemoryStorage());
  await backend.registerCourse(course, now);
  const module = await store.loadModule(backend, course.courseId, moduleId);
  const inputs = groupInputsForModule(moduleId, module);
  assert.equal(inputs.length, 1);
  assert.deepEqual(inputs[0]?.sentenceIds, ['one', 'two']);
  await backend.syncCourseGroups(course.courseId, inputs);
  const filter = { courseId: course.courseId, cardType: 'group' } as const;
  const initialQueue = await backend.getDueQueue(filter, now);
  const card = initialQueue.cards[0];
  assert.ok(card);
  assert.equal(initialQueue.newCount, 1);
  const content = await resolveCardContent(card, { backend, store });
  assert.equal(content.title, '买水果');

  await backend.toggleSentencePass(course.courseId, moduleId, 'one', now);
  const partiallyPassed = await backend.getGroupProgress(card.cardId);
  assert.deepEqual(partitionGroupSentences(sentences, partiallyPassed.remainingIds, moduleId), {
    remaining: [sentences[1]], passed: [sentences[0]],
  });
  assert.deepEqual(partitionGroupSentences(sentences, ['m01:s:two'], moduleId).remaining, [sentences[1]]);
  await backend.toggleSentencePass(course.courseId, moduleId, 'two', now);
  assert.equal((await backend.getGroupProgress(card.cardId)).allPassed, true);
  assert.equal((await backend.getDueQueue(filter, now)).dueCount, 0);
  assert.equal((await backend.getStats(now)).passedCount, 2);

  const reset = await backend.resetGroupPass(card.cardId);
  assert.equal(reset.allPassed, false);
  assert.equal((await backend.getDueQueue(filter, now)).cards[0]?.cardId, card.cardId);
  const preview = await backend.previewIntervals(card.cardId, now);
  const rated = await backend.reviewCard(crypto.randomUUID(), card.cardId, 3, now);
  assert.equal(rated.dueAt, preview[2].dueAt);
  assert.equal((await backend.getStats(now)).todayReviewed, 1);
  assert.equal((await backend.getDueQueue(filter, now)).dueCount, 0);
});

test('notebook filters combine type and accent-insensitive search, and its route preset is one-shot', async () => {
  const backend = makeBackend();
  const store = createStore(createMemoryStorage());
  await backend.registerCourse(course, now);
  await backend.registerDictPack(dictionary, now);
  const book = await backend.createNotebook('复习本', 'mixed', course.courseId);
  const outsideBook = await backend.createNotebook('其他单词', 'word', null);
  const reference = { courseId: course.courseId, moduleId };
  await backend.addToNotebook(book.notebookId, { ...reference, cardType: 'word', refId: 'perché' }, now);
  await backend.addToNotebook(book.notebookId, { ...reference, cardType: 'sentence', refId: 'one' }, now + 1);
  await backend.addToNotebook(outsideBook.notebookId, { ...reference, cardType: 'word', refId: 'frutta' }, now);
  const items = await Promise.all((await backend.listNotebookItems(book.notebookId)).map(async (card) => ({
    card, ...await resolveCardContent(card, { backend, store }),
  })));
  assert.equal(items[0]?.chinese, '因为');
  assert.equal(items[1]?.chinese, '我想要一公斤。');
  assert.deepEqual(filterNotebookItems(items, '', '  PERCHE  '), [items[0]]);
  assert.deepEqual(filterNotebookItems(items, 'sentence', '公斤'), [items[1]]);
  assert.deepEqual(filterNotebookItems(items, 'word', '公斤'), []);

  setPendingReviewNotebook(book.notebookId);
  const notebookId = consumePendingReviewNotebook();
  assert.equal(notebookId, book.notebookId);
  assert.equal(consumePendingReviewNotebook(), null);
  const due = await backend.getDueQueue({ notebookId }, now + 1);
  assert.deepEqual(due.cards.map(({ refId }) => refId).sort(), ['one', 'perché']);
  assert.ok(await backend.removeFromNotebook(book.notebookId, due.cards[0]!.cardId));
  assert.equal((await backend.listNotebookItems(book.notebookId)).length, 1);
  assert.ok(await backend.getCard(due.cards[0]!.cardId));
});

const paramsForm = {
  desiredRetention: '0.95', dailyNewLimit: '0', dailyReviewLimit: '120',
  learningStepsMin: '0.5, 1, 10', relearningStepsMin: '', maxIntervalDays: '900',
  rolloverHour: '23', weights: DEFAULT_PARAMS.weights.join(', '),
};

test('FSRS settings parse all fields and preserve fractional minutes and empty step lists', async () => {
  const params = parseFsrsParams(paramsForm);
  assert.deepEqual(params, {
    desiredRetention: 0.95, dailyNewLimit: 0, dailyReviewLimit: 120,
    learningStepsMin: [0.5, 1, 10], relearningStepsMin: [], maxIntervalDays: 900,
    rolloverHour: 23, weights: DEFAULT_PARAMS.weights,
  });
  const backend = makeBackend();
  assert.deepEqual(await backend.updateParams(params), params);
  assert.deepEqual(await backend.resetParams(), DEFAULT_PARAMS);
});

test('FSRS settings reject out-of-range numbers, missing values, and malformed CSV', () => {
  for (const patch of [
    { desiredRetention: '0.69' }, { desiredRetention: '1e1000' }, { desiredRetention: '' },
    { dailyNewLimit: '-1' }, { dailyReviewLimit: '1.5' }, { maxIntervalDays: '36501' },
    { rolloverHour: '24' }, { learningStepsMin: '1,,10' }, { relearningStepsMin: '-1' },
    { weights: '0.212' }, { weights: ['NaN', ...DEFAULT_PARAMS.weights.slice(1)].join(',') },
  ]) {
    assert.throws(() => parseFsrsParams({ ...paramsForm, ...patch }), { message: /\S/ }, JSON.stringify(patch));
  }
});

test('content package importer recognizes the three current schema envelopes', () => {
  for (const pack of [course, grammar, dictionary]) {
    assert.deepEqual(parseContentPackage(JSON.stringify(pack)), { format: pack.format, manifest: pack, title: pack.title });
    assert.throws(() => parseContentPackage(JSON.stringify({ ...pack, schemaVersion: 2 })));
  }
  assert.throws(() => parseContentPackage('{'));
  assert.throws(() => parseContentPackage(JSON.stringify({ format: 'itpk.unsupported', schemaVersion: 1 })));
  assert.throws(() => parseContentPackage('[]'));
});

test('backup validation accepts actual native exports and a local module 03 legacy fixture', async () => {
  const backend = makeBackend();
  await backend.registerCourse(course, now);
  const native = await backend.exportBackupJson();
  const legacy = legacyBackup;
  assert.equal(validateBackupJson(native), 'native');
  assert.equal(validateBackupJson(legacy), 'legacy');
  assert.equal(validateBackupJson(JSON.stringify({ ...JSON.parse(legacy), format: 'itpk.srs.v1' })), 'legacy');
  assert.throws(() => validateBackupJson('{"format":"itpk.study-backup","schemaVersion":1,"tables":{}}'));
  assert.throws(() => validateBackupJson('{"version":1}'));
  assert.throws(() => validateBackupJson('不完整的 JSON'));
  const restored = makeBackend();
  await restored.importBackupJson(native);
  assert.deepEqual((await restored.listCourses()).map(({ manifest }) => manifest), [course]);
  await restored.importBackupJson(legacy);
  assert.equal((await restored.getParams()).dailyNewLimit, 10);
  assert.equal((await restored.listCourses()).length, 2);
});
