/**
 * 设置：显示与播放 / 闪卡（含 FSRS-6）/ 内容包 / 备份与关于。
 * regular/wide 为 660px 居中弹窗；compact 为全屏层（左上 ← 返回）。原生 <dialog> 登记进返回栈。
 */
import { asCourseManifest, asDictPack, asGrammarBook, isRecord } from '../bridge/assets';
import { validateParams } from '../bridge/fsrs';
import { el } from '../components/dom';
import { icon } from '../components/icons';
import { settingControl } from '../components/setting-controls';
import { confirmDialog, showModal, showToast } from '../components/toast';
import { APP_AUTHOR_EMAIL, APP_NAME_ZH, APP_VERSION } from '../config/brand';
import type { AppContext, SettingsTab } from '../main';
import { layout } from '../shell/layout';
import type { UiSettings } from '../state/store';
import { LEGACY_COURSE_ID } from '../types/srs';
import type { JsonValue, SrsParams } from '../types/srs';

type ParamFields = Record<keyof SrsParams, string>;
type PackageFormat = 'itpk.course' | 'itpk.grammar-book' | 'itpk.dict-pack';
type BackupKind = 'native' | 'legacy';
export type Feedback = { message: string; kind: 'success' | 'error' };
type RunOperation = (
  status: HTMLElement, pending: string, operation: () => Promise<Feedback | undefined>,
) => Promise<void>;

const retentionLabel = '目标留存率';
const integerFields = {
  dailyNewLimit: { label: '每日新卡上限', min: 0, max: 0xffff_ffff },
  dailyReviewLimit: { label: '每日复习上限', min: 0, max: 0xffff_ffff },
  maxIntervalDays: { label: '最大间隔（天）', min: 1, max: 36_500 },
  rolloverHour: { label: '学习日切换小时', min: 0, max: 23 },
} as const;
const stepFields = {
  learningStepsMin: '学习步长（分钟）',
  relearningStepsMin: '重学步长（分钟）',
} as const;
const packageLabels = {
  'itpk.course': '课程',
  'itpk.grammar-book': '语法书',
  'itpk.dict-pack': '词典',
} satisfies Record<PackageFormat, string>;
const packageReaders = {
  'itpk.course': asCourseManifest,
  'itpk.grammar-book': asGrammarBook,
  'itpk.dict-pack': asDictPack,
};
const backupTables = [
  'courses', 'course_sentences_index', 'grammar_books', 'grammar_chapter_state', 'dict_packs',
  'custom_word_notes', 'srs_cards', 'sentence_pass', 'notebooks', 'notebook_items', 'revlog', 'srs_settings',
] as const;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  return '请稍后重试';
}

function decimal(text: string): number {
  const value = text.trim();
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ? Number(value) : NaN;
}

function numberList(text: string): number[] {
  return text.trim() ? text.trim().split(/[,，]/).map(decimal) : [];
}

/** Parse form fields and apply the shared FSRS numeric bounds. Empty steps disable that step sequence. */
export function parseFsrsParams(input: ParamFields): SrsParams {
  const desiredRetention = decimal(input.desiredRetention);
  if (!Number.isFinite(desiredRetention) || desiredRetention < 0.70 || desiredRetention > 0.99) {
    throw new RangeError(`${retentionLabel}应在 0.70–0.99 之间`);
  }
  function integer(key: keyof typeof integerFields): number {
    const { label, min, max } = integerFields[key];
    const value = decimal(input[key]);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new RangeError(`${label}应为 ${min}–${max} 之间的整数`);
    }
    return value;
  }
  function steps(key: keyof typeof stepFields): number[] {
    const values = numberList(input[key]);
    if (values.some((value) => !Number.isFinite(value) || value <= 0)) {
      throw new RangeError(`${stepFields[key]}应填写用逗号分隔的正数`);
    }
    return values;
  }
  const weights = numberList(input.weights);
  if (weights.length !== 21 || weights.some((weight) => !Number.isFinite(weight))) {
    throw new RangeError('FSRS-6 权重必须是用逗号分隔的 21 个有限数');
  }
  try {
    return validateParams({
      desiredRetention,
      dailyNewLimit: integer('dailyNewLimit'),
      dailyReviewLimit: integer('dailyReviewLimit'),
      maxIntervalDays: integer('maxIntervalDays'),
      rolloverHour: integer('rolloverHour'),
      learningStepsMin: steps('learningStepsMin'),
      relearningStepsMin: steps('relearningStepsMin'),
      weights,
    });
  } catch (error) {
    const message = messageOf(error);
    const weight = /^Weight (\d+) must be in \[(.+)\]$/.exec(message);
    if (weight) throw new RangeError(`FSRS-6 权重 w${weight[1]} 应在 [${weight[2]}] 范围内`);
    for (const [key, label] of Object.entries(stepFields)) {
      if (message === `Invalid ${key}`) throw new RangeError(`${label}超出可保存的时间范围`);
    }
    throw error;
  }
}

