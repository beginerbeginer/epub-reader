import type {
  EngineSelection,
  Relocation,
  SectionInfo,
  TocItem,
} from '../../../src/renderer/application/ports/reader-engine.ts';
import type { Notice } from '../../../src/renderer/state/ui-store.ts';
import { cfiOf } from './memory-fixtures.ts';

// 状態（ストア）の試験で、共有する部品。

export const makeRelocation = (
  progress: number,
  cause: Relocation['cause'] = 'user',
  sectionIndex = 2,
): Relocation => ({
  cfi: cfiOf('/6/8!/4/2/1:0'),
  cause,
  progress,
  chapterTitle: '第三章',
  sectionIndex,
});

export const makeSection = (axis: SectionInfo['axis'], sectionIndex = 2): SectionInfo => ({
  sectionIndex,
  axis,
  pageProgression: axis === 'vertical' ? 'rtl' : 'ltr',
});

export const makeToc = (): TocItem[] => [
  { label: '第一章', href: 'ch1.xhtml', children: [] },
  {
    label: '第二章',
    href: 'ch2.xhtml',
    children: [{ label: '第二章 第一節', href: 'ch2.xhtml#s1', children: [] }],
  },
];

/** Node には DOMRectReadOnly がない。形だけ合わせた値を作る。 */
export const rectOf = (x: number, y: number, width: number, height: number): DOMRectReadOnly => ({
  x,
  y,
  width,
  height,
  top: y,
  left: x,
  right: x + width,
  bottom: y + height,
  toJSON: () => ({ x, y, width, height }),
});

export const makeSelection = (text = '吾輩は猫である'): EngineSelection => ({
  cfi: cfiOf('/6/8!/4/2,/1:0,/1:7'),
  text,
  rect: rectOf(10, 20, 100, 24),
});

export const makeNotice = (id: string, overrides: Partial<Notice> = {}): Notice => ({
  id,
  code: 'IO',
  retryable: false,
  dismissible: true,
  ...overrides,
});
