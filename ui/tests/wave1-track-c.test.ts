import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWordbookPacks } from '../src/bridge/assets';
import { TauriBackend } from '../src/bridge/tauri-backend';
import { WebLocalBackend } from '../src/bridge/web-backend';
import { createMemoryStorage } from '../src/bridge/web-storage';
import { createAudioPlayer } from '../src/components/audio-player';
import { splitTokens } from '../src/components/word-popover';
import { createBackStack } from '../src/shell/back-stack';
import {
  activateStream, availableDecks, categoryOf, courseDeckId, currentWordbooks, defaultWordbookSource, dueDecks,
  importCourseGroups, notebookDeckId, wordbookDeckId,
} from '../src/state/flashcard-decks';
import { tocNodeOpen } from '../src/state/language';
import { createStore, DEFAULT_SETTINGS, SETTINGS_KEY, VIEWS } from '../src/state/store';
import { openStudyAt, READING_POSITION_KEY, StudyProgress, STUDY_PROGRESS_KEY } from '../src/state/study-progress';
import { dictionaryDeckSource, sentenceContainsEntry } from '../src/views/dict-view';
import type { CourseManifest, ModuleData } from '../src/types/content';
import { wordbookPack } from './fixtures';

const NOW = new Date(2026, 11, 7, 12).valueOf();
const DAY = 86_400_000;

test('study playback persists counts and last timestamp and resets scene, module, and course independently', () => {
  const storage = createMemoryStorage();
  const progress = new StudyProgress(storage);
  progress.record('cours', 'm1', 's1', NOW);
  progress.record('cours', 'm1', 's1', NOW + 100);
  progress.record('cours', 'm1', 's2', NOW);
  progress.record('cours', 'm2', 's1', NOW);
  progress.record('cours-other', 'm1', 's1', NOW);
  const reopened = new StudyProgress(storage);
  assert.deepEqual(JSON.parse(storage.getItem(STUDY_PROGRESS_KEY) ?? '')['cours:m1:s1'], { count: 2, lastAt: NOW + 100 });
  assert.equal(reopened.reset('cours', 'm1', ['s1']), 1);
  assert.deepEqual(Object.keys(reopened.snapshot()).sort(), ['cours-other:m1:s1', 'cours:m1:s2', 'cours:m2:s1']);
  assert.equal(reopened.reset('cours', 'm1'), 1);
  assert.equal(reopened.reset('cours'), 1);
  assert.deepEqual(Object.keys(progress.snapshot()), ['cours-other:m1:s1']);
  storage.setItem(STUDY_PROGRESS_KEY, '{"broken":null,"no-time":{"count":3}}');
  assert.deepEqual(reopened.snapshot(), {});
});

test('dictionary is the default start view and the three TOC levels and playback preferences survive reopening', () => {
  const storage = createMemoryStorage();
  const store = createStore(storage);
  assert.deepEqual(VIEWS, ['dict', 'courses', 'study', 'review', 'notebooks', 'grammar']);
  assert.equal(store.getState().activeView, 'dict');
  assert.equal(store.getState().settings.tocExpandLevel, 2);
  assert.equal(store.getState().settings.autoReadOnStep, true);
  assert.deepEqual([1, 2, 3].map((level) => [tocNodeOpen(level as 1 | 2 | 3, 1), tocNodeOpen(level as 1 | 2 | 3, 2)]),
    [[false, false], [true, false], [true, true]]);
  for (const level of [1, 2, 3] as const) {
    store.updateSettings({ tocExpandLevel: level, vocabCollapsed: true, autoReadOnStep: false });
    const settings = createStore(storage).getState().settings;
    assert.equal(settings.tocExpandLevel, level);
    assert.equal(settings.vocabCollapsed, true);
    assert.equal(settings.autoReadOnStep, false);
  }
  storage.setItem(SETTINGS_KEY, '{"tocExpandLevel":9,"targetLang":"invalid_tag"}');
  assert.equal(createStore(storage).getState().settings.tocExpandLevel, 2);
  assert.equal(createStore(storage).getState().settings.targetLang, 'it-IT');
});

