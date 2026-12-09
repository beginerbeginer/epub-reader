import { isAbsolute } from 'node:path';
import { TEST_USER_DATA_ENV } from '../../shared/constants.ts';

// 試験用ビルドだけで有効な仕掛け（詳細設計§7.1、§15）。呼ぶのは、src/main/index.ts の
// `if (__READER_TEST_HOOKS__)` の中だけ。本番ビルドでは、ここは呼ばれず、バンドルから消える。
//
// あえてやらなかったこと：
// - 環境変数があれば切り替え、なければ既定のまま起動する作り。指定を忘れた試験が、既定のデータフォルダ
//   （製品や開発のデータ、または Electron 共通の置き場所）を、黙って使ってしまう。指定がなければ、
//   起動しないことにして、試験用ビルドが、製品のデータを読み書きできないようにした。
// - この関数の中での、定数 __READER_TEST_HOOKS__ の判定。判定は呼ぶ側の1か所に置く。ここに置くと、
//   Vitest（定数が定義されない）で試験するたびに、定義を足す必要があり、消えることの保証も、あいまいになる。

/** 準備の結果。`refused` のときは、アプリを始めずに終了する。 */
export type TestBuildStart =
  { readonly kind: 'ready' } | { readonly kind: 'refused'; readonly message: string };

/** app のうち、ここで使う部分。試験では偽物を渡す。 */
interface UserDataSwitch {
  setPath(name: 'userData', path: string): void;
}

function refuse(message: string): TestBuildStart {
  return { kind: 'refused', message };
}

/**
 * 試験用ビルドの起動の前処理：userData を、環境変数 READER_TEST_USER_DATA が指すフォルダへ切り替える。
 * 指定が無い・空・絶対パスでないときは、切り替えずに断る。`app.requestSingleInstanceLock()`（ロックの
 * ファイルは userData に作られる）より前に呼ぶこと。
 */
export function prepareTestBuild(
  env: Readonly<Record<string, string | undefined>>,
  app: UserDataSwitch,
): TestBuildStart {
  const folder = env[TEST_USER_DATA_ENV];
  if (folder === undefined || folder === '') {
    return refuse(
      `試験用ビルドは、${TEST_USER_DATA_ENV} にデータフォルダ（絶対パス）を指定しないと起動しません。` +
        '指定がないと、既定のデータフォルダ（製品や開発のデータ）を使ってしまうためです。',
    );
  }
  if (!isAbsolute(folder)) {
    return refuse(
      `${TEST_USER_DATA_ENV} は絶対パスで指定してください（指定された値：${folder}）。`,
    );
  }
  try {
    app.setPath('userData', folder);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return refuse(`${TEST_USER_DATA_ENV}（${folder}）を、データフォルダにできません：${reason}`);
  }
  return { kind: 'ready' };
}