function readJson(json: string, label: string): JsonValue {
  if (!json.trim()) throw new TypeError(`请选择或填写${label} JSON`);
  try {
    return JSON.parse(json.trim()) as JsonValue;
  } catch {
    throw new TypeError(`${label} JSON 格式无效`);
  }
}

/** Choose the registration API from the format and keep the original manifest as its input. */
export function parseContentPackage(json: string): { format: PackageFormat; manifest: JsonValue; title: string } {
  const data = readJson(json, '内容包');
  const format = isRecord(data) ? data.format : undefined;
  if (format !== 'itpk.course' && format !== 'itpk.grammar-book' && format !== 'itpk.dict-pack') {
    const value = typeof format === 'string' ? format : '缺少 format 字段';
    throw new TypeError(`无法识别内容包格式（${value}）`);
  }
  if (!isRecord(data) || data.schemaVersion !== 1) {
    throw new TypeError(`${packageLabels[format]}包需要 schemaVersion 1`);
  }
  const pack = packageReaders[format](data);
  if (!pack || typeof pack.title !== 'string' || !pack.title.trim()) {
    throw new TypeError(`${packageLabels[format]}包字段缺失或格式无效`);
  }
  return { format, manifest: data, title: pack.title };
}

function readBackup(json: string): { kind: BackupKind; courseIds: string[] } {
  const data = readJson(json, '备份');
  if (!isRecord(data)) throw new TypeError('备份 JSON 应为对象');
  if (data.format === 'itpk.study-backup') {
    if (data.schemaVersion !== 1) throw new TypeError('完整学习备份需要 schemaVersion 1');
    const tables = data.tables;
    if (!isRecord(tables) || !Array.isArray(tables.courses)) throw new TypeError('备份缺少学习数据表');
    const missing = backupTables.find((name) => !Array.isArray(tables[name]));
    if (missing) throw new TypeError(`备份数据表缺失或格式无效：${missing}`);
    const courseIds = tables.courses.flatMap((row) =>
      isRecord(row) && typeof row.course_id === 'string' ? [row.course_id] : []);
    return { kind: 'native', courseIds };
  }
  // The original HTML exporter used itpk.srs.v1 as its storage key and omitted a format field.
  if (data.format !== undefined && data.format !== 'itpk.srs.v1') throw new TypeError('无法识别备份格式');
  if (data.version !== 1) throw new TypeError('无法识别备份格式，旧版 HTML 需要 version 1');
  if (!isRecord(data.params) || typeof data.nextNotebookId !== 'number'
      || !Number.isSafeInteger(data.nextNotebookId) || data.nextNotebookId < 1
      || !['srs_cards', 'sentence_pass', 'notebooks', 'revlog'].every((name) => Array.isArray(data[name]))) {
    throw new TypeError('旧版 HTML 备份缺少参数、学习本或进度数据');
  }
  return { kind: 'legacy', courseIds: [LEGACY_COURSE_ID] };
}

/** Check the backup envelope before confirmation. The backend validates records and relationships on import. */
export function validateBackupJson(json: string): BackupKind {
  return readBackup(json).kind;
}

function button(text: string, ghost = false): HTMLButtonElement {
  const element = el('button', ghost ? 'btn-s ghost' : 'btn-s', text);
  element.type = 'button';
  return element;
}

