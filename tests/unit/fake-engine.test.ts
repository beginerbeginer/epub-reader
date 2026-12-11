import { describe, expect, it } from 'vitest';
import { FakeEngine } from '../../src/renderer/adapters/fake-engine/fake-engine.ts';
import type {
  OpenOptions,
  RenderSettings,
} from '../../src/renderer/application/ports/reader-engine.ts';
import { err, ok } from '../../src/shared/result.ts';
import { cfiOf, unwrap, unwrapError } from './support/memory-fixtures.ts';
import { makeRelocation, makeSection, makeToc } from './support/state-fixtures.ts';

// 偽エンジン（詳細設計§11.2。M3-07a）。アプリケーション層の試験が、エンジンの代わりに使う作り物。
// 作り物が間違っていると、それを使う試験が、間違ったまま通る。作り物そのものを、ここで確かめる。

// Node には DOM がない。`element()` が返す値は、形だけ合わせた入れ物でよい。
const ELEMENT = {} as HTMLElement;

const SETTINGS: RenderSettings = {
  theme: 'dark',
  fontFamily: 'mincho',
  fontScale: 1.25,
  lineHeight: 1.7,
  margin: 2,
  flow: 'paginated',
};

describe('FakeEngine：要素', () => {
  it('element は、渡された要素を、いつも同じものとして返す', () => {
    const engine = new FakeEngine({ element: ELEMENT });

    expect(engine.element()).toBe(ELEMENT);
    expect(engine.element()).toBe(engine.element());
  });

  it('element は、要素を渡されていなければ、例外（DOM のない単体試験で、要素を作り話にしない）', () => {
    expect(() => new FakeEngine().element()).toThrow('FakeEngine');
  });
});

describe('FakeEngine：本を開く', () => {
  it('open は、何も指定しなければ、空の目次と、位置を渡していない（start）の成功を返す', async () => {
    const engine = new FakeEngine();

    expect(unwrap(await engine.open('blob:book'))).toStrictEqual({
      toc: [],
      positionRestore: 'start',
    });
  });

  it('open は、指定した目次と、位置の復元の結果を返す', async () => {
    const toc = makeToc();
    const engine = new FakeEngine({ toc, positionRestore: 'restored' });

    const opened = unwrap(await engine.open('blob:book'));

    expect(opened.toc).toBe(toc);
    expect(opened.positionRestore).toBe('restored');
  });

  it('onOpen を渡すと、open の結果は、それが決める（本の URL と、位置の指定を受け取る）', async () => {
    const seen: { bookUrl: string; options: OpenOptions | undefined }[] = [];
    const engine = new FakeEngine({
      onOpen: (bookUrl, options) => {
        seen.push({ bookUrl, options });
        return Promise.resolve(err({ code: 'ENGINE' as const, detail: '本文が表示されなかった' }));
      },
    });
    const lastLocation = cfiOf('/6/2!/4/2/1:0');

    const error = unwrapError(await engine.open('blob:book', { lastLocation }));

    expect(error).toStrictEqual({ code: 'ENGINE', detail: '本文が表示されなかった' });
    expect(seen).toStrictEqual([{ bookUrl: 'blob:book', options: { lastLocation } }]);
  });

  it('applySettings は、何も指定しなければ、記録して、すぐ終わる。onApplySettings を渡すと、それを待つ（例外も、そのまま出す）', async () => {
    const settings = {
      theme: 'dark',
      fontFamily: 'mincho',
      fontScale: 1.2,
      lineHeight: 1.8,
      margin: 3,
      flow: 'scrolled',
    } as const;
    const seen: unknown[] = [];
    const engine = new FakeEngine({
      onApplySettings: (received) => {
        seen.push(received);
        return Promise.reject(new Error('設定を当てられない'));
      },
    });

    await expect(engine.applySettings(settings)).rejects.toThrow('設定を当てられない');
    expect(seen).toStrictEqual([settings]);
    // 失敗しても、呼ばれたことは記録に残る
    expect(engine.calls).toStrictEqual([{ name: 'applySettings', settings }]);

    await new FakeEngine().applySettings(settings);
  });

  it('close は、何も指定しなければ、すぐ終わる。onClose を渡すと、それを待つ（例外も、そのまま出す）', async () => {
    await new FakeEngine().close();

    const failing = new FakeEngine({ onClose: () => Promise.reject(new Error('片付けに失敗')) });
    await expect(failing.close()).rejects.toThrow('片付けに失敗');
  });
});

