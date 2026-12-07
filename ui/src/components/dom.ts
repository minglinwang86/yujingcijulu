/** 全应用唯一的 DOM 工具：元素、按钮、表单控件、分段控件、开关与快捷键守卫。 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className = '', text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function btn(text: string, onClick: () => void, className = 'btn-s ghost'): HTMLButtonElement {
  const button = el('button', className, text);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

export function status(text = '', className = 'ui-status'): HTMLParagraphElement {
  const node = el('p', className, text);
  node.setAttribute('role', 'status');
  return node;
}

/** 文本在前、控件在后；复选框例外（控件在前）。 */
export function field(label: string, control: HTMLElement, className = 'ui-field'): HTMLLabelElement {
  const wrapper = el('label', className);
  const caption = el('span', 'ui-field-label', label);
  if (control instanceof HTMLInputElement && control.type === 'checkbox') wrapper.append(control, caption);
  else wrapper.append(caption, control);
  return wrapper;
}

export function select(label: string, options: readonly (readonly [string, string])[] = [], value?: string): HTMLSelectElement {
  const input = el('select', 'sel');
  input.setAttribute('aria-label', label);
  for (const [option, text] of options) input.add(new Option(text, option, false, option === value));
  return input;
}

export function search(label: string, className = 'txt'): HTMLInputElement {
  const input = el('input', className);
  input.type = 'search';
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  return input;
}

export function check(label: string, checked: boolean): HTMLInputElement {
  const input = el('input');
  input.type = 'checkbox';
  input.setAttribute('aria-label', label);
  input.checked = checked;
  return input;
}

export type SegmentedControl<T extends string> = HTMLDivElement & { setValue(value: T): void };

/** 单选分段控件（`.ui-seg`），用方向键在选项间移动。 */
export function segmented<T extends string>(
  label: string, options: readonly (readonly [T, string])[], value: T, onChange: (value: T) => void,
): SegmentedControl<T> {
  const group = el('div', 'ui-seg') as SegmentedControl<T>;
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  const buttons = options.map(([option, text]) => {
    const button = btn(text, () => {
      if (group.dataset.value === option) return;
      group.setValue(option);
      onChange(option);
    }, 'ui-seg-btn');
    button.setAttribute('role', 'radio');
    button.dataset.value = option;
    return button;
  });
  group.setValue = (next) => {
    group.dataset.value = next;
    for (const button of buttons) {
      const selected = button.dataset.value === next;
      button.setAttribute('aria-checked', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
  };
  group.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const index = buttons.findIndex((button) => button.dataset.value === group.dataset.value);
    const next = buttons[(index + step + buttons.length) % buttons.length];
    next?.click();
    next?.focus();
  });
  group.append(...buttons);
  group.setValue(value);
  return group;
}

export type SwitchControl = HTMLButtonElement & { setChecked(checked: boolean): void };

/** 开关（`.ui-switch`，role=switch）；`text` 为可见文字，缺省时只用于无障碍名称。 */
export function uiSwitch(label: string, checked: boolean, onChange: (checked: boolean) => void, text?: string): SwitchControl {
  const button = el('button', 'ui-switch') as SwitchControl;
  button.type = 'button';
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-label', label);
  button.append(el('span', 'ui-switch-track'));
  if (text !== undefined) button.append(el('span', 'ui-switch-text', text));
  button.setChecked = (next) => button.setAttribute('aria-checked', String(next));
  button.addEventListener('click', () => {
    const next = button.getAttribute('aria-checked') !== 'true';
    button.setChecked(next);
    onChange(next);
  });
  button.setChecked(checked);
  return button;
}

/**
 * 视图快捷键的统一守卫：输入法组合、修饰键、输入控件、弹层打开或焦点在浮窗内时返回 true。
 * `allowCtrl` 供闪卡的 Ctrl+Z 撤销放行。
 */
export function isShortcutBlocked(event: KeyboardEvent, { allowCtrl = false } = {}): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey) return true;
  if (event.ctrlKey && !allowCtrl) return true;
  if (typeof document !== 'undefined' && (document.documentElement.dataset.overlay !== undefined
    || document.querySelector('dialog[open]'))) return true;
  const target = event.target;
  return target instanceof Element
    && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .anchored-popover, .ui-sheet') !== null;
}
