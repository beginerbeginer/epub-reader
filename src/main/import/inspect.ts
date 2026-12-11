import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { ImportRejectReason } from '../../shared/types/import.ts';
import { readRootfilePath } from './container.ts';
import { openEpubZip } from './epub-zip.ts';
import type { EpubZip } from './epub-zip.ts';
import { isFixedLayout, readBibliography, readPackageVersion, readStructure } from './opf.ts';
import type { Bibliography } from './opf.ts';
import { checkProtection } from './protection.ts';
import { readXmlEntry } from './xml-entry.ts';
import { openFileSource } from './zip-source.ts';
import type { ZipSource } from './zip-source.ts';

// 取り込みの判定の組み立て（詳細設計§9.7。M2-07c2）。
// ZIP を開き（§9.5）、container.xml と OPF を読み（§9.6）、保護を確かめ（§9.3）、判定表（§9.2）の 5〜10 の順に確かめる。
//
// あえてやらなかったこと：
// - 開いた ZIP を、返すこと。登録（M2-08）は、表紙を取り出すとき、もう一度開く。判定と登録の間に、開いたままにすると、
//   閉じる責任が、呼ぶ側に移る。
// - 判定の途中の項目（container.xml・OPF・encryption.xml・rights.xml）以外を読むこと。本文・画像・字体は、読まない。
// - OPF の名前（full-path）を、正規化して探すこと。本を開く側（foliate-js）は、完全一致で探す（§9.5）。直すと、判定する
//   OPF と、表示に使う OPF が、食い違う余地ができる。
// - 検査を、並べて（同時に）行うこと。表の順序が、理由の優先順位になる（版が不正な DRM の本は、INVALID_VERSION）。
// - ファイルの入出力の失敗（例外）を、拒否の理由に直すこと。権限・ディスクの理由への対応づけは、登録（M2-08）が行う。

/** 判定を通った本から取り出す値（登録の入力。M2-08）。 */
export interface InspectedEpub {
  /** container.xml が指す、OPF の ZIP の中の名前（`full-path` のまま）。 */
  readonly packagePath: string;
  /** 書誌（詳細設計§9.6.7）。欠落は正常。 */
  readonly bibliography: Bibliography;
}

type Inspection = Result<InspectedEpub, ImportRejectReason>;

const CONTAINER_PATH = 'META-INF/container.xml';

/** 開いた ZIP を、表の順に確かめる。失敗は、理由を値で返す。項目の読み出しの例外は、そのまま投げる。 */
async function inspectOpened(zip: EpubZip): Promise<Inspection> {
  const container = await readXmlEntry(zip, CONTAINER_PATH);
  if (!container.ok) {
    return container;
  }
  if (container.value === null) {
    return err('CORRUPT');
  }
  const rootfile = readRootfilePath(container.value);
  if (!rootfile.ok) {
    return rootfile;
  }
  const packagePath = rootfile.value;

  const opf = await readXmlEntry(zip, packagePath);
  if (!opf.ok) {
    return opf;
  }
  if (opf.value === null) {
    return err('CORRUPT');
  }
  const root = opf.value;

  const version = readPackageVersion(root);
  if (!version.ok) {
    return version;
  }

  const protection = await checkProtection(zip);
  if (!protection.ok) {
    return protection;
  }

  const structure = readStructure(root);
  if (!structure.ok) {
    return structure;
  }

  if (isFixedLayout(root, structure.value)) {
    return err('FIXED_LAYOUT');
  }

  return ok({ packagePath, bibliography: readBibliography(root, structure.value) });
}

/**
 * 入力（EPUB の ZIP）を判定する。`source` の持ち主になり、成功・失敗・例外の、どの場合も、返す前に閉じる。
 * 判定の途中で例外が出たときは、閉じるときの失敗より、元の例外を優先して投げる。
 * 入力の読み出しの失敗は、理由にせず、例外のまま投げる。
 */
export async function inspectEpubSource(source: ZipSource): Promise<Inspection> {
  const opened = await openEpubZip(source);
  if (!opened.ok) {
    // 開けなかったときは、openEpubZip が、すでに source を閉じている
    return opened;
  }
  const zip = opened.value;
  let inspection: Inspection;
  try {
    inspection = await inspectOpened(zip);
  } catch (error) {
    await zip.close().catch(() => undefined);
    throw error;
  }
  await zip.close();
  return inspection;
}

/** 作業コピーのファイルを判定する。ファイルを開けない・読めないときは、例外（`ENOENT`・`EISDIR` など）を投げる。 */
export async function inspectEpub(path: string): Promise<Inspection> {
  return inspectEpubSource(await openFileSource(path));
}
