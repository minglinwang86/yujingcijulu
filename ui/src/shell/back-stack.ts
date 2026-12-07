/** 弹层返回栈：Android 返回键、桌面 Esc 与 Web 预览的 History 兜底都只调用 handle()。 */
export interface BackLayer {
  id: string;
  close: () => void;
  /** 视图切换时 clear() 也保留它（例如全局设置弹窗）。 */
  persistent?: boolean;
  /** 原生 `<dialog>`：Esc 交给浏览器自身处理。 */
  dialog?: boolean;
  /** 抽屉、全屏层、对话框与 compact 底部抽屉：锁定页面滚动（`data-overlay="modal"`）。 */
  modal?: boolean;
}

export interface BackStack {
  push(layer: BackLayer): () => void;
  handle(): boolean;
  clear(): void;
  readonly size: number;
  readonly top: string | null;
}

export interface BackStackInstallOptions {
  /** 非 Tauri 时启用单哨兵 popstate 兜底。 */
  history?: boolean;
}

export function createBackStack(): BackStack & { install(options?: BackStackInstallOptions): () => void } {
  const layers: BackLayer[] = [];
  let historyMode = false;
  /** 已调用 history.back() 撤掉哨兵、尚未收到对应 popstate；期间不再压入新哨兵。 */
  let pendingBack = false;
  const onSentinel = () => (history.state as { itpkSentinel?: number } | null)?.itpkSentinel === 1;

  function remove(layer: BackLayer): boolean {
    const index = layers.indexOf(layer);
    if (index < 0) return false;
    layers.splice(index, 1);
    return true;
  }

  function sync(fromHistory = false): void {
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      if (layers.length) root.dataset.overlay = layers.some((layer) => layer.modal || layer.dialog) ? 'modal' : 'popover';
      else delete root.dataset.overlay;
    }
    if (!historyMode || pendingBack) return;
    if (layers.length && !onSentinel()) history.pushState({ itpkSentinel: 1 }, '');
    else if (!layers.length && onSentinel() && !fromHistory) {
      pendingBack = true;
      history.back();
    }
  }

  const stack = {
    push(layer: BackLayer) {
      const entry = { ...layer };
      layers.push(entry);
      sync();
      return () => { if (remove(entry)) sync(); };
    },
    handle() {
      const top = layers.at(-1);
      if (!top) return false;
      remove(top);
      top.close();
      sync();
      return true;
    },
    clear() {
      const closing = layers.filter((layer) => !layer.persistent);
      for (const layer of closing) remove(layer);
      for (const layer of closing.reverse()) layer.close();
      // 视图切换引起的清空不回退历史，以免把新 hash 退回去。
      sync(true);
    },
    get size() { return layers.length; },
    get top() { return layers.at(-1)?.id ?? null; },
    install({ history: useHistory = false }: BackStackInstallOptions = {}) {
      const controller = new AbortController();
      const { signal } = controller;
      window.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        const top = layers.at(-1);
        // 栈顶是原生 <dialog> 时交给浏览器处理 Esc（cancel → close → release）。
        if (!top || top.dialog) return;
        event.preventDefault();
        event.stopPropagation();
        stack.handle();
      }, { capture: true, signal });
      historyMode = useHistory;
      if (useHistory) {
        window.addEventListener('popstate', () => {
          if (pendingBack) {
            // 我们自己撤掉的哨兵；若期间又打开了新层，补压哨兵。
            pendingBack = false;
            sync();
            return;
          }
          // 用户按了浏览器返回且离开了哨兵：关闭栈顶，仍有层时 handle() 内部会重新压入哨兵。
          if (layers.length && !onSentinel()) stack.handle();
        }, { signal });
      }
      return () => { controller.abort(); historyMode = false; };
    },
  };
  return stack;
}

/** 全应用共享的返回栈。 */
export const back = createBackStack();
