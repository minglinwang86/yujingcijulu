/** 壳层铬件：compact 上下文顶栏、底栏滚动收起与沉浸模式，状态全部写在 <html> 上。 */
export interface TopbarSpec {
  title?: string | Node;
  leading?: HTMLElement | null;
  actions?: HTMLElement[];
  brand?: boolean;
}

export interface Chrome {
  setTopbar(spec: TopbarSpec | null): void;
  setImmersive(on: boolean): void;
}

export interface ChromeSlots {
  bar: HTMLElement;
  lead: HTMLElement;
  title: HTMLElement;
  actions: HTMLElement;
}

const THRESHOLD = 8;
const TOP_ZONE = 56;
const BOTTOM_ZONE = 24;

export function createChrome(slots: ChromeSlots, defaultTitle: () => string) {
  const root = document.documentElement;
  let lastY = window.scrollY;
  let travel = 0;
  let frame: number | null = null;

  function setCollapsed(collapsed: boolean): void {
    if (collapsed) root.dataset.chrome = 'collapsed';
    else delete root.dataset.chrome;
  }

  function measure(): void {
    frame = null;
    const y = Math.max(0, window.scrollY);
    const delta = y - lastY;
    lastY = y;
    const nearBottom = window.innerHeight + y >= document.documentElement.scrollHeight - BOTTOM_ZONE;
    if (y < TOP_ZONE || nearBottom) {
      travel = 0;
      setCollapsed(false);
      return;
    }
    travel = Math.sign(delta) === Math.sign(travel) ? travel + delta : delta;
    if (travel > THRESHOLD) setCollapsed(true);
    else if (travel < -THRESHOLD) setCollapsed(false);
  }

  function onScroll(): void {
    if (frame === null) frame = window.requestAnimationFrame(measure);
  }
  window.addEventListener('scroll', onScroll, { passive: true });

  const chrome: Chrome = {
    setTopbar(spec) {
      const title = spec?.title ?? defaultTitle();
      slots.title.replaceChildren(typeof title === 'string' ? document.createTextNode(title) : title);
      slots.title.title = typeof title === 'string' ? title : slots.title.textContent ?? '';
      slots.lead.replaceChildren(...(spec?.leading ? [spec.leading] : []));
      slots.actions.replaceChildren(...(spec?.actions ?? []));
      if (spec?.brand) slots.bar.dataset.brand = '';
      else delete slots.bar.dataset.brand;
    },
    setImmersive(on) {
      if (on) root.dataset.immersive = '';
      else delete root.dataset.immersive;
    },
  };

  return {
    chrome,
    /** 视图卸载时复位顶栏、沉浸态与收起态。 */
    reset(): void {
      chrome.setTopbar(null);
      chrome.setImmersive(false);
      travel = 0;
      lastY = window.scrollY;
      setCollapsed(false);
    },
    destroy(): void {
      window.removeEventListener('scroll', onScroll);
      if (frame !== null) window.cancelAnimationFrame(frame);
    },
  };
}