test('UiSettings v2 fields persist, validate field by field, drop playbackStep and set the start view', () => {
  const storage = createMemoryStorage();
  const store = createStore(storage);
  assert.equal(store.getState().settings.playbackStep, 'scene');
  store.updateSettings({
    startView: 'review', audioVolume: 0.42, audioMuted: true, cardDensity: 'comfortable', readerBar: 'extended',
    cardDirection: 'listen', autoPlay: 'both', ratingMode: 2, showIntervals: false, groupLayout: 'focus', playbackStep: 'module',
  });
  const saved = JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}');
  assert.equal('playbackStep' in saved, false);
  const reopened = createStore(storage);
  const settings = reopened.getState().settings;
  assert.deepEqual([settings.startView, settings.audioVolume, settings.audioMuted, settings.cardDensity, settings.readerBar,
    settings.cardDirection, settings.autoPlay, settings.ratingMode, settings.showIntervals, settings.groupLayout],
  ['review', 0.4, true, 'comfortable', 'extended', 'listen', 'both', 2, false, 'focus']);
  assert.equal(reopened.getState().activeView, 'review');
  assert.equal(settings.playbackStep, 'scene');
  storage.setItem(SETTINGS_KEY, JSON.stringify({ startView: 'nope', audioVolume: 7, ratingMode: 3, cardDensity: 'x', playbackStep: 'module' }));
  const fallback = createStore(storage).getState().settings;
  assert.deepEqual([fallback.startView, fallback.audioVolume, fallback.ratingMode, fallback.cardDensity],
    [DEFAULT_SETTINGS.startView, 1, 4, 'compact']);
});

test('reading positions are kept per course, throttled to one write per second, and openStudyAt jumps to the sentence', async () => {
  const storage = createMemoryStorage();
  const store = createStore(storage);
  const progress = store.studyProgress;
  let writes = 0;
  const setItem = storage.setItem.bind(storage);
  storage.setItem = (key: string, value: string) => { if (key === READING_POSITION_KEY) writes++; setItem(key, value); };
  progress.savePosition({ courseId: 'c1', moduleId: 'm1', sceneId: 's1', sentenceId: 'a', at: 1 });
  progress.savePosition({ courseId: 'c1', moduleId: 'm1', sceneId: 's1', sentenceId: 'b', at: 2 });
  progress.savePosition({ courseId: 'c2', moduleId: 'm9', sceneId: 's9', at: 3 });
  assert.equal(writes, 1);
  assert.equal(progress.position('c1')?.sentenceId, 'b');
  progress.flushPositions();
  assert.equal(writes, 2);
  assert.equal(new StudyProgress(storage).position('c1')?.sentenceId, 'b');
  assert.equal(new StudyProgress(storage).position('c2')?.sceneId, 's9');
  assert.equal(progress.position('missing'), null);
  progress.saveGrammarChapter('book', 'ch5');
  assert.equal(new StudyProgress(storage).lastGrammarChapter('book'), 'ch5');
  assert.equal(progress.lastGrammarChapter('other'), null);
  const visited: string[] = [];
  openStudyAt({ store, navigate: (view) => visited.push(view) }, { courseId: 'c2', moduleId: 'm3', sceneId: 's3', sentenceId: 'x' });
  assert.deepEqual(visited, ['study']);
  assert.equal(new StudyProgress(storage).position('c2')?.sentenceId, 'x');
  assert.equal(store.getState().activeModuleId, 'm3');
  assert.equal(store.getState().activeSceneId, 's3');
});

