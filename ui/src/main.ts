/** 应用壳：单层顶栏（compact 为上下文顶栏）+ 主导航 + 视图挂载点、路由、返回栈与全局偏好同步。 */
import './styles/tokens.css';
import './styles/layout.css';
import './styles/components.css';
import { APP_NAME_EN, APP_NAME_ZH, APP_TITLE } from './config/brand';
import { createBackend } from './bridge/backend';
import type { StudyBackend } from './bridge/backend';
import appIconUrl from './assets/app-icon.svg';
import { createAudioPlayer } from './components/audio-player';
import type { AudioPlayer } from './components/audio-player';
import { el } from './components/dom';
import { icon, iconButton } from './components/icons';
import { showToast } from './components/toast';
import { back } from './shell/back-stack';
import type { BackStack } from './shell/back-stack';
import { createChrome } from './shell/chrome';
import type { Chrome } from './shell/chrome';
import { layout } from './shell/layout';
import type { Layout } from './shell/layout';
import { VIEWS, VIEW_TITLES, createStore } from './state/store';
import type { AppStore, View } from './state/store';
import { openSettingsModal } from './views/settings-modal';
import { registerReadingViews } from './views/register-reading-views';
import { registerSrsViews } from './views/register-srs-views';

export type { BackStack } from './shell/back-stack';
export type { Chrome, TopbarSpec } from './shell/chrome';
export type { Layout } from './shell/layout';

export type SettingsTab = 'display' | 'srs' | 'packs' | 'backup';

export interface NavigateOptions {
  /** 替换当前历史记录（返回键回到启动页时使用）。 */
  replace?: boolean;
}

export interface AppContext {
  backend: StudyBackend;
  store: AppStore;
  audioPlayer: AudioPlayer;
  navigate(view: View, options?: NavigateOptions): void;
  openSettings(tab?: SettingsTab): void;
  chrome: Chrome;
  back: BackStack;
  layout: Layout;
}

export interface ViewContext extends AppContext {
  signal: AbortSignal;
}

type Cleanup = () => void;
export type ViewRenderer = (container: HTMLElement, context: ViewContext) => void | Cleanup | Promise<void | Cleanup>;

/** compact 底栏只放 5 项；课程库从精读目录抽屉与词典「继续上次」进入。 */
const COMPACT_HIDDEN: ReadonlySet<View> = new Set(['courses']);
const EXIT_WINDOW_MS = 2000;

