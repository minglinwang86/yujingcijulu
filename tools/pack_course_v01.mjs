#!/usr/bin/env node
// 将冻结的 V0.1 Markdown、拆句、音频清单与 Kaikki 快照打包为平台资产。
// 从任意工作目录运行 node <本脚本路径>。全部源数据自检通过后才写入 assets-built。
// PACK_COURSE_DICT_ONLY=1 仍执行完整自检，仅发布词典及其专用音频。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyTable, findCol, foldSearch, parseBlocks, plainText, sentenceColumns, stripTicks, vocabColumns,
} from '../../scripts/lib/md_tables.mjs';
import { buildDictionary, TOKEN_RX, wordKey } from '../../scripts/lib/kaikki_dict.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = path.join(ROOT, 'study-app/assets-built');
const COURSE_ID = 'it_daily_b1_v01';
const BOOK_ID = 'it_grammar_a1_b2_v1';
const WORDBOOK_PACK_ID = 'it_default_wordbooks_v1';
const WORDBOOK_AUDIO = 'audio/v0.1/wordbooks';
const M03_AUDIO = 'audio/v0.1/vocab_m03';
const DICT_AUDIO = 'audio/v0.1/dict_ll';
const DICT_TTS_AUDIO = 'audio/v0.1/dict_tts';
const DICT_TTS_MANIFEST = 'dict_tts_manifest.json';
const LINGUA_LIBRE = 'imports/lingualibre@2026-12-06';
const DICT_AUDIO_BUDGET = 20_000_000;
const LANGUAGES = { targetLang: 'it-IT', nativeLang: 'zh-CN' };
const LEVELS = ['A1', 'A1-A2', 'A1-A2', 'A1-A2', 'A1-A2', 'A1-A2', 'A2-B1', 'A2', 'A2-B1', 'A2-B1'];
const ORDINALS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const ADDRESS = new Map([['lei', 'Lei'], ['tu', 'tu'], ['voi', 'voi'], ['通用', 'generic'], ['中性', 'generic']]);

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative));
}

function readJson(relative) {
  return JSON.parse(read(relative).toString('utf8').replace(/^\uFEFF/, ''));
}

function sourceHash(path, data) {
  return { path, sha256: createHash('sha256').update(data).digest('hex') };
}

function normalizeItalian(text) {
  return text.normalize('NFC').replace(/[‘’ʼ`´]/g, "'").replace(/[“”«»]/g, '"').replace(/\s+/gu, ' ').trim();
}

function audioKey(text) {
  return wordKey(normalizeItalian(text)).replace(/[.!?…]+$/u, '').trim();
}

function withoutArticle(key) {
  return key.replace(/^(?:l'|un'|(?:il|lo|la|un|uno|una)\s+)/u, '');
}

function audioSlug(word) {
  return word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function audioBytes(filename) {
  const stat = fs.statSync(filename, { throwIfNoEntry: false });
  return stat?.isFile() ? stat.size : 0;
}

function audioManifestIndex(directory, filename) {
  const { count, items } = readJson(`app/${directory}/${filename}`);
  assert.equal(Object.keys(items).length, count);
  const recordings = new Map();
  for (const [word, relative] of Object.entries(items)) {
    assert(relative.startsWith(`${directory}/`), `词录音路径与清单目录不符 ${relative}`);
    audioFile(relative);
    recordings.set(audioKey(word), relative);
  }
  return recordings;
}

function newScene(id, text) {
  const priority = text.includes('【最优先】');
  const optional = /后置低频选学/.test(text);
  const title = plainText(text.replace('【最优先】', '').replace(/\*?[(（]后置低频选学[)）]\*?/g, ''));
  const caption = /[（(]([^（）()]*[A-Za-z][^（）()]*)[)）]\s*$/.exec(title);
  return {
    id, title: caption ? title.slice(0, caption.index).trim() : title, titleIt: caption?.[1] ?? null,
    flags: { priority, optional }, intro: '', vocab: [], groups: [],
  };
}

function newGroup(scene, text, tier) {
  let title = plainText(text);
  const ordinal = title && ORDINALS.includes(title[0]) ? title[0] : null;
  if (ordinal) title = title.slice(1).trim();
  const count = /[（(]\s*(\d+)\s*句\s*[)）]$/.exec(title);
  if (count) title = title.slice(0, count.index).trim();
  const group = {
    id: `${scene.id}-g${scene.groups.length + 1}`, ordinal, title,
    declaredCount: count ? Number(count[1]) : null, tier, sentences: [],
  };
  scene.groups.push(group);
  return group;
}

function parseVocab(row, columns) {
  const term = stripTicks(plainText(row[columns.term]));
  const posRaw = row[columns.pos];
  const zh = row[columns.zh];
  assert(term && posRaw && zh, `不完整的词表行 ${row.join(' | ')}`);
  const types = [['名词', 'noun'], ['动词', 'verb'], ['形容词', 'adj'], ['副词', 'adv'], [/短语|表达|句型/, 'phrase']];
  const pos = types.find(([pattern]) => posRaw.search(pattern) >= 0)?.[1] ?? 'other';
  const genderMark = /[（(]([^）)]*)[）)]/.exec(posRaw)?.[1] ?? '';
  const gender = genderMark.includes('阳') === genderMark.includes('阴') ? null : genderMark.includes('阳') ? 'm' : 'f';
  const articleMatch = /^(un['’]|(?:uno|una|un)\s+)(.+)$/i.exec(term);
  const article = articleMatch ? wordKey(articleMatch[1].trim()) : null;
  return {
    term, article, lemma: articleMatch?.[2].trim() ?? term, pos, posRaw, gender,
    plural: genderMark.includes('复'), zh, tip: row[columns.tip] || null,
  };
}

// 1.11 的录音例句位于参考表，JSONL ID 指向 Markdown 的原始行号和句序。
const GRAMMAR_TRANSLATIONS = new Map([
  ['Lavoro di sabato.', '我周六上班。'],
  ['Adesso lavoro da casa.', '我现在在家办公。'],
  ['Domani parto presto.', '我明天一早出发。'],
]);

function grammarTableSentences(table, row, line, records) {
  const columns = table.headers.flatMap((header, i) =>
    /^(?:短句|意大利语短句|短例|对一人用 )/.test(header) ? [i] : []);
  const zhCell = row[table.headers.indexOf('中文')];
  const entries = [];
  for (const i of columns) {
    const header = table.headers[i];
    for (const [, it, annotation] of row[i].matchAll(/`([^`]+)`(?:[（(]([^）)]+)[）)])?/g)) {
      if (!/[.!?…]$/u.test(it)) continue;
      entries.push({ it, annotation, address: /对一人用/.test(header) ? /Lei/.test(header) ? 'Lei' : 'tu' : null });
    }
  }
  // 录音清单界定了正文中哪些语法演示属于 V0.1 例句集。
  return records.map((record, i) => {
    assert.equal(record.id, `P3-L${line}-${i + 1}`);
    const entry = entries[i];
    assert.equal(entry && normalizeItalian(entry.it), normalizeItalian(record.it), record.id);
    const zh = entry.annotation || (zhCell?.split('／')[i] ?? zhCell) || GRAMMAR_TRANSLATIONS.get(entry.it);
    assert(zh, `${record.id} 缺少中文译文`);
    return { id: record.id, it: entry.it, zh, dir: '说', addressRaw: entry.address };
  });
}

function loadBreakdowns(config) {
  const data = read(config.breakdown);
  const rows = data.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).flatMap((line, i) => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line)]; }
    catch (error) { throw new Error(`${config.breakdown}:${i + 1} ${error.message}`); }
  });
  return { rows, source: sourceHash(config.breakdown, data) };
}

function audioFile(relative) {
  assert.match(relative, /^audio\/v0\.1\/[a-z\d_]+\/[A-Za-z\d_.-]+\.mp3$/);
  const stat = fs.statSync(path.join(ROOT, 'app', relative));
  assert(stat.isFile() && stat.size > 0, `音频无数据 ${relative}`);
  return stat.size;
}

