/** 设置控件工厂：设置弹窗「显示与播放 / 闪卡」与精读「显示」菜单共用同一实现，控件随 store 自动同步。 */
import { TOC_LEVELS } from '../state/language';
import {
  AUDIO_RATES, AUDIO_VOLUME_STEP, VIEWS, VIEW_TITLES,
} from '../state/store';
import type { AppStore, UiSettings } from '../state/store';
import { el, segmented, select, uiSwitch } from './dom';
import { icon } from './icons';
import { showToast } from './toast';

type Key = keyof UiSettings;
type Options = readonly (readonly [string, string])[];

const labels: Record<Key, [string, string?]> = {
  theme: ['主题'],
  targetLang: ['目标学习语言', '决定课程、词典与系统朗读所用的语言'],
  startView: ['启动默认页', '打开应用时进入的页面'],
  audioRate: ['语速'],
  audioVolume: ['音量', '只影响本应用的音频与系统朗读'],
  audioMuted: ['静音'],
  cardDensity: ['卡片密度', '紧凑：少留白、无阴影；舒适：带边框与阴影'],
  readerBar: ['精读播控条', '隐藏 / 3 键（‹ ▶ ›）/ 5 键（另加 « » 跳场景）'],
  breakdownDefaultOpen: ['默认展开拆句'],
  showChinese: ['显示中文'],
  showNotes: ['显示注释'],
  tocExpandLevel: ['目录默认展开层级'],
  vocabCollapsed: ['默认收起高频核心词'],
  autoReadOnStep: ['切句自动朗读'],
  cardDirection: ['出卡方向', '产出：看中文说意语；辨认：看意语想中文；盲听：只听音频'],
  autoPlay: ['翻面自动朗读', '盲听方向下始终在正面朗读'],
  ratingMode: ['评分档位', '2 档：忘了 = 重来，记住了 = 良好'],
  showIntervals: ['评分键显示间隔'],
  groupLayout: ['组卡布局', '分页：一屏多句；单句专注：每页 1 句'],
};

const choices: Partial<Record<Key, Options>> = {
  theme: [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']],
  audioRate: AUDIO_RATES.map((rate) => [String(rate), rate === 1 ? '1.0x' : `${rate}x`] as const),
  cardDensity: [['compact', '紧凑'], ['comfortable', '舒适']],
  readerBar: [['hidden', '隐藏'], ['basic', '3 键'], ['extended', '5 键']],
  tocExpandLevel: TOC_LEVELS.map(([level, name]) => [String(level), name] as const),
  cardDirection: [['recall', '产出'], ['recognize', '辨认'], ['listen', '盲听']],
  autoPlay: [['off', '关'], ['front', '正面'], ['back', '背面'], ['both', '正反面']],
  ratingMode: [['4', '4 档'], ['2', '2 档']],
  groupLayout: [['paged', '分页'], ['focus', '单句专注']],
};

/** 将控件的字符串值还原为设置字段的类型。 */
function decode(key: Key, value: string): Partial<UiSettings> {
  if (key === 'audioRate' || key === 'tocExpandLevel' || key === 'ratingMode') return { [key]: Number(value) } as Partial<UiSettings>;
  return { [key]: value } as Partial<UiSettings>;
}

export function settingLabel(key: Key): string {
  return labels[key][0];
}

/** 一行设置：标题（可带一行说明）+ 控件。 */
export function settingControl(store: AppStore, key: Key): HTMLElement {
  const [title, hint] = labels[key];
  const row = el('div', 'ui-setting');
  row.dataset.key = key;
  const text = el('div', 'ui-setting-text');
  const caption = el('span', 'ui-setting-label', title);
  caption.id = `ui-setting-${key}-${Math.random().toString(36).slice(2, 8)}`;
  text.append(caption);
  if (hint) text.append(el('small', 'ui-setting-hint', hint));
  row.append(text);

  function update(patch: Partial<UiSettings>): void {
    try { store.updateSettings(patch); }
    catch (error) {
      sync();
      showToast(`设置保存失败：${error instanceof Error ? error.message : '请稍后重试'}`, { kind: 'error' });
    }
  }

  let sync: () => void;
  const current = () => store.getState().settings;
  const value = current()[key];
  const options = choices[key];
  if (typeof value === 'boolean') {
    const control = uiSwitch(title, value, (checked) => update({ [key]: checked } as Partial<UiSettings>));
    row.append(control);
    sync = () => control.setChecked(current()[key] as boolean);
  } else if (key === 'audioVolume') {
    const box = el('div', 'ui-volume');
    const mute = el('button', 'icon-btn ui-volume-mute');
    mute.type = 'button';
    const slider = el('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = String(AUDIO_VOLUME_STEP * 100);
    slider.setAttribute('aria-labelledby', caption.id);
    const output = el('output', 'ui-volume-value');
    box.append(mute, slider, output);
    row.append(box);
    slider.addEventListener('input', () => { output.textContent = `${slider.value}%`; });
    slider.addEventListener('change', () => update({ audioVolume: Number(slider.value) / 100, audioMuted: false }));
    mute.addEventListener('click', () => update({ audioMuted: !current().audioMuted }));
    sync = () => {
      const { audioVolume, audioMuted } = current();
      slider.value = String(Math.round(audioVolume * 100));
      output.textContent = audioMuted ? '静音' : `${slider.value}%`;
      mute.replaceChildren(icon(audioMuted ? 'muted' : 'volume'));
      mute.title = audioMuted ? '取消静音' : '静音';
      mute.setAttribute('aria-label', mute.title);
      mute.setAttribute('aria-pressed', String(audioMuted));
      row.toggleAttribute('data-muted', audioMuted);
    };
  } else if (options) {
    const control = segmented(title, options, String(value), (next) => update(decode(key, next)));
    row.append(control);
    sync = () => control.setValue(String(current()[key]));
  } else {
    const control = select(title);
    control.addEventListener('change', () => update(decode(key, control.value)));
    row.append(control);
    sync = () => {
      const selected = String(current()[key]);
      const list: Options = key === 'startView' ? VIEWS.map((view) => [view, VIEW_TITLES[view]] as const) : store.languageOptions();
      control.replaceChildren(...list.map(([option, name]) => new Option(name, option, false, option === selected)));
    };
  }
  sync();

  let mounted = false;
  const unsubscribe = store.subscribe((state, previous) => {
    if (row.isConnected) mounted = true;
    else if (mounted) { unsubscribe(); return; }
    if (state.settings !== previous.settings || (key === 'targetLang' && state.cache !== previous.cache)) sync();
  });
  return row;
}
