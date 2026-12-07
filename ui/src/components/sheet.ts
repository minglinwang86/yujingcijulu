/** 抽屉（左侧）、底部抽屉与全屏层；打开时自动登记返回栈并锁定页面滚动。 */
import { back } from '../shell/back-stack';
import { el } from './dom';
import { iconButton } from './icons';

export type SheetSide = 'left' | 'bottom' | 'full';

export interface SheetOptions {
  side: SheetSide;
  title: string;
  body?: HTMLElement;
  actions?: HTMLElement[];
  onClose?: () => void;
  /** 视图切换时保留（默认随视图关闭）。 */
  persistent?: boolean;
  className?: string;
}

export interface SheetHandle {
  element: HTMLElement;
  body: HTMLElement;
  close(): void;
}

let sheetId = 0;

export function openSheet({ side, title, body = el('div'), actions = [], onClose, persistent = false, className = '' }: SheetOptions): SheetHandle {
  const id = `ui-sheet-${++sheetId}`;
  const previous = document.activeElement;
  const scrim = el('div', 'ui-scrim');
  const element = el('section', `ui-sheet ${className}`.trim());
  element.id = id;
  element.dataset.side = side;
  element.tabIndex = -1;
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-modal', 'true');
  element.setAttribute('aria-label', title);
  const head = el('header', 'ui-sheet-head');
  const closeButton = iconButton(side === 'full' ? 'back' : 'close', side === 'full' ? '返回' : '关闭');
  closeButton.dataset.act = 'close';
  const heading = el('h2', '', title);
  const actionSlot = el('div', 'ui-sheet-actions');
  actionSlot.append(...actions);
  head.append(closeButton, heading, actionSlot);
  const scroller = el('div', 'ui-sheet-body');
  scroller.append(body);
  element.append(head, scroller);

  let open = true;
  function close(): void {
    if (!open) return;
    open = false;
    release();
    delete scrim.dataset.open;
    delete element.dataset.open;
    // 等收起过渡结束再移除；reduced-motion 下过渡为 0，元素已立即不可见。
    window.setTimeout(() => { scrim.remove(); element.remove(); }, 200);
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    onClose?.();
  }
  const release = back.push({ id, close, persistent, modal: true });
  closeButton.addEventListener('click', close);
  scrim.addEventListener('click', close);
  document.body.append(scrim, element);
  window.requestAnimationFrame(() => {
    if (!open) return;
    scrim.dataset.open = '';
    element.dataset.open = '';
    element.focus({ preventScroll: true });
  });
  return { element, body, close };
}
