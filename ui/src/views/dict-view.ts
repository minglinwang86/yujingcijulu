/** 离线词典的检索、桌面详卡和 compact 全屏词条。 */
import { audioPath } from '../bridge/assets';
import { createPlayButton } from '../components/audio-player';
import { btn, check, el, field, isShortcutBlocked, search, select, status } from '../components/dom';
import { iconButton } from '../components/icons';
import { inlineNote } from '../components/inline-note';
import { createNotebookPopover } from '../components/notebook-popover';
import { openSheet, type SheetHandle } from '../components/sheet';
import { showToast } from '../components/toast';
import { createWordNoteEditor, wordKey } from '../components/word-popover';
import { ensureVocabularyCourse, openDeckNext, vocabularyReference } from '../state/flashcard-decks';
import { matchesLanguage } from '../state/language';
import type { DictionaryScope } from '../state/learning-preferences';
import { openStudyAt, type ReadingPosition } from '../state/study-progress';
import type { AppContext, ViewRenderer } from '../main';
import type { DictEntry, DictPack } from '../types/content';
import { rvAudioRequest } from './courses-view';

const PAGE_SIZE = 40;
const collator = new Intl.Collator(undefined, { sensitivity: 'base' });
const partsOfSpeech: Record<string, string> = {
  noun: '名词', verb: '动词', adj: '形容词', adv: '副词', pron: '代词', det: '限定词',
  article: '冠词', prep: '介词', conj: '连词', intj: '感叹词', num: '数词',
  contraction: '缩合词', phrase: '短语', name: '专名', particle: '小品词', prep_phrase: '介词短语', abbrev: '缩写',
};
const genders: Record<string, string> = {
  m: '阳性', f: '阴性', mf: '阳性／阴性', mp: '阳性复数', fp: '阴性复数',
};

function normalizeLookup(value: string): string {
  return wordKey(value).replace(/[\u2018\u02BC]/gu, "'").normalize('NFD').replace(/\p{M}+/gu, '').replace(/\s+/gu, ' ');
}

interface SearchEntry<T extends DictEntry> {
  entry: T;
  surface: string;
  lemmas: string[];
  glosses: string[];
}

function prepareEntries<T extends DictEntry>(entries: readonly T[]): SearchEntry<T>[] {
  return entries.map((entry) => {
    const surface = normalizeLookup(entry.word);
    const lemmas = [entry.lemma, entry.formOf, entry.alternativeOf]
      .flatMap((value) => value ? [normalizeLookup(value)] : [])
      .filter((lemma) => lemma !== surface);
    const meanings = [...(entry.zh ?? []), ...(entry.en ?? [])];
    const glosses = meanings.flatMap((meaning) => [meaning, ...meaning.split(/[；;，,、]/u)])
      .map(normalizeLookup).filter(Boolean);
    return { entry, surface, lemmas, glosses };
  });
}

// Restricted Damerau–Levenshtein distance also tolerates adjacent transpositions.
function typoDistance(value: string, query: string, maximum: number): number {
  if (Math.abs(value.length - query.length) > maximum) return Infinity;
  let previousPrevious: number[] = [];
  let previous = Array.from({ length: query.length + 1 }, (_, index) => index);
  for (let row = 1; row <= value.length; row++) {
    const current = [row];
    let best = row;
    for (let col = 1; col <= query.length; col++) {
      let cost = Math.min(
        previous[col]! + 1,
        current[col - 1]! + 1,
        previous[col - 1]! + Number(value[row - 1] !== query[col - 1]),
      );
      if (row > 1 && col > 1 && value[row - 1] === query[col - 2] && value[row - 2] === query[col - 1]) {
        cost = Math.min(cost, previousPrevious[col - 2]! + 1);
      }
      current.push(cost);
      best = Math.min(best, cost);
    }
    if (best > maximum) return Infinity;
    previousPrevious = previous;
    previous = current;
  }
  return previous[query.length]!;
}