function sentenceAudio(config, record, manifest) {
  const key = `${config.audioModule}:${record.id}`;
  const item = manifest.items[key];
  assert(item, `音频清单缺少 ${key}`);
  assert.equal(item.module, config.audioModule, key);
  assert.equal(item.id, record.id, key);
  assert.equal(item.audioRel, `${config.audioModule}/${record.id}.mp3`, key);
  const relative = `audio/v0.1/${item.audioRel}`;
  assert.equal(audioFile(relative), item.bytes, `音频文件大小与清单不符 ${relative}`);
  return relative;
}

function parseModule(key, config, manifest, contentVersion) {
  const { rows, source: breakdownSource } = loadBreakdowns(config);
  const byId = new Map(rows.map(row => [row.id, row]));
  assert.equal(byId.size, rows.length, `${key} 拆句 ID 重复`);
  const p3ByLine = Map.groupBy(rows.filter(row => row.id.startsWith('P3-')), row => Number(/^P3-L(\d+)-\d+$/.exec(row.id)?.[1]));
  const scenes = new Map();
  const references = [];
  const sources = [];
  const usedIds = new Set();
  let positioning = '';
  let seq = 0;

  for (const source of config.sources) {
    const data = read(source);
    sources.push(sourceHash(source, data));
    const irregular = key === 'm01' && source.endsWith('/part2_irregular_verbs.md');
    const patch = key === 'm01' && source.endsWith('/part3_a1_grammar_and_modern_patch.md');
    let scene = null;
    let group = null;
    let heading = '';
    let tier = null;

    function selectScene(id, title) {
      if (!scenes.has(id)) scenes.set(id, newScene(id, title));
      scene = scenes.get(id);
      group = null;
      tier = null;
      heading = '';
    }

    function addSentence(row) {
      const location = `${source} ${row.id}`;
      // 只对 Part 2 的局部数字 ID 使用顺序，随后仍验证意语原文和全局 ID。
      const record = irregular && /^\d+$/.test(row.id) ? rows[seq] : byId.get(row.id);
      assert(record && !usedIds.has(record.id), `${location} 缺少唯一拆句`);
      if (key === 'm01') assert.equal(record.id, rows[seq]?.id, `${location} M01 顺序不符`);
      assert.equal(normalizeItalian(row.it), normalizeItalian(record.it), `${location} ${record.id} 意语不符`);
      assert(row.zh && row.dir, `${location} 缺少中文或视角`);
      assert(record.chunks?.length && record.chunks.every(c => c.text?.trim() && typeof c.note === 'string'), `${record.id} 拆句无效`);
      assert(scene, `${location} 没有归属场景`);
      if (!group) {
        group = newGroup(scene, heading, tier);
        tier = null;
      }
      const addressRaw = row.addressRaw || null;
      const address = ADDRESS.get(addressRaw?.toLowerCase()) ?? null;
      const tip = row.tip || null;
      usedIds.add(record.id);
      const breakdown = record.chunks.map(c => ({ text: c.text.trim(), note: c.note.trim() }));
      group.sentences.push({
        id: record.id, seq: ++seq, it: row.it, zh: row.zh, dir: row.dir,
        role: row.dir === '听' ? 'listen' : 'speak', roleRaw: row.roleRaw ?? '',
        address, addressRaw, tip,
        ...(addressRaw && addressRaw !== '—' ? { register: addressRaw } : {}),
        ...(tip ? { note: tip } : {}),
        audio: sentenceAudio(config, record, manifest), breakdown, grammarTags: [],
        q: foldSearch([record.id, row.it, row.zh, tip, ...breakdown.map(c => `${c.text} ${c.note}`)].join(' \u0001 ')),
      });
    }

    for (const block of parseBlocks(data.toString('utf8'))) {
      if (block.type === 'heading' && block.level === 2) {
        const unit = /^单元\s+(\d+)\s*[｜|]\s*(.+)$/.exec(block.text);
        const numbered = /^(?:单元\s+)?(\d+\.\d+)\s*[｜|\s]\s*(.+)$/.exec(block.text);
        if (unit && key === 'm01') selectScene(`1.${Number(unit[1])}`, unit[2]);
        else if (numbered && Number(numbered[1].split('.')[0]) === config.no && !numbered[2].startsWith('～')) selectScene(numbered[1], numbered[2]);
        else scene = null;
        continue;
      }
      if (block.type === 'heading' && block.level >= 3) {
        const modern = patch && /^1\.([5-8])\s+/.exec(block.text);
        if (modern) selectScene(`1.${modern[1]}`, block.text);
        heading = block.text;
        group = null;
        continue;
      }
      if (block.type === 'quote' || block.type === 'para') {
        const text = plainText(block.text);
        if (!positioning && /^板块定位\s*[：:]/.test(text)) positioning = text.replace(/^板块定位\s*[：:]\s*/, '');
        if (scene && !scene.intro && !scene.groups.length && !scene.vocab.length && !text.startsWith('- ')) scene.intro = text;
        continue;
      }
      if (block.type === 'bold' && /^第.{1,3}层\s*[｜|]/.test(block.text)) {
        tier = block.text;
        group = null;
        continue;
      }
      if (block.type !== 'table') continue;
      const kind = classifyTable(block.headers);
      if (kind === 'summary') continue;
      if (kind === 'sentence') {
        const col = sentenceColumns(block.headers);
        assert(col.id >= 0 && col.it >= 0 && col.zh >= 0, `${source}:${block.line} 例句列不完整`);
        for (const row of block.rows) addSentence({
          id: row[col.id], it: plainText(row[col.it]), zh: plainText(row[col.zh]),
          dir: row[col.role] || '说', roleRaw: row[col.role], addressRaw: row[col.address], tip: row[col.tip],
        });
      } else if (kind === 'vocab') {
        assert(scene, `${source}:${block.line} 词表没有归属场景`);
        const col = vocabColumns(block.headers);
        for (const row of block.rows) scene.vocab.push(parseVocab(row, col));
      } else {
        references.push({ sceneId: scene?.id ?? null, title: block.headers.join(' / '), headers: block.headers, rows: block.rows });
        if (!patch || scene?.id !== '1.11') continue;
        for (const [i, row] of block.rows.entries()) {
          const line = block.line + 2 + i;
          const records = p3ByLine.get(line);
          if (records) grammarTableSentences(block, row, line, records).forEach(addSentence);
        }
      }
    }
  }

  assert.equal(usedIds.size, rows.length, `${key} 存在未对齐的拆句`);
  sources.push(breakdownSource);
  const studyScenes = [...scenes.values()].filter(scene => scene.groups.length || scene.vocab.length);
  const vocab = studyScenes.flatMap(scene => scene.vocab);
  const groups = studyScenes.flatMap(scene => scene.groups);
  const sentences = groups.flatMap(group => group.sentences);
  if (config.vocabAudio) {
    const filenames = new Map();
    for (const entry of vocab) {
      const slug = foldSearch(entry.term.replace(/`/g, '')).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      const filename = `${slug}.mp3`;
      const term = wordKey(entry.term);
      assert(slug && (!filenames.has(filename) || filenames.get(filename) === term), `${key} 词表音频文件名冲突 ${entry.term}`);
      filenames.set(filename, term);
      entry.audio = `${config.vocabAudio.replace(/^app\//, '')}/${filename}`;
      audioFile(entry.audio);
    }
    assert.deepEqual([...filenames.keys()].sort(), fs.readdirSync(path.join(ROOT, config.vocabAudio)).filter(name => name.endsWith('.mp3')).sort());
  }
  const addressCounts = Map.groupBy(sentences.filter(s => s.address === 'Lei' || s.address === 'tu'), s => s.address);
  const defaultAddress = [...addressCounts].sort((a, b) => b[1].length - a[1].length)[0]?.[0] ?? null;
  return {
    schemaVersion: 1,
    module: { key, no: config.no, title: config.title, positioning, defaultAddress, contentVersion,
      audioEngine: { engine: manifest.engine, model: manifest.model }, sources },
    stats: { scenes: studyScenes.length, groups: groups.length, sentences: sentences.length,
      withAudio: sentences.filter(s => s.audio).length, withBreakdown: sentences.filter(s => s.breakdown.length).length,
      vocabTables: studyScenes.filter(scene => scene.vocab.length).length, vocabRows: vocab.length,
      vocabAudio: vocab.filter(entry => entry.audio).length },
    scenes: studyScenes, references,
  };
}

// 使用实际章节 ID。按章节含义建立规则，优先使用拆句注释消除同形词歧义。
const GRAMMAR_RULES = {
  a1_01: (it, notes, s) => /^U01-/.test(s.id) || /\b(?:gli|gn|sch|sci)\p{L}+/iu.test(it) && /发音|拼读/.test(notes),
  a1_02: (_, notes) => /阴性复数|阳性复数|不变名词|名词.*复数|复数名词/.test(notes),
  a1_03: (_, notes) => /定冠词|省冠词|冠词省音/.test(notes),
  a1_04: (_, notes) => /形容词.*(?:配合|后置|前置)|形容词性数/.test(notes),
  a1_05: (_, notes) => /直陈式现在时|现在时直陈式/.test(notes),
  a1_06: (_, notes) => /缩合介词|基础介词/.test(notes),
  a1_07: (_, notes, s) => ['Lei', 'tu'].includes(s.address) || /敬称|熟人称呼/.test(notes),
  a1_08: (it, notes) => it.endsWith('?') || /\bnon\b/i.test(it) || /疑问词|双重否定/.test(notes),
  a2_01: (it, notes) => /情态动词|verbi modali/i.test(notes) || /\b(?:posso|puoi|può|possiamo|potete|possono|devo|devi|deve|dobbiamo|dovete|devono|voglio|vuoi|vuole|vogliamo|volete|vogliono|so|sai|sa|sappiamo|sapete|sanno)\s+(?:\p{L}+\s+)?\p{L}+(?:are|ere|ire)\b/iu.test(it),
  a2_02: (_, notes) => /近过去时|passato prossimo/i.test(notes),
  a2_03: (_, notes) => /自反|反身|相互代词/.test(notes),
  a2_04: (_, notes) => /直接宾语代词|直接宾格|小词 [cn][ie]|代词 [cn][ie]|\besserci\b/i.test(notes),
  a2_05: (it, notes) => /\b(?:piace|piacciono|piacerebbe|piacerà)\b/iu.test(it) || /\bpiacere\b/i.test(notes),
  a2_06: (it, notes) => /时间介词|表示时长|时间状语/.test(notes) || /\b(?:da|per|tra|fra)\s+(?:un[ao]?|due|tre|quattro|mezz[ao]|\d+)\s*(?:ann|mes|giorn|settiman|or[ae]|minut)/i.test(it),
  a2_07: (it, notes) => /现在进行时|stare\s*\+\s*gerundio/i.test(notes) || /\b(?:sto|stai|sta|stiamo|state|stanno)\s+\p{L}+(?:ando|endo)\b/iu.test(it),
  a2_08: (_, notes) => /命令式|imperativo/i.test(notes),
  b1_01: (_, notes) => /未完成过去时|\bimperfetto\b/i.test(notes),
  b1_02: (_, notes) => /条件式|condizionale/i.test(notes),
  b1_03: (_, notes) => /将来时|futuro (?:semplice|anteriore)/i.test(notes),
  b1_04: (_, notes) => /(?:现在|过去)虚拟式|虚拟式(?:现在时|近过去时)|congiuntivo (?:presente|passato)/i.test(notes),
  b1_05: (it, notes) => /双代词|组合代词|代词动词/.test(notes) || /\b(?:gliel[oaie]|farcela|andarsene)\b/i.test(it),
  b1_06: (it, notes) => /比较级|最高级/.test(notes) || /\b(?:più|meno)\s+.+\s+(?:che|di|dell[aoie])\b/iu.test(it),
  b1_07: (it, notes) => /(?:因果|转折|让步|目的)连词/.test(notes) || /\b(?:siccome|quindi|anche se|mentre|però)\b/iu.test(it),
  b1_08: (it, notes) => /关系代词|关系从句|话语标记/.test(notes) || /^(?:allora|cioè|comunque|magari|figurati)[,!\s]/iu.test(it),
  b2_01: (_, notes) => /未完成虚拟式|愈过去虚拟式|虚拟式未完成|congiuntivo (?:imperfetto|trapassato)/i.test(notes),
  b2_02: (it, notes) => /条件假设|periodo ipotetico/i.test(notes) || /\bse\b/i.test(it) && /条件式|未完成虚拟式/.test(notes),
  b2_03: (_, notes) => /愈过去时|远过去时|trapassato prossimo|passato remoto/i.test(notes),
  b2_04: (_, notes) => /被动语态|无人称结构|si (?:passivante|impersonale)/i.test(notes),
  b2_05: (it, notes) => /间接引语|discorso indiretto/i.test(notes) || /\b(?:detto|chiesto|annunciato) (?:che|se|di)\b/i.test(it),
  b2_06: (it, notes) => /分裂句|强调句型|关系代词进阶/.test(notes) || /\b(?:ciò che|il quale|la quale|i quali|le quali|quello che)\b/iu.test(it),
  b2_07: (it, notes) => /非限定动词|压缩从句|独立分词/.test(notes) || /\b(?:prima di|dopo aver\p{L}*|dopo esser\p{L}*)\s+\p{L}+/iu.test(it),
  b2_08: (it, notes) => /正式书面|书面语(?:域|体)|正式邮件/.test(notes) || /^(?:gentilissim[oa]|le (?:scrivo|mando|allego))\b/i.test(it),
};

// 本章中未被其他章节选用的真实转述句，可保留点读和过去语境教学。
const COURSE_REPLACEMENTS = new Map([['b2_05', ['module09', 'U9.5-13']]]);

function exampleKey(it) {
  return normalizeItalian(it).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

function prepareGrammar(book, sentenceIndex, extras) {
  assert.equal(book.chapters.length, 32);
  assert.deepEqual(book.modules, book.chapters, '语法书 chapters 与兼容镜像 modules 有差异');
  assert.deepEqual(book.chapters.map(chapter => chapter.id).sort(), Object.keys(GRAMMAR_RULES).sort());
  const seen = new Set();
  const reserved = new Set(book.chapters.flatMap(chapter => chapter.courseExamples.map(e => exampleKey(e.it))));
  let exactLinks = 0;
  let replacements = 0;
  for (const chapter of book.chapters) {
    assert.equal(chapter.courseExamples.length, 10, chapter.id);
    const courseRef = COURSE_REPLACEMENTS.get(chapter.id);
    const courseReplacement = courseRef && sentenceIndex.get(courseRef.join(':'));
    if (courseRef) assert(courseReplacement, `缺少 ${chapter.id} 的课程替补句 ${courseRef.join(':')}`);
    const candidates = [...(extras[chapter.id] ?? [])];
    if (courseReplacement) candidates.unshift(courseReplacement);
    let standaloneCount = chapter.courseExamples.filter(e => e.source === 'grammar_book').length;
    for (const [i, example] of chapter.courseExamples.entries()) {
      if (example.source === 'course') {
        const sentence = sentenceIndex.get(`${example.moduleId}:${example.id}`);
        assert(sentence, `${chapter.id} 引用了不存在的课程句 ${example.moduleId}:${example.id}`);
        assert.equal(normalizeItalian(example.it), normalizeItalian(sentence.it), `${chapter.id} ${example.id} 意语不符`);
        assert.equal(example.audioRel, sentence.audio, `${chapter.id} ${example.id} 音频不符`);
        example.audio = sentence.audio;
        sentence.grammarTags.push(chapter.id);
        exactLinks++;
      } else {
        assert.equal(example.source, 'grammar_book');
        assert.equal(example.audioRel, null);
      }
      const key = exampleKey(example.it);
      if (!seen.has(key)) {
        seen.add(key);
        continue;
      }
      const replacement = candidates.find(e => !reserved.has(exampleKey(e.it)));
      assert(replacement, `${chapter.id} 缺少去重后的替补例句`);
      const replacementKey = exampleKey(replacement.it);
      reserved.add(replacementKey);
      seen.add(replacementKey);
      const { it, zh } = replacement;
      if (replacement === courseReplacement) {
        const { id, audio } = replacement;
        chapter.courseExamples[i] = { id, source: 'course', moduleId: courseRef[0], it, zh, audioRel: audio, audio };
        if (!replacement.grammarTags.includes(chapter.id)) replacement.grammarTags.push(chapter.id);
      } else {
        chapter.courseExamples[i] = { id: `语法书-${++standaloneCount}`, source: 'grammar_book', moduleId: null, it, zh, audioRel: null };
      }
      const escapeCell = value => String(value).replace(/\|/g, '\\|');
      const before = [example.id, example.it, example.zh].map(escapeCell);
      const after = [chapter.courseExamples[i].id, replacement.it, replacement.zh].map(escapeCell);
      const oldRow = `| \`${before[0]}\` | ${before[1]} | ${before[2]} |`;
      assert(chapter.markdown.includes(oldRow), `${chapter.id} 的 Markdown 精选例句缺少 ${example.id}`);
      chapter.markdown = chapter.markdown.replace(oldRow, `| \`${after[0]}\` | ${after[1]} | ${after[2]} |`);
      replacements++;
    }
  }
  for (const sentence of sentenceIndex.values()) {
    const notes = [sentence.note, ...sentence.breakdown.map(chunk => chunk.note)].join(' ');
    for (const [chapterId, matches] of Object.entries(GRAMMAR_RULES)) {
      if (!sentence.grammarTags.includes(chapterId) && matches(sentence.it, notes, sentence)) sentence.grammarTags.push(chapterId);
    }
  }
  book.modules = book.chapters;
  assert.equal(seen.size, 320, '全书需要 320 条不同的例句');
  return { exactLinks, replacements, uniqueExamples: seen.size };
}

async function buildDictPack(dictionary, sentences, vocab) {
  const frequencies = new Map();
  for (const text of [...sentences.map(s => s.it), ...vocab.map(v => v.term)]) {
    for (const [token] of text.normalize('NFC').matchAll(TOKEN_RX)) {
      const word = wordKey(token);
      frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
    }
  }
  const vocabulary = Map.groupBy(vocab, entry => wordKey(entry.lemma));
  const zhOverlay = readJson('content/dict_zh_overlay.json');
  const dictionaryPath = path.join(ROOT, dictionary);
  assert(fs.statSync(dictionaryPath).isFile(), `缺少词典快照 ${dictionary}`);
  const { e } = await buildDictionary(dictionaryPath, new Set([...frequencies.keys(), ...vocabulary.keys()]));
  const words = [...new Set([...Object.keys(e), ...vocabulary.keys()])].sort(new Intl.Collator('it').compare);
  const unique = values => [...new Set(values.filter(Boolean))];
  const entries = words.map(word => {
    const curated = vocabulary.get(word) ?? [];
    const senses = Object.hasOwn(e, word) ? e[word] : [];
    const vocabEntry = curated[0];
    const first = senses.find(s => s.p === vocabEntry?.pos) ?? senses[0];
    const pos = first?.p ?? vocabEntry?.pos;
    const gender = vocabEntry?.gender ?? first?.g;
    const ipa = first?.ipa ?? senses.find(sense => sense.ipa)?.ipa;
    const zh = unique([Object.hasOwn(zhOverlay, word) ? zhOverlay[word] : null, ...curated.map(v => v.zh)]);
    assert(zh.length && zh.every(gloss => typeof gloss === 'string' && gloss.trim()), `词典缺少中文释义 ${word}`);
    const en = unique(senses.flatMap(sense => [...(sense.gl ?? []), sense.fe]));
    const forms = unique(senses.map(sense => sense.fm));
    const note = unique(curated.map(v => v.tip)).join(' / ');
    return {
      word, lemma: wordKey(first?.of ?? word), pos,
      ...(gender ? { gender } : {}), ...(ipa ? { ipa } : {}),
      zh, ...(en.length ? { en } : {}),
      ...(forms.length ? { forms } : {}), ...(note ? { note } : {}),
    };
  });
  const matched = [...frequencies].filter(([word]) => Object.hasOwn(e, word) || vocabulary.has(word));
  const sum = counts => counts.reduce((total, [, count]) => total + count, 0);
  return {
    pack: { format: 'itpk.dict-pack', schemaVersion: 1, packId: `${COURSE_ID}_dict`, title: '日常意中实战学习包 V0.1 离线词典',
      ...LANGUAGES, license: 'CC BY-SA 4.0', sourceUrl: 'https://kaikki.org/dictionary/Italian/index.html', entries },
    coverage: { typeHit: matched.length, types: frequencies.size, tokenHit: sum(matched), tokens: sum([...frequencies]) },
    sensesByWord: e,
  };
}

const WORDBOOK_STAGES = [
  { id: 'it_a1_core', level: 'A1', title: 'A1 核心高频词本',
    description: '覆盖打招呼、基础生活、点餐购物与居家高频词', moduleIds: ['m01', 'm02', 'm03'] },
  { id: 'it_a2_core', level: 'A2', title: 'A2 进阶高频词本',
    description: '覆盖城市交通、旅行住宿、民生服务、应急求助与公共事务', moduleIds: ['m04', 'm05', 'm06', 'm07', 'm08'] },
  { id: 'it_b1_core', level: 'B1', title: 'B1 流利表达词本',
    description: '覆盖讲述经历、表达观点、委婉请求、口语衔接与留学生活', moduleIds: ['m09', 'm10'] },
];

const WORDBOOK_POS = {
  noun: '名词', verb: '动词', adj: '形容词', adv: '副词', intj: '感叹词', conj: '连词', phrase: '短语', other: '其他',
};

// 仅从例句选入有预置中文义项的词，词典词性和至少两条例句同时命中才收录。
const A1_GLOSSES = {
  noun: {
    acqua: '水', amico: '朋友', anno: '年', attimo: '片刻；一下', autobus: '公交车', bagno: '洗手间；浴室',
    bicchiere: '玻璃杯；一杯', borsa: '包；手提包', camera: '房间', carta: '纸；卡', casa: '家；房子',
    cena: '晚餐', centro: '中心；市中心', chilo: '公斤', cosa: '东西；事情', destra: '右边',
    documento: '证件；文件', euro: '欧元', favore: '帮助；人情（per favore 表示“请”）', festa: '聚会；节日',
    finestra: '窗户', giornata: '一天；白天的时间', giorno: '天；日', indirizzo: '地址', lavoro: '工作',
    luce: '光；灯', metro: '地铁', minuto: '分钟', nome: '名字；姓名', numero: '数字；号码', ora: '小时；时刻',
    porta: '门', posto: '位置；座位', prezzo: '价格', resto: '其余部分；找零', sabato: '星期六',
    signore: '先生', sole: '太阳', spesa: '购物；开支', stazione: '车站', studente: '学生',
    tavolo: '桌子', tempo: '时间；天气', treno: '火车', uscita: '出口；外出', via: '街道；道路',
  },
  verb: {
    aiutare: '帮助', andare: '去；前往', aprire: '打开；营业', arrivare: '到达', aspettare: '等待', avere: '有',
    bere: '喝', chiamare: '叫；打电话', cercare: '寻找；尝试', chiudere: '关上；停止营业', conoscere: '认识；了解',
    dare: '给', dire: '说；告诉', dormire: '睡觉', dovere: '必须；应当', essere: '是；在', fare: '做；制作',
    funzionare: '运转；起作用', iniziare: '开始', mangiare: '吃', mettere: '放置；穿戴', pagare: '付款',
    parlare: '说话；讲', passare: '经过；顺路去一趟', piacere: '使人喜欢', piovere: '下雨', portare: '带；拿来',
    potere: '能；可以', preferire: '更喜欢；宁愿', prendere: '拿；点餐；搭乘', provare: '尝试；试穿',
    rimanere: '留下；剩下', sapere: '知道；会', scegliere: '选择', scendere: '下来；下车', scrivere: '写',
    servire: '需要；有用；端上（饭菜）', stare: '待；处于某种状态', studiare: '学习', tornare: '回来；返回',
    trovare: '找到；发现', uscire: '出去；离开', vedere: '看见；见面', venire: '来', volere: '想要',
  },
  adj: {
    aperto: '开着的；营业的', bianco: '白色的', blu: '蓝色的', buono: '好的；好吃的', caldo: '热的',
    cinese: '中国的', freddo: '冷的', fresco: '新鲜的；凉爽的', gentile: '友善的；有礼貌的', giallo: '黄色的',
    grande: '大的；年长的', inglese: '英国的；英语的', italiano: '意大利的', libero: '空着的；有空的',
    nero: '黑色的', piccolo: '小的', pronto: '准备好的', rosso: '红色的', vicino: '近的；邻近的',
  },
  adv: {
    anche: '也；还', ancora: '还；仍然；再', bene: '好；顺利', così: '这样；如此', domani: '明天',
    dopo: '后来；之后', fuori: '在外面；到外面', già: '已经', insieme: '一起', molto: '很；非常',
    oggi: '今天', poco: '少；不太', qui: '这里', sempre: '总是；一直', stasera: '今晚', subito: '马上', tardi: '晚；迟',
  },
  intj: { buongiorno: '您好；早上好', ciao: '你好；再见', grazie: '谢谢', prego: '不客气；请' },
};

// 词头保留原句里的连词、话语标记或可复用的表达片段，并由例句定位所属场景。
const B1_EXPRESSIONS = [
  ["all'improvviso", 'adv', '突然'],
  ['per caso', 'adv', '碰巧；偶然'],
  ['alla fine', 'adv', '最后；总算'],
  ['un sacco di', 'phrase', '很多；一大堆', '口语中用来强调数量。'],
  ['a dirotto', 'adv', '倾盆地', '常与 piovere 搭配。'],
  ['secondo me', 'phrase', '依我看；我认为'],
  ['penso che', 'phrase', '我认为……', '引出个人判断，后面通常接虚拟式。'],
  ['mi sembra che', 'phrase', '我觉得似乎……', '后面通常接虚拟式。'],
  ["d'accordo", 'phrase', '同意；说定了'],
  ['vale la pena', 'phrase', '值得', '接动词原形时可用 vale la pena di + 不定式。'],
  ['hai ragione', 'phrase', '你说得对'],
  ['in effetti', 'adv', '确实；实际上'],
  ['dipende da', 'phrase', '取决于……；得看……'],
  ['punto di vista', 'phrase', '看法；观点'],
  ['dare una mano', 'phrase', '帮个忙'],
  ['ti dispiacerebbe', 'phrase', '你介意……吗？', '向熟人委婉提出请求。'],
  ['al posto tuo', 'phrase', '换作是我'],
  ['se fossi in te', 'phrase', '如果我是你'],
  ['che ne dici', 'phrase', '你觉得怎么样？'],
  ['sarebbe meglio', 'phrase', '最好……；……会更好'],
  ['mi piacerebbe', 'phrase', '我很想……；我会喜欢……'],
  ['volentieri', 'adv', '乐意；欣然'],
  ['avrei voluto', 'phrase', '我本来想……', '过去条件式，常用于表达未实现的愿望。'],
  ['siccome', 'conj', '因为；既然', '引出放在前面的原因从句。'],
  ['come mai', 'phrase', '怎么会……；为什么……', '问原因时常带疑惑。'],
  ['quindi', 'conj', '所以；因此'],
  ['anche se', 'conj', '即使；虽然'],
  ['mentre', 'conj', '当……的时候；而……'],
  ['altrimenti', 'adv', '否则；不然'],
  ['appena', 'conj', '一……就……'],
  ['comunque', 'adv', '不管怎样；不过；话说回来'],
  ['ormai', 'adv', '如今已经；事到如今'],
  ['magari', 'adv', '也许；要不；但愿', '单独说 Magari! 时可表达强烈愿望。'],
  ['infatti', 'adv', '果然；确实', '用来印证前面说过的话。'],
  ['cioè', 'adv', '也就是；我的意思是'],
  ['praticamente', 'adv', '基本上；差不多；说白了'],
  ['meno male', 'intj', '幸好；还好', 'meno male che 后面可接说明原因的完整句子。'],
  ["tra l'altro", 'adv', '顺便说一下；另外'],
  ['tanto vale', 'phrase', '不如就……；干脆……'],
  ['purtroppo', 'adv', '很遗憾；不巧'],
  ['invece di', 'phrase', '代替……；而不是……'],
  ['capita a tutti', 'phrase', '谁都可能遇到；谁都有这种时候'],
  ['sarebbe possibile', 'phrase', '有没有可能……；能否……'],
  ['non era mia intenzione', 'phrase', '我并非有意那样做'],
  ['hai capito male', 'phrase', '你误会了'],
];

function wordbookPos(label) {
  const first = label.split(/[/／]/, 1)[0].trim();
  if (/名|^n\.|^loc\.n\./.test(first)) return 'noun';
  if (first === '动' || /动词|^v\./.test(first)) return 'verb';
  if (first === '形' || /形容词|^agg\./.test(first)) return 'adj';
  if (/副词/.test(first)) return 'adv';
  if (/感叹/.test(first)) return 'intj';
  if (/连词/.test(first)) return 'conj';
  if (/短语|搭配|表达|句型|口语/.test(first)) return 'phrase';
  return 'other';
}

function buildWordbookPack(modules, dictionary, sensesByWord, wordbookAudio) {
  const entriesByWord = new Map(dictionary.entries.map(entry => [entry.word, entry]));
  const recordings = new Map();
  const generatedSlugs = new Map();
  const records = new Map(modules.map(({ module, scenes }) => [module.key, scenes.flatMap(scene =>
    scene.groups.flatMap(group => group.sentences.map(({ it, audio }) => ({ sceneId: scene.id, it, audio }))))]));
  for (const { scenes } of modules) for (const scene of scenes) for (const vocab of scene.vocab) {
    if (vocab.audio) recordings.set(audioKey(vocab.term), vocab.audio);
  }
  for (const sentences of records.values()) for (const sentence of sentences) {
    const key = audioKey(sentence.it);
    if (!recordings.has(key)) recordings.set(key, sentence.audio);
  }

  function pronunciation(word, kind) {
    const key = wordKey(word);
    const overlay = entriesByWord.get(key);
    if (overlay?.pos === kind && overlay.ipa) return overlay.ipa;
    const senses = sensesByWord[key] ?? [];
    const exact = senses.find(sense => sense.p === kind && sense.ipa);
    if (exact) return exact.ipa;
    // The compact overlay can label an expression as a prepositional phrase or contraction.
    const compatible = { phrase: ['prep_phrase', 'contraction'], adv: ['prep_phrase'], conj: ['adv'] }[kind] ?? [];
    if (overlay?.ipa && compatible.includes(overlay.pos)) return overlay.ipa;
    return senses.find(sense => compatible.includes(sense.p) && sense.ipa)?.ipa ?? '';
  }

  function entry(word, lemma, pos, kind, zh, note, moduleId, sceneId, pronunciationWord = lemma) {
    return {
      word, lemma, pos, ipa: pronunciation(pronunciationWord, kind), zh: zh.replace(/`/g, ''),
      note: (note ?? '').replace(/`/g, ''), audio: recordings.get(audioKey(word)) ?? null, moduleId, sceneId,
    };
  }

  function coreEntries(stageModules) {
    return stageModules.flatMap(({ module, scenes }) => scenes.flatMap(scene => scene.vocab.map(vocab => {
      const kind = wordbookPos(vocab.posRaw);
      const surface = kind === 'noun' ? vocab.lemma.replace(/^(?:l['’]|(?:il|lo|la|i|gli|le)\s+)/i, '') : vocab.lemma;
      const key = wordKey(normalizeItalian(surface));
      const senses = (sensesByWord[key] ?? []).filter(sense => sense.p === kind);
      const form = senses.find(sense => sense.of);
      // Form-of entries can coexist with independent headwords such as cappuccino and vaschetta.
      const formOf = !senses.some(sense => sense.gl?.length) && form &&
        (kind === 'noun' && /^(?:plural|feminine|masculine) of\b/i.test(form.fe ?? '') ||
         kind === 'verb' && !key.endsWith('si'));
      const lemma = formOf ? wordKey(form.of) : key;
      return entry(vocab.term, lemma, vocab.posRaw, kind, vocab.zh, vocab.tip, module.key, scene.id, key);
    })));
  }

  function mostFrequentScene(hits) {
    const [, locations] = [...Map.groupBy(hits, hit => hit.sceneId)].sort((a, b) => b[1].length - a[1].length)[0];
    return locations[0];
  }

  function a1Supplements(moduleIds) {
    const glosses = new Map(Object.entries(A1_GLOSSES).flatMap(([kind, words]) =>
      Object.entries(words).map(([word, zh]) => [word, { kind, zh }])));
    const matches = new Map();
    for (const moduleId of moduleIds) for (const sentence of records.get(moduleId)) {
      const found = new Set();
      for (const [token] of sentence.it.normalize('NFC').matchAll(TOKEN_RX)) {
        const key = wordKey(token);
        if (glosses.has(key)) found.add(key);
        for (const sense of sensesByWord[key] ?? []) {
          if (sense.of && glosses.get(sense.of)?.kind === sense.p) found.add(sense.of);
        }
      }
      for (const word of found) {
        if (!matches.has(word)) matches.set(word, []);
        matches.get(word).push({ moduleId, sceneId: sentence.sceneId });
      }
    }
    return [...matches].flatMap(([word, hits]) => {
      const { kind, zh } = glosses.get(word);
      const head = (sensesByWord[word] ?? []).find(sense => sense.p === kind && sense.gl?.length);
      if (hits.length < 2 || !head) return [];
      const { moduleId, sceneId } = mostFrequentScene(hits);
      const gender = kind === 'noun' ? { m: '（阳）', f: '（阴）', mf: '（阳／阴）' }[head.g] ?? '' : '';
      return [entry(word, word, WORDBOOK_POS[kind] + gender, kind, zh, '', moduleId, sceneId)];
    });
  }

  function b1Supplements(moduleIds) {
    return B1_EXPRESSIONS.map(([word, kind, zh, note]) => {
      const key = exampleKey(word);
      const matches = moduleIds.flatMap(moduleId => records.get(moduleId).filter(sentence =>
        ` ${exampleKey(sentence.it)} `.includes(` ${key} `)).map(sentence => ({ moduleId, sceneId: sentence.sceneId })));
      assert(matches.length, `B1 表达未在课程例句中找到：${word}`);
      const { moduleId, sceneId } = mostFrequentScene(matches);
      return entry(word, word, WORDBOOK_POS[kind], kind, zh, note, moduleId, sceneId);
    });
  }

  const usedLemmas = new Set();
  const posOrder = Object.keys(WORDBOOK_POS);
  const compare = new Intl.Collator('it', { numeric: true }).compare;
  const wordbooks = WORDBOOK_STAGES.map(({ moduleIds, ...stage }) => {
    const core = coreEntries(modules.filter(({ module }) => moduleIds.includes(module.key)));
    const byLemma = Map.groupBy(core, item => item.lemma);
    const supplemental = stage.level === 'A1' ? a1Supplements(moduleIds) : stage.level === 'B1' ? b1Supplements(moduleIds) : [];
    for (const item of supplemental) if (!byLemma.has(item.lemma)) byLemma.set(item.lemma, [item]);

    const entries = [];
    for (const [lemma, items] of byLemma) {
      if (usedLemmas.has(lemma)) continue;
      usedLemmas.add(lemma);
      const preferred = items.find(item => item.audio) ?? items[0];
      const combined = field => [...new Set([preferred[field], ...items.map(item => item[field])].filter(Boolean))].join(' / ');
      entries.push({ ...preferred, zh: combined('zh'), note: combined('note') });
    }
    entries.sort((a, b) => posOrder.indexOf(wordbookPos(a.pos)) - posOrder.indexOf(wordbookPos(b.pos)) ||
      compare(a.moduleId, b.moduleId) || compare(a.sceneId, b.sceneId) || compare(a.word, b.word));
    return { ...stage, targetLang: LANGUAGES.targetLang, entries };
  });
  for (const { entries } of wordbooks) for (const item of entries) {
    const word = item.word.trim();
    if (item.audio) continue;
    // The generator can overwrite its manifest on a retry. Recover older files using its naming rules.
    const hash = () => createHash('md5').update(word).digest('hex');
    let slug = audioSlug(word) || `w_${hash().slice(0, 8)}`;
    if (generatedSlugs.has(slug) && generatedSlugs.get(slug) !== word) slug += `_${hash().slice(0, 4)}`;
    assert(!generatedSlugs.has(slug), `默认词本音频文件名冲突 ${word}`);
    generatedSlugs.set(slug, word);
    const relative = `${WORDBOOK_AUDIO}/${slug}.mp3`;
    item.audio = wordbookAudio.get(audioKey(word)) ?? (audioBytes(path.join(ROOT, 'app', relative)) ? relative : null);
    if (item.audio) wordbookAudio.set(audioKey(word), item.audio);
  }
  return { format: 'itpk.wordbook-pack', schemaVersion: 1, packId: WORDBOOK_PACK_ID,
    ...LANGUAGES, title: '意大利语分阶段默认单词本（A1–B1）', wordbooks };
}

function linguaLibreRecordings() {
  const directory = path.join(ROOT, LINGUA_LIBRE, 'audio');
  if (!fs.existsSync(directory)) return new Map();
  const files = fs.readdirSync(directory, { withFileTypes: true });
  const manifestPath = path.join(ROOT, LINGUA_LIBRE, 'manifest.jsonl');
  // The download manifest preserves speaker and word boundaries even when either contains hyphens.
  const manifest = fs.existsSync(manifestPath) ? new Map(fs.readFileSync(manifestPath, 'utf8')
    .split(/\r?\n/).filter(line => line.trim()).map(line => {
      const item = JSON.parse(line);
      return [item.local_file, item];
    })) : new Map();
  const candidates = [];
  for (const file of files.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
    if (!file.isFile() || !/\.(?:wav|ogg|mp3)$/i.test(file.name)) continue;
    const item = manifest.get(file.name);
    const fallback = /^LL-Q652 \(ita\)-([^-]+)-(.+)\.[^.]+$/iu.exec(file.name);
    const word = audioKey(item?.word ?? fallback?.[2] ?? '');
    if (!word) continue;
    const filename = path.join(directory, file.name);
    if (!audioBytes(filename)) continue;
    candidates.push({ word, filename, speaker: item?.speaker ?? fallback?.[1], url: item?.url,
      isMp3: /\.mp3$/i.test(file.name) });
  }
  return Map.groupBy(candidates, item => item.word);
}

function mp3Encoder() {
  const executable = process.env.FFMPEG || 'ffmpeg';
  const options = ['-ac', '1', '-ar', '24000', '-c:a', 'mp3', '-b:a', '48k'];
  const run = (inputArgs, metadata, input) => spawnSync(executable,
    ['-hide_banner', '-loglevel', 'error', ...inputArgs, '-map', '0:a:0', ...options, ...metadata,
      '-f', 'mp3', 'pipe:1'], { input, maxBuffer: DICT_AUDIO_BUDGET, windowsHide: true });
  // Some builds report success while emitting only an ID3 header when their MP3 encoder is unavailable.
  function hasAudio({ status, stdout }) {
    if (status !== 0 || stdout.length < 144) return false;
    const offset = stdout.toString('ascii', 0, 3) === 'ID3'
      ? 10 + stdout.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0) : 0;
    // At 24 kHz and 48 kbps, each MPEG-2 Layer III frame is 144 bytes.
    const payload = stdout.length - offset;
    return payload >= 144 && payload % 144 === 0 && stdout[offset] === 0xff && (stdout[offset + 1] & 0xfe) === 0xf2;
  }
  const probe = run(['-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0'], [], Buffer.alloc(12_000));
  if (!hasAudio(probe)) return null;
  return ({ filename, speaker, url }) => {
    const metadata = [];
    if (speaker) metadata.push('-metadata', `artist=${speaker}`);
    if (url) metadata.push('-metadata', `comment=${url.split('?')[0]}`);
    const result = run(['-i', filename], metadata);
    return hasAudio(result) ? result.stdout : null;
  };
}

function addDictionaryAudio(entries, wordbookAudio, m03Audio, geminiAudio) {
  const exact = new Map([...m03Audio, ...wordbookAudio]);
  const articleAliases = new Map();
  for (const [word, relative] of [...wordbookAudio, ...m03Audio]) {
    const bare = withoutArticle(word);
    if (bare && bare !== word && !articleAliases.has(bare)) articleAliases.set(bare, relative);
  }
  const directory = path.join(ROOT, 'app', DICT_AUDIO);
  const files = fs.existsSync(directory) ? fs.readdirSync(directory, { withFileTypes: true }) : [];
  const cached = new Map(files
    .filter(file => file.isFile() && file.name.endsWith('.mp3'))
    .map(file => [file.name, audioBytes(path.join(directory, file.name))]));
  let bytes = [...cached.values()].reduce((total, size) => total + size, 0);
  assert(bytes <= DICT_AUDIO_BUDGET, 'Lingua Libre 缓存超过 20 MB');
  const recordings = linguaLibreRecordings();
  const slugs = Map.groupBy(entries, entry => audioSlug(entry.word));
  const counts = { wordbooks: 0, vocab_m03: 0, dict_ll: 0, dict_tts: 0 };
  let encode;
  let matches = 0;
  let created = 0;
  for (const entry of entries) {
    const word = audioKey(entry.word);
    const existing = exact.get(word) ?? articleAliases.get(word);
    if (existing) {
      entry.audio = existing;
      counts[existing.split('/')[2]]++;
      continue;
    }
    const slug = audioSlug(entry.word);
    // Reserve a separator that audioSlug never produces and avoid Windows device names.
    const suffix = createHash('sha256').update(entry.word).digest('hex').slice(0, 12);
    const needsSuffix = !slug || slugs.get(slug).length > 1 || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug);
    const filename = `${needsSuffix ? `${slug || 'word'}--${suffix}` : slug}.mp3`;
    const candidates = recordings.get(word) ?? [];
    if (cached.get(filename) || candidates.length) matches++;
    if (!cached.get(filename)) {
      for (const candidate of candidates) {
        if (!candidate.isMp3 && encode === undefined) encode = mp3Encoder();
        const data = candidate.isMp3 ? fs.readFileSync(candidate.filename) : encode?.(candidate);
        if (!data?.length || bytes + data.length > DICT_AUDIO_BUDGET) continue;
        writeAtomic(path.join(directory, filename), data);
        cached.set(filename, data.length);
        bytes += data.length;
        created++;
        break;
      }
    }
    if (cached.get(filename)) {
      entry.audio = `${DICT_AUDIO}/${filename}`;
      counts.dict_ll++;
      continue;
    }
    const synthesized = geminiAudio.get(word);
    if (synthesized) {
      entry.audio = synthesized;
      counts.dict_tts++;
    }
  }
  return { counts, matches, created, bytes, files: [...cached.values()].filter(Boolean).length, encoderUnavailable: encode === null };
}

function writeAtomic(target, data, temporaryDirectory = path.dirname(target)) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (temporaryDirectory !== path.dirname(target)) fs.mkdirSync(temporaryDirectory, { recursive: true });
  const temporary = path.join(temporaryDirectory, `${path.basename(target)}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, data, { flag: 'wx' });
    fs.renameSync(temporary, target);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function writeJson(relative, data, temporaryDirectory) {
  const target = path.join(OUT, relative);
  const serialized = Buffer.from(`${JSON.stringify(data, null, 2)}\n`);
  if (!fs.existsSync(target) || !serialized.equals(fs.readFileSync(target))) writeAtomic(target, serialized, temporaryDirectory);
}

function checkHeader(pack, format, key, id) {
  assert.equal(pack.format, format);
  assert.equal(pack.schemaVersion, 1);
  assert.equal(pack[key], id);
  assert.match(id, /^[a-zA-Z0-9._-]+$/);
  assert(pack.title.trim());
  for (const [language, code] of Object.entries(LANGUAGES)) assert.equal(pack[language], code);
}

function resultRatio(n, total) {
  return `${n.toLocaleString('en-US')}/${total.toLocaleString('en-US')} (${(n * 100 / total).toFixed(2)}%)`;
}

async function main() {
  const config = readJson('scripts/modules.config.json');
  const version = readJson('content/VERSION.json');
  const audioData = read(config.audioManifest);
  const audioManifest = JSON.parse(audioData.toString('utf8'));
  const audioSource = sourceHash(config.audioManifest, audioData);
  const book = readJson(`content/grammar_book_a1_b2/${BOOK_ID}.json`);
  const modules = Object.entries(config.modules).sort((a, b) => a[1].no - b[1].no).map(([key, cfg]) => {
    const data = parseModule(key, cfg, audioManifest, version.version);
    data.module.sources.push(audioSource);
    return data;
  });
  const sentenceIndex = new Map();
  const sentenceIds = new Set();
  for (const data of modules) for (const scene of data.scenes) for (const group of scene.groups) for (const sentence of group.sentences) {
    assert(!sentenceIds.has(sentence.id), `跨组或跨模块重复 ID ${sentence.id}`);
    sentenceIds.add(sentence.id);
    sentenceIndex.set(`${config.modules[data.module.key].audioModule}:${sentence.id}`, sentence);
  }
  assert.deepEqual([...sentenceIndex.keys()].sort(), Object.keys(audioManifest.items).sort(), '课程与音频清单必须逐条对应');
  const vocab = modules.flatMap(data => data.scenes.flatMap(scene => scene.vocab));
  const sentences = [...sentenceIndex.values()];
  const grammar = prepareGrammar(book, sentenceIndex, readJson('content/grammar_book_a1_b2/extra_examples.json'));
  const { pack, coverage, sensesByWord } = await buildDictPack(config.dictionary, sentences, vocab);
  const m03Audio = audioManifestIndex(M03_AUDIO, 'vocab_manifest.json');
  const wordbookAudio = audioManifestIndex(WORDBOOK_AUDIO, 'wordbooks_audio_manifest.json');
  const geminiAudio = fs.existsSync(path.join(ROOT, 'app', DICT_TTS_AUDIO, DICT_TTS_MANIFEST))
    ? audioManifestIndex(DICT_TTS_AUDIO, DICT_TTS_MANIFEST) : new Map();
  const wordbooks = buildWordbookPack(modules, pack, sensesByWord, wordbookAudio);
  const course = {
    format: 'itpk.course', schemaVersion: 1, courseId: COURSE_ID, title: '日常意中实战学习包（A1→B1）',
    subtitle: '面向中国留学生的现代意大利生活口语', ...LANGUAGES,
    levelRange: ['A1', 'B1'], version: '0.1.0', author: 'T01 Project', license: 'Personal / Custom',
    defaultAddress: 'Lei', grammarBookId: BOOK_ID,
    stats: { modules: modules.length, scenes: modules.reduce((sum, data) => sum + data.stats.scenes, 0),
      sentences: sentences.length, vocab: vocab.length },
    modules: modules.map(({ module, stats }) => ({ id: module.key, order: module.no,
      title: `板块 ${module.no}｜${module.title}`, level: LEVELS[module.no - 1], dataPath: `modules/${module.key}.json`,
      sentenceCount: stats.sentences, sceneCount: stats.scenes, groupCount: stats.groups })),
  };

  // 平台包和 V0.1 内容完整性断言在任何输出覆盖前执行。
  checkHeader(course, 'itpk.course', 'courseId', COURSE_ID);
  checkHeader(pack, 'itpk.dict-pack', 'packId', `${COURSE_ID}_dict`);
  checkHeader(book, 'itpk.grammar-book', 'bookId', BOOK_ID);
  checkHeader(wordbooks, 'itpk.wordbook-pack', 'packId', WORDBOOK_PACK_ID);
  const words = new Set();
  const lemmas = new Set();
  for (const [i, wordbook] of wordbooks.wordbooks.entries()) {
    assert(wordbook.entries.length, `默认词本为空 ${wordbook.id}`);
    for (const item of wordbook.entries) {
      assert(item.word && item.lemma && item.pos && item.zh, `默认词本词条不完整 ${item.word}`);
      const word = wordKey(normalizeItalian(item.word));
      assert(!words.has(word) && !lemmas.has(item.lemma), `默认词本重复词条 ${item.word}`);
      words.add(word);
      lemmas.add(item.lemma);
      assert.equal(typeof item.ipa, 'string');
      assert.equal(typeof item.note, 'string');
      assert(WORDBOOK_STAGES[i].moduleIds.includes(item.moduleId) &&
        modules.find(({ module }) => module.key === item.moduleId)?.scenes.some(scene => scene.id === item.sceneId));
      assert(item.audio, `默认词本缺少音频 ${item.word}`);
      audioFile(item.audio);
    }
  }
  assert(words.size >= 703, `默认词本词条数异常: ${words.size}`);
  assert.equal(course.stats.modules, 10);
  assert.equal(course.stats.scenes, 73);
  assert(course.stats.sentences >= 2219, `例句数异常: ${course.stats.sentences}`);
  assert(course.stats.vocab >= 631, `词表项数异常: ${course.stats.vocab}`);
  assert.equal(audioManifest.totalManifestItems, sentences.length);
  const breakdownHits = sentences.filter(s => s.breakdown.length).length;
  const audioHits = sentences.filter(s => s.audio).length;
  assert.equal(breakdownHits, sentences.length);
  assert.equal(audioHits, sentences.length);
  assert(sentences.reduce((sum, s) => sum + s.breakdown.length, 0) >= version.grammarBreakdownChunks);
  const m03Vocab = modules.find(data => data.module.key === 'm03').scenes.flatMap(scene => scene.vocab);
  assert(m03Vocab.every(entry => entry.audio), 'M03 存在无音频的词表行');
  const m03VocabAudio = new Set(m03Vocab.map(entry => entry.audio)).size;
  assert(m03VocabAudio >= 90, `M03 词表音频数异常: ${m03VocabAudio}`);
  assert.equal(m03Audio.size, m03VocabAudio);
  assert(m03Vocab.every(entry => m03Audio.get(audioKey(entry.term)) === entry.audio), 'M03 词表录音与清单不符');
  for (const [i, module] of course.modules.entries()) {
    assert.equal(module.order, i + 1);
    assert.equal(module.id, `m${String(i + 1).padStart(2, '0')}`);
    assert(module.title && module.level && module.groupCount > 0);
  }
  assert(pack.entries.length >= 3084, `词典词条数异常: ${pack.entries.length}`);
  assert(pack.entries.every(entry => entry.word.trim()));
  assert.equal(new Set(pack.entries.map(entry => entry.word)).size, pack.entries.length);
  const tagCounts = new Map(book.chapters.map(chapter => [chapter.id, 0]));
  let tagged = 0;
  for (const sentence of sentences) {
    if (sentence.grammarTags.length) tagged++;
    assert.equal(new Set(sentence.grammarTags).size, sentence.grammarTags.length, sentence.id);
    for (const tag of sentence.grammarTags) {
      assert(tagCounts.has(tag), `${sentence.id} 未知语法章节 ${tag}`);
      tagCounts.set(tag, tagCounts.get(tag) + 1);
    }
  }
  const bookAudioCount = book.chapters.flatMap(chapter => chapter.courseExamples).filter(e => e.audio).length;
  const dictionaryAudio = addDictionaryAudio(pack.entries, wordbookAudio, m03Audio, geminiAudio);
  const wordbookEntries = wordbooks.wordbooks.flatMap(wordbook => wordbook.entries);
  const dedicatedWordbookAudio = wordbookEntries.filter(item => item.audio.startsWith(`${WORDBOOK_AUDIO}/`)).length;

  const coursePath = `courses/${COURSE_ID}`;
  if (process.env.PACK_COURSE_DICT_ONLY !== '1') {
    for (const [i, data] of modules.entries()) writeJson(`${coursePath}/${course.modules[i].dataPath}`, data);
    writeJson(`grammar/${BOOK_ID}.json`, book);
    writeJson(`${coursePath}/course.manifest.json`, course);
    writeJson(`wordbooks/${WORDBOOK_PACK_ID}.json`, wordbooks);
  }
  writeJson(`${coursePath}/dict_overlay.json`, pack, path.join(ROOT, 'app', DICT_AUDIO));

  console.log(`V0.1 打包自检通过：${course.stats.modules} 模块 / ${course.stats.scenes} 场景 / ${sentences.length.toLocaleString('en-US')} 句 / ${vocab.length} 词表项，重复句 ID 0`);
  console.log(`拆句 ${resultRatio(breakdownHits, sentences.length)}；例句 MP3 ${resultRatio(audioHits, sentences.length)}；M03 词表 ${m03Vocab.length}/${m03Vocab.length} 行匹配 ${m03VocabAudio}/90 个不同 MP3`);
  console.log(`词典 ${pack.entries.length.toLocaleString('en-US')} 词条；例句与词表 token 覆盖 ${resultRatio(coverage.tokenHit, coverage.tokens)}；不同词形 ${resultRatio(coverage.typeHit, coverage.types)}`);
  const { counts, matches, files, created, bytes, encoderUnavailable } = dictionaryAudio;
  const dictionaryAudioTotal = Object.values(counts).reduce((total, count) => total + count, 0);
  console.log(`词典中文 ${resultRatio(pack.entries.filter(entry => entry.zh.length).length, pack.entries.length)}；离线音频 ${resultRatio(dictionaryAudioTotal, pack.entries.length)}（词本 ${counts.wordbooks} / M03 ${counts.vocab_m03} / Lingua Libre ${counts.dict_ll} / Gemini ${counts.dict_tts}）`);
  console.log(`Lingua Libre 匹配 ${matches}，缓存 ${files} 个 MP3（本次新增 ${created}），共 ${(bytes / 1e6).toFixed(2)} MB`);
  if (encoderUnavailable) console.log('FFmpeg 无可用 MP3 编码器，已使用已有 MP3');
  console.log(`语法标签 ${resultRatio(tagged, sentences.length)}，覆盖 ${[...tagCounts.values()].filter(Boolean).length}/32 章，精确关联 ${grammar.exactLinks} 次`);
  console.log(`语法书 ${book.chapters.length} 章 / ${grammar.uniqueExamples} 条全书去重例句 / ${bookAudioCount} 条课程 MP3 / ${grammar.replacements} 条去重替补`);
  console.log(`章节命中数 ${[...tagCounts].map(([id, count]) => `${id}=${count}`).join(' ')}`);
  console.log(`默认词本 ${wordbooks.wordbooks.map(({ level, entries }) => `${level} ${entries.length} 词条`).join(' / ')}`);
  console.log(`默认词本 MP3 ${resultRatio(wordbookEntries.filter(item => item.audio).length, wordbookEntries.length)}，其中 wordbooks/ ${dedicatedWordbookAudio} 条`);
}

await main();
