import type { SystemAppearance } from '../../../src/renderer/ui/theme.ts';

/** OS の外観の作り物。`change` を、試験が出す。通知の種類ごとに、聞き手を持つ（種類の書き間違いを見つけるため）。 */
export class FakeAppearance implements SystemAppearance {
  matches: boolean;
  readonly #listeners = new Map<string, Set<() => void>>();

  constructor(matches: boolean) {
    this.matches = matches;
  }

  /** `change` を聞いている数。 */
  get listenerCount(): number {
    return this.#listeners.get('change')?.size ?? 0;
  }

  addEventListener(type: 'change', listener: () => void): void {
    const listeners = this.#listeners.get(type) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: 'change', listener: () => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  /** OS の外観が変わったことにする（`change` を聞いている人にだけ、届く）。 */
  change(matches: boolean): void {
    this.matches = matches;
    for (const listener of [...(this.#listeners.get('change') ?? [])]) {
      listener();
    }
  }
}