describe('FakeEngine：操作の記録', () => {
  it('呼ばれた操作を、呼ばれた順に、引数つきで記録する', async () => {
    const engine = new FakeEngine();
    const cfi = cfiOf('/6/8!/4/2/1:0');
    const lastLocation = cfiOf('/6/2!/4/2/1:0');

    await engine.open('blob:book');
    await engine.open('blob:book', { lastLocation });
    unwrap(await engine.goToCfi(cfi));
    unwrap(await engine.goToHref('ch2.xhtml#s1'));
    await engine.goToStart();
    await engine.next();
    await engine.prev();
    await engine.nextSection();
    await engine.prevSection();
    await engine.applySettings(SETTINGS);
    await engine.close();

    expect(engine.calls).toStrictEqual([
      { name: 'open', bookUrl: 'blob:book', options: undefined },
      { name: 'open', bookUrl: 'blob:book', options: { lastLocation } },
      { name: 'goToCfi', cfi },
      { name: 'goToHref', href: 'ch2.xhtml#s1' },
      { name: 'goToStart' },
      { name: 'next' },
      { name: 'prev' },
      { name: 'nextSection' },
      { name: 'prevSection' },
      { name: 'applySettings', settings: SETTINGS },
      { name: 'close' },
    ]);
  });
});

describe('FakeEngine：通知', () => {
  it('emit は、購読者へ、登録した順に、同期的に届ける。解除した購読者には、届かない', () => {
    const engine = new FakeEngine();
    const received: string[] = [];
    const stopFirst = engine.subscribe((event) => {
      received.push(`1:${event.type}`);
    });
    engine.subscribe((event) => {
      received.push(`2:${event.type}`);
    });

    engine.emit({ type: 'relocate', relocation: makeRelocation(0.1) });
    stopFirst();
    engine.emit({ type: 'section-change', section: makeSection('vertical') });

    expect(received).toStrictEqual(['1:relocate', '2:relocate', '2:section-change']);
  });

  it('同じ関数を2回購読しても、片方の解除が、もう片方を巻き込まない', () => {
    const engine = new FakeEngine();
    const received: string[] = [];
    const listener = (): void => {
      received.push('届いた');
    };
    const stopFirst = engine.subscribe(listener);
    engine.subscribe(listener);

    stopFirst();
    engine.emit({ type: 'error', error: { code: 'ENGINE' } });

    expect(received).toStrictEqual(['届いた']);
  });

  it('subscriberCount は、いま聞いている数。解除を2回呼んでも、数は狂わない', () => {
    const engine = new FakeEngine();
    expect(engine.subscriberCount).toBe(0);

    const stopFirst = engine.subscribe(() => undefined);
    engine.subscribe(() => undefined);
    expect(engine.subscriberCount).toBe(2);

    stopFirst();
    stopFirst();
    expect(engine.subscriberCount).toBe(1);
  });

  it('通知を処理している途中で、あとの購読者が解除されても、その回の配達は、登録していた全員に届く（実際のアダプタと同じ）', () => {
    const engine = new FakeEngine();
    const received: string[] = [];
    let stopSecond: () => void = () => undefined;
    engine.subscribe(() => {
      received.push('1');
      stopSecond();
    });
    stopSecond = engine.subscribe(() => {
      received.push('2');
    });

    engine.emit({ type: 'error', error: { code: 'ENGINE' } });
    engine.emit({ type: 'error', error: { code: 'ENGINE' } });

    // 1回目：解除されたあとの購読者にも、その回は届く。2回目：もう届かない
    expect(received).toStrictEqual(['1', '2', '1']);
  });
});

describe('FakeEngine：まだ使うタスクがない操作', () => {
  // 黙って空を返すと、作り忘れに気づけない（アダプタと同じ決まり。詳細設計§5.4）
  const rejecting: [string, (engine: FakeEngine) => Promise<unknown>][] = [
    ['drawAnnotations', (engine) => engine.drawAnnotations()],
    ['removeAnnotation', (engine) => engine.removeAnnotation()],
    ['textRangeToCfi', (engine) => engine.textRangeToCfi()],
    ['highlightSearchResult', (engine) => engine.highlightSearchResult()],
    ['clearSearchHighlight', (engine) => engine.clearSearchHighlight()],
  ];

  it.each(rejecting)(
    '%s は、呼ぶと、操作の名前を含む例外で失敗する（Promise が拒否される）',
    async (name, call) => {
      await expect(call(new FakeEngine())).rejects.toThrow(name);
    },
  );

  it.each([
    ['sectionTexts', (engine: FakeEngine) => engine.sectionTexts()],
    ['compareCfi', (engine: FakeEngine) => engine.compareCfi()],
  ])('%s は、呼ぶと、操作の名前を含む例外を、その場で投げる', (name, call) => {
    expect(() => call(new FakeEngine())).toThrow(name);
  });
});

describe('FakeEngine：成功を返す操作', () => {
  it('goToCfi・goToHref は、成功（値なし）を返す', async () => {
    const engine = new FakeEngine();

    expect(await engine.goToCfi(cfiOf('/6/8!/4/2/1:0'))).toStrictEqual(ok(undefined));
    expect(await engine.goToHref('ch2.xhtml')).toStrictEqual(ok(undefined));
  });
});
