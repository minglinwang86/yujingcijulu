/** `⋯` 菜单：regular/wide 为锚定浮窗，compact 为底部抽屉；调用方无需区分。 */
import { layout } from '../shell/layout';
import { createAnchoredPopover } from './anchored-popover';
import { el, uiSwitch } from './dom';
import { openSheet } from './sheet';

export type MenuItem =
  | { label: string; icon?: string; run: () => void; disabled?: boolean; danger?: boolean }
  | { toggle: true; label: string; checked: boolean; onChange: (checked: boolean) => void }
  | { node: HTMLElement };

export interface MenuHandle { close(): void }

function renderItems(items: readonly MenuItem[], close: () => void): HTMLElement {
  const list = el('ul', 'ui-menu');
  list.setAttribute('role', 'menu');
  for (const item of items) {
    const row = el('li');
    row.setAttribute('role', 'none');
    if ('node' in item) row.append(item.node);
    else if ('toggle' in item) {
      const toggle = uiSwitch(item.label, item.checked, item.onChange, item.label);
      toggle.classList.add('ui-menu-item');
      toggle.setAttribute('role', 'menuitemcheckbox');
      row.append(toggle);
    } else {
      const button = el('button', 'ui-menu-item');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.disabled = item.disabled === true;
      if (item.danger) button.dataset.danger = '';
      if (item.icon) button.append(el('span', 'ui-menu-icon', item.icon));
      button.append(el('span', 'ui-menu-label', item.label));
      button.addEventListener('click', () => { close(); item.run(); });
      row.append(button);
    }
    list.append(row);
  }
  return list;
}

export function openMenu(anchor: HTMLElement, items: readonly MenuItem[], title = anchor.getAttribute('aria-label') ?? '更多'): MenuHandle {
  if (layout.compact) {
    let sheet: { close(): void } | null = null;
    const close = () => sheet?.close();
    sheet = openSheet({ side: 'bottom', title, body: renderItems(items, close) });
    return { close };
  }
  const popover = createAnchoredPopover('ui-menu-popover', title);
  const close = () => popover.close();
  popover.content.append(renderItems(items, close));
  popover.open(anchor, () => popover.element.remove());
  popover.element.querySelector<HTMLElement>('.ui-menu-item')?.focus({ preventScroll: true });
  return { close };
}
