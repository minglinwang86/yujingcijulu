// Full app acceptance at phone dimensions in the same disposable Chromium session.
import assert from 'node:assert/strict';

const views = [
  ['dict', '.rv-dict-results [role="option"]'],
  ['courses', '.rv-course-card'],
  ['study', '.st-content .sc-it .word-trigger'],
  ['review', '.fc-deck[data-category="vocabulary"] .fc-deck-go'],
  ['notebooks', '.srs-notebook-link:has([data-kind="builtin"])'],
  ['grammar', '.rv-grammar-reader .rv-chapter-heading h2'],
];

export async function checkMobilePortrait(cdp, eventually) {
  const evaluate = (fn, ...args) => cdp.evaluate(`(${fn})(...${JSON.stringify(args)})`);
  const frame = () => evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const click = (selector) => evaluate(selector => document.querySelector(selector).click(), selector);
  const present = (selector) => evaluate(selector => Boolean(document.querySelector(selector)), selector);
  const back = () => evaluate(async () => { (await import('/src/shell/back-stack.ts')).back.handle(); });

  async function checkWidth(label, width) {
    const dimensions = await evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return { scrollWidth, clientWidth, innerWidth };
    });
    assert.equal(dimensions.innerWidth, width, label);
    assert.ok(dimensions.scrollWidth <= dimensions.innerWidth && dimensions.scrollWidth <= dimensions.clientWidth,
      `${label}: ${JSON.stringify(dimensions)}`);
    return dimensions.scrollWidth;
  }

  async function checkDirectory(directory, entry, selected, label) {
    assert.equal(await present(`${directory}[data-open]`), false, label);
    await click('.app-bar .toc-trigger');
    await eventually(() => present(`${directory}[data-open]`), `${label}: drawer did not open`);
    const title = await evaluate(selector => {
      const button = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length > 0);
      button.click();
      return button.title;
    }, `${directory} ${entry}`);
    await eventually(() => evaluate((directory, selected, title) =>
      !document.querySelector(directory) && document.querySelector(selected)?.title === title,
    directory, selected, title), `${label}: selecting an entry did not close the directory`);
  }

  async function checkSheet(selector, width, label) {
    const sheet = await evaluate(selector => {
      const popup = document.querySelector(selector);
      const content = popup.querySelector('.popover-sheet-content');
      const handle = popup.querySelector('.popover-sheet-handle');
      const { left, right, top, bottom, height } = popup.getBoundingClientRect();
      const handleRect = handle.getBoundingClientRect();
      const { position, borderTopLeftRadius } = getComputedStyle(popup);
      return {
        left, right, top, bottom, height, position, borderTopLeftRadius,
        viewportTop: visualViewport.offsetTop, viewportBottom: visualViewport.offsetTop + visualViewport.height,
        maxHeight: Math.min(visualViewport.height, innerHeight * .75), horizontalOverflow: content.scrollWidth > content.clientWidth
          || popup.scrollWidth > popup.clientWidth,
        visibleHandle: handleRect.height > 0 && popup.contains(document.elementFromPoint(
          handleRect.x + handleRect.width / 2, handleRect.y + handleRect.height / 2)),
        scrollable: content.scrollHeight > content.clientHeight && getComputedStyle(content).overflowY === 'auto',
      };
    }, selector);
    assert.equal(sheet.position, 'fixed', label);
    assert.equal(sheet.borderTopLeftRadius, '16px', label);
    assert.ok(Math.abs(sheet.left) < 1 && Math.abs(sheet.right - width) < 1 && sheet.top >= sheet.viewportTop - 1
      && Math.abs(sheet.bottom - sheet.viewportBottom) < 1 && sheet.height <= sheet.maxHeight + 1
      && sheet.visibleHandle && !sheet.horizontalOverflow, `${label}: ${JSON.stringify(sheet)}`);
    return sheet;
  }

  async function checkKeyboard(selector, inputSelector, width, label, checkManualScroll = false) {
    // Headless Chromium has no mobile IME. Exercise its visual viewport resize path
    // while leaving the real layout viewport and CSS media query unchanged.
    await evaluate(inputSelector => {
      const input = document.querySelector(inputSelector);
      input.focus({ preventScroll: true });
      Object.defineProperties(visualViewport, {
        height: { configurable: true, value: Math.round(innerHeight * .58) },
        offsetTop: { configurable: true, value: 17 },
      });
      visualViewport.dispatchEvent(new Event('resize'));
    }, inputSelector);
    try {
      await frame();
      await checkSheet(selector, width, `${label} with reduced visual viewport`);
      const input = await evaluate((selector, inputSelector) => {
        const content = document.querySelector(`${selector} .popover-sheet-content`).getBoundingClientRect();
        const field = document.querySelector(inputSelector);
        const { top, bottom } = field.getBoundingClientRect();
        return { focused: field === document.activeElement, size: getComputedStyle(field).fontSize,
          top, bottom, contentTop: content.top, contentBottom: content.bottom };
      }, selector, inputSelector);
      assert.equal(input.size, '16px', label);
      assert.ok(input.focused && input.top >= input.contentTop - 1 && input.bottom <= input.contentBottom + 1,
        `${label}: ${JSON.stringify(input)}`);
      if (checkManualScroll) {
        const content = `${selector} .popover-sheet-content`;
        assert.ok(await evaluate(content => document.querySelector(content).scrollTop, content) > 0, label);
        await evaluate(content => { document.querySelector(content).scrollTop = 0; }, content);
        await frame();
        assert.equal(await evaluate(content => document.querySelector(content).scrollTop, content), 0,
          `${label}: manual swiping should stay where the user scrolled`);
      }
    } finally {
      await evaluate(() => {
        delete visualViewport.height;
        delete visualViewport.offsetTop;
        visualViewport.dispatchEvent(new Event('resize'));
      });
      await frame();
    }
  }

  await evaluate(async () => {
    const { app } = await import('/src/main.ts');
    for (let index = 0; index < 14; index++) {
      await app.backend.createNotebook(`${index} ${'Etichettasenzaspazi'.repeat(7)}`, 'word', null);
    }
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });

  for (const [width, height] of [[390, 844], [360, 800], [430, 932]]) {
    const size = `${width}×${height}`;
    const viewWidths = [];
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, screenWidth: width, screenHeight: height,
      deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } });
    await frame();
    await evaluate(() => { location.hash = '#dict'; });
    await eventually(() => evaluate(() => document.documentElement.dataset.view === 'dict'), `${size}: dict did not open`);
    await frame();

    const shell = await evaluate(() => {
      const header = document.querySelector('.app-bar');
      const nav = document.querySelector('.app-nav');
      const title = header.querySelector('.app-brand-name');
      const { top, left, right, bottom } = nav.getBoundingClientRect();
      return {
        height: header.getBoundingClientRect().height, title: title.innerText, titleVisible: title.getClientRects().length > 0,
        languageVisible: header.querySelector('.app-language').getClientRects().length > 0,
        settingsVisible: header.querySelector('.app-settings').getClientRects().length > 0,
        nav: { top, left, right, bottom, position: getComputedStyle(nav).position, zIndex: getComputedStyle(nav).zIndex },
        tabs: [...nav.querySelectorAll('a')].filter(tab => tab.getClientRects().length > 0).map(tab => {
          const box = tab.getBoundingClientRect();
          const label = [...tab.querySelectorAll('span')].find(item => item.getClientRects().length > 0);
          return { width: box.width, height: box.height, top: box.top, icon: tab.querySelector('.ico').getClientRects().length > 0,
            label: label?.textContent, nowrap: label && getComputedStyle(label).whiteSpace === 'nowrap' };
        }),
        mainPadding: parseFloat(getComputedStyle(document.querySelector('.app-main')).paddingBottom),
      };
    });
    assert.equal(shell.title, '语境词句录', size);
    assert.ok(shell.height >= 44 && shell.height <= 46 && shell.titleVisible && shell.languageVisible && shell.settingsVisible,
      `${size}: ${JSON.stringify(shell)}`);
    assert.ok(shell.nav.position === 'fixed' && shell.nav.zIndex === '30' && Math.abs(shell.nav.left) < 1
      && Math.abs(shell.nav.right - width) < 1 && Math.abs(shell.nav.bottom - height) < 1 && shell.mainPadding >= 56,
    `${size}: ${JSON.stringify(shell)}`);
    assert.equal(shell.tabs.length, 5, size);
    assert.deepEqual(shell.tabs.map(({ label }) => label), ['词典', '精读', '闪卡', '学习本', '语法书'], size);
    assert.ok(shell.tabs.every(tab => Math.abs(tab.width - shell.tabs[0].width) < 1 && tab.top === shell.tabs[0].top
      && tab.height >= 55 && tab.icon && tab.nowrap), `${size}: ${JSON.stringify(shell.tabs)}`);

    // 设置在 compact 下为全屏层，返回栈（Android 返回键 / Esc 的同一入口）可关闭它。
    await click('.app-settings');
    await evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
    const settings = await evaluate(() => {
      const dialog = document.querySelector('dialog.srs-settings-modal[open]');
      const { left, top, width, height } = dialog.getBoundingClientRect();
      const lead = dialog.querySelector('.modal-header .icon-btn').getBoundingClientRect();
      return { left, top, width, height, innerWidth, innerHeight, backLeft: lead.left < width / 2,
        tabs: dialog.querySelectorAll('.settings-tabs [role=tab]').length, about: dialog.textContent.includes('语境词句录 v0.2.0 · minglinwang86@gmail.com') };
    });
    assert.ok(Math.abs(settings.left) < 1 && Math.abs(settings.top) < 1 && Math.abs(settings.width - settings.innerWidth) < 1
      && Math.abs(settings.height - settings.innerHeight) < 1 && settings.backLeft && settings.tabs === 4 && settings.about,
    `${size}: ${JSON.stringify(settings)}`);
    await back();
    await eventually(async () => !await present('dialog[open]'), `${size}: back did not close the settings page`);
    console.log(`PASS ${size} 44px context bar with brand, five bottom tabs, full-screen settings closed by the back stack`);

    for (const [route, readySelector] of views) {
      if (route === 'courses') {
        // 课程库不在 compact 底栏中，经路由进入。
        await evaluate(() => { location.hash = '#courses'; });
        await eventually(() => present(`html[data-view="courses"] main ${readySelector}`), `${size}: courses did not load`);
        viewWidths.push(`courses=${await checkWidth(`${size} courses`, width)}`);
        continue;
      }
      const location = await evaluate(route => {
        const link = document.querySelector(`.app-nav a[href="#${route}"]`);
        const tab = link.getBoundingClientRect();
        const x = tab.left + tab.width / 2;
        const y = tab.top + tab.height / 2;
        return { x, y, reachesLink: link.contains(document.elementFromPoint(x, y)) };
      }, route);
      assert.equal(location.reachesLink, true, `${size}: ${route} tab is covered`);
      if (width === 390 && route === 'dict') {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: location.x, y: location.y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await click(`.app-nav a[href="#${route}"]`);
      }
      try {
        await eventually(() => evaluate((route, readySelector) => Boolean(document.querySelector(`html[data-view="${route}"] main ${readySelector}`))
          && document.querySelector(`.app-nav a[href="#${route}"]`).getAttribute('aria-current') === 'page', route, readySelector),
        `${size}: ${route} did not finish loading`);
      } catch (error) {
        const page = await evaluate(({ x, y }) => ({ hash: window.location.hash, route: document.documentElement.dataset.view,
          hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 180), content: document.querySelector('main').innerText.slice(0, 240) }), location);
        throw new Error(`${error.message}: ${JSON.stringify(page)}`, { cause: error });
      }
      if (route === 'notebooks') {
        await click(readySelector);
        const detail = '.ui-sheet[aria-label="学习本条目"]';
        await eventually(() => present(`${detail}[data-open] .srs-notebook-item`), `${size}: built-in notebook did not load`);
        await checkWidth(`${size} notebook detail`, width);
        await back();
        await eventually(async () => !await present(detail), `${size}: back did not close the notebook detail`);
      }
      await frame();
      viewWidths.push(`${route}=${await checkWidth(`${size} ${route}`, width)}`);

      if (route === 'dict') {
        assert.equal(await evaluate(() => getComputedStyle(document.querySelector('.rv-dict input[type="search"]')).fontSize), '16px', size);
        await click(readySelector);
        const detail = '.ui-sheet[data-side="full"]';
        await eventually(() => present(`${detail}[data-open] .rv-dict-headword`), `${size}: dictionary detail did not open`);
        await checkWidth(`${size} dictionary detail`, width);
        await back();
        await eventually(async () => !await present(detail), `${size}: back did not close the dictionary detail`);
      }

      if (route === 'study') {
        await evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await frame();
        await evaluate(() => Promise.allSettled([...document.querySelectorAll('.st-player, .app-nav')]
          .flatMap(element => element.getAnimations().map(animation => animation.finished))));
        const dock = await evaluate(() => {
          const element = document.querySelector('.st-player');
          const dock = element.getBoundingClientRect();
          const tabs = document.querySelector('.app-nav').getBoundingClientRect();
          const padding = parseFloat(getComputedStyle(document.querySelector('.app-main')).paddingBottom);
          return { gap: tabs.top - dock.bottom, left: dock.left, right: dock.right, top: dock.top, height: dock.height,
            overflow: element.scrollWidth > element.clientWidth, padding,
            controls: [...element.querySelectorAll('.st-player-key')].filter(button => button.getClientRects().length).length };
        });
        assert.ok(Math.abs(dock.gap - 8) < 1 && dock.left >= 0 && dock.right <= width && dock.top > 52 && !dock.overflow
          && dock.height === 48 && dock.controls === 3 && dock.padding >= dock.height, `${size}: ${JSON.stringify(dock)}`);

        await checkDirectory('.ui-sheet[aria-label="精读目录"]', '.toc-leaf:not([aria-current])',
          '.st-layout .toc-leaf[aria-current]', `${size} reading directory`);
        // Settle the directory's smooth jump before testing unrelated touch gestures.
        await evaluate(() => window.scrollTo({ top: window.scrollY, behavior: 'instant' }));
        await click(readySelector);
        await eventually(() => present('.word-popover textarea:enabled'), `${size}: the word sheet did not finish loading`);
        await frame();
        await checkSheet('.word-popover', width, `${size} word sheet`);
        await checkKeyboard('.word-popover', '.word-popover textarea', width, `${size} word note`);
        await click('.word-popover .wp-nb');
        await eventually(() => present('.notebook-popover .nbp-row'), `${size}: the notebook sheet did not finish loading`);
        await frame();
        const notebook = await checkSheet('.notebook-popover', width, `${size} notebook sheet`);
        assert.equal(notebook.scrollable, true, size);
        await checkKeyboard('.notebook-popover', '.notebook-popover .nbp-new .txt', width, `${size} notebook name`, true);
        await checkWidth(`${size} study with sheets open`, width);
        const handle = await evaluate(() => {
          const box = document.querySelector('.notebook-popover .popover-sheet-handle').getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [handle] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: handle.x, y: handle.y + 100 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await eventually(async () => !await present('.notebook-popover'), `${size}: dragging the handle did not close the notebook sheet`);
        assert.equal(await evaluate(() => document.activeElement.matches('.word-popover .wp-nb')), true, size);
        await evaluate(() => document.querySelector('.word-popover').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        await eventually(async () => !await present('.word-popover'), `${size}: Esc did not close the word sheet via the back stack`);
        assert.equal(await evaluate(() => document.documentElement.dataset.overlay === undefined), true, size);
        await frame();
        // 向下滚动收起底栏，回到顶部恢复。
        await evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await frame();
        await evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }));
        await eventually(() => evaluate(() => document.documentElement.dataset.chrome === 'collapsed'), `${size}: tab bar did not collapse on scroll`);
        await evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await eventually(() => evaluate(() => document.documentElement.dataset.chrome === undefined), `${size}: tab bar did not return at the top`);
        console.log(`PASS ${size} 48px reading dock, directory drawer, and both sheets with a reduced visual viewport, touch dismissal, and focus restoration`);
      }

      if (route === 'review') {
        await click(readySelector);
        await eventually(() => present('.fc-stage[data-face="front"] .fc-dock > button:enabled'), `${size}: the review card did not load`);
        await click('.fc-dock > button');
        await eventually(() => present('.fc-rating:enabled'), `${size}: the FSRS ratings did not load`);
        const ratings = await evaluate(() => [...document.querySelectorAll('.fc-rating')].map(button => {
          const { left, top, height } = button.getBoundingClientRect();
          return { label: button.querySelector('span').textContent, left, top, height };
        }));
        assert.deepEqual(ratings.map(({ label }) => label), ['重来', '困难', '良好', '简单'], size);
        assert.ok(ratings.every((rating, index) => rating.top === ratings[0].top && rating.height >= 44
          && (!index || rating.left > ratings[index - 1].left)), `${size}: ${JSON.stringify(ratings)}`);
        const immersive = await evaluate(() => ({
          active: document.documentElement.hasAttribute('data-immersive'),
          hiddenChrome: [...document.querySelectorAll('.app-bar, .app-nav')].every(element => !element.getClientRects().length),
          scrollHeight: document.scrollingElement.scrollHeight, innerHeight, viewportHeight: visualViewport.height,
          stageHeight: document.querySelector('.fc-stage').getBoundingClientRect().height,
        }));
        assert.ok(immersive.active && immersive.hiddenChrome && immersive.scrollHeight <= immersive.innerHeight,
          `${size}: ${JSON.stringify(immersive)}`);
        await checkWidth(`${size} review session`, width);
        await back();
        await eventually(() => present('.fc-hall:not([hidden])'), `${size}: back did not return to the flashcard hall`);
        console.log(`PASS ${size} immersive FSRS-6 review, one row of four ratings, and return to the flashcard hall`);
      }

      if (route === 'grammar') {
        const tables = await evaluate(() => [...document.querySelectorAll('.rv-table-scroll')].map(wrapper => {
          const { left, right } = wrapper.getBoundingClientRect();
          return { left, right, overflowX: getComputedStyle(wrapper).overflowX };
        }));
        assert.ok(tables.length > 0 && tables.every(table => table.left >= 0 && table.right <= width
          && ['auto', 'scroll'].includes(table.overflowX)), `${size}: ${JSON.stringify(tables)}`);
        await checkDirectory('.ui-sheet[aria-label="章节目录"]', '.toc-leaf:not([aria-current])',
          '.rv-grammar-layout .toc-leaf[aria-current]', `${size} grammar directory`);
        await checkWidth(`${size} selected grammar chapter`, width);
        console.log(`PASS ${size} grammar directory selection and ${tables.length} contained grammar table(s)`);
      }
    }
    console.log(`PASS ${size} five fixed bottom tabs and zero horizontal page overflow (${viewWidths.join(', ')})`);
  }
}
