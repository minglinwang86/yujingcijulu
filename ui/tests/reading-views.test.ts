import assert from 'node:assert/strict';
import { readingCourse } from './fixtures';
import { test } from 'node:test';
import { asDictPack, asGrammarBook } from '../src/bridge/assets';
import { createCourseTemplate, validateCourseManifest } from '../src/views/courses-view';
import { searchDictionary } from '../src/views/dict-view';
import { filterGrammarChapters } from '../src/views/grammar-view';
import { splitItalianTokens } from '../src/views/study-view';
import type { DictEntry, GrammarChapter } from '../src/types/content';

test('Italian tokens preserve elisions, hyphens, accents and all separators', () => {
  const text = "L’acqua? Un po' di italo-cinese, caffè!\nÀ 12 €.";
  const tokens = splitItalianTokens(text);
  assert.equal(tokens.map((token) => token.text).join(''), text);
  assert.deepEqual(tokens.filter(({ isWord }) => isWord).map(({ text }) => text),
    ['L’', 'acqua', 'Un', "po'", 'di', 'italo-cinese', 'caffè', 'À']);
  assert.deepEqual(splitItalianTokens(''), []);
  assert.deepEqual(splitItalianTokens('12…'), [{ text: '12…', isWord: false }]);
});

test('course template is a serializable blank v1 manifest with independent arrays', () => {
  const template = createCourseTemplate();
  const exported = JSON.parse(JSON.stringify(template));
  assert.deepEqual(validateCourseManifest(exported), template);
  assert.equal(exported.format, 'itpk.course');
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.targetLang, 'it-IT');
  assert.deepEqual(exported.modules, []);
  assert.notEqual(template.modules, createCourseTemplate().modules);
});

test('manifest validation accepts a representative multi-module course and rejects incompatible imports', () => {
  const manifest = validateCourseManifest(readingCourse);
  assert.deepEqual(manifest.modules?.map(({ id }) => id), Array.from({ length: 10 }, (_, i) =>
    `m${String(i + 1).padStart(2, '0')}`));
  assert.equal(manifest.stats?.sentences, 30);
  const first = manifest.modules?.[0];
  assert.ok(first);
  for (const invalid of [
    { ...manifest, format: 'itpk.dict-pack' }, { ...manifest, schemaVersion: 2 },
    { ...manifest, title: '  ' }, { ...manifest, courseId: '..' },
    { ...manifest, modules: [first, first] },
    { ...manifest, modules: [{ ...first, dataPath: '../module.json' }] },
    { ...manifest, modules: [{ ...first, sentenceCount: -1 }] },
  ]) assert.throws(() => validateCourseManifest(invalid), TypeError);
});

test('grammar filters intersect both dimensions, structured content and studied state', () => {
  const chapters: GrammarChapter[] = [
    { id: 'later', order: 4, title: 'Passato', category: 'verbs_tenses', level: 'A2',
      sections: [{ type: 'table', headers: ['构成'], rows: [['ho', 'caffè']] }] },
    { id: 'early', order: 3, title: 'Passato', category: 'verbs_tenses', level: 'A2',
      englishBridge: 'Caffè e passato', courseExamples: [{ it: 'Ho bevuto.', zh: '我喝了。' }] },
    { id: 'wrong-level', title: 'Passato e caffè', category: 'verbs_tenses', level: 'B1' },
    { id: 'wrong-category', title: 'Passato e caffè', category: 'morphology', level: 'A2' },
  ];
  const filters = { level: 'A2', category: 'verbs_tenses', query: ' passato   CAFFE ' };
  assert.deepEqual(filterGrammarChapters(chapters, filters).map(({ id }) => id), ['early', 'later']);
  assert.deepEqual(filterGrammarChapters(chapters, { ...filters, onlyUnstudied: true }, new Set(['early']))
    .map(({ id }) => id), ['later']);
  assert.deepEqual(filterGrammarChapters(chapters, { query: '我喝了' }).map(({ id }) => id), ['early']);
  assert.equal(chapters[0]?.id, 'later');
});

test('grammar full-text search works with packaged Markdown chapters', () => {
  const book = asGrammarBook({
    format: 'itpk.grammar-book', schemaVersion: 1, bookId: 'test_grammar', title: '语法', chapters: [
      { id: 'a2_03', title: '反身动词', category: 'verbs_tenses', level: 'A2', markdown: 'Svegliarsi 是反身动词。' },
      { id: 'a2_04', title: '比较级', category: 'adjectives', level: 'A2', markdown: 'più' },
    ],
  });
  assert.ok(book);
  assert.equal(filterGrammarChapters(book.chapters, { level: 'all', category: 'all' }).length, 2);
  assert.deepEqual(filterGrammarChapters(book.chapters,
    { level: 'A2', category: 'verbs_tenses', query: 'Svegliarsi' }).map(({ id }) => id), ['a2_03']);
});

test('dictionary ranks exact forms, lemma links, prefixes and spelling matches', () => {
  const entries: DictEntry[] = [
    { word: 'cantarellare', lemma: 'cantarellare' },
    { word: 'cantato', formOf: 'cantare' },
    { word: 'cantare', zh: ['唱；歌唱'] },
    { word: 'cantar' },
    { word: 'càntare bene' },
    { word: 'corriere', zh: ['快递员'] },
  ];
  assert.deepEqual(searchDictionary(entries, ' CANTARE ').map(({ word }) => word),
    ['cantare', 'cantato', 'càntare bene', 'cantarellare', 'cantar']);
  assert.deepEqual(searchDictionary(entries, '歌唱').map(({ word }) => word), ['cantare']);
  assert.deepEqual(searchDictionary(entries, 'correire').map(({ word }) => word), ['corriere']);
  assert.deepEqual(searchDictionary(entries, '不存在'), []);
  assert.deepEqual(searchDictionary(entries, 'cantare', 2).map(({ word }) => word), ['cantare', 'cantato']);
});

test('dictionary searches a compact course overlay with accents and Chinese glosses', () => {
  const pack = asDictPack({ e: { università: [{ p: 'noun', zh: ['大学'] }], pacco: [{ p: 'noun', zh: ['包裹'] }] } }, 'it_daily_b1_v01');
  assert.ok(pack);
  assert.equal(searchDictionary(pack.entries, 'universita', 1)[0]?.word, 'università');
  assert.equal(searchDictionary(pack.entries, '包裹', 1)[0]?.word, 'pacco');
});
