/** Grammar catalog, chapter reader, and linked listening examples. */
import { audioPath, isRecord } from '../bridge/assets';
import { createPlayButton } from '../components/audio-player';
import { showToast } from '../components/toast';
import type { ViewRenderer } from '../main';
import { moduleCacheKey } from '../state/store';
import type { GrammarBook, GrammarChapter, GrammarExample } from '../types/content';
import { LEGACY_COURSE_ID } from '../types/srs';
import type { ChapterState, LinkedSentence } from '../types/srs';
import { btn, check, el, field, search, select, status } from '../components/dom';
import { iconButton } from '../components/icons';
import { openSheet } from '../components/sheet';
import type { SheetHandle } from '../components/sheet';
import { rvAudioRequest } from './courses-view';
import { revealTocLocation, tocNode, tocTrigger } from './study-view';

const levels = ['A1', 'A2', 'B1', 'B2'];
const categories = [
  ['morphology', '词法'], ['verbs_tenses', '动词时态'], ['verbs_moods', '语式与语态'],
  ['pronouns_preps', '代词与介词'], ['syntax_clauses', '句法与从句'], ['pragmatics', '敬称与语域'],
] as const;
const builtInBookId = 'it_grammar_a1_b2_v1';

interface ChapterFilters {
  level?: string;
  category?: string;
  query?: string;
  onlyUnstudied?: boolean;
}

function searchableText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(searchableText).join(' ');
  if (isRecord(value)) return searchableText(Object.values(value));
  return '';
}

function searchKey(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
}

/** Intersect the two catalog dimensions, reading state, and all search terms. */
export function filterGrammarChapters(
  chapters: readonly GrammarChapter[],
  { level, category, query = '', onlyUnstudied }: ChapterFilters = {},
  studiedIds: ReadonlySet<string> = new Set(),
): GrammarChapter[] {
  const terms = searchKey(query).trim().split(/\s+/).filter(Boolean);
  return chapters.filter((chapter) => {
    if (level && level !== 'all' && chapter.level !== level) return false;
    if (category && category !== 'all' && chapter.category !== category) return false;
    if (onlyUnstudied && studiedIds.has(chapter.id)) return false;
    if (!terms.length) return true;
    const content = searchKey(searchableText(chapter));
    return terms.every((term) => content.includes(term));
  }).sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
}

function link(label: string, href: string): HTMLAnchorElement | null {
  try {
    const url = new URL(href);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const anchor = el('a', '', label);
    anchor.href = url.href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  } catch {
    return null;
  }
}

// The bundled book uses Markdown. Build the supported structures as DOM nodes so
// imported books can share the reader without injecting HTML or unsafe links.
function inline(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const pattern = /\x60([^\x60]+)\x60|\*\*(.+?)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    fragment.append(text.slice(offset, match.index));
    const [full, code, strong, emphasis, label, href] = match;
    if (code !== undefined) fragment.append(el('code', '', code));
    else if (strong !== undefined || emphasis !== undefined) {
      const decorated = el(strong !== undefined ? 'strong' : 'em');
      decorated.append(inline(strong ?? emphasis ?? ''));
      fragment.append(decorated);
    } else fragment.append(link(label ?? '', href ?? '') ?? full);
    offset = match.index + full.length;
  }
  fragment.append(text.slice(offset));
  return fragment;
}

function paragraph(text: string): HTMLParagraphElement {
  const element = el('p');
  element.append(inline(text));
  return element;
}

function grammarTable(headers: readonly string[], rows: readonly (readonly string[])[]): HTMLElement {
  const wrapper = el('div', 'rv-table-scroll');
  wrapper.tabIndex = 0;
  wrapper.setAttribute('role', 'region');
  wrapper.setAttribute('aria-label', '语法对照表');
  const table = el('table', 'rv-grammar-table');
  const heading = table.createTHead().insertRow();
  for (const value of headers) {
    const cell = el('th');
    cell.scope = 'col';
    cell.append(inline(value));
    heading.append(cell);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().append(inline(value));
  }
  wrapper.append(table);
  return wrapper;
}

