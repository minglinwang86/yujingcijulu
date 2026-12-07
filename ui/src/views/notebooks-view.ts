/** 学习本列表、条目管理与刷卡入口。 */
import { audioPath, httpAudioUrl } from '../bridge/assets';
import { createPlayButton } from '../components/audio-player';
import type { AudioRequest } from '../components/audio-player';
import { btn, check, el, field, search, select, status, uiSwitch } from '../components/dom';
import { iconButton } from '../components/icons';
import { inlineNote } from '../components/inline-note';
import { openMenu, type MenuHandle, type MenuItem } from '../components/menu';
import { createNotebookPopover } from '../components/notebook-popover';
import { openSheet, type SheetHandle } from '../components/sheet';
import { confirmDialog, showModal, showToast } from '../components/toast';
import type { ViewRenderer } from '../main';
import {
  activateStream, cardInLanguage, currentWordbooks, defaultWordbookSource, ensureVocabularyCourse, notebookDeckId,
  openDeckNext, visibleNotebooks, wordbookReference,
} from '../state/flashcard-decks';
import { STREAM_BOOK_PREFIX } from '../state/learning-preferences';
import type { WordbookEntry } from '../types/content';
import { NOTEBOOK_MODES } from '../types/srs';
import type { Card, CardRef, CardStatus, CardType, Notebook, NotebookMode } from '../types/srs';
import { resolveCardContent } from './review-view';

const modeLabels: Record<NotebookMode, string> = { mixed: '混合本', word: '纯词本', sentence: '句子本' };
const typeLabels: Record<CardType, string> = { word: '单词', sentence: '单句', group: '场景组' };
const statusLabels: Record<CardStatus, string> = {
  new: '新卡', learning: '学习中', review: '待复习', relearning: '重学', graduated: '已毕业',
};
const dueDateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const dueTimeFormatter = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'short' });

/** 到期日的紧凑提示：已到期 / 今天 HH:MM / 完整日期。 */
function dueLabel(dueAt: number, now = Date.now()): { text: string; tone: 'overdue' | 'today' | 'later' } {
  if (dueAt <= now) return { text: '已到期', tone: 'overdue' };
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  if (dueAt <= end.getTime()) return { text: '今天 ' + dueTimeFormatter.format(dueAt), tone: 'today' };
  return { text: '到期 ' + dueDateFormatter.format(dueAt), tone: 'later' };
}
const PAGE_SIZE = 60;

export interface NotebookDisplayItem {
  card: Card;
  italian: string;
  chinese: string;
  title: string;
  audio: AudioRequest | null;
  searchText?: string;
  note?: string;
}

function searchKey(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
}

export function filterNotebookItems<
  T extends Pick<NotebookDisplayItem, 'card' | 'italian' | 'chinese' | 'title' | 'searchText'>
>(items: readonly T[], type: CardType | '', keyword: string): T[] {
  const terms = searchKey(keyword).trim().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (type && item.card.cardType !== type) return false;
    if (!terms.length) return true;
    const text = searchKey([item.italian, item.chinese, item.title, item.card.refId, item.searchText].join(' '));
    return terms.every((term) => text.includes(term));
  });
}