function rankEntry(item: SearchEntry<DictEntry>, query: string, maxTypos: number): number {
  const { surface, lemmas, glosses } = item;
  if (surface === query) return 0;
  if (lemmas.includes(query)) return 1;
  if (glosses.includes(query)) return 2;
  if (surface.startsWith(query)) return 3;
  if (lemmas.some((lemma) => lemma.startsWith(query))) return 4;
  if (glosses.some((gloss) => gloss.startsWith(query))) return 5;
  if (surface.includes(query) || lemmas.some((lemma) => lemma.includes(query))) return 6;
  if (glosses.some((gloss) => gloss.includes(query))) return 7;
  if (!maxTypos) return Infinity;
  let typoRank = Infinity;
  for (const form of [surface, ...lemmas]) {
    const distance = typoDistance(form, query, maxTypos);
    if (distance <= maxTypos) {
      // Prefer a same-length substitution or transposition over adding a letter at equal distance.
      typoRank = Math.min(typoRank, 8 + 3 * distance + Math.abs(form.length - query.length));
    }
  }
  return typoRank;
}

function rankDictionary<T extends DictEntry>(entries: readonly SearchEntry<T>[], query: string): T[] {
  const term = normalizeLookup(query);
  if (!term) return entries.map(({ entry }) => entry);
  const maxTypos = /^\p{L}{4,40}$/u.test(term) ? (term.length < 8 ? 1 : 2) : 0;
  return entries.flatMap((item) => {
    const rank = rankEntry(item, term, maxTypos);
    return Number.isFinite(rank) ? [{ entry: item.entry, rank }] : [];
  }).sort((left, right) => left.rank - right.rank || collator.compare(left.entry.word, right.entry.word))
    .map(({ entry }) => entry);
}

/** Match word forms, lemmas and Chinese glosses before considering Italian spelling errors. */
export function searchDictionary<T extends DictEntry>(
  entries: readonly T[], query: string, limit = 50,
): T[] {
  return rankDictionary(prepareEntries(entries), query).slice(0, Math.max(0, limit));
}

interface SourcedEntry extends DictEntry {
  sourcePack: DictPack;
}

export async function dictionaryCatalog({ backend, store }: Pick<AppContext, 'backend' | 'store'>, lang: string, signal?: AbortSignal) {
  const sources = new Map<string, DictPack>();
  for (const pack of store.availableDictPacks()) {
    if (matchesLanguage(pack.targetLang, lang)) sources.set(pack.packId, pack);
  }
  for (const course of store.availableCourses()) {
    if (signal?.aborted || !matchesLanguage(course.targetLang, lang)) continue;
    const overlay = await store.loadCourseDict(backend, course.courseId).catch(() => null);
    if (overlay && matchesLanguage(overlay.targetLang, lang) && !sources.has(overlay.packId)) {
      sources.set(overlay.packId, { ...overlay, courseId: course.courseId });
    }
  }
  return sources;
}

function sourceEntries(packs: ReadonlyMap<string, DictPack>, source: string): SourcedEntry[] {
  return [...packs.values()].filter((pack) => !source || pack.packId === source)
    .flatMap((sourcePack) => sourcePack.entries.map((entry) => ({ ...entry, sourcePack })));
}

export async function dictionaryDeckSource(
  context: Pick<AppContext, 'backend' | 'store'>, lang: string, scope: DictionaryScope, signal?: AbortSignal,
) {
  const entries = sourceEntries(await dictionaryCatalog(context, lang, signal), scope.source);
  const activeCourse = context.store.availableCourses()[0]?.courseId;
  const stars = scope.kind === 'stars' ? context.store.learning.stars(lang) : null;
  const query = scope.kind === 'query' ? rankDictionary(prepareEntries(entries), scope.value) : entries;
  return (function* () {
    for (const entry of query) {
      if (stars && !stars.has(wordKey(entry.word))) continue;
      if (scope.kind === 'letter' && !normalizeLookup(entry.word).startsWith(normalizeLookup(scope.value))) continue;
      yield vocabularyReference(entry, lang, entry.sourcePack.courseId ?? activeCourse);
    }
  })();
}

export function sentenceContainsEntry(text: string, entry: DictEntry): boolean {
  const forms = [entry.word, entry.lemma, entry.formOf].filter((form): form is string => !!form);
  const sentence = normalizeLookup(text);
  return forms.some((form) => {
    const term = normalizeLookup(form);
    if (!term) return false;
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(term)) return sentence.includes(term);
    const start = sentence.indexOf(term);
    for (let index = start; index !== -1; index = sentence.indexOf(term, index + 1)) {
      const after = sentence[index + term.length] ?? '';
      const before = sentence[index - 1] ?? '';
      if (!/\p{L}|\p{N}/u.test(before) && !/\p{L}|\p{N}/u.test(after)) return true;
    }
    return false;
  });
}