test('back stack closes layers top-down, keeps persistent layers on clear, and releases idempotently', () => {
  const stack = createBackStack();
  const closed: string[] = [];
  const releaseSettings = stack.push({ id: 'settings', close: () => closed.push('settings'), persistent: true, dialog: true });
  stack.push({ id: 'word', close: () => closed.push('word') });
  const releaseDrawer = stack.push({ id: 'drawer', close: () => { closed.push('drawer'); releaseDrawer(); } });
  assert.equal(stack.top, 'drawer');
  assert.equal(stack.handle(), true);
  assert.equal(stack.handle(), true);
  assert.deepEqual(closed, ['drawer', 'word']);
  stack.push({ id: 'sheet', close: () => closed.push('sheet') });
  stack.clear();
  assert.deepEqual(closed, ['drawer', 'word', 'sheet']);
  assert.equal(stack.top, 'settings');
  releaseSettings();
  releaseSettings();
  assert.equal(stack.size, 0);
  assert.equal(stack.handle(), false);
});

test('shared tokenizer keeps combining marks for Italian and segments other languages losslessly', () => {
  const decomposed = 'Perche\u0301 cosi\u0300? L’acqua';
  const tokens = splitTokens(decomposed, 'it-IT');
  assert.equal(tokens.map(({ text }) => text).join(''), decomposed);
  assert.deepEqual(tokens.filter(({ isWord }) => isWord).map(({ text }) => text), ['Perche\u0301', 'cosi\u0300', 'L’', 'acqua']);
  const japanese = '今日は寿司を食べます。';
  const segmented = splitTokens(japanese, 'ja-JP');
  assert.equal(segmented.map(({ text }) => text).join(''), japanese);
  assert.ok(segmented.filter(({ isWord }) => isWord).length >= 3);
});

test('Web default wordbooks validate schema, filter indexed packs and handle absent or malformed data', async () => {
  const it = wordbookPack();
  const en = wordbookPack('en-US', 'english');
  const urls: string[] = [];
  const backend = new WebLocalBackend({ bootstrap: false, fetch: async (url) => {
    urls.push(String(url));
    if (url === '/wordbooks/index.json') return Response.json({ packs: ['english.json', '../outside.json', 'broken.json'] });
    if (url === '/wordbooks/it_default_wordbooks_v1.json') return Response.json(it);
    if (url === '/wordbooks/english.json') return Response.json([en]);
    return new Response('broken');
  } });
  assert.deepEqual(await backend.loadDefaultWordbooks('it-IT'), [it]);
  assert.deepEqual(await backend.loadDefaultWordbooks('en-us'), [en]);
  assert.deepEqual(await backend.loadDefaultWordbooks('de-DE'), []);
  assert.deepEqual(await backend.loadDefaultWordbooks(), [it, en]);
  assert.ok(urls.every((url) => url.startsWith('/wordbooks/') && !url.includes('outside')));
  const missing = new WebLocalBackend({ bootstrap: false, fetch: async () => new Response(null, { status: 404 }) });
  assert.deepEqual(await missing.loadDefaultWordbooks(), []);
  assert.deepEqual(parseWordbookPacks([{ ...it, schemaVersion: 2 }, { ...it, wordbooks: [{ ...it.wordbooks[0], entries: [42] }] }]), []);
});

test('Tauri default wordbooks use the language argument and gracefully handle a missing command', async () => {
  const backend = new TauriBackend();
  const it = wordbookPack();
  const calls: unknown[] = [];
  let payload: unknown = [it, wordbookPack('en-US')];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: {
    invoke(command: string, args: unknown) {
      calls.push([command, args]);
      return payload instanceof Error ? Promise.reject(payload) : Promise.resolve(payload);
    },
  } } });
  try {
    assert.deepEqual(await backend.loadDefaultWordbooks('it-IT'), [it]);
    assert.deepEqual(calls, [['load_default_wordbooks', { targetLang: 'it-IT' }]]);
    for (const value of [null, [], { schemaVersion: 2 }, new Error('unknown command')]) {
      payload = value;
      assert.deepEqual(await backend.loadDefaultWordbooks('it-IT'), []);
    }
  } finally { Reflect.deleteProperty(globalThis, 'window'); }
});