const listItem = /^(\s*)([-*+]|\d+\.)\s+(.+)$/;

function markdownList(lines: readonly string[], start: number, depth: number, numbered: boolean) {
  const list = el(numbered ? 'ol' : 'ul');
  let next = start;
  while (next < lines.length) {
    const match = listItem.exec(lines[next] ?? '');
    if (!match || match[1]?.length !== depth || Boolean(match[2]?.endsWith('.')) !== numbered) break;
    const item = el('li');
    item.append(inline(match[3] ?? ''));
    next++;
    const nested = listItem.exec(lines[next] ?? '');
    const nestedDepth = nested?.[1]?.length ?? 0;
    if (nested && nestedDepth > depth) {
      const child = markdownList(lines, next, nestedDepth, Boolean(nested[2]?.endsWith('.')));
      item.append(child.element);
      next = child.next;
    }
    list.append(item);
  }
  return { element: list, next };
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
}

function markdownBody(text: string, hasExamples: boolean): DocumentFragment {
  const body = document.createDocumentFragment();
  const lines = text.split(/\r?\n/);
  let index = 0;
  while (index < lines.length) {
    const raw = lines[index++] ?? '';
    const line = raw.trim();
    if (!line) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const title = heading[2] ?? '';
      if (hasExamples && title.startsWith('实战例句精选（共 10 句｜默认课程例句优先')) break;
      const element = el((heading[1]?.length ?? 0) > 3 ? 'h4' : 'h3');
      element.append(inline(title));
      body.append(element);
    } else if (line.startsWith('|') && (lines[index] ?? '').trim().startsWith('|')
      && tableCells(lines[index] ?? '').every((cell) => /^:?-{3,}:?$/.test(cell))) {
      index++;
      const rows: string[][] = [];
      while ((lines[index] ?? '').trim().startsWith('|')) rows.push(tableCells(lines[index++] ?? ''));
      body.append(grammarTable(tableCells(line), rows));
    } else if (line.startsWith('> ')) {
      const quote = el('blockquote', line.startsWith('> **英语心法**') ? 'rv-grammar-bridge' : 'rv-grammar-pitfall');
      quote.append(paragraph(line.slice(2)));
      body.append(quote);
    } else if (/^-{3,}$/.test(line)) {
      body.append(el('hr'));
    } else {
      const item = listItem.exec(raw);
      if (item) {
        const list = markdownList(lines, index - 1, item[1]?.length ?? 0, Boolean(item[2]?.endsWith('.')));
        body.append(list.element);
        index = list.next;
      } else {
        const element = paragraph(line);
        if (line.startsWith('**留学生避坑**')) element.classList.add('rv-grammar-pitfall');
        body.append(element);
      }
    }
  }
  return body;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function renderSection(section: unknown): HTMLElement | null {
  if (!isRecord(section)) return null;
  const title = typeof section.title === 'string' ? section.title : '';
  switch (section.type) {
    case 'prose':
      return typeof section.text === 'string' ? paragraph(section.text) : null;
    case 'pitfall': {
      if (typeof section.text !== 'string') return null;
      const aside = el('aside', 'rv-grammar-pitfall');
      if (title) aside.append(el('h3', '', title));
      aside.append(paragraph(section.text));
      return aside;
    }
    case 'table':
      if (!Array.isArray(section.headers) || !Array.isArray(section.rows)) return null;
      return grammarTable(section.headers.filter(isString), section.rows
        .filter(Array.isArray).map((cells: unknown[]) => cells.filter(isString)));
    case 'list': {
      if (!Array.isArray(section.items)) return null;
      const block = el('div');
      if (title) block.append(el('h3', '', title));
      const list = el(section.ordered === true ? 'ol' : 'ul');
      for (const value of section.items.filter(isString)) {
        const item = el('li');
        item.append(inline(value));
        list.append(item);
      }
      block.append(list);
      return block;
    }
    default:
      return null;
  }
}