export const renderNotebooksView: ViewRenderer = (container, context) => {
  const { backend, store, signal, audioPlayer, navigate, chrome, layout } = context;
  const lang = store.getState().settings.targetLang;
  const popup = createNotebookPopover(backend, store);
  const root = el('section', 'srs-notebooks');
  const columns = el('div', 'srs-notebook-layout');
  const sidebar = el('aside', 'srs-notebook-sidebar');
  const builtins = el('ul', 'srs-notebook-links');
  const builtinStatus = status('正在读取分级单词本…');
  const custom = el('ul', 'srs-notebook-links');
  const bookStatus = status('正在读取学习本…');
  const pageMenu = menuButton('学习本操作', [{ label: '新建学习本', run: () => bookEditor() }]);
  chrome.setTopbar({ title: '学习本', actions: [pageMenu] });
  const group = (heading: string, ...children: HTMLElement[]) => {
    const section = el('section', 'srs-notebook-group');
    const head = el('header', 'srs-notebook-group-head');
    head.append(el('h2', '', heading));
    section.append(head, ...children);
    return section;
  };
  sidebar.append(
    group('内置分级词本', builtins, builtinStatus),
    group('我的学习本', custom, bookStatus),
  );
  const main = el('section', 'srs-notebook-main');
  const heading = el('header', 'srs-notebook-heading');
  const bookTitle = el('h2', '', '条目');
  const bookInfo = el('p', 'srs-notebook-meta');
  const bookHeader = el('div', 'srs-notebook-heading-text');
  const progress = el('div', 'srs-notebook-progress');
  progress.hidden = true;
  bookHeader.append(bookTitle, bookInfo, progress);
  const actions = el('div', 'btns srs-notebook-actions');
  heading.append(bookHeader, actions);
  const filters = el('div', 'srs-notebook-filters');
  const type = select('筛选卡片类型', [['', '全部'], ...Object.entries(typeLabels)]);
  const keyword = search('搜索目标语或中文');
  filters.append(type, keyword);
  const itemStatus = status('');
  const itemList = el('ul', 'srs-notebook-items');
  itemList.setAttribute('aria-label', '学习本条目');
  const more = btn('显示更多', () => { limit += PAGE_SIZE; renderItems(); });
  main.append(heading, filters, itemStatus, itemList, more);
  columns.append(sidebar);
  root.append(columns);
  container.replaceChildren(root);

  let selected: string | null = null;
  let books: Notebook[] = [];
  let builtinReady = false;
  let listRequest = 0;
  let itemRequest = 0;
  let items: NotebookDisplayItem[] | null = null;
  let error = false;
  let limit = PAGE_SIZE;
  let staging = false;
  let detail: SheetHandle | null = null;
  let menu: { anchor: HTMLElement; handle: MenuHandle } | null = null;
  const removing = new Set<string>();

  const userBook = () => books.find(({ notebookId }) => notebookId === selected);
  const defaultBook = () => currentWordbooks(store).find(({ id }) => id === selected);

  function closeMenu(within?: HTMLElement): void {
    if (!menu || (within && !within.contains(menu.anchor))) return;
    menu.handle.close();
    menu = null;
  }

  function menuButton(label: string, entries: MenuItem[]): HTMLButtonElement {
    const button = iconButton('more', label);
    button.setAttribute('aria-haspopup', 'menu');
    button.addEventListener('click', () => {
      closeMenu();
      menu = { anchor: button, handle: openMenu(button, entries) };
    });
    return button;
  }

  function closeItemUi(): void {
    closeMenu(itemList);
    popup.close(false);
    if (itemList.contains(audioPlayer.getPlayback().trigger)) audioPlayer.stop();
  }

  function openBook(id: string): void {
    selectBook(id);
    if (!layout.compact || detail) return;
    detail = openSheet({
      side: 'full', title: '学习本条目', body: main,
      onClose: () => {
        detail = null;
        closeMenu(actions);
        closeItemUi();
        if (layout.compact && !signal.aborted) {
          sidebar.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
        }
      },
    });
  }

  function syncLayout(): void {
    if (layout.compact) {
      if (!detail) {
        closeMenu(actions);
        closeItemUi();
        main.remove();
      }
    } else {
      detail?.close();
      if (main.parentElement !== columns) columns.append(main);
    }
  }

  function row(id: string, name: string, category: string, count?: number, kind = 'custom') {
    const li = el('li');
    const button = btn('', () => openBook(id), 'srs-notebook-link');
    button.setAttribute('aria-pressed', String(selected === id));
    if (layout.compact) button.setAttribute('aria-haspopup', 'dialog');
    const badge = el('span', 'srs-notebook-badge', category);
    badge.dataset.kind = kind;
    button.append(el('strong', '', name), badge);
    if (count !== undefined) button.append(el('span', 'srs-notebook-count', count + ' 词'));
    li.append(button);
    return li;
  }

  function renderBooks() {
    const defaults = currentWordbooks(store);
    builtins.replaceChildren(...defaults.map(({ book, id }) => row(id, book.title, book.level, book.entries.length, 'builtin')));
    builtinStatus.hidden = defaults.length > 0;
    builtinStatus.textContent = builtinReady ? '当前语言暂无内置分级单词本。' : '正在读取分级单词本…';
    custom.replaceChildren(...books.map((book) => row(book.notebookId, book.name, modeLabels[book.mode], undefined, book.mode)));
  }

  async function loadBooks() {
    const version = ++listRequest;
    try {
      const loaded = await backend.listNotebooks();
      if (signal.aborted || version !== listRequest) return;
      books = visibleNotebooks(store, loaded, lang);
      bookStatus.textContent = books.length ? '' : '当前语言暂无自建学习本。';
      if (!userBook() && !defaultBook()) selectBook(books[0]?.notebookId ?? currentWordbooks(store)[0]?.id ?? null);
      else { renderBooks(); refreshHeading(); }
    } catch {
      if (!signal.aborted && version === listRequest) {
        bookStatus.replaceChildren('学习本读取失败 ', btn('重试', () => void loadBooks()));
      }
    }
  }

  function selectBook(id: string | null) {
    if (selected !== id) {
      selected = id;
      type.value = '';
      keyword.value = '';
      limit = PAGE_SIZE;
    }
    renderBooks();
    refreshHeading();
    void loadItems();
  }

  function refreshHeading() {
    const book = userBook();
    const builtin = defaultBook();
    const id = builtin?.id ?? (book ? notebookDeckId(book.notebookId) : null);
    bookTitle.textContent = builtin?.book.title ?? book?.name ?? '条目';
    const course = book?.courseId && store.getState().cache.courses.get(book.courseId)?.manifest;
    bookInfo.textContent = builtin ? builtin.book.level + ' · ' + builtin.book.description
      : book ? modeLabels[book.mode] + ' · ' + (course ? course.title : '不限课程') : '';
    filters.hidden = !id;
    type.hidden = !book;
    closeMenu(actions);
    actions.replaceChildren();
    renderProgress();
    if (!id) return;
    const enabled = store.learning.isEnabled(id, !builtin);
    const toggle = uiSwitch('推送到闪卡', enabled, async (next) => {
      store.learning.setEnabled(id, next);
      if (!next || !builtin) return;
      staging = true;
      refreshHeading();
      try {
        await activateStream(context, { id, title: builtin.book.title, lang, source: 'wordbook', detail: builtin.book.level },
          () => defaultWordbookSource(store, id), { signal });
      } catch { if (!signal.aborted) showToast('分级单词暂时无法加入队列', { kind: 'error' }); }
      finally { staging = false; }
      if (!signal.aborted) refreshHeading();
    }, staging ? '正在加入…' : '推送到闪卡');
    toggle.disabled = staging;
    actions.append(toggle, btn('开始刷卡', () => { openDeckNext(id); navigate('review'); }, 'btn-s'));
    if (book) actions.append(menuButton('管理此学习本', [
      { label: '新增条目', run: () => itemEditor(book) },
      { label: '重命名', run: () => bookEditor(book) },
      { label: '删除学习本', run: () => void deleteBook(book), danger: true },
    ]));
  }

  function renderProgress() {
    const book = userBook();
    if (!book || items === null || !items.length) { progress.hidden = true; return; }
    const total = items.length;
    const mastered = items.filter(({ card }) => card.status === 'graduated' || card.status === 'review').length;
    const now = Date.now();
    const due = items.filter(({ card }) => card.dueAt !== null && card.dueAt <= now).length;
    const bar = el('span', 'srs-notebook-progress-bar');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', '已掌握 ' + mastered + ' / ' + total);
    bar.style.setProperty('--srs-progress', (100 * mastered / total).toFixed(1) + '%');
    const text = el('span', 'srs-notebook-progress-text', '已掌握 ' + mastered + ' / ' + total);
    if (due) text.append(el('span', 'srs-notebook-due', due + ' 张已到期'));
    progress.replaceChildren(bar, text);
    progress.hidden = false;
  }

  function textBlock(text: string, translation: string, note?: string) {
    const block = el('div', 'srs-notebook-summary');
    const origin = el('p', 'it', text);
    origin.lang = lang;
    block.append(origin);
    const { showChinese, showNotes } = store.getState().settings;
    if (translation && showChinese) block.append(el('p', 'zh', translation));
    if (note && showNotes) {
      const hint = el('p', 'tip');
      hint.append(inlineNote(note));
      block.append(hint);
    }
    return block;
  }

  function renderBuiltin(entry: WordbookEntry) {
    const courses = store.availableCourses();
    const course = courses.find(({ modules }) => modules?.some(({ id }) => id === entry.moduleId)) ?? courses[0];
    const zh = Array.isArray(entry.zh) ? entry.zh.join('；') : entry.zh;
    const block = textBlock(entry.word, zh, entry.note ?? undefined);
    const extra = [entry.ipa, entry.pos].filter(Boolean).join(' · ');
    if (extra) block.append(el('span', 'tip', extra));
    const actions = el('div', 'btns srs-notebook-item-actions');
    const path = audioPath(entry.audio);
    const play = createPlayButton(audioPlayer, {
      text: entry.word, ...(course ? { courseId: course.courseId } : {}),
      relativePath: path, url: path ? httpAudioUrl(path) : null, lang,
    },
      { className: 'say play', label: '朗读 ' + entry.word });
    const copy = btn('收进本子', async () => {
      copy.disabled = true;
      try {
        await ensureVocabularyCourse(backend, lang);
        if (!signal.aborted && copy.isConnected) await popup.open(copy, {
          reference: wordbookReference(entry, lang, course?.courseId), label: entry.word, targetLang: lang,
        });
      } catch { if (!signal.aborted) showToast('学习本暂时无法打开', { kind: 'error' }); }
      finally { copy.disabled = false; }
    });
    actions.append(play, copy);
    const row = el('li', 'srs-notebook-item');
    row.append(block, actions);
    return row;
  }

  function renderItem(book: Notebook, item: NotebookDisplayItem) {
    const { card } = item;
    const row = el('li', 'srs-notebook-item');
    const block = textBlock(item.italian || item.title || card.refId, item.chinese, item.note);
    const meta = el('div', 'srs-notebook-meta');
    const status = el('span', 'srs-notebook-status', statusLabels[card.status]);
    status.dataset.status = card.status;
    meta.append(el('span', 'srs-notebook-badge', typeLabels[card.cardType]), status);
    if (card.dueAt !== null && card.status !== 'graduated') {
      const due = dueLabel(card.dueAt);
      const stamp = el('time', 'srs-notebook-due', due.text);
      stamp.dataset.tone = due.tone;
      stamp.dateTime = new Date(card.dueAt).toISOString();
      stamp.title = dueDateFormatter.format(card.dueAt);
      meta.append(stamp);
    }
    block.append(meta);
    const actions = el('div', 'btns srs-notebook-item-actions');
    if (item.audio) actions.append(createPlayButton(audioPlayer, item.audio, { className: 'say play', label: '朗读' }));
    const entries: MenuItem[] = [
      { label: '移出', run: () => void removeItem(book, card), danger: true },
    ];
    if (card.cardType !== 'group') entries.unshift({ label: '编辑', run: () => itemEditor(book, item) });
    actions.append(menuButton('条目操作', entries));
    row.append(block, actions);
    return row;
  }

  async function removeItem(book: Notebook, card: Card): Promise<void> {
    const key = JSON.stringify([book.notebookId, card.cardId]);
    if (removing.has(key)) return;
    removing.add(key);
    try {
      await backend.removeFromNotebook(book.notebookId, card.cardId);
      store.learning.setItemEdit(book.notebookId, card.cardId, null);
      if (!signal.aborted && selected === book.notebookId) await loadItems();
    } catch { if (!signal.aborted) showToast('移出失败，请重试。', { kind: 'error' }); }
    finally { removing.delete(key); }
  }

  function renderItems() {
    const book = userBook();
    const builtin = defaultBook();
    let message = '';
    let elements: HTMLLIElement[] = [];
    let remaining = 0;
    if (builtin) {
      const term = searchKey(keyword.value).trim();
      const matching = builtin.book.entries.filter((entry) => !term || searchKey(
        [entry.word, entry.lemma, Array.isArray(entry.zh) ? entry.zh.join(' ') : entry.zh].join(' ')).includes(term));
      remaining = matching.length - limit;
      elements = matching.slice(0, limit).map(renderBuiltin);
      if (!matching.length) message = '没有符合当前筛选条件的词条。';
    } else if (!book) message = '新建或选择一个学习本。';
    else if (error) message = '条目读取失败。';
    else if (items === null) message = '正在读取条目…';
    else {
      const matching = filterNotebookItems(items, type.value as CardType | '', keyword.value);
      remaining = matching.length - limit;
      elements = matching.slice(0, limit).map((item) => renderItem(book, item));
      if (!matching.length) message = items.length ? '没有符合当前筛选条件的条目。' : '这个学习本还没有条目。';
    }
    itemStatus.textContent = message;
    itemStatus.hidden = !message;
    if (error) itemStatus.append(' ', btn('重试', () => void loadItems()));
    more.hidden = remaining <= 0;
    closeItemUi();
    itemList.replaceChildren(...elements);
    renderProgress();
  }

  async function loadItems() {
    const version = ++itemRequest;
    const book = userBook();
    items = null;
    error = false;
    renderItems();
    if (!book) return;
    try {
      const cards = (await backend.listNotebookItems(book.notebookId)).filter((card) => cardInLanguage(store, card, lang));
      const resolved = await Promise.all(cards.map(async (card): Promise<NotebookDisplayItem> => {
        const content = await resolveCardContent(card, context).catch(() => ({
          title: card.refId, italian: '', chinese: '', audio: null,
        }));
        const edited = store.learning.itemEdit(book.notebookId, card.cardId);
        return edited ? { card, ...content, italian: edited.text, chinese: edited.translation, note: edited.note,
          audio: edited.text === content.italian ? content.audio : { text: edited.text, lang } }
          : { card, ...content };
      }));
      if (signal.aborted || version !== itemRequest) return;
      items = resolved;
    } catch {
      if (signal.aborted || version !== itemRequest) return;
      error = true;
    }
    renderItems();
  }

  function openEditor(title: string, fields: HTMLElement[], operation: () => Promise<void>) {
    const form = el('form', 'srs-settings-form');
    const status = el('p', 'form-error');
    status.setAttribute('role', 'alert');
    const save = el('button', 'btn-s', '保存');
    save.type = 'submit';
    form.append(...fields, save, status);
    const modal = showModal({ title, body: form });
    const close = () => modal.close();
    signal.addEventListener('abort', close, { once: true });
    void modal.closed.then(() => signal.removeEventListener('abort', close));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try { await operation(); modal.close(); }
      catch (error) { status.textContent = error instanceof Error ? error.message : '保存失败，请重试。'; }
      finally { save.disabled = false; }
    });
  }

  function bookEditor(book?: Notebook) {
    const name = el('input', 'txt');
    name.required = true;
    name.value = book?.name ?? '';
    const mode = select('模式');
    mode.replaceChildren(...NOTEBOOK_MODES.map((value) => new Option(modeLabels[value], value)));
    const currentCourse = store.availableCourses().find(({ courseId }) => courseId === store.getState().activeCourseId)
      ?? store.availableCourses()[0];
    const scope = check('限定当前课程', false);
    scope.disabled = !currentCourse;
    const fields = [field('名称', name)];
    if (!book) fields.push(field('模式', mode), field(
      currentCourse ? '限定课程（' + currentCourse.title + '）' : '限定课程', scope));
    openEditor(book ? '重命名学习本' : '新建学习本', fields, async () => {
      const title = name.value.trim();
      if (!title || title.startsWith(STREAM_BOOK_PREFIX)) throw new Error('请输入有效的学习本名称。');
      if (book) store.learning.updateBook(book.notebookId, { title });
      else {
        const created = await backend.createNotebook(title, mode.value as NotebookMode, scope.checked ? currentCourse?.courseId ?? null : null);
        store.learning.updateBook(created.notebookId, { lang });
        selected = created.notebookId;
      }
      await loadBooks();
      if (!signal.aborted) selectBook(selected);
    });
  }

  async function deleteBook(book: Notebook) {
    const accepted = await confirmDialog({ title: '删除学习本', message: '删除「' + book.name + '」？其他本子中的卡片和评分将保留。',
      confirmLabel: '删除学习本' });
    if (!accepted || signal.aborted) return;
    store.learning.updateBook(book.notebookId, { deleted: true });
    store.learning.setEnabled(notebookDeckId(book.notebookId), false);
    detail?.close();
    await loadBooks();
  }

  function itemEditor(book: Notebook, item?: NotebookDisplayItem) {
    const cardType = select('类型');
    const modes = item ? [item.card.cardType] : book.mode === 'mixed' ? ['word', 'sentence'] as const : [book.mode];
    for (const mode of modes) cardType.add(new Option(typeLabels[mode], mode));
    const text = el('input', 'txt'); text.required = true; text.value = item?.italian ?? '';
    const translation = el('textarea', 'note-ta'); translation.value = item?.chinese ?? '';
    const note = el('textarea', 'note-ta'); note.value = item?.note ?? '';
    const fields = [field('目标语', text), field('中文释义', translation), field('备注', note)];
    if (!item) fields.unshift(field('类型', cardType));
    openEditor(item ? '编辑条目' : '新增条目', fields, async () => {
      const edited = { text: text.value.trim(), translation: translation.value.trim(), note: note.value.trim() };
      if (!edited.text) throw new Error('请输入目标语文本。');
      if (item) store.learning.setItemEdit(book.notebookId, item.card.cardId, edited);
      else {
        const courseId = book.courseId ?? await ensureVocabularyCourse(backend, lang);
        const type = cardType.value === 'sentence' ? 'sentence' : 'word';
        const reference: CardRef = { courseId, moduleId: 'notebook', cardType: type, refId: crypto.randomUUID(),
          meta: { targetLang: lang, it: edited.text, zh: edited.translation, note: edited.note } };
        await backend.addToNotebook(book.notebookId, reference, Date.now());
      }
      if (!signal.aborted && selected === book.notebookId) await loadItems();
    });
  }

  function resetPage() { limit = PAGE_SIZE; renderItems(); }
  keyword.addEventListener('input', resetPage);
  type.addEventListener('change', resetPage);
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.cache.courses !== previous.cache.courses) void loadBooks();
    if (state.cache.wordbookPacks !== previous.cache.wordbookPacks) {
      renderBooks();
      if (!selected) selectBook(currentWordbooks(store)[0]?.id ?? null);
    }
    if (state.settings.showChinese !== previous.settings.showChinese || state.settings.showNotes !== previous.settings.showNotes) {
      renderItems();
    }
  });
  const unsubscribeLayout = layout.subscribe(() => { syncLayout(); renderBooks(); });
  signal.addEventListener('abort', () => {
    unsubscribe();
    unsubscribeLayout();
    closeMenu();
    closeItemUi();
    detail?.close();
  }, { once: true });
  window.addEventListener('itpk:srs-backup-restored', () => { void loadBooks(); void loadItems(); }, { signal });
  void store.loadWordbooks(backend, lang).catch(() => undefined).finally(() => {
    if (signal.aborted) return;
    builtinReady = true;
    renderBooks();
    if (!selected) selectBook(currentWordbooks(store)[0]?.id ?? null);
  });
  syncLayout();
  selectBook(null);
  void loadBooks();
};