test('target language filters legacy packs and words, mixed notebooks, course cards and newly discovered languages', async () => {
  const storage = createMemoryStorage();
  const backend = new WebLocalBackend({ bootstrap: false, storage });
  const store = createStore(storage);
  const itCourse = { format: 'itpk.course', schemaVersion: 1, courseId: 'legacy', title: '旧课程', nativeLang: 'zh-CN', version: '1' };
  const enCourse = { ...itCourse, courseId: 'english', targetLang: 'en-US' };
  await backend.registerCourse(itCourse, NOW);
  await backend.registerCourse(enCourse, NOW);
  for (const lang of ['', 'en-US', 'pt-BR']) {
    await backend.registerDictPack({ format: 'itpk.dict-pack', schemaVersion: 1, packId: lang || 'legacy',
      title: '辞典', ...(lang ? { targetLang: lang } : {}), entries: [{ word: 'test' }] }, NOW);
    await backend.registerGrammarBook({ format: 'itpk.grammar-book', schemaVersion: 1, bookId: lang || 'legacy',
      title: '語法', ...(lang ? { targetLang: lang } : {}), nativeLang: 'zh-CN', chapters: [] }, NOW);
  }
  await backend.upsertWordNote('it-IT', 'test', '笔记一', NOW);
  await backend.upsertWordNote('en-US', 'test', '笔记二', NOW);
  const mixed = await backend.createNotebook('English', 'mixed', null);
  store.learning.updateBook(mixed.notebookId, { lang: 'en-US' });
  await backend.addToNotebook(mixed.notebookId, { courseId: enCourse.courseId, moduleId: 'm1', refId: 'english', cardType: 'word' }, NOW);
  await backend.addToNotebook(mixed.notebookId, { courseId: itCourse.courseId, moduleId: 'm1', refId: 'legacy', cardType: 'word' }, NOW);
  await Promise.all([store.refreshCourses(backend), store.refreshDictPacks(backend), store.refreshGrammarBooks(backend)]);
  assert.deepEqual(store.availableCourses().map(({ courseId }) => courseId), ['legacy']);
  assert.deepEqual(store.availableGrammarBooks().map(({ bookId }) => bookId), ['legacy']);
  assert.equal(await backend.getWordNote(store.getState().settings.targetLang, 'test'), '笔记一');
  assert.ok(store.languageOptions().some(([lang]) => lang === 'pt-BR'));
  store.learning.addHistory('it-IT', 'test');
  store.learning.toggleStar('it-IT', 'test');

  store.updateSettings({ targetLang: 'en-us' });
  assert.equal(createStore(storage).getState().settings.targetLang, 'en-US');
  assert.equal(store.getState().activeCourseId, null);
  assert.deepEqual(store.availableCourses().map(({ courseId }) => courseId), ['english']);
  assert.deepEqual(store.availableDictPacks().map(({ packId }) => packId), ['en-US']);
  assert.deepEqual(store.availableGrammarBooks().map(({ bookId }) => bookId), ['en-US']);
  assert.equal(await backend.getWordNote(store.getState().settings.targetLang, 'test'), '笔记二');
  assert.deepEqual(store.learning.history('en-US'), []);
  assert.equal(store.learning.stars('en-US').size, 0);
  const decks = availableDecks(store, await backend.listNotebooks());
  assert.deepEqual(decks.map(categoryOf), ['courses', 'notebooks']);
  assert.ok(decks.some(({ id }) => id === notebookDeckId(mixed.notebookId)));
  assert.deepEqual((await dueDecks({ backend, store }, decks, NOW)).cards.map(({ refId }) => refId), ['english']);
  store.updateSettings({ targetLang: 'de-DE' });
  assert.deepEqual(availableDecks(store, await backend.listNotebooks()), []);
  assert.deepEqual(store.availableDictPacks(), []);
  assert.deepEqual(store.availableGrammarBooks(), []);
});

