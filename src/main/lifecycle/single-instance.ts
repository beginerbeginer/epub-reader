// 単一インスタンス（詳細設計§7.1 の 2、「単一インスタンス」。M2-06a）。Electron に依存しない：`app` と、前面に出すウインドウは、
// 呼ぶ側が渡す（試験では偽物を渡す）。
//
// あえてやらなかったこと：
// - `app.quit()` で終えること。準備完了の前は、終了の手続き（`before-quit`。§7.4）が動かず、意味がない。終え方は、呼ぶ側が決める。
// - 2 回目の起動の引数（開く本のパスなど）を、先の側に渡すこと。本を開く入口は、画面の取り込みだけ（FR-LIB-01）。
// - ウインドウがないときに、新しいウインドウを作ること。起動の途中と、閉じる途中に、ウインドウを増やしてしまう（ウインドウは 1 つだけ。§7.1 の 5）。
// - ロックを取れなかった理由の通知（ダイアログ）。何も出さずに、既存のウインドウが前に出ることが、利用者への知らせになる。

/** `app` のうち、ここで使う部分。 */
export interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', listener: () => void): unknown;
}

/** 前面に出すウインドウのうち、ここで使う部分。 */
export interface FocusableWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

export interface SingleInstanceDeps {
  readonly app: SingleInstanceApp;
  /** メインウインドウ。まだない間と、閉じたあとは `null`。受けるたびに、そのときの値を見る。 */
  readonly window: () => FocusableWindow | null;
}

/**
 * ロックを取る。取れたら、あとから起動された側（`second-instance`）を受けて、メインウインドウを前面に出す
 * （最小化されていれば戻す）。取れなければ、受け手は登録しない（呼ぶ側が、その場で終える）。
 */
export function acquireSingleInstance(deps: SingleInstanceDeps): 'acquired' | 'refused' {
  if (!deps.app.requestSingleInstanceLock()) return 'refused';
  deps.app.on('second-instance', () => {
    const window = deps.window();
    if (window === null) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  return 'acquired';
}
