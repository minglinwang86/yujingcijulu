/** 精读、场景导航和逐句播放。目录行由精读与语法书共用。 */
import { audioPath } from '../bridge/assets';
import type { StudyBackend } from '../bridge/backend';
import { createPlayButton } from '../components/audio-player';
import { createBreakdownPanel } from '../components/breakdown-panel';
import { btn, el, field, isShortcutBlocked, search, segmented, select, status } from '../components/dom';
import { icon, iconButton } from '../components/icons';
import { inlineNote } from '../components/inline-note';
import { openMenu } from '../components/menu';
import { createNotebookPopover } from '../components/notebook-popover';
import { settingControl } from '../components/setting-controls';
import { openSheet } from '../components/sheet';
import type { SheetHandle } from '../components/sheet';
import { confirmDialog, showToast } from '../components/toast';
import { createWordPopover, renderWords, splitTokens } from '../components/word-popover';
import type { WordContext, WordToken } from '../components/word-popover';
import type { ViewRenderer } from '../main';
import { courseDeckId, importCourseGroups, openDeckNext } from '../state/flashcard-decks';
import { tocNodeOpen } from '../state/language';
import { AUDIO_RATES, AUDIO_VOLUME_STEP } from '../state/store';
import type { AudioRate, UiSettings } from '../state/store';
import { studyProgressKey } from '../state/study-progress';
import type { ReadingPosition, StudyProgressEntry } from '../state/study-progress';
import type { CourseManifest, GroupData, ModuleData, SceneData, SentenceData, VocabRow } from '../types/content';
import { sentenceRef } from '../types/srs';
import type { IndexedSentenceInput } from '../types/srs';
import { rvAudioRequest } from './courses-view';

export type ItalianToken = WordToken;

export function splitItalianTokens(text: string): ItalianToken[] {
  return splitTokens(text, 'it-IT');
}

let tocId = 0;

/** 目录的导航与折叠各有一个按钮，避免点击标题时同时折叠。 */
export function tocNode(title: string, action?: () => void, expandable = false) {
  const branch = el('div', 'toc-node');
  const row = el('div', 'toc-row');
  const label = action ? btn(title, action, 'toc-label') : el('span', 'toc-label', title);
  label.title = title;
  const badge = el('span', 'toc-progress');
  const children = el('div', 'toc-children');
  children.id = 'reading-toc-' + ++tocId;
  const toggle = iconButton('chevron', '展开 ' + title);
  toggle.classList.add('toc-toggle');
  toggle.setAttribute('aria-controls', children.id);
  toggle.hidden = !expandable;
  const setOpen = (open: boolean) => {
    children.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = (open ? '折叠 ' : '展开 ') + title;
    toggle.setAttribute('aria-label', toggle.title);
  };
  toggle.addEventListener('click', () => setOpen(children.hidden));
  if (!action) label.addEventListener('click', () => toggle.click());
  setOpen(false);
  row.append(toggle, label, badge);
  if (!action) row.dataset.heading = '';
  branch.append(row, children);
  return { branch, row, label, badge, children, toggle, setOpen };
}

/** Keep the location in view inside the tree without scrolling the document. */
export function revealTocLocation(scroller: HTMLElement | null, node: HTMLElement | null) {
  if (!scroller || !node?.getClientRects().length) return;
  const box = scroller.getBoundingClientRect();
  const top = scroller.querySelector('.toc-head')?.getBoundingClientRect().bottom ?? box.top;
  const rect = node.getBoundingClientRect();
  if (rect.top < top || rect.bottom > box.bottom) {
    scroller.scrollTop += rect.top - top - (box.bottom - top) / 3;
  }
}

export function tocTrigger(label: string, open: () => void) {
  const button = btn('', open, 'toc-trigger');
  const title = el('span', 'toc-trigger-title', label);
  const arrow = el('span', 'toc-trigger-arrow', '▾');
  arrow.setAttribute('aria-hidden', 'true');
  button.append(icon('menu'), title, arrow);
  button.setAttribute('aria-haspopup', 'dialog');
  return { button, title };
}

const posLabels = { noun: '名词', verb: '动词', adj: '形容词', other: '其他词与短语' } as const;

