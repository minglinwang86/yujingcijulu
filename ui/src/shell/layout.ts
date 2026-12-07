/** 唯一的断点来源：compact ≤ 740px，regular 741–1040px，wide ≥ 1041px。 */
export const COMPACT_MAX = 740;
export const WIDE_MIN = 1041;

export interface Layout {
  readonly compact: boolean;
  readonly wide: boolean;
  subscribe(callback: () => void): () => void;
}

function query(text: string): MediaQueryList | null {
  return typeof matchMedia === 'function' ? matchMedia(text) : null;
}

export function createLayout(): Layout {
  let compactQuery: MediaQueryList | null | undefined;
  let wideQuery: MediaQueryList | null | undefined;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  function queries(): void {
    if (compactQuery !== undefined) return;
    compactQuery = query(`(max-width: ${COMPACT_MAX}px)`);
    wideQuery = query(`(min-width: ${WIDE_MIN}px)`);
    compactQuery?.addEventListener('change', notify);
    wideQuery?.addEventListener('change', notify);
  }
  return {
    get compact() { queries(); return compactQuery?.matches ?? false; },
    get wide() { queries(); return wideQuery?.matches ?? false; },
    subscribe(callback) {
      queries();
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
  };
}

/** 全应用共享的布局实例；首次读取时才访问 matchMedia，Node 测试中恒为 regular。 */
export const layout: Layout = createLayout();