function routeOf(hash: string): View | null {
  const view = hash.replace(/^#/, '');
  return VIEWS.includes(view as View) ? view as View : null;
}

function buildBrand(): HTMLAnchorElement {
  const brand = el('a', 'app-brand');
  brand.href = '#dict';
  brand.title = APP_TITLE;
  brand.setAttribute('aria-label', APP_TITLE);
  const mark = el('span', 'app-brand-mark');
  mark.setAttribute('aria-hidden', 'true');
  const image = el('img', 'app-brand-mark-img');
  image.src = appIconUrl;
  image.alt = '';
  mark.append(image);
  brand.append(mark, el('span', 'app-brand-name', APP_NAME_ZH));
  if (APP_NAME_EN) brand.append(el('span', 'app-brand-en', APP_NAME_EN));
  return brand;
}

export function mountApp(root: HTMLElement, backend = createBackend(), store = createStore()) {
  const html = document.documentElement;
  const initial = store.getState().settings;
  const player = createAudioPlayer(backend, {
    rate: initial.audioRate, volume: initial.audioVolume, muted: initial.audioMuted,
    targetLang: () => store.getState().settings.targetLang,
  });
  const renderers = new Map<View, ViewRenderer>();
  const colorScheme = matchMedia('(prefers-color-scheme: dark)');

  // —— DOM 模板：.app-bar 与 .app-nav 同为 #app 的直接子元素，桌面在同一格叠放，compact 下 nav 固定在底部。
  const bar = el('header', 'app-bar');
  const lead = el('div', 'app-bar-lead');
  const title = el('div', 'app-bar-title');
  const actions = el('div', 'app-actions');
  const settingsButton = iconButton('settings', '设置');
  settingsButton.classList.add('app-settings');
  const language = el('select', 'ui-chip app-language sel');
  language.setAttribute('aria-label', '目标学习语言');
  const tools = el('div', 'app-tools');
  tools.append(language, settingsButton);
  bar.append(lead, buildBrand(), title, actions, tools);
  const navigation = el('nav', 'app-nav');
  navigation.setAttribute('aria-label', '主导航');
  const links = new Map<View, HTMLAnchorElement>();
  for (const view of VIEWS) {
    const link = el('a');
    link.href = '#' + view;
    link.append(icon(view), el('span', '', VIEW_TITLES[view]));
    if (COMPACT_HIDDEN.has(view)) link.dataset.compactHidden = '';
    navigation.append(link);
    links.set(view, link);
  }
  const main = el('main', 'app-main');
  root.classList.add('app');
  root.replaceChildren(bar, navigation, main);
  document.title = APP_TITLE;

  const shellChrome = createChrome({ bar, lead, title, actions }, () => VIEW_TITLES[store.getState().activeView]);
  const releaseBackKeys = back.install({ history: !backend.isTauri });
  let active: { controller: AbortController; cleanup?: Cleanup } | undefined;
  let exitArmedAt = 0;

  const context: AppContext = {
    backend, store, audioPlayer: player, navigate, openSettings, chrome: shellChrome.chrome, back, layout,
  };

  function syncLanguage(): void {
    const selected = store.getState().settings.targetLang;
    language.replaceChildren(...store.languageOptions().map(([tag, name]) => new Option(name, tag, false, tag === selected)));
  }

  function applyTheme(): void {
    const preference = store.getState().settings.theme;
    const theme = preference === 'auto' ? (colorScheme.matches ? 'dark' : 'light') : preference;
    html.dataset.theme = theme;
    html.style.colorScheme = theme;
  }

  function applyAudio(): void {
    const { audioRate, audioVolume, audioMuted } = store.getState().settings;
    player.setRate(audioRate);
    player.setVolume(audioVolume);
    player.setMuted(audioMuted);
  }

  function navigate(view: View, { replace = false }: NavigateOptions = {}): void {
    if (location.hash !== '#' + view) {
      if (replace) history.replaceState(history.state, '', '#' + view);
      else location.hash = view;
    }
    store.setActiveView(view);
  }

  function openSettings(tab?: SettingsTab): void {
    try { openSettingsModal(context, settingsButton, tab); }
    catch (error) { showToast(error instanceof Error ? error.message : '设置暂时无法打开', { kind: 'error' }); }
  }

  /** 返回栈为空时的根返回：非启动页回启动页；启动页上 2 秒内再按一次退出（Android）。 */
  function rootBack(): void {
    const { startView } = store.getState().settings;
    if (store.getState().activeView !== startView) {
      navigate(startView, { replace: true });
      return;
    }
    const now = Date.now();
    if (now - exitArmedAt < EXIT_WINDOW_MS) {
      void import('@tauri-apps/api/app').then(({ exit }) => exit(0)).catch(() => undefined);
      return;
    }
    exitArmedAt = now;
    showToast('再按一次退出', { duration: EXIT_WINDOW_MS });
  }

  function stopView(): void {
    active?.controller.abort();
    active?.cleanup?.();
    active = undefined;
  }

  function render(view: View): void {
    stopView();
    back.clear();
    shellChrome.reset();
    // 词典是品牌首页：compact 顶栏显示品牌与语言切换。
    if (view === 'dict') shellChrome.chrome.setTopbar({ brand: true });
    html.dataset.view = view;
    for (const [key, link] of links) {
      if (key === view) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const host = el('div', 'view-root');
    main.replaceChildren(host);
    window.scrollTo({ top: 0 });
    const renderer = renderers.get(view);
    if (!renderer) return;
    const mounting: NonNullable<typeof active> = { controller: new AbortController() };
    active = mounting;
    const { signal } = mounting.controller;
    void Promise.resolve().then(() => signal.aborted ? undefined : renderer(host, { ...context, signal }))
      .then((cleanup) => {
        if (!cleanup) return;
        if (signal.aborted) cleanup();
        else mounting.cleanup = cleanup;
      }).catch((error: unknown) => {
        if (signal.aborted) return;
        host.textContent = '此视图暂时无法加载';
        console.error(error);
      });
  }

  function onHashChange(): void {
    const view = routeOf(location.hash);
    if (view) store.setActiveView(view);
    else navigate(store.getState().settings.startView, { replace: true });
  }

  const unsubscribe = store.subscribe((state, previous) => {
    const settings = state.settings;
    const before = previous.settings;
    if (settings.theme !== before.theme) applyTheme();
    if (settings.audioRate !== before.audioRate || settings.audioVolume !== before.audioVolume
      || settings.audioMuted !== before.audioMuted) applyAudio();
    if (settings.cardDensity !== before.cardDensity) html.dataset.density = settings.cardDensity;
    const languageChanged = settings.targetLang !== before.targetLang;
    if (languageChanged || state.cache.courses !== previous.cache.courses
      || state.cache.grammarBooks !== previous.cache.grammarBooks || state.cache.dictPacks !== previous.cache.dictPacks
      || state.cache.wordbookPacks !== previous.cache.wordbookPacks) syncLanguage();
    if (state.activeView !== previous.activeView || languageChanged) {
      player.stop();
      render(state.activeView);
    }
  });
  language.addEventListener('change', () => {
    try { store.updateSettings({ targetLang: language.value }); }
    catch {
      syncLanguage();
      showToast('目标学习语言保存失败', { kind: 'error' });
    }
  });
  settingsButton.addEventListener('click', () => openSettings());
  colorScheme.addEventListener('change', applyTheme);
  window.addEventListener('hashchange', onHashChange);

  let removeBackButton: (() => void) | undefined;
  if (backend.isTauri) {
    void import('@tauri-apps/api/app').then(({ onBackButtonPress }) => onBackButtonPress(() => {
      if (!back.handle()) rootBack();
    })).then((listener) => { removeBackButton = () => { void listener.unregister(); }; })
      .catch(() => { /* 桌面端没有物理返回键，Esc 由返回栈处理。 */ });
  }

  html.dataset.density = initial.cardDensity;
  applyTheme();
  applyAudio();
  syncLanguage();
  onHashChange();
  if (!html.dataset.view) render(store.getState().activeView);

  const ready = Promise.allSettled([
    store.refreshCourses(backend), store.refreshGrammarBooks(backend), store.refreshDictPacks(backend), store.loadWordbooks(backend),
  ]);
  void ready.then((results) => {
    if (results.some(({ status }) => status === 'rejected')) showToast('部分学习资料暂时无法加载', { kind: 'error' });
  });

  return {
    ...context,
    ready,
    registerView(view: View, renderer: ViewRenderer): void {
      renderers.set(view, renderer);
      if (store.getState().activeView === view) render(view);
    },
    destroy(): void {
      unsubscribe();
      colorScheme.removeEventListener('change', applyTheme);
      window.removeEventListener('hashchange', onHashChange);
      removeBackButton?.();
      releaseBackKeys();
      back.clear();
      shellChrome.destroy();
      stopView();
      player.stop();
      root.replaceChildren();
    },
  };
}

const root = document.getElementById('app');
if (!root) throw new Error('Missing workbench mount point');
export const app = mountApp(root);
export const registerView = app.registerView;
registerReadingViews(registerView);
registerSrsViews(registerView);