function chapterContent(chapter: GrammarChapter): HTMLElement {
  const body = el('div', 'rv-grammar-body');
  if (chapter.englishBridge) {
    const bridge = el('aside', 'rv-grammar-bridge');
    bridge.append(el('h3', '', '英语对比'), paragraph(chapter.englishBridge));
    body.append(bridge);
  }
  if (chapter.sections?.length) {
    for (const section of chapter.sections) {
      const element = renderSection(section);
      if (element) body.append(element);
    }
  } else if (chapter.markdown) {
    const hasExamples = Boolean(chapter.examples?.length || chapter.courseExamples?.length);
    body.append(markdownBody(chapter.markdown, hasExamples));
  }
  return body;
}

interface ExampleLine {
  it: string;
  zh: string;
  note?: string;
  courseId?: string;
  path?: string | null;
  sourceLabel: string;
}

function sentenceKey(text: string): string {
  return text.trim().normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'")
    .replace(/[.!?…]+$/u, '').replace(/\s+/g, ' ').trim();
}

function exampleAudio(example: GrammarExample): string | null {
  const asset = 'audio' in example ? example.audio : null;
  return example.audioRel || (typeof asset === 'string' ? asset : null);
}

function chapterTags(chapter: GrammarChapter): string[] {
  const tags = chapter.grammarTags?.length ? chapter.grammarTags : [chapter.id];
  // The grammar book uses dotted IDs and the course modules use underscores.
  return [...new Set(tags.flatMap((tag) => {
    const aliases = /^([abc][1-2])[._](\d+)$/i.exec(tag);
    return aliases ? [tag, aliases.slice(1).join('_'), aliases.slice(1).join('.')] : [tag];
  }))];
}

interface BookReading {
  book: GrammarBook;
  states: Map<string, ChapterState>;
  marking: Set<string>;
  saving: Set<string>;
  loading: boolean;
}