export const renderDictView: ViewRenderer = (container, context) => {
  const { backend, store, audioPlayer, signal, navigate, layout, chrome } = context;
  const lang = store.getState().settings.targetLang;
  const languageName = store.languageOptions().find(([tag]) => tag === lang)?.[1] ?? lang;
  const root = el('section', 'rv-dict');
  root.setAttribute('aria-label', '词典');
  const searchInput = search('查' + languageName + '词形、原形或中文释义', 'txt rv-dict-input');
  searchInput.autocomplete = 'off';
  searchInput.spellcheck = false;
  searchInput.setAttribute('aria-controls', 'rv-dict-results');
  const searchBox = el('form', 'rv-dict-searchbox');
  searchBox.setAttribute('role', 'search');
  const searchButton = iconButton('search', '查词');
  searchButton.classList.add('rv-dict-search-action');
  searchButton.type = 'submit';
  searchBox.append(searchButton, searchInput);
  addShortcutTitle(searchButton, '/ 聚焦搜索');
  const searchBar = el('div', 'rv-dict-search');
  searchBar.append(searchBox);
  const resume = btn('继续上次精读 →', resumeReading, 'btn-s ghost rv-dict-resume');
  resume.hidden = true;
  const count = status('', 'ui-status rv-dict-count');
  const results = el('ul', 'rv-dict-results');
  results.id = 'rv-dict-results';
  results.setAttribute('role', 'listbox');
  results.setAttribute('aria-label', '查词结果');
  const next = btn('显示更多', () => appendPage(true), 'btn-s ghost rv-dict-more');
  next.hidden = true;
  const source = select('词典范围');
  const starredOnly = check('只看星标', false);
  const history = el('div', 'rv-dict-history');
  const stream = btn('用闪卡刷词', openStream, 'btn-s ghost rv-dict-stream');
  const filters = el('div', 'rv-dict-filters');
  filters.append(source, field('只看星标', starredOnly), stream);

  const shell = el('div', 'rv-dict-shell');
  const listPane = el('div', 'rv-dict-list-pane');
  listPane.append(searchBar, resume, history, filters, count, results, next);
  const main = el('div', 'rv-dict-main');
  const card = el('article', 'rv-dict-card view-pane');
  card.setAttribute('aria-live', 'polite');
  main.append(card);
  shell.append(listPane, main);
  root.append(shell);
  const notebook = createNotebookPopover(backend, store);
  container.replaceChildren(root);

  let packs = new Map<string, DictPack>();
  let loading = true;
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  let selectTimer: ReturnType<typeof setTimeout> | undefined;
  let stars = store.learning.stars(lang);
  let request = 0;
  let indexed: SearchEntry<SourcedEntry>[] = [];
  let matches: SourcedEntry[] = [];
  let shown = 0;
  let selected: SourcedEntry | undefined;
  let desktopEntry: SourcedEntry | undefined;
  let compact: boolean | undefined;
  let detailSheet: SheetHandle | undefined;
  let streamSheet: SheetHandle | undefined;
  const rows = new Map<SourcedEntry, HTMLButtonElement>();

  function addShortcutTitle(button: HTMLButtonElement, hint: string): void {
    const label = button.getAttribute('aria-label') ?? '';
    button.addEventListener('pointerenter', () => {
      const showHint = getComputedStyle(root).getPropertyValue('--rv-dict-key-hints').trim() === '1';
      if (showHint) button.title = [label, hint].filter(Boolean).join(' · ');
    });
    button.addEventListener('pointerleave', () => { button.title = label; });
  }

  function lastReadingPosition(): ReadingPosition | null {
    let latest: ReadingPosition | null = null;
    for (const { courseId } of store.availableCourses()) {
      const position = store.studyProgress.position(courseId);
      if (position && (!latest || position.at > latest.at)) latest = position;
    }
    return latest;
  }

  function resumeReading(): void {
    const position = lastReadingPosition();
    if (position) openStudyAt(context, position);
  }

  function renderResume(): void {
    resume.hidden = !lastReadingPosition();
  }

  function renderHistory() {
    const entries = store.learning.history(lang);
    history.replaceChildren();
    history.hidden = !entries.length;
    if (!entries.length) return;
    history.append(el('span', 'rv-dict-history-label', '最近查过'));
    for (const query of entries) history.append(btn(query, () => {
      searchInput.value = query; rememberSearch(); renderResults(); searchInput.focus();
    }, 'ui-chip'));
    history.append(btn('清空', () => {
      clearTimeout(historyTimer);
      historyTimer = undefined;
      store.learning.clearHistory(lang);
      renderHistory();
    }, 'ui-chip rv-dict-history-clear'));
  }

  function rememberSearch() {
    clearTimeout(historyTimer);
    historyTimer = undefined;
    const query = searchInput.value.trim();
    if (query) store.learning.addHistory(lang, query);
    renderHistory();
  }

  function openStream() {
    const body = el('div', 'view-controls');
    const scope = select('刷词范围');
    for (const [value, label] of [['all', '整本词典'], ['letter', '按字母或起始字'], ['query', '当前搜索结果'], ['stars', '生词星标']] as const) {
      const option = new Option(label, value);
      option.disabled = value === 'query' && !searchInput.value.trim() || value === 'stars' && !stars.size;
      scope.add(option);
    }
    const letter = el('input', 'txt');
    letter.setAttribute('aria-label', '首字母或起始字');
    letter.placeholder = '首字母或起始字';
    const letterField = field('起始字', letter);
    const streamStatus = status('');
    const save = btn('创建或同步卡组', () => {
      const kind = scope.value as DictionaryScope['kind'];
      const value = kind === 'letter' ? normalizeLookup(letter.value) : kind === 'query' ? searchInput.value.trim() : '';
      const range = kind === 'stars' ? sourceEntries(packs, source.value).filter((entry) => stars.has(wordKey(entry.word))).length
        : kind === 'query' ? rankDictionary(indexed, value).length : indexed.length;
      const hasPrefix = kind !== 'letter' || !!value;
      const hasEntries = kind === 'letter' ? sourceEntries(packs, source.value)
        .some((entry) => normalizeLookup(entry.word).startsWith(value)) : range > 0;
      if (!hasPrefix || !hasEntries) { streamStatus.textContent = '此范围暂无词条。'; return; }
      const title = packs.get(source.value)?.title ?? languageName + '词典';
      const deck = store.learning.saveDictionary(lang, title + ' · ' +
        (kind === 'all' ? '全词典' : kind === 'stars' ? '星标' : value),
        { source: source.value, kind, value });
      streamStatus.textContent = '卡组已启用，将按每日新词额度逐批加入。';
      save.replaceWith(btn('前往闪卡开始刷词', () => {
        openDeckNext(deck.id);
        navigate('review');
      }, 'btn-s'));
    }, 'btn-s');
    function syncScope() { letterField.hidden = scope.value !== 'letter'; }
    scope.addEventListener('change', syncScope);
    syncScope();
    body.append(field('范围', scope), letterField, save, streamStatus);
    streamSheet?.close();
    streamSheet = openSheet({ side: 'bottom', title: '用闪卡刷词典', body,
      onClose: () => { streamSheet = undefined; } });
  }

  function buildIndex() {
    indexed = prepareEntries(sourceEntries(packs, source.value));
    stream.disabled = indexed.length === 0;
    renderResults(true);
  }

  async function loadDictionaries() {
    const current = ++request;
    const catalog = await dictionaryCatalog(context, lang, signal);
    if (signal.aborted || current !== request) return;
    const previous = source.value;
    packs = catalog;
    source.replaceChildren(new Option('全部词典包', ''), ...[...packs.values()].map(({ packId, title }) => new Option(title, packId)));
    source.value = packs.has(previous) ? previous : '';
    loading = false;
    buildIndex();
  }

  async function loadExamples(panel: HTMLElement, examples: HTMLElement, entry: SourcedEntry) {
    const list = el('ol', 'rv-dict-example-list');
    const exampleStatus = status('正在已装课程中查找…');
    examples.append(el('h3', 'rv-dict-sec-title', '课程实战例句'), exampleStatus, list);
    for (const course of store.availableCourses()) {
      if (!matchesLanguage(course.targetLang, lang)) continue;
      for (const module of course.modules ?? []) {
        if (signal.aborted || !panel.isConnected) return;
        const data = await store.loadModule(backend, course.courseId, module.id).catch(() => null);
        if (signal.aborted || !panel.isConnected) return;
        for (const scene of data?.scenes ?? []) {
          for (const group of scene.groups) {
            for (const sentence of group.sentences) {
              if (!sentenceContainsEntry(sentence.it, entry)) continue;
              const row = el('li', 'rv-dict-example');
              const play = createPlayButton(audioPlayer,
                rvAudioRequest(sentence.it, course.courseId, audioPath(sentence.audio), lang),
                { className: 'say play', label: '朗读课程例句' });
              const text = el('div', 'rv-dict-example-text');
              const italian = el('p', 'rv-dict-example-it', sentence.it);
              italian.lang = lang;
              text.append(italian, el('p', 'rv-dict-caption', sentence.zh),
                el('small', 'rv-dict-meta', [module.title, scene.title, group.title].filter(Boolean).join(' · ')));
              row.append(play, text);
              list.append(row);
              if (list.childElementCount === 6) { exampleStatus.remove(); return; }
            }
          }
        }
      }
    }
    if (list.childElementCount) exampleStatus.remove();
    else exampleStatus.textContent = '当前已装课程没有匹配例句。';
  }

  function starButton(entry: SourcedEntry, className: string) {
    const key = wordKey(entry.word);
    const star = btn('', () => toggleStar(key), className);
    star.dataset.word = key;
    star.title = '生词星标';
    star.setAttribute('aria-label', '星标 ' + entry.word);
    paintStar(star);
    return star;
  }

  function paintStar(button: HTMLButtonElement) {
    const on = stars.has(button.dataset.word ?? '');
    button.textContent = on ? '★' : '☆';
    button.setAttribute('aria-pressed', String(on));
  }

  function toggleStar(key: string) {
    store.learning.toggleStar(lang, key);
    stars = store.learning.stars(lang);
    if (starredOnly.checked) renderResults(true);
    else for (const button of root.querySelectorAll<HTMLButtonElement>('.rv-dict-star')) paintStar(button);
    for (const button of detailSheet?.body.querySelectorAll<HTMLButtonElement>('.rv-dict-star') ?? []) paintStar(button);
  }

  function posLabel(entry: DictEntry) {
    return entry.pos ? (partsOfSpeech[entry.pos] ?? entry.pos) : '';
  }

  function showPlaceholder() {
    desktopEntry = undefined;
    notebook.close(false);
    const empty = el('div', 'rv-dict-placeholder');
    empty.append(el('span', 'rv-dict-placeholder-mark', '词'),
      el('p', '', loading ? '正在读取词典…' : indexed.length ? '选择词条查看详情' : '暂无可查词条'));
    card.replaceChildren(empty);
  }

  function createEntryPanel(entry: SourcedEntry) {
    const panel = el('div', 'rv-dict-detail');
    const sourceCourseId = entry.sourcePack.courseId;
    const installedCourseId = store.availableCourses()[0]?.courseId;
    const head = el('header', 'rv-dict-card-head');
    const play = createPlayButton(
      audioPlayer, rvAudioRequest(entry.word, sourceCourseId ?? installedCourseId, entry.audio, lang),
      { className: 'say play', label: '朗读 ' + entry.word },
    );
    const titleWrap = el('div', 'rv-dict-title');
    const title = el('h2', 'rv-dict-headword', entry.word);
    title.lang = lang;
    titleWrap.append(title);
    if (entry.ipa) titleWrap.append(el('span', 'rv-dict-ipa', entry.ipa));
    const bookmark = btn('收进本子', async () => {
      bookmark.disabled = true;
      try {
        const ref = vocabularyReference(entry, lang, sourceCourseId ?? installedCourseId);
        if (sourceCourseId && store.availableCourses().some(({ courseId }) => courseId === sourceCourseId)) {
          ref.courseId = sourceCourseId;
          ref.moduleId = 'dict';
        } else await ensureVocabularyCourse(backend, lang);
        if (signal.aborted || !bookmark.isConnected) return;
        await notebook.open(bookmark, {
          label: entry.word, targetLang: lang, reference: ref,
          onChange: (collected) => { bookmark.textContent = collected ? '已收录 · 管理' : '收进本子'; },
        });
      } catch { showToast('学习本暂时无法打开', { kind: 'error' }); }
      finally { bookmark.disabled = false; }
    });
    const tools = el('div', 'rv-dict-card-tools');
    tools.append(starButton(entry, 'btn-s ghost rv-dict-star'), bookmark);
    head.append(play, titleWrap, tools);
    panel.append(head);

    const articleHint = entry.article ?? (lang.startsWith('it') && entry.pos === 'noun'
      ? ({ m: 'il / lo / l’', f: 'la / l’', mp: 'i / gli', fp: 'le' } as Record<string, string>)[entry.gender ?? ''] : undefined);
    const tags = el('div', 'rv-badges rv-dict-tags');
    const pos = posLabel(entry);
    if (pos) tags.append(el('span', 'rv-badge rv-address', pos));
    if (entry.gender) tags.append(el('span', 'rv-badge', genders[entry.gender] ?? entry.gender));
    if (articleHint) tags.append(el('span', 'rv-badge', '冠词 ' + articleHint));
    tags.append(el('span', 'rv-badge rv-dict-source', entry.sourcePack.title));
    panel.append(tags);
    const lemma = entry.formOf ?? entry.lemma;
    if (lemma && wordKey(lemma) !== wordKey(entry.word)) {
      const goToLemma = btn(lemma, () => {
        detailSheet?.close();
        searchInput.value = lemma;
        renderResults();
        searchInput.focus();
      }, 'word-trigger');
      goToLemma.lang = lang;
      const line = el('p', 'rv-dict-meta rv-dict-lemma');
      line.append('原形 → ', goToLemma);
      panel.append(line);
    }
    if (entry.alternativeOf) panel.append(el('p', 'rv-dict-meta', `异体词 ${entry.alternativeOf}`));
    const formDetail = entry.formDescription ?? entry.formDescriptionEn;
    if (formDetail) panel.append(el('p', 'rv-dict-meta', formDetail));

    function addList(heading: string, texts: readonly string[] | undefined, listLang?: string) {
      if (!texts?.length) return;
      const section = el('section', 'rv-dict-sec');
      const list = el('ol', 'rv-dict-glosses');
      if (listLang) list.lang = listLang;
      for (const text of texts) {
        const line = el('li');
        line.append(inlineNote(text));
        list.append(line);
      }
      section.append(el('h3', 'rv-dict-sec-title', heading), list);
      panel.append(section);
    }

    addList('中文释义', entry.zh, 'zh');
    addList('英语释义', entry.en, 'en');
    addList('词形与变位', entry.forms);
    addList('用例', entry.examples);
    if (entry.note) {
      const hint = el('p', 'rv-dict-hint');
      hint.append(inlineNote(entry.note));
      panel.append(hint);
    }
    const examples = el('section', 'rv-dict-sec rv-dict-examples');
    panel.append(examples, createWordNoteEditor(backend, entry.word, lang,
      { isCurrent: () => !signal.aborted && panel.isConnected }));
    return { panel, examples };
  }

  function showDesktopEntry(entry: SourcedEntry): void {
    if (desktopEntry === entry) return;
    desktopEntry = entry;
    notebook.close(false);
    const { panel, examples } = createEntryPanel(entry);
    card.replaceChildren(panel);
    void loadExamples(panel, examples, entry);
  }

  function showFullEntry(entry: SourcedEntry): void {
    detailSheet?.close();
    const { panel, examples } = createEntryPanel(entry);
    detailSheet = openSheet({ side: 'full', title: '词条详情', body: panel, onClose: () => {
      notebook.close(false);
      if (panel.contains(audioPlayer.getPlayback().trigger)) audioPlayer.stop();
      detailSheet = undefined;
    } });
    void loadExamples(panel, examples, entry);
  }

  function selectEntry(entry: SourcedEntry | undefined, options: { record?: boolean; focus?: boolean; reveal?: boolean; debounce?: boolean } = {}) {
    clearTimeout(selectTimer);
    selected = entry;
    if (!entry) { showPlaceholder(); return; }
    if (options.record && historyTimer !== undefined) rememberSearch();
    for (const [item, row] of rows) {
      const on = item === entry;
      row.setAttribute('aria-selected', String(on));
      row.tabIndex = on ? 0 : -1;
    }
    const row = rows.get(entry);
    if (options.focus) {
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    }
    if (layout.compact) {
      if (options.reveal) showFullEntry(entry);
    } else if (options.debounce) {
      selectTimer = setTimeout(() => showDesktopEntry(entry), 160);
    } else showDesktopEntry(entry);
  }

  function createRow(entry: SourcedEntry) {
    const item = el('li', 'rv-dict-row');
    const row = el('button', 'rv-dict-item');
    row.type = 'button';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', 'false');
    row.tabIndex = -1;
    const word = el('strong', 'rv-dict-word', entry.word);
    word.lang = lang;
    const line = el('span', 'rv-dict-item-head');
    line.append(word);
    const pos = posLabel(entry);
    if (pos) line.append(el('small', 'rv-dict-pos', pos));
    row.append(line, el('span', 'rv-dict-caption', entry.zh?.[0] ?? entry.en?.[0] ?? entry.lemma ?? ''));
    row.addEventListener('click', () => selectEntry(entry, { record: true, reveal: true }));
    addShortcutTitle(row, '↑ ↓ 切换词条 · Enter 打开');
    rows.set(entry, row);
    item.append(row, starButton(entry, 'rv-dict-star rv-dict-star-mini'));
    return item;
  }

  function move(delta: number) {
    if (!matches.length) return;
    const index = selected ? matches.indexOf(selected) : -1;
    const target = Math.max(0, Math.min(matches.length - 1, index + delta));
    while (target >= shown) appendPage();
    selectEntry(matches[target], { focus: true });
  }

  function appendPage(focusNewEntry = false) {
    const page = matches.slice(shown, shown + PAGE_SIZE);
    results.append(...page.map(createRow));
    shown += page.length;
    next.hidden = shown >= matches.length;
    if (focusNewEntry && page[0]) selectEntry(page[0], { focus: true });
  }

  function renderResults(keepSelection = false) {
    notebook.close(false);
    rows.clear();
    matches = rankDictionary(indexed, searchInput.value).filter((entry) => !starredOnly.checked || stars.has(wordKey(entry.word)));
    count.textContent = matches.length ? `${searchInput.value.trim() ? '找到' : '共'} ${matches.length.toLocaleString('zh-CN')} 个词条`
      : loading ? '正在读取课程词典…'
        : searchInput.value.trim() ? '没有匹配的词条' : '暂无可查词条';
    results.replaceChildren();
    shown = 0;
    appendPage();
    const keep = keepSelection && selected && matches.includes(selected) ? selected : undefined;
    if (keep) while (!rows.has(keep)) appendPage();
    selectEntry(keep ?? matches[0], { debounce: !!searchInput.value.trim() });
  }

  function syncLayout(): void {
    if (compact === layout.compact) return;
    compact = layout.compact;
    chrome.setTopbar(compact ? { brand: true } : null);
    clearTimeout(selectTimer);
    if (compact) {
      desktopEntry = undefined;
      card.replaceChildren();
      notebook.close(false);
    } else {
      detailSheet?.close();
      selectEntry(selected);
    }
  }

  searchInput.addEventListener('input', () => {
    renderResults();
    clearTimeout(historyTimer);
    historyTimer = setTimeout(rememberSearch, 700);
  });
  searchBox.addEventListener('submit', (event) => {
    event.preventDefault();
    rememberSearch();
    selectEntry(selected ?? matches[0], { reveal: true });
  });
  document.addEventListener('keydown', (event) => {
    if (isShortcutBlocked(event)) return;
    if (event.key === '/') {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if (matches.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' && event.target === document.body && selected) {
      event.preventDefault();
      selectEntry(selected, { record: true, reveal: true });
    }
  }, { signal });
  starredOnly.addEventListener('change', () => renderResults(true));
  source.addEventListener('change', buildIndex);
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.cache.courses !== previous.cache.courses) renderResume();
    if (state.cache.dictPacks !== previous.cache.dictPacks || state.cache.courses !== previous.cache.courses) void loadDictionaries();
  });
  const unsubscribeLayout = layout.subscribe(syncLayout);
  syncLayout();
  renderResume();
  renderHistory();
  buildIndex();
  void loadDictionaries();
  return () => {
    clearTimeout(historyTimer);
    clearTimeout(selectTimer);
    unsubscribe();
    unsubscribeLayout();
    notebook.close(false);
    detailSheet?.close();
    streamSheet?.close();
  };
};