test('system speech follows the live target language, applies volume, and never reads without a matching voice', async () => {
  const spoken: { lang: string; text: string; volume: number }[] = [];
  let voices = [{ lang: 'it-IT' }, { lang: 'ja_JP' }];
  const originals = ['speechSynthesis', 'SpeechSynthesisUtterance'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.defineProperty(globalThis, 'speechSynthesis', { configurable: true, value: {
    getVoices: () => voices, cancel: () => undefined, speak: (utterance: { lang: string; text: string; volume: number }) => spoken.push(utterance),
  } });
  Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', { configurable: true, value: class {
    lang = '';
    volume = 1;
    constructor(readonly text: string) {}
  } });
  try {
    const store = createStore(createMemoryStorage());
    const notices: string[] = [];
    const player = createAudioPlayer({ resolveAudioUrl: async () => null }, {
      targetLang: () => store.getState().settings.targetLang, volume: 0.5, notify: (message) => notices.push(message), voiceWaitMs: 0,
    });
    assert.equal(await player.play({ text: 'pane', courseId: 'test', relativePath: 'missing.mp3' }), 'speech');
    store.updateSettings({ targetLang: 'ja-JP' });
    player.setMuted(true);
    assert.equal(await player.play({ text: 'パン' }), 'speech');
    player.stop();
    assert.deepEqual(spoken.map((utterance) => [utterance.text, utterance.lang, utterance.volume]), [['pane', 'it-IT', 0.5], ['パン', 'ja-JP', 0]]);
    voices = [{ lang: 'en-US' }];
    assert.equal(await player.play({ text: 'Bonjour', lang: 'fr-FR' }), 'unavailable');
    assert.equal(player.unavailableReason(), 'voice');
    assert.equal(await player.play({ text: 'Merci', lang: 'fr-FR' }), 'unavailable');
    assert.equal(spoken.length, 2);
    assert.equal(notices.length, 1);
    assert.match(notices[0] ?? '', /法语/);
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('wordbook and dictionary streams share the daily limit, keep progress on retry, and stop when paused', async () => {
  const storage = createMemoryStorage();
  const store = createStore(storage);
  const pack = wordbookPack();
  const backend = new WebLocalBackend({ storage, bootstrap: false, fetch: async (url) => String(url).endsWith('v1.json')
    ? Response.json(pack) : new Response(null, { status: 404 }) });
  await store.loadWordbooks(backend);
  assert.equal(currentWordbooks(store).length, 3);
  await backend.updateParams({ dailyNewLimit: 2 });
  await backend.registerDictPack({ format: 'itpk.dict-pack', schemaVersion: 1, packId: 'words', title: '词典',
    entries: ['cane', 'pane', 'pacchi', 'pacco'].map((word) => ({ word, zh: [word] })) }, NOW);
  await store.refreshDictPacks(backend);
  const dictionary = store.learning.saveDictionary('it-IT', '整本词典', { source: 'words', kind: 'all', value: '' });
  const wordbookId = wordbookDeckId(pack.packId, 'A1', 'it-IT');
  const list = availableDecks(store, await backend.listNotebooks());
  const defaultDeck = list.find((deck) => deck.source === 'wordbook' && deck.id === wordbookId);
  const dictDeck = list.find((deck) => deck.source === 'dictionary' && deck.id === dictionary.id);
  assert.ok(defaultDeck?.source === 'wordbook' && dictDeck?.source === 'dictionary');
  assert.equal(categoryOf(defaultDeck), 'vocabulary');
  assert.equal(categoryOf(dictDeck), 'vocabulary');
  store.learning.setEnabled(wordbookId, true);
  const source = () => defaultWordbookSource(store, wordbookId);
  const secondary = () => dictionaryDeckSource({ backend, store }, 'it-IT', dictionary.scope);
  const ctx = { backend, store };
  const results = await Promise.all([
    activateStream(ctx, defaultDeck, source, { now: NOW }),
    activateStream(ctx, dictDeck, secondary, { now: NOW }),
  ]);
  assert.deepEqual(results, [2, 0]);
  const first = await dueDecks(ctx, [defaultDeck], NOW);
  assert.equal(first.newCount, 2);
  for (const card of first.cards) await backend.reviewCard('event-' + card.refId, card.cardId, 4, NOW);
  assert.equal(await activateStream(ctx, defaultDeck, source, { now: NOW }), 0);
  assert.equal(await activateStream(ctx, dictDeck, secondary, { now: NOW + DAY }), 2);
  assert.deepEqual((await dueDecks(ctx, [dictDeck], NOW + DAY)).cards.map(({ refId }) => refId), ['cane', 'pane']);
  store.learning.setEnabled(dictDeck.id, false);
  assert.equal(await activateStream(ctx, dictDeck, secondary, { now: NOW + 2 * DAY }), 0);
  store.learning.toggleStar('it-IT', 'pacco');
  assert.deepEqual([...await dictionaryDeckSource(ctx, 'it-IT', { source: 'words', kind: 'stars', value: '' })].map(({ refId }) => refId), ['pacco']);
  assert.deepEqual([...await dictionaryDeckSource(ctx, 'it-IT', { source: 'words', kind: 'letter', value: 'pa' })].map(({ refId }) => refId),
    ['pane', 'pacchi', 'pacco']);
  assert.equal(sentenceContainsEntry('Vorrei due pacchi.', { word: 'pacco', lemma: 'pacchi' }), true);
  assert.equal(sentenceContainsEntry('Vorrei del panettone.', { word: 'pane' }), false);
  assert.equal(sentenceContainsEntry('今日はパンです。', { word: 'パン' }), true);
});

test('scoped course migration carries the rehearsals without changing the existing FSRS schedule', async () => {
  const store = createStore(createMemoryStorage());
  const course: CourseManifest = {
    format: 'itpk.course', schemaVersion: 1, courseId: 'cours', title: 'Mercato',
    targetLang: 'it-IT', nativeLang: 'zh-CN', version: '1',
    modules: [{ id: 'm1', title: '模块', order: 1, dataPath: 'm1.json', sentenceCount: 2, sceneCount: 2 }],
  };
  const module: ModuleData = {
    schemaVersion: 1, scenes: ['a', 'b'].map((id) => ({
      id, title: id, vocab: [], groups: [{ id: id + '-g1', title: id, sentences: [{ id, it: id, zh: id }] }],
    })),
  };
  const backend = new WebLocalBackend({ bootstrap: false, fetch: async () => Response.json(module) });
  await backend.registerCourse(course, NOW);
  await store.refreshCourses(backend);
  store.studyProgress.record(course.courseId, 'm1', 'a', NOW);
  assert.deepEqual(await importCourseGroups({ backend, store }, course, { moduleId: 'm1', sceneId: 'a' }), { groups: 1, rehearsed: 1 });
  const id = 'cours:m1:g:a:1';
  const migrated = await backend.getCard(id);
  assert.deepEqual(migrated.meta, { title: 'a', sceneId: 'a', sceneTitle: 'a', studyProgress: { a: { count: 1, lastAt: NOW } } });
  const rated = await backend.reviewCard('a-easy', id, 4, NOW);
  await importCourseGroups({ backend, store }, course);
  const updated = await backend.getCard(id);
  assert.equal(updated.dueAt, rated.dueAt);
  assert.equal(updated.stability, rated.stability);
  assert.equal(store.learning.groupScope(courseDeckId(course.courseId)), null);
});

test('search history and stars persist by language, deduplicate, and clear independently', () => {
  const storage = createMemoryStorage();
  const store = createStore(storage);
  store.learning.addHistory('it-IT', 'pane');
  store.learning.addHistory('it-IT', 'caffè');
  store.learning.addHistory('it-IT', ' pane ');
  store.learning.addHistory('ja-JP', 'パン');
  assert.equal(store.learning.toggleStar('ja-JP', 'パン'), true);
  const reloaded = createStore(storage);
  assert.deepEqual(reloaded.learning.history('it-IT'), ['pane', 'caffè']);
  reloaded.learning.clearHistory('it-IT');
  assert.deepEqual(reloaded.learning.history('it-IT'), []);
  assert.deepEqual(reloaded.learning.history('ja-JP'), ['パン']);
  assert.deepEqual([...reloaded.learning.stars('ja-JP')], ['パン']);
  assert.equal(reloaded.learning.toggleStar('ja-JP', 'パン'), false);
});