export const renderGrammarView: ViewRenderer = (container, { backend, store, signal, audioPlayer, layout, chrome, openSettings }) => {
  const page = el('section', 'rv-grammar');
  const bookPicker = select('语法书');
  const levelPicker = select('等级', [['all', '全部'], ...levels.map((level) => [level, level] as const)]);
  const categoryPicker = select('功能体系');
  const query = search('搜索标题、规则或例句');
  const unstudied = check('仅看未学', false);
  const progress = status('');
  const head = el('div', 'toc-head rv-grammar-toc-head');
  head.append(field('语法书', bookPicker), field('等级', levelPicker),
    field('功能体系', categoryPicker), query, field('仅看未学', unstudied), progress);

  const readingLayout = el('div', 'rv-grammar-layout');
  const sidebar = el('aside', 'toc-sidebar');
  const directory = el('div', 'toc');
  const chapterList = el('nav', 'toc-tree');
  chapterList.setAttribute('aria-label', '语法章节目录');
  directory.append(head, chapterList);
  sidebar.append(directory);
  const reader = el('article', 'rv-grammar-reader view-pane');
  reader.setAttribute('aria-label', '语法章节正文');
  readingLayout.append(sidebar, reader);
  page.append(readingLayout);
  container.replaceChildren(page);

  const location = tocTrigger('章节目录', () => openDirectory());
  const directoryButton = iconButton('menu', '章节目录');
  directoryButton.setAttribute('aria-haspopup', 'dialog');
  directoryButton.addEventListener('click', () => openDirectory());
  const searchButton = iconButton('search', '搜索语法书');
  searchButton.addEventListener('click', () => openDirectory(true));
  let sheet: SheetHandle | undefined;

  function syncTopbar(chapter?: GrammarChapter) {
    const title = chapter ? [chapter.level, chapter.title ?? chapter.id].filter(Boolean).join(' · ') : '语法书';
    location.button.title = title;
    location.button.setAttribute('aria-label', '目录 · ' + title);
    location.title.textContent = title;
    chrome.setTopbar({
      ...(layout.compact ? { title: location.button } : {}),
      actions: [...(!layout.wide && !layout.compact ? [directoryButton] : []), searchButton],
    });
  }

  function openDirectory(focusSearch = false) {
    if (layout.wide) {
      if (focusSearch) query.focus({ preventScroll: true });
      return;
    }
    if (sheet) return;
    sheet = openSheet({
      side: 'left', title: '章节目录', body: directory,
      onClose: () => { sheet = undefined; sidebar.append(directory); },
    });
    requestAnimationFrame(() => {
      if (!sheet || signal.aborted) return;
      if (focusSearch) query.focus({ preventScroll: true });
      else revealTocLocation(directory.parentElement, chapterList.querySelector('[aria-current]'));
    });
  }

  const bookStates = new WeakMap<GrammarBook, BookReading>();
  const drafts = new Map<string, string>();
  const expanded = new Map<string, boolean>();
  let reading: BookReading | undefined;
  let chapterId: string | undefined;
  let chapterControls: (() => void) | undefined;
  let refreshExamples: (() => void) | undefined;
  let examplesRequest = 0;

  function categoryLabel(id: string): string {
    return reading?.book.categories?.find((category) => category.id === id)?.label
      ?? categories.find(([key]) => key === id)?.[1] ?? id;
  }

  function showExamples(host: HTMLElement, book: GrammarBook, chapter: GrammarChapter) {
    const request = ++examplesRequest;
    const { activeCourseId, cache } = store.getState();
    const activeCourse = activeCourseId ? cache.courses.get(activeCourseId)?.manifest : undefined;
    const baseCourse = book.bookId === builtInBookId ? LEGACY_COURSE_ID : activeCourse?.courseId;
    const embedded: ExampleLine[] = [];
    for (const example of [...chapter.examples ?? [], ...chapter.courseExamples ?? []]) {
      if (!example.it?.trim()) continue;
      const path = exampleAudio(example);
      const courseId = example.source === 'course' || path ? baseCourse : undefined;
      const sourceLabel = courseId === activeCourseId ? '当前课程' : courseId ? '课程精选' : '语法书';
      embedded.push({
        it: example.it, zh: example.zh, path, sourceLabel,
        ...(courseId ? { courseId } : {}), ...(example.note ? { note: example.note } : {}),
      });
    }

    function draw(current: LinkedSentence[], others: LinkedSentence[]) {
      const byText = new Map(current.map((sentence) => [sentenceKey(sentence.it), sentence]));
      const unique = new Map<string, ExampleLine>();
      for (const example of embedded) {
        const key = sentenceKey(example.it);
        const match = byText.get(key);
        const item: ExampleLine = match ? { ...example, sourceLabel: '当前课程' } : example;
        if (match?.audio) {
          item.courseId = match.courseId;
          item.path = match.audio;
        }
        const previous = unique.get(key);
        if (!previous || (!previous.path && item.path)) unique.set(key, item);
      }
      const lines = [...unique.values()].slice(0, 10);
      const seen = new Set(lines.map(({ it }) => sentenceKey(it)));
      for (const sentences of [current, others]) {
        let added = 0;
        for (const sentence of sentences) {
          const key = sentenceKey(sentence.it);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          lines.push({
            it: sentence.it, zh: sentence.zh, courseId: sentence.courseId, path: sentence.audio ?? null,
            sourceLabel: sentence.courseId === activeCourseId ? '当前课程'
              : cache.courses.get(sentence.courseId)?.manifest.title ?? '关联课程',
          });
          if (++added === 6) break;
        }
      }
      if (!lines.length) {
        host.replaceChildren(status('本章暂无配套例句。'));
        return;
      }
      const list = el('ol', 'rv-grammar-examples');
      for (const example of lines) {
        const row = el('li', 'rv-grammar-example');
        const text = el('div', 'rv-grammar-example-text');
        const italian = el('p', 'it', example.it);
        italian.lang = 'it';
        const source = el('span', 'rv-badge rv-grammar-source', example.sourceLabel);
        if (example.sourceLabel === '当前课程') source.dataset.current = 'true';
        text.append(italian, el('p', 'zh', example.zh), source);
        if (example.note) text.append(el('p', 'tip', example.note));
        const language = (example.courseId ? cache.courses.get(example.courseId)?.manifest.targetLang : undefined)
          ?? book.targetLang ?? store.getState().settings.targetLang;
        row.append(createPlayButton(audioPlayer, rvAudioRequest(example.it, example.courseId, example.path, language),
          { className: 'play say', label: `朗读 ${example.it}` }), text);
        list.append(row);
      }
      host.replaceChildren(list);
    }

    const tags = chapterTags(chapter);
    const cached: LinkedSentence[] = [];
    if (activeCourse) {
      const { courseId } = activeCourse;
      const wanted = new Set(tags);
      const embeddedText = new Set(embedded.map(({ it }) => sentenceKey(it)));
      for (const { id: moduleId } of activeCourse.modules ?? []) {
        const module = cache.modules.get(moduleCacheKey(courseId, moduleId));
        for (const scene of module?.scenes ?? []) {
          for (const group of scene.groups) {
            for (const sentence of group.sentences) {
              const { id: sentenceId, it, zh, grammarTags = [] } = sentence;
              if (!grammarTags.some((tag) => wanted.has(tag)) && !embeddedText.has(sentenceKey(it))) continue;
              const audio = audioPath(sentence.audio);
              cached.push({ courseId, moduleId, sceneId: scene.id, groupId: group.id, sentenceId, it, zh,
                grammarTags, ...(audio ? { audio } : {}) });
            }
          }
        }
      }
    }
    draw(cached, []);
    const current = activeCourse ? backend.findLinkedSentences(activeCourse.courseId, tags, 30) : Promise.resolve([]);
    const others = store.availableCourses().map(({ courseId }) => courseId).filter((courseId) => courseId !== activeCourseId);
    // Keep each request bounded so one large installed catalog cannot crowd out the others.
    void Promise.allSettled([current, ...others.map((id) => backend.findLinkedSentences(id, tags, 12))])
      .then(([active, ...extra]) => {
        if (signal.aborted || !host.isConnected || request !== examplesRequest) return;
        const activeLines = active?.status === 'fulfilled' ? active.value : [];
        const extraLines = extra.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
        if (activeLines.length || extraLines.length) draw([...activeLines, ...cached], extraLines);
      });
  }

  function renderChapter(selected: BookReading, chapter: GrammarChapter) {
    const { book, states } = selected;
    const draftKey = JSON.stringify([book.bookId, chapter.id]);
    const heading = el('header', 'rv-chapter-heading');
    const badges = el('div', 'rv-badges');
    if (chapter.level) badges.append(el('span', 'rv-badge rv-grammar-level', chapter.level));
    if (chapter.category) badges.append(el('span', 'rv-badge rv-grammar-category', categoryLabel(chapter.category)));
    const title = el('h2', '', chapter.title ?? chapter.id);
    title.tabIndex = -1;
    heading.append(badges, title);
    if (chapter.summary) heading.append(paragraph(chapter.summary));

    const mark = btn('标记已学完', async () => {
      const state = states.get(chapter.id);
      if (!state || selected.marking.has(chapter.id)) return;
      selected.marking.add(chapter.id);
      mark.disabled = true;
      try {
        await backend.setChapterStudied(book.bookId, chapter.id, !state.studied);
        const updated = states.get(chapter.id) ?? state;
        states.set(chapter.id, { ...updated, studied: !state.studied });
      } catch {
        if (!signal.aborted) showToast('学习进度保存失败，请重试。', { kind: 'error' });
      } finally {
        selected.marking.delete(chapter.id);
        if (!signal.aborted && reading === selected) renderSelection();
      }
    });
    const retry = btn('重试读取进度', () => void loadStates(selected));
    const actions = el('div', 'btns');
    actions.append(mark, retry);
    heading.append(actions);

    const notePanel = el('details', 'rv-grammar-note');
    const noteForm = el('form');
    const notes = el('textarea', 'note-ta');
    notes.rows = 3;
    notes.setAttribute('aria-label', '本章个人笔记');
    notes.value = drafts.get(draftKey) ?? states.get(chapter.id)?.userNote ?? '';
    notes.addEventListener('input', () => drafts.set(draftKey, notes.value));
    const noteActions = el('div', 'btns');
    const saved = status('');
    const save = el('button', 'btn-s ghost', '保存笔记');
    save.type = 'submit';
    noteForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (selected.saving.has(chapter.id) || save.disabled) return;
      selected.saving.add(chapter.id);
      save.disabled = true;
      saved.textContent = '';
      const note = notes.value;
      try {
        await backend.saveChapterNote(book.bookId, chapter.id, note);
        const state = states.get(chapter.id);
        if (state) states.set(chapter.id, { ...state, userNote: note });
        if (drafts.get(draftKey) === note) drafts.delete(draftKey);
        saved.textContent = notes.value === note ? '已保存' : '有未保存的修改';
      } catch {
        saved.textContent = '保存失败，请重试';
      } finally {
        selected.saving.delete(chapter.id);
        if (!signal.aborted && reading === selected) chapterControls?.();
      }
    });
    noteActions.append(save, saved);
    noteForm.append(notes, noteActions);
    notePanel.append(el('summary', '', '个人笔记'), noteForm);

    const examples = el('section', 'rv-chapter-listening');
    const examplesHost = el('div');
    examples.append(el('h3', 'rv-chapter-listening-title', '经典例句与当前课程实战例句'), examplesHost);
    reader.replaceChildren(heading, notePanel, chapterContent(chapter));

    const references = (chapter.references ?? []).flatMap((reference) => {
      const anchor = link(reference.label, reference.url);
      if (!anchor) return [];
      const item = el('li');
      item.append(anchor);
      return [item];
    });
    if (references.length) {
      const section = el('section', 'rv-grammar-refs');
      const list = el('ul');
      list.append(...references);
      section.append(el('h3', '', '参考资料'), list);
      reader.append(section);
    }
    reader.append(examples);
    chapterControls = () => {
      const state = states.get(chapter.id);
      mark.disabled = !state || selected.marking.has(chapter.id);
      mark.textContent = state?.studied ? '已学完 · 撤销标记' : '标记已学完';
      mark.setAttribute('aria-pressed', String(state?.studied === true));
      retry.hidden = state !== undefined || selected.loading;
      notes.disabled = !state;
      save.disabled = !state || selected.saving.has(chapter.id);
      if (!drafts.has(draftKey)) notes.value = state?.userNote ?? '';
    };
    refreshExamples = () => showExamples(examplesHost, book, chapter);
    chapterControls();
    refreshExamples();
  }

  function renderSelection(target?: string) {
    const selected = reading;
    if (!selected) return;
    const { book, states } = selected;
    const studied = new Set([...states].filter(([, state]) => state.studied).map(([id]) => id));
    progress.textContent = `已学 ${studied.size}/${book.chapters.length} 章`;
    if (selected.loading) progress.textContent += ' · 正在读取进度';
    else if (states.size < book.chapters.length) progress.textContent += ' · 部分进度读取失败';
    const visible = filterGrammarChapters(book.chapters, {
      level: levelPicker.value, category: categoryPicker.value, query: query.value, onlyUnstudied: unstudied.checked,
    }, studied);
    const chapter = visible.find((item) => item.id === (target ?? chapterId)) ?? visible[0];
    const changed = chapterId !== chapter?.id || !chapterControls;
    chapterId = chapter?.id;
    const levelLabels: Record<string, string> = {
      A1: 'A1 · 入门', A2: 'A2 · 基础', B1: 'B1 · 进阶', B2: 'B2 · 高级',
    };
    const grouped = new Map<string, Map<string, GrammarChapter[]>>();
    for (const item of visible) {
      const level = item.level?.toUpperCase() ?? '';
      const category = item.category ?? '';
      let sections = grouped.get(level);
      if (!sections) {
        sections = new Map();
        grouped.set(level, sections);
      }
      const items = sections.get(category) ?? [];
      items.push(item);
      sections.set(category, items);
    }
    const autoExpand = Boolean(query.value.trim()) || levelPicker.value !== 'all';
    function branch(label: string, key: string, count: string, open: boolean) {
      const node = tocNode(label, undefined, true);
      node.badge.textContent = count;
      node.setOpen(open || expanded.get(key) === true);
      node.toggle.addEventListener('click', () => expanded.set(key, !node.children.hidden));
      return node;
    }
    const sections = [...grouped].map(([level, categoriesInLevel]) => {
      const entries = [...categoriesInLevel.values()].flat();
      const done = entries.filter(({ id }) => studied.has(id)).length;
      const levelNode = branch(levelLabels[level] ?? (level || '其他章节'),
        JSON.stringify([book.bookId, level]), done + '/' + entries.length,
        autoExpand || entries.some(({ id }) => id === chapterId) || (grouped.size === 1 && !expanded.has(JSON.stringify([book.bookId, level]))));
      for (const [category, items] of categoriesInLevel) {
        const categoryKey = JSON.stringify([book.bookId, level, category]);
        const categoryDone = items.filter(({ id }) => studied.has(id)).length;
        const categoryNode = branch(category ? categoryLabel(category) : '通用', categoryKey,
          categoryDone + '/' + items.length, autoExpand || items.some(({ id }) => id === chapterId)
            || (categoriesInLevel.size === 1 && !expanded.has(categoryKey)));
        for (const item of items) {
          const label = item.title ?? item.id;
          const link = btn(label, () => openChapter(item.id), 'toc-label toc-leaf');
          link.title = label;
          if (studied.has(item.id)) {
            link.append(el('span', 'toc-done', '✓'));
            link.setAttribute('aria-label', label + ' · 已学');
          }
          if (item === chapter) link.setAttribute('aria-current', 'location');
          categoryNode.children.append(link);
        }
        levelNode.children.append(categoryNode.branch);
      }
      return levelNode.branch;
    });
    chapterList.replaceChildren(...sections);
    if (changed) syncTopbar(chapter);
    if (!chapter) {
      chapterControls = refreshExamples = undefined;
      reader.replaceChildren(status('没有符合筛选条件的章节。'));
      return;
    }
    if (changed) {
      try { store.studyProgress.saveGrammarChapter(book.bookId, chapter.id); }
      catch { showToast('阅读章节保存失败', { kind: 'error' }); }
      renderChapter(selected, chapter);
    } else chapterControls?.();
    renderPager(visible, chapter);
  }

  function openChapter(id: string) {
    sheet?.close();
    renderSelection(id);
    reader.scrollIntoView({ block: 'start' });
    reader.querySelector<HTMLElement>('.rv-chapter-heading h2')?.focus({ preventScroll: true });
    if (layout.wide) revealTocLocation(sidebar, chapterList.querySelector('[aria-current]'));
  }

  /** 章末翻页：按当前筛选结果的顺序前后跳章，像实体书一样连续读下去。 */
  function renderPager(visible: readonly GrammarChapter[], chapter: GrammarChapter) {
    reader.querySelector(':scope > .rv-chapter-pager')?.remove();
    const index = visible.indexOf(chapter);
    const before = visible[index - 1];
    const after = visible[index + 1];
    if (!before && !after) return;
    const pager = el('nav', 'rv-chapter-pager');
    pager.setAttribute('aria-label', '章节翻页');
    for (const [target, direction, label] of [[before, 'prev', '上一章'], [after, 'next', '下一章']] as const) {
      if (!target) { pager.append(el('span', 'rv-pager-gap')); continue; }
      const button = btn('', () => openChapter(target.id), 'rv-pager-link rv-pager-' + direction);
      button.append(el('small', '', (direction === 'prev' ? '‹ ' : '') + label + (direction === 'next' ? ' ›' : '')),
        el('span', '', target.title ?? target.id));
      pager.append(button);
    }
    reader.append(pager);
  }

  async function loadStates(selected: BookReading) {
    if (selected.loading) return;
    selected.loading = true;
    if (reading === selected) renderSelection();
    const missing = selected.book.chapters.filter(({ id }) => !selected.states.has(id));
    const results = await Promise.allSettled(missing.map(({ id }) => backend.getChapterState(selected.book.bookId, id)));
    for (const [index, result] of results.entries()) {
      const chapter = missing[index];
      if (chapter && result.status === 'fulfilled') selected.states.set(chapter.id, result.value);
    }
    selected.loading = false;
    if (!signal.aborted && reading === selected) renderSelection();
  }

  function selectBook(book?: GrammarBook) {
    if (reading?.book === book && book) return;
    chapterId = undefined;
    chapterControls = refreshExamples = undefined;
    if (!book) {
      reading = undefined;
      readingLayout.hidden = true;
      page.querySelector('.rv-grammar-empty')?.remove();
      const empty = el('div', 'rv-grammar-empty view-empty');
      empty.append(status('当前语言暂无语法书。'), btn('导入语法书', () => openSettings('packs')));
      page.append(empty);
      syncTopbar();
      return;
    }
    readingLayout.hidden = false;
    page.querySelector('.rv-grammar-empty')?.remove();
    const extra = (book.categories ?? []).filter(({ id }) => !categories.some(([key]) => key === id));
    const previousCategory = categoryPicker.value;
    categoryPicker.replaceChildren(new Option('全部', 'all'),
      ...categories.map(([id, label]) => new Option(label, id)),
      ...extra.map(({ label, id }) => new Option(label, id)));
    categoryPicker.value = [...categoryPicker.options].some(({ value }) => value === previousCategory) ? previousCategory : 'all';
    reading = bookStates.get(book);
    if (!reading) {
      reading = { book, states: new Map(), marking: new Set(), saving: new Set(), loading: false };
      bookStates.set(book, reading);
    }
    chapterId = store.studyProgress.lastGrammarChapter(book.bookId) ?? undefined;
    if (reading.states.size < book.chapters.length && !reading.loading) void loadStates(reading);
    else renderSelection();
  }

  function populateBooks() {
    const { cache, activeCourseId } = store.getState();
    const preferred = activeCourseId ? cache.courses.get(activeCourseId)?.manifest.grammarBookId : undefined;
    const books = store.availableGrammarBooks();
    const current = books.find(({ bookId }) => bookId === reading?.book.bookId)
      ?? books.find(({ bookId }) => bookId === preferred) ?? books[0];
    bookPicker.replaceChildren(...books.map((book) => new Option(book.title || book.bookId, book.bookId)));
    if (current) bookPicker.value = current.bookId;
    location.button.disabled = directoryButton.disabled = searchButton.disabled = !current;
    selectBook(current);
  }

  bookPicker.addEventListener('change', () => {
    levelPicker.value = categoryPicker.value = 'all';
    query.value = '';
    unstudied.checked = false;
    selectBook(store.getState().cache.grammarBooks.get(bookPicker.value)?.manifest);
    if (layout.wide) revealTocLocation(sidebar, chapterList.querySelector('[aria-current]'));
  });
  for (const control of [levelPicker, categoryPicker, unstudied]) {
    control.addEventListener('change', () => renderSelection());
  }
  query.addEventListener('input', () => renderSelection());
  const unsubscribe = store.subscribe((state, previous) => {
    if (signal.aborted) return;
    if (state.cache.grammarBooks !== previous.cache.grammarBooks) populateBooks();
    if (state.activeCourseId !== previous.activeCourseId || state.cache.courses !== previous.cache.courses) refreshExamples?.();
  });
  populateBooks();
  const unsubscribeLayout = layout.subscribe(() => {
    if (layout.wide) sheet?.close();
    syncTopbar(reading?.book.chapters.find(({ id }) => id === chapterId));
    if (layout.wide) revealTocLocation(sidebar, chapterList.querySelector('[aria-current]'));
  });
  if (layout.wide) revealTocLocation(sidebar, chapterList.querySelector('[aria-current]'));
  return () => { unsubscribe(); unsubscribeLayout(); };
};