function vocabTerm(row: VocabRow): string {
  if (!row.article || row.term !== row.lemma) return row.term;
  return row.article + (/['’]$/.test(row.article) ? '' : ' ') + row.term;
}

function searchable(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('’', "'");
}

function sentenceMatches(sentence: SentenceData, query: string): boolean {
  const parts = [sentence.id, sentence.it, sentence.zh, sentence.tip, sentence.note, sentence.q,
    ...(sentence.grammarTags ?? []), ...(sentence.breakdown ?? sentence.grammar_breakdown ?? []).flatMap(({ text, note }) => [text, note])];
  return parts.some((part) => part && searchable(part).includes(query));
}

interface ModuleSession { course: CourseManifest; moduleId: string; data: ModuleData }
const indexing = new WeakMap<StudyBackend, WeakMap<ModuleData, Promise<number>>>();

function indexModule(backend: StudyBackend, { course, moduleId, data }: ModuleSession): Promise<number> {
  let modules = indexing.get(backend);
  if (!modules) indexing.set(backend, modules = new WeakMap());
  const cached = modules.get(data);
  if (cached) return cached;
  const sentences = data.scenes.flatMap((scene) => scene.groups.flatMap((group) => group.sentences.map((sentence) => ({
    moduleId, sceneId: scene.id, groupId: group.id, sentenceId: sentence.id, it: sentence.it, zh: sentence.zh,
    grammarTags: sentence.grammarTags ?? [], audio: audioPath(sentence.audio),
  } satisfies IndexedSentenceInput))));
  const request = backend.indexCourseSentences(course.courseId, moduleId, sentences);
  modules.set(data, request);
  void request.catch(() => modules.delete(data));
  return request;
}

type Scope = 'scene' | 'module' | 'course';
const scopes = [['scene', '当前场景'], ['module', '当前模块'], ['course', '整门课程']] as const;
const displayKeys = ['showChinese', 'showNotes', 'breakdownDefaultOpen', 'vocabCollapsed', 'cardDensity'] as const;

interface FocusItem {
  card: HTMLElement;
  play: HTMLButtonElement;
  panel: ReturnType<typeof createBreakdownPanel>;
  sceneId: string;
  groupId: string;
  sentence: SentenceData;
}

export const renderStudyView: ViewRenderer = (container, context) => {
  const { backend, store, audioPlayer, navigate, signal, layout, chrome, back } = context;
  const page = el('div', 'st-reader');
  const searchRow = el('div', 'st-search');
  const queryInput = search('搜索本模块例句或核心词');
  const closeSearchButton = iconButton('close', '关闭搜索');
  searchRow.append(queryInput, closeSearchButton);
  searchRow.hidden = true;

  const reading = el('div', 'st-layout');
  const sidebar = el('aside', 'toc-sidebar');
  const directory = el('div', 'toc');
  const directoryHead = el('div', 'toc-head');
  const courses = select('课程');
  const levelOptions = [['1', '1'], ['2', '2'], ['3', '3']] as const;
  const tocLevels = segmented('目录展开层级', levelOptions, levelValue(), (value) => {
    updateSettings({ tocExpandLevel: value === '1' ? 1 : value === '2' ? 2 : 3 });
    tocLevels.setValue(levelValue());
  });
  directoryHead.append(courses, field('展开层级', tocLevels, 'toc-levels'));
  const sceneLinks = el('nav', 'toc-tree');
  sceneLinks.setAttribute('aria-label', '精读目录');
  directory.append(directoryHead, sceneLinks);
  sidebar.append(directory);
  const content = el('div', 'st-content view-content');
  reading.append(sidebar, content);

  const searchButton = iconButton('search', '搜索本模块');
  searchButton.setAttribute('aria-expanded', 'false');
  const moreButton = iconButton('more', '精读操作');
  const directoryButton = iconButton('menu', '精读目录');
  directoryButton.setAttribute('aria-haspopup', 'dialog');
  const location = tocTrigger('目录', openDirectory);
  searchButton.addEventListener('click', toggleSearch);
  moreButton.addEventListener('click', openActions);
  directoryButton.addEventListener('click', () => openDirectory());

  const player = el('section', 'st-player');
  player.setAttribute('aria-label', '精读播控条');
  const previousScene = transportButton('prev-scene', '«', '上一场景', () => void stepScene(-1));
  const previous = transportButton('prev', '‹', '上一句', () => void stepSentence(-1), '↑ / K');
  const toggle = transportButton('toggle', '', '播放', togglePlayback);
  toggle.classList.add('st-player-main');
  const next = transportButton('next', '›', '下一句', () => void stepSentence(1), '↓ / J');
  const nextScene = transportButton('next-scene', '»', '下一场景', () => void stepScene(1));
  const now = el('span', 'st-player-now');
  const nowId = el('code');
  const nowText = el('span');
  now.append(nowId, ' ', nowText);
  const loopButton = transportButton('loop', 'L', '单句循环', () => setLoop(!loop), 'L');
  const rate = select('语速', AUDIO_RATES.map((item) => [String(item), item === 1 ? '1.0x' : item + 'x']));
  rate.classList.add('st-player-rate');
  rate.addEventListener('change', () => {
    updateSettings({ audioRate: Number(rate.value) as AudioRate });
    syncPlayer();
  });
  const volumeControl = el('span', 'st-player-vol');
  const volumeButton = iconButton('volume', '音量');
  const volume = volumeSlider();
  volumeControl.append(volumeButton, volume);
  volumeButton.addEventListener('click', () => {
    if (layout.wide) updateSettings({ audioMuted: !store.getState().settings.audioMuted });
    else openVolumeMenu(volumeButton);
  });
  const collapse = iconButton('close', '收起播控条');
  collapse.dataset.act = 'collapse';
  collapse.addEventListener('click', () => {
    collapsed = true;
    syncPlayer();
    fab.focus({ preventScroll: true });
  });
  const fab = iconButton('play', '展开播控条');
  fab.classList.add('st-player-fab');
  fab.addEventListener('click', () => {
    collapsed = false;
    syncPlayer();
    toggle.focus({ preventScroll: true });
  });
  player.append(previousScene, previous, toggle, next, nextScene, now, loopButton, rate, volumeControl, collapse);
  page.append(searchRow, reading, player, fab);
  container.replaceChildren(page);

  const notebook = createNotebookPopover(backend, store);
  const words = createWordPopover({ backend, audioPlayer, notebookPopover: notebook });
  const progressStore = store.studyProgress;
  let progress = progressStore.snapshot();
  let course: CourseManifest | undefined;
  let courseReady = store.getState().cache.courses.size > 0;
  let catalogRendered = false;
  let session: ModuleSession | undefined;
  let activeScene: string | undefined;
  let directorySheet: SheetHandle | undefined;
  let releaseSearch: (() => void) | undefined;
  let dismissRestore: (() => void) | undefined;
  let navigation = 0;
  let loop = false;
  let collapsed = false;
  let focused: FocusItem | undefined;
  let playingCard: HTMLElement | null = null;
  let items: FocusItem[] = [];
  let scrollTimer: number | undefined;
  let programmaticY = window.scrollY;
  const groups = new Map<string, HTMLElement>();
  const moduleData = new Map<string, ModuleData>();
  const moduleNodes = new Map<string, ReturnType<typeof tocNode>>();
  const sceneNodes = new Map<string, ReturnType<typeof tocNode>>();
  const groupLinks = new Map<string, HTMLButtonElement>();
  const outlineBadges: (() => void)[] = [];
  const visibleCards = new Set<Element>();
  const contentsObserver = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && content.contains(target)) visibleCards.add(target);
      else visibleCards.delete(target);
    }
  });
  const outlineObserver = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!(target instanceof HTMLElement) || !isIntersecting) continue;
      const moduleId = target.dataset.module;
      const node = moduleId ? moduleNodes.get(moduleId) : undefined;
      if (moduleId && node && !node.children.hidden) void loadOutline(moduleId, node);
    }
  });

  function levelValue(): (typeof levelOptions)[number][0] {
    const { tocExpandLevel } = store.getState().settings;
    return tocExpandLevel === 1 ? '1' : tocExpandLevel === 2 ? '2' : '3';
  }

  function updateSettings(patch: Partial<UiSettings>) {
    try { store.updateSettings(patch); }
    catch { showToast('设置保存失败', { kind: 'error' }); }
  }

  function transportButton(act: string, text: string, label: string, run: () => void, shortcut?: string) {
    const button = btn(text, run, 'st-player-key');
    button.dataset.act = act;
    button.setAttribute('aria-label', label);
    button.title = label;
    if (shortcut) button.dataset.shortcut = shortcut;
    return button;
  }

  function volumeSlider() {
    const slider = el('input', 'st-volume-slider');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = String(AUDIO_VOLUME_STEP * 100);
    slider.setAttribute('aria-label', '音量');
    slider.value = String(Math.round(store.getState().settings.audioVolume * 100));
    slider.addEventListener('input', () => audioPlayer.setVolume(Number(slider.value) / 100));
    slider.addEventListener('change', () => {
      updateSettings({ audioVolume: Number(slider.value) / 100 });
      const { audioVolume } = store.getState().settings;
      audioPlayer.setVolume(audioVolume);
      slider.value = String(Math.round(audioVolume * 100));
    });
    return slider;
  }

  function openVolumeMenu(anchor: HTMLElement) {
    const mute = iconButton('volume', '静音');
    const sync = () => {
      const { audioMuted } = store.getState().settings;
      mute.title = audioMuted ? '取消静音' : '静音';
      mute.setAttribute('aria-label', mute.title);
      mute.setAttribute('aria-pressed', String(audioMuted));
      mute.replaceChildren(icon(audioMuted ? 'muted' : 'volume'));
    };
    mute.addEventListener('click', () => {
      updateSettings({ audioMuted: !store.getState().settings.audioMuted });
      sync();
    });
    sync();
    const row = el('div', 'st-volume-menu');
    row.append(mute, volumeSlider());
    openMenu(anchor, [{ node: row }], '音量');
  }

  function syncPlayer() {
    const settings = store.getState().settings;
    const playback = audioPlayer.getPlayback();
    const active = Boolean(focused && playback.trigger === focused.play);
    const playing = active && playback.status !== 'idle' && playback.status !== 'paused';
    const state = playing ? 'playing' : active && playback.status === 'paused' ? 'paused' : 'idle';
    player.dataset.state = state;
    player.dataset.mode = settings.readerBar === 'extended' ? 'extended' : 'basic';
    player.hidden = !focused || settings.readerBar === 'hidden' || (collapsed && !layout.compact);
    fab.hidden = !focused || settings.readerBar === 'hidden' || !collapsed || layout.compact;
    toggle.replaceChildren(icon(playing ? 'pause' : 'play'));
    const label = playing ? '暂停' : state === 'paused' ? '继续播放' : '播放';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    nowId.textContent = focused?.sentence.id ?? '';
    nowText.textContent = focused?.sentence.it ?? '';
    nowText.lang = course?.targetLang ?? settings.targetLang;
    now.title = nowText.textContent;
    loopButton.setAttribute('aria-pressed', String(loop));
    rate.value = String(settings.audioRate);
    volume.value = String(Math.round(settings.audioVolume * 100));
    volumeButton.replaceChildren(icon(settings.audioMuted ? 'muted' : 'volume'));
    const volumeLabel = layout.wide ? (settings.audioMuted ? '取消静音' : '静音') : '音量';
    volumeButton.title = volumeLabel;
    volumeButton.setAttribute('aria-label', volumeLabel);
    if (layout.wide) volumeButton.setAttribute('aria-pressed', String(settings.audioMuted));
    else volumeButton.removeAttribute('aria-pressed');
    previous.disabled = !focused;
    next.disabled = !focused;
    previousScene.disabled = !sceneDestination(-1);
    nextScene.disabled = !sceneDestination(1);
  }

  function setLoop(value: boolean) {
    loop = value;
    if (focused && audioPlayer.getPlayback().trigger === focused.play) audioPlayer.setLoop?.(value);
    syncPlayer();
  }

  function togglePlayback() {
    if (!focused) return;
    const state = audioPlayer.getPlayback();
    if (state.trigger !== focused.play) focused.play.click();
    else if (state.status === 'paused') void audioPlayer.resume?.();
    else if (state.status === 'loading') audioPlayer.stop();
    else if (audioPlayer.pause) audioPlayer.pause();
    else audioPlayer.stop();
  }

  function syncTopbar() {
    const module = orderedModules().find(({ id }) => id === session?.moduleId);
    const scene = session?.data.scenes.find(({ id }) => id === activeScene);
    const title = [module?.title, scene?.title].filter(Boolean).join(' · ') || course?.title || '精读目录';
    location.title.textContent = title;
    location.button.title = title;
    location.button.setAttribute('aria-label', '目录 · ' + title);
    chrome.setTopbar({
      ...(layout.compact ? { title: location.button } : {}),
      actions: [...(!layout.compact && !layout.wide ? [directoryButton] : []), searchButton, moreButton],
    });
  }

  function openActions() {
    openMenu(moreButton, [
      { label: 'Aa 显示', run: () => openMenu(moreButton,
        displayKeys.map((key) => ({ node: settingControl(store, key) })), 'Aa 显示') },
      { label: '播放设置', run: () => openMenu(moreButton, [
        { toggle: true, label: '单句循环', checked: loop, onChange: setLoop },
        ...(['autoReadOnStep', 'audioRate', 'audioVolume', 'readerBar'] as const)
          .map((key) => ({ node: settingControl(store, key) })),
      ], '播放设置') },
      { label: '切换课程', run: () => openDirectory(true) },
      { label: '同步到闪卡', disabled: !session, run: () => openScope('migrate') },
      { label: '重置精读进度', disabled: !session, run: () => openScope('reset') },
    ]);
  }

  function toggleSearch() {
    if (!searchRow.hidden) {
      closeSearch();
      return;
    }
    searchRow.hidden = false;
    searchButton.setAttribute('aria-expanded', 'true');
    releaseSearch = back.push({ id: 'study-search', close: closeSearch });
    queryInput.focus();
  }

  function closeSearch() {
    releaseSearch?.();
    releaseSearch = undefined;
    searchRow.hidden = true;
    searchButton.setAttribute('aria-expanded', 'false');
    if (signal.aborted) return;
    const query = queryInput.value;
    queryInput.value = '';
    if (query) {
      const item = focused;
      renderScene();
      const prior = item && items.find((entry) => entry.sceneId === item.sceneId && entry.sentence.id === item.sentence.id);
      if (prior) scrollTo(prior.card, 'nearest');
      else scrollTo(content);
    }
    searchButton.focus({ preventScroll: true });
  }

  function clearContent() {
    window.clearTimeout(scrollTimer);
    contentsObserver?.disconnect();
    visibleCards.clear();
    audioPlayer.stop();
    if (!words.pinned) words.close(false);
    notebook.close(false);
    for (const { panel } of items) panel.destroy();
    items = [];
    groups.clear();
    focused = undefined;
  }

  function saveLocation(sceneId: string, item?: FocusItem, groupId?: string) {
    if (!session) return;
    const position: ReadingPosition = {
      courseId: session.course.courseId, moduleId: session.moduleId, sceneId, at: Date.now(),
      ...(item ? { groupId: item.groupId, sentenceId: item.sentence.id } : groupId ? { groupId } : {}),
    };
    const previousPosition = progressStore.position(position.courseId);
    if (previousPosition?.moduleId === position.moduleId && previousPosition.sceneId === position.sceneId
      && previousPosition.groupId === position.groupId && previousPosition.sentenceId === position.sentenceId) return;
    try { progressStore.savePosition(position); }
    catch { showToast('阅读位置保存失败', { kind: 'error' }); }
  }

  function selectFocus(item: FocusItem | undefined, save = true) {
    focused?.card.removeAttribute('data-focused');
    focused = item;
    focused?.card.setAttribute('data-focused', '');
    if (item && save) {
      window.clearTimeout(scrollTimer);
      if (activeScene !== item.sceneId) {
        activeScene = item.sceneId;
        store.setActiveScene(activeScene);
        syncTopbar();
      }
      saveLocation(item.sceneId, item);
      updateOutlineLocation();
    }
    syncPlayer();
  }

  function scrollTo(target: HTMLElement, block: ScrollLogicalPosition = 'start') {
    window.clearTimeout(scrollTimer);
    target.scrollIntoView({ behavior: 'instant', block });
    programmaticY = window.scrollY;
  }

  function onScroll() {
    window.clearTimeout(scrollTimer);
    if (programmaticY === window.scrollY || !items.length) return;
    programmaticY = NaN;
    scrollTimer = window.setTimeout(saveVisibleLocation, 600);
  }

  function saveVisibleLocation() {
    if (signal.aborted || document.documentElement.dataset.overlay === 'modal') return;
    const top = searchRow.hidden
      ? document.querySelector('.app-bar')?.getBoundingClientRect().bottom ?? 0
      : searchRow.getBoundingClientRect().bottom;
    const navigationTop = layout.compact
      ? document.querySelector('.app-nav')?.getBoundingClientRect().top ?? window.innerHeight
      : window.innerHeight;
    const bottom = player.hidden ? navigationTop : player.getBoundingClientRect().top;
    const item = items.find(({ card }) => {
      if (contentsObserver && !visibleCards.has(card)) return false;
      const rect = card.getBoundingClientRect();
      return rect.bottom > top && rect.top < bottom;
    });
    if (item) saveLocation(item.sceneId, item);
  }

  function wordContext(current: ModuleSession, scene: SceneData): Omit<WordContext, 'word'> {
    const dict = store.getState().cache.courseDicts.get(current.course.courseId);
    return {
      courseId: current.course.courseId, moduleId: current.moduleId, targetLang: current.course.targetLang,
      vocabulary: scene.vocab, ...(dict !== undefined ? { dictionary: dict } : {}),
      dictionaryPacks: store.availableDictPacks(),
    };
  }

  function openWord(anchor: HTMLElement, word: WordContext) {
    if (words.element.hidden) notebook.close(false);
    return words.open(anchor, word);
  }

  function renderVocab(current: ModuleSession, scene: SceneData, rows: VocabRow[]) {
    const block = el('details', 'st-vocab');
    block.open = !store.getState().settings.vocabCollapsed;
    const summary = el('summary', '', '高频核心词');
    summary.append(el('small', 'rv-muted', String(rows.length)));
    const columns = el('div', 'st-vocab-groups');
    block.append(summary, columns);
    block.addEventListener('toggle', () => {
      if (block.isConnected && block.open === store.getState().settings.vocabCollapsed) {
        updateSettings({ vocabCollapsed: !block.open });
        block.open = !store.getState().settings.vocabCollapsed;
      }
    });
    const byPart: Record<keyof typeof posLabels, VocabRow[]> = { noun: [], verb: [], adj: [], other: [] };
    for (const row of rows) {
      const part = row.pos === 'noun' || row.pos === 'verb' || row.pos === 'adj' ? row.pos : 'other';
      byPart[part].push(row);
    }
    for (const part of Object.keys(byPart) as (keyof typeof byPart)[]) {
      if (!byPart[part].length) continue;
      const section = el('section', 'st-vocab-group');
      const list = el('ul');
      for (const row of byPart[part]) {
        const term = vocabTerm(row);
        const say = typeof row.audio === 'object' && row.audio?.say ? row.audio.say : term;
        const request = rvAudioRequest(say, current.course.courseId, audioPath(row.audio), current.course.targetLang);
        const play = createPlayButton(audioPlayer, request,
          { className: 'play', label: '朗读 ' + term, onPlay: () => audioPlayer.setLoop?.(false) });
        const info = el('div', 'st-vocab-info');
        const word = btn(term, () => void openWord(word, { ...wordContext(current, scene), word: row.lemma || term }), 'word-trigger');
        word.lang = current.course.targetLang;
        word.setAttribute('aria-haspopup', 'dialog');
        info.append(word);
        if (row.posRaw) info.append(el('small', 'rv-muted', row.posRaw));
        if (row.zh) info.append(el('span', 'zh st-zh', row.zh));
        if (row.tip) {
          const note = el('span', 'tip st-note');
          note.append(inlineNote(row.tip));
          info.append(note);
        }
        const item = el('li');
        item.append(play, info);
        list.append(item);
      }
      section.append(el('h3', '', posLabels[part]), list);
      columns.append(section);
    }
    return block;
  }

  function renderSentence(current: ModuleSession, scene: SceneData, group: GroupData, sentence: SentenceData) {
    const card = el('article', 'sc');
    card.dataset.sid = sentence.id;
    const panel = createBreakdownPanel(store);
    panel.setSentence({ id: sentence.id, breakdown: sentence.breakdown ?? sentence.grammar_breakdown ?? null });
    panel.toggleButton.className = 'sc-more cbtn more';

    const mark = iconButton('bookmark', '收进本子');
    mark.classList.add('sc-mark');
    mark.setAttribute('aria-pressed', 'false');
    mark.addEventListener('click', () => {
      if (!words.pinned) words.close(false);
      void notebook.open(mark, {
        label: sentence.it, targetLang: current.course.targetLang,
        reference: {
          courseId: current.course.courseId, moduleId: current.moduleId, cardType: 'sentence',
          refId: sentenceRef(current.moduleId, sentence.id),
          meta: { it: sentence.it, zh: sentence.zh, title: group.title, sceneId: scene.id, audio: audioPath(sentence.audio) },
        },
        onChange: (collected) => mark.setAttribute('aria-pressed', String(collected)),
      });
    });

    const count = el('time', 'sc-count');
    const progressKey = studyProgressKey(current.course.courseId, current.moduleId, sentence.id);
    function refreshCount(entry?: StudyProgressEntry) {
      count.hidden = !entry;
      if (!entry) return;
      const date = new Date(entry.lastAt);
      count.textContent = '×' + entry.count;
      count.dateTime = date.toISOString();
      count.title = '最近跟读 ' + date.toLocaleString('zh-CN');
      count.setAttribute('aria-label', '跟读 ' + entry.count + ' 次，' + count.title);
    }
    refreshCount(progress[progressKey]);

    const meta = el('span', 'sc-meta');
    meta.append(el('code', '', sentence.id));
    if (sentence.role) {
      const speak = sentence.role === 'speak';
      const role = el('span', speak ? 'sc-speak' : 'sc-listen', speak ? '说' : '听');
      if (sentence.roleRaw) role.title = sentence.roleRaw;
      meta.append(role);
    }
    const address = sentence.addressRaw || sentence.address;
    if (address) meta.append(el('span', 'sc-address', address === 'generic' ? '通用' : address));
    meta.append(count);

    const main = el('div', 'sc-main');
    const say = typeof sentence.audio === 'object' && sentence.audio?.say ? sentence.audio.say : sentence.it;
    const play = createPlayButton(audioPlayer,
      rvAudioRequest(say, current.course.courseId, audioPath(sentence.audio), current.course.targetLang), {
        className: 'sc-play play', label: '朗读 ' + sentence.id,
        onPlay: () => {
          selectFocus(item);
          audioPlayer.setLoop?.(loop);
          try {
            const entry = progressStore.record(current.course.courseId, current.moduleId, sentence.id);
            progress[progressKey] = entry;
            refreshCount(entry);
            for (const update of outlineBadges) update();
          } catch { showToast('跟读次数保存失败', { kind: 'error' }); }
        },
      });
    const item: FocusItem = { card, play, panel, sceneId: scene.id, groupId: group.id, sentence };
    items.push(item);
    const text = el('p', 'sc-it it');
    text.lang = current.course.targetLang;
    renderWords(text, sentence.it, {
      ...wordContext(current, scene),
      popover: { open: (anchor, word) => openWord(anchor, { ...wordContext(current, scene), word: word.word ?? '' }) },
    });
    main.append(play, text);
    card.append(main);
    if (sentence.zh) card.append(el('p', 'sc-zh zh st-zh', sentence.zh));
    const note = sentence.tip || sentence.note;
    if (note) {
      const explanation = el('p', 'sc-tip tip st-note');
      explanation.append(inlineNote(note));
      card.append(explanation);
    }
    const foot = el('footer', 'sc-foot');
    foot.append(panel.toggleButton, meta, mark);
    card.append(foot, panel.element);
    return card;
  }

  function sceneHeading(current: ModuleSession, scene: SceneData, showIntro: boolean) {
    const heading = el('header', 'st-scene');
    const line = el('div', 'st-scene-title');
    const name = scene.title.startsWith(scene.id) || !/^\d+(?:\.\d+)+$/.test(scene.id)
      ? scene.title : scene.id + ' ' + scene.title;
    line.append(el('h2', '', name));
    const flags = [scene.flags?.priority ? '优先' : '', scene.flags?.optional ? '选学' : ''].filter(Boolean);
    if (flags.length) line.append(el('small', 'rv-muted', flags.join(' / ')));
    heading.append(line);
    if (scene.titleIt) {
      const subtitle = el('p', 'st-scene-it', scene.titleIt);
      subtitle.lang = current.course.targetLang;
      subtitle.title = scene.titleIt;
      heading.append(subtitle);
    }
    if (showIntro && scene.intro) {
      const intro = el('p', 'st-intro st-note');
      intro.append(inlineNote(scene.intro));
      const expand = btn('展开', () => {
        const open = intro.toggleAttribute('data-expanded');
        expand.setAttribute('aria-expanded', String(open));
        expand.textContent = open ? '收起' : '展开';
        measureIntro();
      }, 'st-intro-action st-note');
      expand.setAttribute('aria-expanded', 'false');
      expand.hidden = true;
      heading.append(intro, expand);
    }
    return heading;
  }

  function measureIntro() {
    for (const intro of content.querySelectorAll<HTMLElement>('.st-intro')) {
      const action = intro.nextElementSibling;
      if (!(action instanceof HTMLButtonElement)) continue;
      const lines = Number.parseFloat(getComputedStyle(intro).lineHeight);
      action.hidden = intro.scrollHeight <= Math.ceil(lines * 2);
    }
  }

  function renderScene() {
    const current = session;
    if (!current || signal.aborted) return;
    const previousFocus = focused;
    clearContent();
    const query = searchable(queryInput.value.trim());
    const sections = current.data.scenes.flatMap((scene) => {
      if (!query && scene.id !== activeScene) return [];
      const vocab = query ? scene.vocab.filter((row) =>
        [row.term, row.lemma, row.zh, row.tip].some((text) => text && searchable(text).includes(query))) : scene.vocab;
      const blocks = scene.groups.flatMap((group) => {
        const match = !query || searchable([scene.id, scene.title, scene.titleIt, group.title].join(' ')).includes(query);
        const sentences = match ? group.sentences : group.sentences.filter((sentence) => sentenceMatches(sentence, query));
        if (!sentences.length) return [];
        const block = el('section', 'st-group');
        const title = el('header', 'st-group-title');
        title.append(el('h3', '', [group.ordinal, group.title].filter(Boolean).join(' ')));
        if (group.tier) title.append(el('small', 'rv-muted', group.tier));
        const cards = el('div', 'st-cards');
        cards.append(...sentences.map((sentence) => renderSentence(current, scene, group, sentence)));
        block.append(title, cards);
        groups.set(outlineKey(scene.id, group.id), block);
        return [block];
      });
      if (query && !vocab.length && !blocks.length) return [];
      const section = el('section', 'st-section');
      section.append(sceneHeading(current, scene, !query));
      if (vocab.length) section.append(renderVocab(current, scene, vocab));
      section.append(...blocks);
      return [section];
    });
    content.replaceChildren(...(sections.length ? sections : [status(
      query ? '本模块没有匹配的核心词或例句。' : '这个模块暂无场景。', 'view-empty')]));
    for (const { card } of items) contentsObserver?.observe(card);
    selectFocus(items.find(({ sceneId, sentence }) =>
      sceneId === previousFocus?.sceneId && sentence.id === previousFocus.sentence.id) ?? items[0], false);
    measureIntro();
  }

  function orderedModules() {
    return [...(course?.modules ?? [])].sort((a, b) => a.order - b.order);
  }

  function outlineKey(...ids: string[]) { return JSON.stringify(ids); }

  function updateOutlineLocation(reveal = false) {
    for (const element of sceneLinks.querySelectorAll('[aria-current]')) element.removeAttribute('aria-current');
    if (!session) return;
    const module = moduleNodes.get(session.moduleId);
    const scene = activeScene ? sceneNodes.get(outlineKey(session.moduleId, activeScene)) : undefined;
    if (reveal) {
      module?.setOpen(true);
      scene?.setOpen(true);
    }
    const group = focused?.sceneId === activeScene && focused
      ? groupLinks.get(outlineKey(session.moduleId, focused.sceneId, focused.groupId)) : undefined;
    const current = module?.children.hidden ? module.label
      : scene?.children.hidden ? scene.label : group ?? scene?.label ?? module?.label;
    current?.setAttribute('aria-current', 'location');
    if (reveal && current) {
      const scroller = directorySheet ? directory.parentElement : layout.wide ? sidebar : null;
      requestAnimationFrame(() => revealTocLocation(scroller, current));
    }
  }

  function badgeFor(badge: HTMLElement, moduleId: string, sentences: readonly SentenceData[]) {
    const courseId = course?.courseId ?? '';
    const keys = sentences.map(({ id }) => studyProgressKey(courseId, moduleId, id));
    const update = () => {
      badge.textContent = keys.filter((key) => progress[key]).length + '/' + keys.length;
      badge.title = '已跟读句数 / 总句数';
    };
    outlineBadges.push(update);
    update();
  }

  function fillModule(moduleId: string, data: ModuleData) {
    const module = moduleNodes.get(moduleId);
    if (!module || module.branch.hasAttribute('data-loaded')) return;
    module.branch.dataset.loaded = '';
    outlineObserver?.unobserve(module.row);
    module.children.replaceChildren();
    badgeFor(module.badge, moduleId, data.scenes.flatMap(({ groups }) => groups.flatMap(({ sentences }) => sentences)));
    const expand = tocNodeOpen(store.getState().settings.tocExpandLevel, 2);
    for (const scene of data.scenes) {
      const node = tocNode(scene.title, () => openFromDirectory(moduleId, scene.id), scene.groups.length > 0);
      node.setOpen(expand && scene.groups.length > 0);
      node.toggle.addEventListener('click', () => updateOutlineLocation());
      sceneNodes.set(outlineKey(moduleId, scene.id), node);
      badgeFor(node.badge, moduleId, scene.groups.flatMap(({ sentences }) => sentences));
      for (const group of scene.groups) {
        const label = [group.ordinal, group.title].filter(Boolean).join(' ');
        const link = btn(label, () => openFromDirectory(moduleId, scene.id, group.id), 'toc-label toc-leaf');
        link.title = label;
        groupLinks.set(outlineKey(moduleId, scene.id, group.id), link);
        node.children.append(link);
      }
      module.children.append(node.branch);
    }
    updateOutlineLocation();
  }

  function buildOutline() {
    outlineObserver?.disconnect();
    moduleNodes.clear();
    sceneNodes.clear();
    groupLinks.clear();
    outlineBadges.length = 0;
    sceneLinks.replaceChildren();
    for (const module of orderedModules()) {
      const node = tocNode(module.title || module.id, () => openFromDirectory(module.id), module.sceneCount > 0);
      node.row.dataset.module = module.id;
      node.badge.textContent = '–/' + module.sentenceCount;
      node.setOpen(tocNodeOpen(store.getState().settings.tocExpandLevel, 1));
      node.toggle.addEventListener('click', () => {
        if (!node.children.hidden) void loadOutline(module.id, node);
        updateOutlineLocation();
      });
      moduleNodes.set(module.id, node);
      sceneLinks.append(node.branch);
      const data = moduleData.get(module.id);
      if (data) fillModule(module.id, data);
      else if (outlineObserver) outlineObserver.observe(node.row);
      else if (!node.children.hidden && (layout.wide || directorySheet)) void loadOutline(module.id, node);
    }
    updateOutlineLocation();
  }

  async function loadOutline(moduleId: string, node: ReturnType<typeof tocNode>) {
    if (!course || node.branch.hasAttribute('data-loaded') || node.branch.hasAttribute('data-loading')) return;
    node.branch.dataset.loading = '';
    const notice = status('正在读取…');
    node.children.replaceChildren(notice);
    try {
      const data = await store.loadModule(backend, course.courseId, moduleId);
      if (signal.aborted || moduleNodes.get(moduleId) !== node) return;
      moduleData.set(moduleId, data);
      fillModule(moduleId, data);
    } catch {
      notice.replaceChildren('模块读取失败 ', btn('重试', () => void loadOutline(moduleId, node)));
    } finally { delete node.branch.dataset.loading; }
  }

  function revealDirectory() {
    if (!outlineObserver) for (const [moduleId, node] of moduleNodes) {
      if (!node.children.hidden) void loadOutline(moduleId, node);
    }
    updateOutlineLocation(true);
  }

  function openDirectory(focusCourse = false) {
    if (layout.wide) {
      revealDirectory();
      if (focusCourse) courses.focus({ preventScroll: true });
      return;
    }
    if (directorySheet) return;
    directorySheet = openSheet({
      side: 'left', title: '精读目录', body: directory,
      onClose: () => { directorySheet = undefined; sidebar.append(directory); },
    });
    revealDirectory();
    if (focusCourse) requestAnimationFrame(() => courses.focus({ preventScroll: true }));
  }

  function openFromDirectory(moduleId: string, sceneId?: string, groupId?: string) {
    directorySheet?.close();
    dismissRestore?.();
    void choose(moduleId, { sceneId, groupId, scroll: groupId ? 'group' : 'scene' });
  }

  type Destination = {
    sceneId?: string | undefined;
    groupId?: string | undefined;
    sentenceId?: string | undefined;
    lastScene?: boolean;
    lastSentence?: boolean;
    scroll?: 'scene' | 'group' | 'sentence';
  };

  async function choose(moduleId: string, destination: Destination = {}): Promise<boolean> {
    const selectedCourse = course;
    if (!selectedCourse) return false;
    const version = ++navigation;
    const sameModule = session?.moduleId === moduleId && session.course === selectedCourse;
    queryInput.value = '';
    if (!sameModule) {
      clearContent();
      session = undefined;
      activeScene = undefined;
      content.replaceChildren(status('正在加载模块…', 'view-empty'));
      searchButton.disabled = true;
      syncPlayer();
      syncTopbar();
    }
    try {
      const data = moduleData.get(moduleId) ?? await store.loadModule(backend, selectedCourse.courseId, moduleId);
      if (signal.aborted || version !== navigation) return false;
      moduleData.set(moduleId, data);
      session = { course: selectedCourse, moduleId, data };
      const findSentence = (scene: SceneData) => scene.groups.some((group) =>
        (!destination.groupId || group.id === destination.groupId)
        && group.sentences.some(({ id }) => id === destination.sentenceId));
      const namedScene = data.scenes.find(({ id }) => id === destination.sceneId);
      const sentenceScene = destination.sentenceId
        ? (namedScene && findSentence(namedScene) ? namedScene : data.scenes.find(findSentence)
          ?? data.scenes.find((scene) => scene.groups.some((group) => group.sentences.some(({ id }) => id === destination.sentenceId))))
        : undefined;
      const groupScene = !namedScene && destination.groupId
        ? data.scenes.find(({ groups }) => groups.some(({ id }) => id === destination.groupId)) : undefined;
      const target = sentenceScene ?? namedScene ?? groupScene ?? (destination.lastScene ? data.scenes.at(-1) : data.scenes[0]);
      activeScene = target?.id;
      store.setActiveModule(moduleId);
      store.setActiveScene(activeScene ?? null);
      fillModule(moduleId, data);
      void indexModule(backend, session).catch(() => undefined);
      if (!sameModule) void store.loadCourseDict(backend, selectedCourse.courseId).catch(() => undefined);
      searchButton.disabled = false;
      renderScene();
      const item = (destination.sentenceId
        ? items.find(({ sentence, groupId }) => sentence.id === destination.sentenceId && groupId === destination.groupId)
          ?? items.find(({ sentence }) => sentence.id === destination.sentenceId)
        : undefined)
        ?? (destination.groupId ? items.find(({ groupId }) => groupId === destination.groupId) : undefined)
        ?? (destination.lastSentence ? items.at(-1) : items[0]);
      selectFocus(item);
      if (!item && target) saveLocation(target.id);
      if (destination.scroll) {
        const group = activeScene && destination.groupId ? groups.get(outlineKey(activeScene, destination.groupId)) : undefined;
        const scrollTarget = destination.scroll === 'sentence' ? item?.card ?? group
          : destination.scroll === 'group' ? group : undefined;
        scrollTo(scrollTarget ?? content);
      }
      syncTopbar();
      updateOutlineLocation(layout.wide);
      return true;
    } catch {
      if (!signal.aborted && version === navigation) {
        content.replaceChildren(status('无法读取该模块。', 'view-empty'),
          btn('重试加载', () => void choose(moduleId, destination)));
      }
      return false;
    }
  }

  function sceneDestination(delta: number) {
    if (!session) return undefined;
    const modules = orderedModules();
    const moduleIndex = modules.findIndex(({ id }) => id === session?.moduleId);
    const scenes = session.data.scenes;
    const sceneIndex = scenes.findIndex(({ id }) => id === activeScene);
    const scene = scenes[sceneIndex + delta];
    if (scene) return { moduleId: session.moduleId, sceneId: scene.id };
    const module = modules[moduleIndex + delta];
    if (module) return { moduleId: module.id, lastScene: delta < 0 };
    return undefined;
  }

  async function stepScene(delta: number) {
    const destination = sceneDestination(delta);
    if (destination) {
      dismissRestore?.();
      await choose(destination.moduleId, { ...destination, scroll: 'scene' });
    }
  }

  async function stepSentence(delta: number) {
    if (!focused) return;
    dismissRestore?.();
    let item = items[items.indexOf(focused) + delta];
    if (!item) {
      const destination = sceneDestination(delta);
      if (!destination || !await choose(destination.moduleId, { ...destination, lastSentence: delta < 0 })) return;
      item = delta > 0 ? items[0] : items.at(-1);
    }
    if (!item || signal.aborted) return;
    audioPlayer.stop();
    selectFocus(item);
    scrollTo(item.card, 'nearest');
    if (store.getState().settings.autoReadOnStep) item.play.click();
  }

  function openScope(kind: 'reset' | 'migrate') {
    const current = session;
    if (!current) return;
    const scene = current.data.scenes.find(({ id }) => id === activeScene);
    const title = kind === 'migrate' ? '同步到闪卡' : '重置精读进度';
    const body = el('div', 'view-controls');
    const scope = select('范围', scopes, scene ? 'scene' : 'module');
    if (!scene && scope.options[0]) scope.options[0].disabled = true;
    const notice = status('');
    const run = btn(title, () => void runAction(), 'btn-s');
    body.append(field('范围', scope), run, notice);
    const sheet = openSheet({
      side: 'bottom', title, body,
    });

    async function runAction() {
      if (!current || run.disabled) return;
      run.disabled = scope.disabled = true;
      const value = scope.value as Scope;
      const moduleId = value === 'course' ? undefined : current.moduleId;
      try {
        if (kind === 'reset') {
          const label = scopes.find(([key]) => key === value)?.[1];
          const confirmed = await confirmDialog({
            title, message: '清除' + label + '的跟读次数？', confirmLabel: '确认重置',
          });
          if (!confirmed || signal.aborted) return;
          const ids = value === 'scene' ? scene?.groups.flatMap(({ sentences }) => sentences.map(({ id }) => id)) : undefined;
          const resetCount = progressStore.reset(current.course.courseId, moduleId, ids);
          progress = progressStore.snapshot();
          for (const update of outlineBadges) update();
          renderScene();
          sheet.close();
          showToast('已重置 ' + resetCount + ' 句的跟读进度', { kind: 'success' });
        } else {
          notice.textContent = '正在同步句组…';
          const { groups: synced, rehearsed } = await importCourseGroups(context, current.course,
            { signal, ...(moduleId ? { moduleId } : {}), ...(value === 'scene' && scene ? { sceneId: scene.id } : {}) });
          if (signal.aborted) return;
          notice.textContent = synced ? '已同步 ' + synced + ' 个句组，其中 ' + rehearsed + ' 句有跟读记录。' : '该范围内暂无可同步句组。';
          if (synced) run.replaceWith(btn('前往闪卡', () => {
            openDeckNext(courseDeckId(current.course.courseId));
            navigate('review');
          }, 'btn-s'));
        }
      } catch { notice.textContent = '操作未完成，可重试。'; }
      finally { run.disabled = scope.disabled = false; }
    }
  }

  function updateSettingsUI() {
    const { settings } = store.getState();
    page.dataset.chinese = String(settings.showChinese);
    page.dataset.notes = String(settings.showNotes);
    tocLevels.setValue(levelValue());
    for (const vocab of content.querySelectorAll<HTMLDetailsElement>('.st-vocab')) vocab.open = !settings.vocabCollapsed;
    measureIntro();
    syncPlayer();
  }

  async function populate(selected?: CourseManifest) {
    const catalog = store.availableCourses();
    const state = store.getState();
    selected ??= catalog.find(({ courseId }) => courseId === state.activeCourseId) ?? catalog[0];
    courses.replaceChildren(...catalog.map(({ courseId, title }) => new Option(title, courseId)), new Option('课程库 →', ''));
    courses.value = selected?.courseId ?? '';
    if (catalogRendered && selected === course) return;
    catalogRendered = true;
    dismissRestore?.();
    navigation++;
    clearContent();
    moduleData.clear();
    session = undefined;
    activeScene = undefined;
    course = selected;
    buildOutline();
    syncPlayer();
    syncTopbar();
    const modules = orderedModules();
    const first = modules[0];
    if (!selected || !first) {
      searchButton.disabled = true;
      content.replaceChildren(status(selected ? '该课程暂无可读模块。' :
        courseReady ? '当前语言暂无课程，可前往课程库导入。' : '正在读取课程…', 'view-empty'));
      if (!selected && courseReady) content.append(btn('前往课程库', () => navigate('courses')));
      return;
    }
    const position = progressStore.position(selected.courseId);
    const resumeModule = modules.find(({ id }) => id === position?.moduleId);
    const resume = resumeModule ? position : null;
    store.setActiveCourse(selected.courseId);
    const expected = navigation + 1;
    const entered = await choose(resumeModule?.id ?? first.id, resume ? { ...resume, scroll: 'sentence' } : {});
    if (!entered || signal.aborted || navigation !== expected) return;
    if (!resume) {
      scrollTo(content);
      return;
    }
    const sceneTitle = moduleData.get(resume.moduleId)?.scenes.find(({ id }) => id === activeScene)?.title ?? resume.sceneId;
    dismissRestore = showToast('已回到上次位置：' + [sceneTitle, focused?.sentence.id].filter(Boolean).join(' · '), {
      action: { label: '从头开始', run: () => {
        if (!signal.aborted && course === selected) void choose(first.id, { scroll: 'scene' });
      } },
    });
  }

  courses.addEventListener('change', () => {
    if (!courses.value) {
      navigate('courses');
      return;
    }
    const selected = store.availableCourses().find(({ courseId }) => courseId === courses.value);
    directorySheet?.close();
    void populate(selected);
  });
  queryInput.addEventListener('input', () => {
    renderScene();
    scrollTo(content);
  });
  closeSearchButton.addEventListener('click', closeSearch);
  window.addEventListener('scroll', onScroll, { passive: true, signal });
  window.addEventListener('resize', measureIntro, { signal });
  window.addEventListener('pagehide', flushPositions, { signal });

  document.addEventListener('keydown', (event) => {
    if (isShortcutBlocked(event)) return;
    if (!focused) return;
    const key = event.key.toLowerCase();
    if (['arrowdown', 'j', 'arrowup', 'k'].includes(key)) {
      event.preventDefault();
      void stepSentence(key === 'arrowdown' || key === 'j' ? 1 : -1);
    } else if (key === 'r' || (key === ' ' && !(event.target instanceof Element && event.target.closest('button, a, summary')))) {
      event.preventDefault();
      if (key === 'r') {
        audioPlayer.stop();
        focused.play.click();
      } else togglePlayback();
    } else if (key === 'e' && !focused.panel.toggleButton.disabled) {
      event.preventDefault();
      focused.panel.toggleButton.click();
    } else if (key === 'l') {
      event.preventDefault();
      setLoop(!loop);
    }
  }, { signal });
  page.addEventListener('pointerover', (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-shortcut]') : null;
    if (button && getComputedStyle(page).getPropertyValue('--st-key-hints').trim() === '1') {
      button.title = button.getAttribute('aria-label') + '（' + button.dataset.shortcut + '）';
    }
  }, { signal });

  const unsubscribe = store.subscribe((state, previousState) => {
    if (signal.aborted) return;
    if (state.settings !== previousState.settings) updateSettingsUI();
    if (state.settings.tocExpandLevel !== previousState.settings.tocExpandLevel) buildOutline();
    if (state.cache.courses !== previousState.cache.courses) {
      courseReady = true;
      if (!course) catalogRendered = false;
      void populate();
    }
  });
  const unsubscribeAudio = audioPlayer.subscribe(({ trigger, status }) => {
    playingCard?.removeAttribute('data-playing');
    playingCard = status !== 'idle' && status !== 'paused' ? trigger?.closest('.sc') ?? null : null;
    playingCard?.setAttribute('data-playing', '');
    syncPlayer();
  });
  const unsubscribeLayout = layout.subscribe(() => {
    if (layout.wide) directorySheet?.close();
    syncTopbar();
    syncPlayer();
    if (layout.wide) revealDirectory();
  });

  function flushPositions() {
    try { progressStore.flushPositions(); }
    catch { showToast('阅读位置保存失败', { kind: 'error' }); }
  }

  updateSettingsUI();
  void populate();
  if (!courseReady) void store.refreshCourses(backend).catch(() => {
    if (!signal.aborted && !courseReady) content.replaceChildren(status('课程读取失败，重新进入精读可重试。', 'view-empty'));
  });
  signal.addEventListener('abort', () => {
    unsubscribe();
    unsubscribeAudio();
    unsubscribeLayout();
    outlineObserver?.disconnect();
    dismissRestore?.();
    flushPositions();
    clearContent();
    words.close(false);
    audioPlayer.setLoop?.(false);
    // Shell clears registered layers after abort to preserve Web route history.
  }, { once: true });
};
