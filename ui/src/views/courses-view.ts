/** 课程库、课程模板及导入校验。 */
import { asCourseManifest, encodeAssetPath, httpAudioUrl, isRecord } from '../bridge/assets';
import type { AudioRequest } from '../components/audio-player';
import { btn, check, el, field, status } from '../components/dom';
import { iconButton } from '../components/icons';
import { openMenu, type MenuHandle } from '../components/menu';
import { showModal, showToast } from '../components/toast';
import { importCourseGroups } from '../state/flashcard-decks';
import { openStudyAt } from '../state/study-progress';
import type { ViewRenderer } from '../main';
import type { CourseManifest } from '../types/content';
import { importPackage } from './settings-modal';

export function createCourseTemplate(): CourseManifest {
  return {
    format: 'itpk.course', schemaVersion: 1, courseId: 'my_italian_course', title: '新意大利语课程',
    subtitle: '', targetLang: 'it-IT', nativeLang: 'zh-CN', version: '0.1.0',
    levelRange: [], modules: [],
  };
}

function assetId(value: string): boolean {
  return /^[\w.-]+$/.test(value) && value !== '.' && value !== '..';
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function validateCourseManifest(value: unknown): CourseManifest {
  const course = asCourseManifest(value);
  if (!course) throw new TypeError('请选择 schemaVersion 为 1 的 itpk.course JSON，并填写课程基本信息。');
  if (![course.courseId, course.targetLang, course.nativeLang].every(assetId)) {
    throw new TypeError('课程 ID 和语言代码只允许使用英文字母、数字、点、下划线和连字符。');
  }
  if (course.subtitle !== undefined && typeof course.subtitle !== 'string') throw new TypeError('副标题须为文本。');
  if (course.levelRange !== undefined && (!Array.isArray(course.levelRange)
    || course.levelRange.some((level) => !['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(level)))) {
    throw new TypeError('课程等级须为 A1 至 C2 的数组。');
  }
  if (course.stats !== undefined && (!isRecord(course.stats)
    || ![course.stats.modules, course.stats.scenes, course.stats.sentences, course.stats.vocab].every(nonNegativeInteger))) {
    throw new TypeError('课程统计须包含非负整数 modules、scenes、sentences 和 vocab。');
  }
  const ids = new Set<string>();
  for (const module of course.modules ?? []) {
    if (!assetId(module.id) || ids.has(module.id) || typeof module.title !== 'string' || !module.title.trim()
      || ![module.order, module.sceneCount, module.sentenceCount].every(nonNegativeInteger)
      || (module.groupCount !== undefined && !nonNegativeInteger(module.groupCount))) {
      throw new TypeError('请检查模块 ID 是否唯一，以及模块顺序、标题和数量字段是否完整。');
    }
    ids.add(module.id);
    encodeAssetPath(module.dataPath);
  }
  if (course.dictPath !== undefined) {
    if (typeof course.dictPath !== 'string') throw new TypeError('词典资源路径须为文本。');
    encodeAssetPath(course.dictPath);
  }
  return course;
}

export function rvAudioRequest(text: string, courseId?: string, path?: string | null, lang?: string): AudioRequest {
  return { text, ...(lang ? { lang } : {}), ...(courseId ? { courseId } : {}), url: path ? httpAudioUrl(path) : null, relativePath: path ?? null };
}

function downloadTemplate(): void {
  const contents = JSON.stringify(createCourseTemplate(), null, 2) + '\n';
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = el('a');
  link.href = url;
  link.download = 'course.template.json';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const renderCoursesView: ViewRenderer = (container, context) => {
  const { backend, store, navigate, signal, layout, chrome } = context;
  const root = el('section', 'rv-courses');
  root.setAttribute('aria-label', '课程库');
  const toolbar = el('div', 'rv-course-toolbar');
  const picker = el('input');
  picker.type = 'file';
  picker.accept = '.json,application/json';
  picker.hidden = true;
  const importButton = btn('导入课程', () => picker.click(), 'btn-s');
  toolbar.append(importButton, btn('下载模板', downloadTemplate));
  const grid = el('div', 'rv-course-grid');
  const more = iconButton('more', '课程库操作');
  more.setAttribute('aria-haspopup', 'menu');
  root.append(toolbar, picker, grid);
  container.replaceChildren(root);
  let ready = store.getState().cache.courses.size > 0;
  let busy = false;
  let menu: MenuHandle | undefined;
  let closeDialog: (() => void) | undefined;

  function syncLayout(): void {
    menu?.close();
    toolbar.hidden = layout.compact;
    chrome.setTopbar(layout.compact ? { title: '课程库', actions: [more] } : null);
  }

  function setBusy(value: boolean): void {
    busy = importButton.disabled = value;
    for (const button of grid.querySelectorAll<HTMLButtonElement>('.rv-course-more')) button.disabled = value;
  }

  function enterStudy(courseId: string): void {
    const position = store.studyProgress.position(courseId);
    if (position) {
      openStudyAt(context, position);
      return;
    }
    store.setActiveCourse(courseId);
    store.setActiveModule(null);
    store.setActiveScene(null);
    navigate('study');
  }

  async function importCourse(file: File): Promise<void> {
    setBusy(true);
    try {
      const course = validateCourseManifest(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
      if (signal.aborted) return;
      const { message, kind } = await importPackage(context, JSON.stringify(course));
      if (!signal.aborted) showToast(message, { kind });
    } catch (error) {
      if (!signal.aborted) showToast(error instanceof Error ? error.message : '导入课程失败', { kind: 'error' });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function syncCourse(course: CourseManifest): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const { groups } = await importCourseGroups(context, course, { signal });
      if (!signal.aborted) {
        if (groups) showToast(`已同步 ${groups} 个句组到闪卡`, { kind: 'success' });
        else showToast('这门课程暂无可同步的句组');
      }
    } catch (error) {
      if (!signal.aborted) showToast(error instanceof Error ? error.message : '同步闪卡失败', { kind: 'error' });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function confirmRemoval(course: CourseManifest): void {
    if (busy) return;
    const body = el('div');
    const clear = check('同时清除学习进度', false);
    const footer = el('footer', 'modal-actions');
    const cancel = btn('取消', () => modal.close());
    cancel.autofocus = true;
    const confirm = btn('确认移除', () => modal.close('remove'), 'btn-s');
    footer.append(cancel, confirm);
    body.append(el('p', '', `从课程库移除「${course.title}」？学习进度默认保留。`),
      field('同时清除学习进度', clear), footer);
    const modal = showModal({ title: '移除课程', body });
    closeDialog = () => modal.close();
    void modal.closed.then(async (result) => {
      closeDialog = undefined;
      if (signal.aborted || result !== 'remove') return;
      setBusy(true);
      try {
        const removed = await backend.removeCourse(course.courseId, !clear.checked);
        store.invalidateCourseAssets(course.courseId);
        await store.refreshCourses(backend);
        if (!signal.aborted) showToast(removed ? '课程已移除' : '课程已不在课程库', { kind: 'success' });
      } catch {
        if (!signal.aborted) showToast('移除课程失败，请重试', { kind: 'error' });
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    });
  }

  function render(): void {
    menu?.close();
    const available = store.availableCourses();
    if (!available.length) {
      grid.replaceChildren(status(ready ? '课程库为空，可导入课程 JSON。' : '正在读取课程…', 'view-empty'));
      return;
    }
    grid.replaceChildren(...available.map((course) => {
      const card = el('article', 'view-pane rv-course-card');
      const info = el('header', 'rv-course-heading');
      const mark = el('span', 'rv-course-mark', [...course.title.trim()][0]?.toUpperCase() ?? '课');
      mark.setAttribute('aria-hidden', 'true');
      const titles = el('div', 'rv-course-titles');
      titles.append(el('h2', '', course.title));
      const cardMore = iconButton('more', `${course.title}的更多操作`);
      cardMore.classList.add('rv-course-more');
      cardMore.setAttribute('aria-haspopup', 'menu');
      cardMore.disabled = busy;
      cardMore.addEventListener('click', () => {
        menu?.close();
        menu = openMenu(cardMore, [
          { label: '同步到闪卡', disabled: !course.modules?.length, run: () => void syncCourse(course) },
          { label: '移除', danger: true, run: () => confirmRemoval(course) },
        ]);
      });
      info.append(mark, titles, cardMore);
      const modules = course.modules ?? [];
      const scenes = course.stats?.scenes ?? modules.reduce((count, item) => count + (item.sceneCount ?? 0), 0);
      const sentences = course.stats?.sentences ?? modules.reduce((count, item) => count + (item.sentenceCount ?? 0), 0);
      const moduleCount = course.stats?.modules ?? modules.length;
      const meta = el('p', 'rv-course-meta', [
        `${moduleCount.toLocaleString('zh-CN')} 模块`, `${scenes.toLocaleString('zh-CN')} 场景`,
        `${sentences.toLocaleString('zh-CN')} 句`, `${course.targetLang}→${course.nativeLang}`,
      ].join(' · '));
      meta.title = meta.textContent ?? '';
      const buttons = el('footer', 'rv-course-actions');
      buttons.append(btn(store.studyProgress.position(course.courseId) ? '继续上次精读 →' : '开始精读',
        () => enterStudy(course.courseId), 'btn-s rv-course-primary'));
      card.append(info, meta, buttons);
      return card;
    }));
  }

  more.addEventListener('click', () => {
    menu?.close();
    menu = openMenu(more, [
      { label: '导入课程', disabled: busy, run: () => picker.click() },
      { label: '下载模板', run: downloadTemplate },
    ]);
  });
  picker.addEventListener('change', () => {
    const file = picker.files?.item(0);
    picker.value = '';
    if (file && !busy) void importCourse(file);
  });
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.cache.courses !== previous.cache.courses) {
      ready = true;
      render();
    }
  });
  const unsubscribeLayout = layout.subscribe(syncLayout);
  syncLayout();
  if (!ready) {
    void store.refreshCourses(backend).catch(() => {
      if (!signal.aborted && !ready) grid.replaceChildren(status('课程读取失败，重新进入课程库可重试。', 'view-empty'));
    });
  }
  render();
  return () => {
    unsubscribe();
    unsubscribeLayout();
    menu?.close();
    closeDialog?.();
  };
};