function field(name: string, control: HTMLElement): HTMLLabelElement {
  const label = el('label', 'srs-settings-field');
  label.append(el('span', '', name), control);
  return label;
}

/** 设置内的分组卡片：标题 + 一行说明 + 控件。 */
function card(title: string, hint: string, ...children: HTMLElement[]): HTMLElement {
  const section = el('div', 'srs-settings-card');
  const head = el('div', 'srs-settings-card-head');
  head.append(el('h3', 'srs-settings-card-title', title));
  if (hint) head.append(el('p', 'srs-settings-card-hint', hint));
  section.append(head, ...children);
  return section;
}

function numberInput(min: number, max: number, step = '1'): HTMLInputElement {
  const input = el('input', 'txt');
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.step = step;
  return input;
}

function jsonFileInput(): HTMLInputElement {
  const file = el('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  return file;
}

function statusRegion(): HTMLElement {
  const status = el('p', 'srs-settings-status');
  status.setAttribute('role', 'status');
  return status;
}

function setStatus(status: HTMLElement, message = '', kind = 'info'): void {
  status.dataset.kind = kind;
  status.textContent = message;
}

function success(message: string): Feedback {
  return { kind: 'success', message };
}

/** 一组设置行组成的卡片。 */
function settingsCard(context: AppContext, title: string, keys: readonly (keyof UiSettings)[]): HTMLElement {
  return card(title, '', ...keys.map((key) => settingControl(context.store, key)));
}

function createDisplayPanel(context: AppContext): HTMLElement {
  const panel = el('div', 'srs-settings-form');
  panel.append(
    settingsCard(context, '外观与启动', ['theme', 'cardDensity', 'startView', 'targetLang']),
    settingsCard(context, '播放', ['audioRate', 'audioVolume', 'autoReadOnStep', 'readerBar']),
    settingsCard(context, '精读显示', ['showChinese', 'showNotes', 'breakdownDefaultOpen', 'vocabCollapsed', 'tocExpandLevel']),
  );
  return panel;
}

function createAboutCard(): HTMLElement {
  const line = el('p', 'srs-settings-about');
  const mail = el('a', '', APP_AUTHOR_EMAIL);
  mail.href = `mailto:${APP_AUTHOR_EMAIL}`;
  line.append(`${APP_NAME_ZH} v${APP_VERSION} · `, mail);
  return card('关于与联系作者', '问题反馈、课程建议或合作，欢迎来信。', line);
}

function createParamsPanel({ backend }: AppContext, run: RunOperation) {
  const form = document.createElement('form');
  form.className = 'srs-settings-form';
  form.noValidate = true;
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'srs-settings-form';
  const status = statusRegion();
  const retry = button('重新读取参数', true);
  const editor = document.createElement('div');
  editor.className = 'srs-settings-form';
  const grid = document.createElement('div');
  grid.className = 'srs-settings-grid';
  const retention = numberInput(0.70, 0.99, 'any');
  retention.setAttribute('aria-label', retentionLabel);
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0.70';
  slider.max = '0.99';
  slider.step = '0.01';
  slider.setAttribute('aria-label', `${retentionLabel}滑块`);
  slider.addEventListener('input', () => {
    retention.value = Number(slider.value).toFixed(2);
    setStatus(status);
  });
  retention.addEventListener('input', () => {
    if (retention.value && retention.validity.valid) slider.value = retention.value;
  });
  const retentionField = document.createElement('div');
  retentionField.className = 'srs-settings-field';
  const caption = document.createElement('span');
  caption.textContent = retentionLabel;
  const retentionControls = document.createElement('div');
  retentionControls.className = 'srs-settings-retention';
  retentionControls.append(slider, retention);
  retentionField.append(caption, retentionControls);
  editor.append(retentionField);

  const inputs = new Map<keyof SrsParams, HTMLInputElement | HTMLTextAreaElement>();
  inputs.set('desiredRetention', retention);
  for (const key of Object.keys(integerFields) as (keyof typeof integerFields)[]) {
    const { min, max, label } = integerFields[key];
    const input = numberInput(min, max);
    inputs.set(key, input);
    grid.append(field(label, input));
  }
  for (const key of Object.keys(stepFields) as (keyof typeof stepFields)[]) {
    const input = document.createElement('input');
    input.className = 'txt';
    input.placeholder = '例如 1, 10（留空停用）';
    inputs.set(key, input);
    grid.append(field(stepFields[key], input));
  }
  const advanced = document.createElement('details');
  advanced.className = 'srs-settings-advanced';
  const summary = document.createElement('summary');
  summary.textContent = '高级设置';
  const weights = document.createElement('textarea');
  weights.className = 'note-ta';
  weights.rows = 4;
  weights.spellcheck = false;
  inputs.set('weights', weights);
  advanced.append(summary, field('21 个 FSRS-6 权重（w0–w20，逗号分隔）', weights));

  const actions = document.createElement('div');
  actions.className = 'btns srs-settings-actions';
  const save = button('保存参数');
  save.type = 'submit';
  const reset = button('恢复默认', true);
  actions.append(save, reset);
  editor.append(grid, advanced, actions);
  fieldset.append(editor, retry);
  form.append(fieldset, status);
  editor.hidden = true;
  retry.hidden = true;

  function fill(params: SrsParams): void {
    for (const [key, input] of inputs) {
      const value = params[key];
      input.value = typeof value === 'number' ? String(value) : value.join(', ');
    }
    slider.value = retention.value;
    editor.hidden = false;
    retry.hidden = true;
  }
  async function load(): Promise<undefined> {
    editor.hidden = true;
    retry.hidden = false;
    fill(await backend.getParams());
    return undefined;
  }
  retry.addEventListener('click', () => void run(status, '正在读取 FSRS-6 参数…', load));
  function changed(params: SrsParams): void {
    fill(params);
    window.dispatchEvent(new Event('itpk:srs-params-changed'));
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(status, '正在保存 FSRS-6 参数…', async () => {
      const fields = Object.fromEntries([...inputs].map(([key, input]) => [key, input.value])) as ParamFields;
      const params = parseFsrsParams(fields);
      changed(await backend.updateParams(params));
      return success('FSRS-6 参数已保存');
    });
  });
  reset.addEventListener('click', () => void run(status, '正在恢复默认参数…', async () => {
    changed(await backend.resetParams());
    return success('已恢复默认参数');
  }));
  return { element: form, fieldset, status, load };
}

