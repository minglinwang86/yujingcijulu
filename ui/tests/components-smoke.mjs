// Runs the component acceptance checks in a disposable local Chrome or Edge session.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { checkMobilePortrait } from './mobile-portrait.mjs';

const browser = [process.env.ITPK_TEST_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((path) => path && existsSync(path));
assert.ok(browser, 'Set ITPK_TEST_CHROME to a local Chrome or Edge executable');

async function eventually(check, timeoutMessage) {
  for (let attempt = 0; attempt < 75; attempt++) {
    const result = await check();
    if (result !== null && result !== false) return result;
    await pause(80);
  }
  throw new Error(timeoutMessage);
}

async function connect(profile) {
  const port = await eventually(async () => {
    const info = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return Number(info.split(/\r?\n/)[0]) || null;
  }, 'Chrome DevTools port is unavailable');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const socket = new WebSocket(targets.find(({ type }) => type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const action = pending.get(message.id);
    if (!action) return;
    pending.delete(message.id);
    clearTimeout(action.timeout);
    if (message.error) action.reject(new Error(message.error.message));
    else action.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const action of pending.values()) {
      clearTimeout(action.timeout);
      action.reject(new Error('Chrome DevTools disconnected'));
    }
  });
  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chrome DevTools timed out on ${method}`));
      }, 5000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  }
  return { send, evaluate, close: () => socket.close() };
}

const tests = await realpath(dirname(fileURLToPath(import.meta.url)));
const profile = await mkdtemp(join(tests, '.chrome-smoke-'));
let server;
let child;
let cdp;
let browserLog = '';
try {
  server = await createServer({ server: { host: '127.0.0.1', port: 0, open: false, hmr: false, watch: null } });
  await server.listen();
  const entry = server.resolvedUrls.local[0];
  child = spawn(browser, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--disable-gpu', '--in-process-gpu', '--no-first-run', '--no-default-browser-check', '--mute-audio',
    ...(process.env.ITPK_TEST_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { browserLog = (browserLog + chunk).slice(-6000); });
  cdp = await connect(profile);
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: entry });
  await eventually(async () => {
    const url = await cdp.evaluate('location.href').catch(() => null);
    return url === entry ? true : null;
  }, 'Vite page did not load');

  await eventually(async () => {
    const ready = await cdp.evaluate("document.readyState === 'complete'").catch(() => null);
    return ready || null;
  }, 'Vite document did not finish loading');

  const shell = await cdp.evaluate(`(async () => {
    const { app, registerView } = await import('/src/main.ts');
    const { audioPath } = await import('/src/bridge/assets.ts');
    const { renderReviewView } = await import('/src/views/review-view.ts');
    const results = await app.ready;
    const { cache, activeCourseId } = app.store.getState();
    const manifest = cache.courses.get(activeCourseId)?.manifest;
    const modules = await Promise.all(manifest.modules.map(({id}) => app.store.loadModule(app.backend, activeCourseId, id)));
    const sentences = modules.flatMap(module => module.scenes.flatMap(scene => scene.groups.flatMap(group => group.sentences)));
    const dictionary = await app.store.loadCourseDict(app.backend, activeCourseId);
    const grammar = Array.from(cache.grammarBooks.values())[0]?.manifest;
    const url = await app.backend.resolveAudioUrl(activeCourseId, audioPath(sentences[0].audio));
    const mp3 = await fetch(url, { headers: { Range: 'bytes=0-31' } });
    const bytes = await mp3.arrayBuffer();
    const catalog404 = await fetch('/courses/absent/course.manifest.json');
    const resourceHead = await fetch('/audio/v0.1/module03/U3.1-01.mp3', { method: 'HEAD' });
    const badRange = await fetch(url, { headers: { Range: 'bytes=999999999-' } });
    let cleaned = false;
    registerView('review', (host) => {
      host.textContent = '复习注册测试';
      return () => { cleaned = true; };
    });
    app.navigate('review');
    await new Promise(resolve => setTimeout(resolve, 0));
    const viewHook = document.querySelector('main').textContent === '复习注册测试';
    app.navigate('courses');
    const cleanupHook = cleaned;
    registerView('review', renderReviewView);
    const button = document.querySelector('.app-settings');
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const dialog = document.querySelector('dialog[open]');
    dialog.querySelector('.ui-setting[data-key=theme] .ui-seg-btn[data-value=dark]').click();
    const savedTheme = JSON.parse(localStorage.getItem('itpk.ui.settings.v1')).theme;
    const displayedTheme = document.documentElement.dataset.theme;
    dialog.close();
    return {
      initialized: results.every((result) => result.status === 'fulfilled'),
      links: document.querySelectorAll('.app-nav a').length, courseId: activeCourseId, modules: modules.length,
      sentences: sentences.length, chapters: grammar.chapters.length, dictionary: dictionary.entries.length,
      type: mp3.headers.get('content-type'), bytes: bytes.byteLength, range: mp3.status, invalidRange: badRange.status,
      head: resourceHead.status, missing: catalog404.status, viewHook, cleanupHook, savedTheme, displayedTheme,
    };
  })()`);
  assert.deepEqual(shell, {
    initialized: true, links: 6, courseId: 'it_daily_b1_v01', modules: 10, sentences: 2222, chapters: 32,
    dictionary: 3089, type: 'audio/mpeg', bytes: 32, range: 206, invalidRange: 416, head: 200, missing: 404,
    viewHook: true, cleanupHook: true, savedTheme: 'dark', displayedTheme: 'dark',
  });
  console.log('PASS workbench shell, view lifecycle, theme persistence, full built-in assets, and MP3 range requests');

  // Use the real browser backend and isolate its state from the application shell.
  await cdp.evaluate(`(async () => {
    const { WebLocalBackend } = await import('/src/bridge/web-backend.ts');
    const { createNotebookPopover } = await import('/src/components/notebook-popover.ts');
    const storage = new Map();
    const backend = new WebLocalBackend({
      bootstrap: false,
      storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    });
    const courseId = 'smoke_course';
    await backend.registerCourse({
      format: 'itpk.course', schemaVersion: 1, title: 'Prova', courseId,
      targetLang: 'it-IT', nativeLang: 'zh-CN', version: '1.0', modules: [],
    }, Date.now());
    const labels = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      backend.createNotebook('本子' + index + 'Etichettasenzaspazi'.repeat(9), 'mixed', null)));
    const popover = createNotebookPopover(backend);
    const anchor = document.createElement('button');
    anchor.textContent = '收进本子';
    anchor.style.cssText = 'position:fixed; right:14px; bottom:14px; z-index:40';
    document.body.append(anchor);
    const reference = { courseId, moduleId: 'm03', cardType: 'word', refId: 'pane', meta: { word: 'pane' }, siblingGroupId: null };
    globalThis.smoke = { backend, popover, anchor, reference, labels };
  })()`);

  for (const width of [320, 356, 380, 381, 390, 600, 601, 741, 1100]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 440, deviceScaleFactor: 1, mobile: false });
    const layout = await cdp.evaluate(`(async () => {
      const { popover, anchor, reference } = globalThis.smoke;
      popover.close();
      await popover.open(anchor, { reference, label: 'Etichettasenzaspazi'.repeat(12) });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const element = popover.element;
      const rect = element.getBoundingClientRect();
      const name = element.querySelector('.nbp-new > .txt').getBoundingClientRect();
      const form = element.querySelector('.nbp-new').getBoundingClientRect();
      const mode = element.querySelector('.nbp-new-actions .sel').getBoundingClientRect();
      const submit = element.querySelector('.nbp-new-actions .btn-s').getBoundingClientRect();
      const root = document.documentElement;
      return {
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, viewport: root.clientWidth,
        upper: name.bottom <= mode.top && Math.abs(name.left - form.left) < 1 && Math.abs(name.width - form.width) < 1,
        lower: Math.abs(mode.top - submit.top) < 1 && mode.right <= submit.left && submit.right <= form.right + 1,
        overflows: element.scrollWidth > element.clientWidth || root.scrollWidth > root.clientWidth,
        overflowX: getComputedStyle(element).overflowX,
      };
    })()`);
    // A classic vertical scrollbar narrows the usable viewport, so measure against clientWidth.
    if (width <= 740) {
      assert.ok(Math.abs(layout.left) < 1 && Math.abs(layout.right - layout.viewport) < 1, JSON.stringify(layout));
      assert.ok(Math.abs(layout.bottom - 440) < 1 && layout.top >= 110, JSON.stringify(layout));
    } else {
      assert.ok(layout.left >= 11.5 && layout.right <= layout.viewport - 11.5 && layout.top >= 11.5 && layout.bottom <= 428.5, JSON.stringify(layout));
      assert.ok(Math.abs(layout.width - Math.min(392, layout.viewport - 24)) < 1, JSON.stringify(layout));
    }
    assert.ok(layout.upper && layout.lower && !layout.overflows && layout.overflowX === 'hidden', JSON.stringify(layout));
    console.log(`PASS notebook layout at ${width}px, ${layout.width}px wide, two rows, inside viewport`);
    if (width > 740) {
      assert.equal(await cdp.evaluate(`(() => {
        const nav = document.querySelector('#app > .app-bar ~ .app-nav');
        return Boolean(nav) && getComputedStyle(nav).position !== 'fixed';
      })()`), true, `${width}px desktop navigation shares the top bar row`);
      console.log(`PASS desktop navigation shares the top bar row at ${width}px`);
    }
  }

  for (const checked of [true, false]) {
    const notebook = await cdp.evaluate(`(() => {
      const { popover } = globalThis.smoke;
      const checkbox = [...popover.element.querySelectorAll('.nbp-list input[type=checkbox]')]
        .find(node => node.closest('label').textContent.includes('本子0'));
      checkbox.click();
      return globalThis.smoke.labels[0].notebookId;
    })()`);
    await eventually(() => cdp.evaluate(`(async () => {
      const items = await globalThis.smoke.backend.listNotebookItems(${JSON.stringify(notebook)});
      return items.length === ${Number(checked)} && !globalThis.smoke.popover.element.querySelector('.nbp-list input:disabled');
    })()`), `Notebook checkbox failed to ${checked ? 'add' : 'remove'} the card`);
  }
  await cdp.evaluate(`(() => {
    const { popover } = globalThis.smoke;
    const name = popover.element.querySelector('.nbp-new > .txt');
    const mode = popover.element.querySelector('.nbp-new-actions .sel');
    name.value = '烟测生词本';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    mode.value = 'word';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
    popover.element.querySelector('.nbp-new-actions .btn-s').click();
  })()`);
  await eventually(() => cdp.evaluate(`(async () => {
    const { backend } = globalThis.smoke;
    const book = (await backend.listNotebooks()).find(({ name }) => name === '烟测生词本');
    return book?.mode === 'word' && (await backend.listNotebookItems(book.notebookId))[0]?.refId === 'pane';
  })()`), 'Creating and filling a notebook from the popup failed');
  console.log('PASS notebook check, uncheck, and create-and-add');

  const breakdown = await cdp.evaluate(`(async () => {
    const { popover, anchor } = globalThis.smoke;
    popover.close();
    const { createBreakdownPanel } = await import('/src/components/breakdown-panel.ts');
    let update;
    let unsubscribed = false;
    const store = {
      getState: () => ({ settings: { breakdownDefaultOpen: false } }),
      subscribe(listener) { update = listener; return () => { unsubscribed = true; }; },
    };
    const panel = createBreakdownPanel(store);
    const card = document.createElement('article');
    card.className = 'card';
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.append(panel.toggleButton, document.createTextNode('01'));
    const row = document.createElement('div');
    row.className = 'row-it';
    const play = document.createElement('button');
    play.className = 'play lead';
    play.textContent = '▶';
    row.append(play, document.createTextNode('Può lasciarlo dal portiere?'));
    card.append(meta, row, panel.element);
    anchor.before(card);
    const sentence = (id, text) => ({ id, breakdown: [{ text, note: '语法说明' }] });
    const isOpen = () => panel.toggleButton.getAttribute('aria-expanded') === 'true';
    panel.setSentence(sentence('1', 'Può'));
    const initiallyClosed = !isOpen();
    panel.toggleButton.click();
    const clickedOpen = isOpen() && panel.element.querySelector('.ct').textContent === 'Può';
    panel.setSentence(sentence('2', 'dal'));
    const switchedClosed = !isOpen() && panel.element.querySelector('.ct').textContent === 'dal';
    update({ settings: { breakdownDefaultOpen: true } });
    const globalOpen = isOpen();
    panel.toggleButton.click();
    const singleClosed = !isOpen();
    panel.setSentence(sentence('1', 'Può'));
    const switchedOpen = isOpen();
    const aligned = Math.abs(panel.toggleButton.getBoundingClientRect().left - play.getBoundingClientRect().left) < .5;
    panel.destroy();
    card.remove();
    return { initiallyClosed, clickedOpen, switchedClosed, globalOpen, singleClosed, switchedOpen, aligned, unsubscribed };
  })()`);
  assert.ok(Object.values(breakdown).every(Boolean), JSON.stringify(breakdown));
  console.log('PASS breakdown per-sentence toggles, defaults, and left control alignment');

  const word = await cdp.evaluate(`(async () => {
    const { backend, anchor } = globalThis.smoke;
    const { createWordPopover, renderItalianWords } = await import('/src/components/word-popover.ts');
    const { createAudioPlayer } = await import('/src/components/audio-player.ts');
    const viewer = createWordPopover({ backend, audioPlayer: createAudioPlayer(backend) });
    const line = document.createElement('p');
    line.className = 'it';
    anchor.before(line);
    const text = 'L’ho comprato.';
    const context = {
      courseId: 'smoke_course', moduleId: 'm03',
      dictionary: { format: 'itpk.dict-pack', schemaVersion: 1, packId: 'prova', title: 'Lessico', entries: [
        { word: 'comprato', lemma: 'comprare', ipa: '/komˈpra.to/', pos: 'verb' },
        { word: 'comprare', lemma: 'comprare', ipa: '/komˈpra.re/', zh: ['购买'], pos: 'verb' },
      ] },
    };
    renderItalianWords(line, text, viewer, context);
    const trigger = Array.from(line.querySelectorAll('button')).find(({ textContent }) => textContent === 'comprato');
    trigger.click();
    globalThis.smoke.word = viewer;
    globalThis.smoke.wordLine = line;
    return { originalText: line.textContent, expanded: trigger.getAttribute('aria-expanded'), tokens: line.querySelectorAll('button').length };
  })()`);
  assert.deepEqual(word, { originalText: 'L’ho comprato.', expanded: 'true', tokens: 3 });
  await eventually(() => cdp.evaluate(`(() => {
    const { element } = globalThis.smoke.word;
    return element.querySelector('.wp-ipa')?.textContent === '/komˈpra.to/'
      && element.querySelector('.wp-jump')?.textContent === 'comprare'
      && element.querySelector('.wp-gl[lang=zh]')?.textContent === '购买';
  })()`), 'Word popup did not show IPA, lemma, and Chinese definition');
  await cdp.evaluate("globalThis.smoke.word.element.querySelector('.wp-jump').click()");
  await eventually(() => cdp.evaluate(`(() => {
    const { element } = globalThis.smoke.word;
    return element.querySelector('.wp-word')?.textContent === 'comprare'
      && element.querySelector('.wp-note textarea')?.disabled === false;
  })()`), 'Lemma click did not load the target entry');
  await cdp.evaluate(`(() => {
    const { element } = globalThis.smoke.word;
    element.querySelector('.wp-note textarea').value = '购买测试';
    element.querySelector('.wp-note button').click();
    element.querySelector('.wp-nb').click();
  })()`);
  await eventually(() => cdp.evaluate(`(async () =>
    await globalThis.smoke.backend.getWordNote('it-IT', 'comprare') === '购买测试' &&
    document.querySelector('.notebook-popover input[type=checkbox]') !== null
  )()`), 'Lemma notes or nested notebook popup failed');
  await cdp.evaluate(`(() => {
    const target = Array.from(document.querySelectorAll('.notebook-popover .nbp-row')).find(row => row.textContent.includes('烟测生词本'));
    target.querySelector('input').click();
  })()`);
  await eventually(() => cdp.evaluate(`(async () => {
    const { backend } = globalThis.smoke;
    const book = (await backend.listNotebooks()).find(({ name }) => name === '烟测生词本');
    return (await backend.listNotebookItems(book.notebookId)).some(({ refId }) => refId === 'comprare');
  })()`), 'Bookmarking the lemma did not save its word card');
  await cdp.evaluate('globalThis.smoke.word.close(); globalThis.smoke.wordLine.remove()');
  console.log('PASS Italian token click, lemma navigation, IPA and Chinese gloss, saved note, and word bookmark');

  const speech = await cdp.evaluate(`(async () => {
    const { createAudioPlayer } = await import('/src/components/audio-player.ts');
    const played = [];
    const spoken = [];
    const originalAudio = window.Audio;
    const originalSynthesis = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
    window.Audio = class {
      constructor(url) { this.url = url; }
      async play() { played.push({ path: new URL(this.url).pathname, rate: this.playbackRate }); }
      pause() {}
      removeAttribute() {}
      load() {}
    };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      getVoices: () => [{ lang: 'it-IT', name: 'it' }], cancel: () => {},
      speak: utterance => { spoken.push({ text: utterance.text, lang: utterance.lang, rate: utterance.rate }); },
    } });
    try {
      const { backend } = globalThis.smoke;
      backend.resolveAudioUrl = async (_course, relative) => relative === 'audio/pane.mp3' ? '/audio/pane.mp3' : null;
      const player = createAudioPlayer(backend);
      const defaultRate = player.getRate();
      const mp3 = await player.play({ text: 'pane', courseId: 'smoke_course', relativePath: 'audio/pane.mp3' });
      player.setRate(0.85);
      const fallback = await player.play({ text: 'pane', courseId: 'smoke_course', relativePath: 'audio/missing.mp3' });
      player.stop();
      return { defaultRate, mp3, fallback, played, spoken };
    } finally {
      window.Audio = originalAudio;
      if (originalSynthesis) Object.defineProperty(window, 'speechSynthesis', originalSynthesis);
      else delete window.speechSynthesis;
    }
  })()`);
  assert.ok(Math.abs(speech.spoken[0].rate - 0.85) < 1e-6);
  assert.deepEqual({ ...speech, spoken: speech.spoken.map(({ rate, ...utterance }) => utterance) }, {
    defaultRate: 1, mp3: 'mp3', fallback: 'speech',
    played: [{ path: '/audio/pane.mp3', rate: 1 }], spoken: [{ text: 'pane', lang: 'it-IT' }],
  });
  console.log('PASS MP3 preference and it-IT speech fallback with selected rate');
  await cdp.evaluate('globalThis.smoke.anchor.remove()');
  await checkMobilePortrait(cdp, eventually);
} catch (error) {
  if (browserLog) console.error(browserLog);
  throw error;
} finally {
  try {
    cdp?.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await Promise.race([exited, pause(2000)]);
    }
    await server?.close();
  } finally {
    const actualProfile = await realpath(profile).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (actualProfile !== null) {
      assert.equal(actualProfile, profile);
      assert.equal(dirname(actualProfile), tests);
      await rm(actualProfile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}