/** 内容包唯一的导入实现：按 format 注册课程 / 语法书 / 词典并刷新列表（课程库「导入课程」也调用它）。 */
export async function importPackage({ backend, store }: Pick<AppContext, 'backend' | 'store'>, json: string): Promise<Feedback> {
  const { format, manifest, title } = parseContentPackage(json);
  const now = Date.now();
  let refresh: () => Promise<unknown>;
  switch (format) {
    case 'itpk.course': {
      await backend.registerCourse(manifest, now);
      const course = asCourseManifest(manifest);
      if (course) store.invalidateCourseAssets(course.courseId);
      refresh = () => store.refreshCourses(backend);
      break;
    }
    case 'itpk.grammar-book':
      await backend.registerGrammarBook(manifest, now);
      refresh = () => store.refreshGrammarBooks(backend);
      break;
    case 'itpk.dict-pack':
      await backend.registerDictPack(manifest, now);
      refresh = () => store.refreshDictPacks(backend);
      break;
  }
  const imported = `已导入${packageLabels[format]}《${title}》`;
  try {
    await refresh();
    return success(imported);
  } catch (error) {
    return { kind: 'error', message: `${imported}，刷新列表失败：${messageOf(error)}` };
  }
}

function createPackagePanel(context: AppContext, run: RunOperation) {
  const form = document.createElement('form');
  form.className = 'srs-settings-form';
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'srs-settings-form';
  const file = jsonFileInput();
  const importButton = button('导入内容包');
  importButton.type = 'submit';
  const actions = document.createElement('div');
  actions.className = 'btns srs-settings-actions';
  actions.append(importButton);
  const status = statusRegion();
  fieldset.append(card('导入内容包', '支持课程、语法书与离线词典 JSON；导入后列表自动刷新。',
    field('课程、语法书或词典 JSON', file), actions));
  form.append(fieldset, status);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(status, '正在导入内容包…', async () => {
      const selected = file.files?.[0];
      if (!selected) throw new Error('请选择要导入的 JSON 文件');
      const feedback = await importPackage(context, await selected.text());
      file.value = '';
      return feedback;
    });
  });
  return { element: form, fieldset };
}

function downloadBackup(json: string, host: HTMLElement): void {
  const date = new Date();
  const stamp = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-');
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `italian-study-backup-${stamp}.json`;
  link.hidden = true;
  (host.isConnected ? host : document.body).append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function createBackupPanel({ backend, store }: AppContext, run: RunOperation, reloadParams: () => Promise<void>) {
  const form = document.createElement('form');
  form.className = 'srs-settings-form';
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'srs-settings-form';
  const status = statusRegion();
  const exportButton = button('导出完整学习备份 JSON', true);
  const file = jsonFileInput();
  const pasted = document.createElement('textarea');
  pasted.className = 'note-ta';
  pasted.rows = 5;
  pasted.spellcheck = false;
  file.addEventListener('change', () => { if (file.files?.length) pasted.value = ''; });
  pasted.addEventListener('input', () => { if (pasted.value.trim()) file.value = ''; });
  const importButton = button('导入备份 / 迁移旧版 HTML 进度');
  importButton.type = 'submit';
  const actions = document.createElement('div');
  actions.className = 'btns srs-settings-actions';
  actions.append(importButton);
  const exportActions = document.createElement('div');
  exportActions.className = 'btns srs-settings-actions';
  exportActions.append(exportButton);
  fieldset.append(
    card('导出备份', '下载包含课程记录、学习进度、学习本与 FSRS 参数的完整 JSON。', exportActions),
    card('导入备份 / 迁移旧版', '选择文件或粘贴 JSON 二选一；导入前会再次确认。',
      field('选择备份 JSON 文件', file), field('或粘贴备份 JSON', pasted), actions),
  );
  form.append(fieldset, status);

  exportButton.addEventListener('click', () => void run(status, '正在导出备份…', async () => {
    downloadBackup(await backend.exportBackupJson(), form);
    return success('已开始下载完整学习备份');
  }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(status, '正在检查备份…', async () => {
      const selected = file.files?.[0];
      const json = (selected ? await selected.text() : pasted.value).trim();
      const { kind, courseIds } = readBackup(json);
      const confirmed = await confirmDialog({
        title: kind === 'native' ? '恢复完整学习备份' : '迁移旧版 HTML 进度',
        message: kind === 'native'
          ? '备份将替换当前的课程记录、学习进度、学习本和 FSRS 参数。'
          : '迁移将替换默认课程的相关进度，并采用旧版备份中的 FSRS 参数。',
        confirmLabel: '确认导入',
      });
      if (!confirmed) return undefined;
      setStatus(status, '正在恢复学习数据…');
      const affected = new Set(courseIds);
      if (kind === 'native') {
        for (const id of store.getState().cache.courses.keys()) affected.add(id);
      }
      await backend.importBackupJson(json);
      file.value = '';
      pasted.value = '';
      for (const id of affected) store.invalidateCourseAssets(id);
      const refreshed = await Promise.allSettled([
        store.refreshCourses(backend), store.refreshGrammarBooks(backend), store.refreshDictPacks(backend), reloadParams(),
      ]);
      window.dispatchEvent(new Event('itpk:srs-backup-restored'));
      const imported = kind === 'native' ? '已恢复完整学习备份' : '已迁移旧版 HTML 学习进度';
      const failed = refreshed.find((result) => result.status === 'rejected');
      return failed
        ? { kind: 'error', message: `${imported}，部分数据刷新失败：${messageOf(failed.reason)}` }
        : success(imported);
    });
  });
  return { element: form, fieldset };
}

let settingsId = 0;

const TABS: readonly { id: SettingsTab; title: string }[] = [
  { id: 'display', title: '显示与播放' },
  { id: 'srs', title: '闪卡' },
  { id: 'packs', title: '内容包' },
  { id: 'backup', title: '备份与关于' },
];

export function openSettingsModal(context: AppContext, trigger?: HTMLElement | null, initialTab: SettingsTab = 'display'): void {
  const body = el('div', 'srs-settings');
  const tabList = el('div', 'ui-seg settings-tabs');
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-label', '设置分类');
  const fieldsets: HTMLFieldSetElement[] = [];
  let busy = false;
  const run: RunOperation = async (status, pending, operation) => {
    if (busy) return;
    busy = true;
    for (const fieldset of fieldsets) fieldset.disabled = true;
    setStatus(status, pending);
    try {
      const feedback = await operation();
      setStatus(status, feedback?.message, feedback?.kind);
      if (feedback && !status.isConnected) showToast(feedback.message, { kind: feedback.kind });
    } catch (error) {
      const message = messageOf(error);
      setStatus(status, message, 'error');
      if (!status.isConnected) showToast(message, { kind: 'error' });
    } finally {
      busy = false;
      for (const fieldset of fieldsets) fieldset.disabled = false;
    }
  };
  const params = createParamsPanel(context, run);
  const packs = createPackagePanel(context, run);
  const backup = createBackupPanel(context, run, async () => {
    try {
      await params.load();
      setStatus(params.status);
    } catch (error) {
      setStatus(params.status, `无法读取 FSRS-6 参数：${messageOf(error)}`, 'error');
      throw error;
    }
  });
  fieldsets.push(params.fieldset, packs.fieldset, backup.fieldset);
  const srs = el('div', 'srs-settings-form');
  srs.append(
    settingsCard(context, '出卡与评分', ['cardDirection', 'autoPlay', 'ratingMode', 'showIntervals', 'groupLayout']),
    card('FSRS-6 记忆参数', '目标留存率、每日上限与学习步长；修改后对之后的评分生效。', params.element),
  );
  const backupTab = el('div', 'srs-settings-form');
  backupTab.append(backup.element, createAboutCard());
  const contents: Record<SettingsTab, HTMLElement> = {
    display: createDisplayPanel(context), srs, packs: packs.element, backup: backupTab,
  };
  const modalId = ++settingsId;
  const tabs = TABS.map(({ id, title }) => {
    const tab = el('button', 'ui-seg-btn', title);
    tab.type = 'button';
    tab.id = `srs-settings-tab-${modalId}-${id}`;
    tab.setAttribute('role', 'tab');
    const panel = el('section', 'srs-settings-panel');
    panel.id = `srs-settings-panel-${modalId}-${id}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    panel.append(contents[id]);
    tab.setAttribute('aria-controls', panel.id);
    return { tab, panel };
  });
  function select(index: number, focus = false): void {
    for (const [position, { tab, panel }] of tabs.entries()) {
      const selected = position === index;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-selected', String(selected));
      panel.hidden = !selected;
      if (selected) {
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (focus) tab.focus();
      }
    }
  }
  body.append(tabList, ...tabs.map(({ panel }) => panel));
  for (const [index, { tab }] of tabs.entries()) {
    tabList.append(tab);
    tab.addEventListener('click', () => select(index));
    tab.addEventListener('keydown', (event) => {
      const last = tabs.length - 1;
      const destinations: Record<string, number> = {
        ArrowLeft: index === 0 ? last : index - 1,
        ArrowRight: index === last ? 0 : index + 1,
        Home: 0, End: last,
      };
      if (!Object.hasOwn(destinations, event.key)) return;
      event.preventDefault();
      select(destinations[event.key]!, true);
    });
  }
  trigger?.focus();
  const modal = showModal({ title: '设置', body, persistent: true });
  modal.element.classList.add('srs-settings-modal');
  if (layout.compact) {
    // compact 为全屏层：关闭键换成左上角「← 返回」。
    const close = modal.element.querySelector<HTMLButtonElement>('.modal-header .icon-btn');
    if (close) {
      close.replaceChildren(icon('back'));
      close.title = '返回';
      close.setAttribute('aria-label', '返回');
      close.dataset.act = 'back';
    }
  }
  select(Math.max(0, TABS.findIndex(({ id }) => id === initialTab)));
  void run(params.status, '正在读取 FSRS-6 参数…', params.load);
}
