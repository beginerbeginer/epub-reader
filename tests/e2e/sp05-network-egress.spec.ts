import { withBeacon } from './support/beacon.ts';
import { bookFrameWith, openBookInHost } from './support/book-host.ts';
import { generatedBook } from './support/book-store.ts';
import {
  externalUrls,
  readFinishedNetLog,
  splitKnownDifferences,
  withNetLogFile,
} from './support/net-log.ts';
import { expect, test } from './support/reader-app.ts';

// SP-05（M1-05g）：アプリ全体（ブラウザプロセスを含む）が、外向きの要求を出さないことを、実Electronで確かめる
// （docs/06 §3 SP-05 ②、詳細設計§7.2 の層3、テスト計画書§3.6・§6。SEC-02）。
//
// なぜ、別の層で確かめるのか：main の通信の遮断（`webRequest`）は、画面・本文・遷移の要求だけを見る。ブラウザプロセスが
// 自分で出す要求（Linux のスペルチェックの辞書の取得など）は、`webRequest` に届かない。M1-05d の記録（observer）と
// 受け口（beacon）は、どちらも、遮断に届いた要求だけを数えるので、ここは、見えない。Chromium の通信の記録（net log）は、
// ネットワークの層で書かれるので、遮断をすり抜けた要求も、ブラウザプロセスが出した要求も、見える。起動から本を開くまでを
// net log に残して、外向きの URL が0件か、数える。
//
// 試験は、3つ。
//   ① 対照（すり抜けた要求）：遮断のない別のセッションから出した要求は、受け口に届き、net log に URL として残り、外向きとして
//      数えられる。ここが成り立たないと、③の「0件」が、記録の読み損ないと区別できない。
//   ② 対照（止められた要求）：アプリの遮断に止められた要求は、受け口に届かず、net log にも出ない（ネットワークの層に届く前に
//      取り消される）。③の「0件」が、遮断の働きと、矛盾しないことの確認。
//   ③ 起動から、本（F-03）を開いて表示するまでの、外向きの要求が0件。
//
// あえてやらなかったこと：
//   ・攻撃用の本（F-10）を開いた間の要求を、net log で数えること。M1-05d が、受け口の要求と接続の数で確かめてある。
//   ・DNS の名前の問い合わせの確認。要求の URL が0件なら、問い合わせも要らない。
//   ・遮断を外して（`webRequest` の登録を外して）、①の要求を出すこと。CLAUDE.md の6が、試験を通すためでなくても、遮断を緩める
//     ことを禁じている。①は、遮断が掛からない別のセッションを使うだけで、アプリの設定には触れない。
//   ・Linux の辞書の取得を止める製品の変更（`session.setSpellCheckerEnabled(false)` など）。製品は macOS 専用で、macOS の
//     スペルチェックは OS のものを使い、辞書を取りに行かない。変更は、利用者の画面の動き（綴りの下線）を変えるので、
//     必要になったときに、利用者に確かめる。Linux のときだけ、辞書の取得を、既知の差として分ける（support/net-log.ts）。
//   ・macOS の外向きの要求を、一覧で許すこと。macOS は、既知の差を持たない。1件でもあれば、試験は失敗にして、理由を調べる。

/** ①の要求を出すための、別のセッション（遮断が掛かる既定のセッションとは別）の名前。 */
const CONTROL_PARTITION = 'net-log-control';

/** F-03 の第1章の最初の段落の ID（`p-<章>-<段落>`）。画面に出たことで、「本を表示するまで」が終わったとみなす。 */
const FIRST_PARAGRAPH_ID = 'p-1-1';

test.describe('SP-05 アプリ全体の外向きの要求（net log） @spike', () => {
  test('① 対照：遮断のない別のセッションから出した要求は、受け口に届き、net log に URL として残る', async ({
    launchReaderApp,
  }) => {
    await withBeacon(async (beacon) => {
      await withNetLogFile(async (netLog) => {
        const reader = await launchReaderApp({ args: netLog.args });
        const url = `${beacon.origin}/net-log-control`;

        const status = await reader.app.evaluate(
          async ({ session }, args) => {
            const response = await session.fromPartition(args.partition).fetch(args.url);
            return response.status;
          },
          { partition: CONTROL_PARTITION, url },
        );
        await reader.close();

        expect(status).toBe(200);
        expect(beacon.paths()).toEqual(['/net-log-control']);
        expect(externalUrls(await readFinishedNetLog(netLog.path))).toContain(url);
      });
    });
  });

  test('② 対照：アプリの遮断に止められた要求は、受け口に届かず、net log にも出ない', async ({
    launchReaderApp,
  }) => {
    await withBeacon(async (beacon) => {
      await withNetLogFile(async (netLog) => {
        const reader = await launchReaderApp({ args: netLog.args });
        const url = `${beacon.origin}/net-log-blocked`;

        const outcome = await reader.app.evaluate(async ({ net }, target) => {
          return net.fetch(target).then(
            () => 'sent',
            (error: unknown) => String(error),
          );
        }, url);
        await reader.close();

        expect(outcome).toContain('ERR_BLOCKED_BY_CLIENT');
        expect(beacon.paths()).toEqual([]);
        expect(beacon.connections()).toBe(0);
        expect(await readFinishedNetLog(netLog.path)).not.toContain(url);
      });
    });
  });

  test('③ 起動から、本（F-03）を開いて表示するまで、アプリ全体の外向きの要求は0件', async ({
    launchReaderApp,
  }) => {
    await withNetLogFile(async (netLog) => {
      const reader = await launchReaderApp({ args: netLog.args });
      await openBookInHost(reader, generatedBook('F-03'));
      // 本文が画面に出るまで待ってから閉じる。出る前に閉じると、表示のときの要求を見逃す
      const frame = await bookFrameWith(reader.window, FIRST_PARAGRAPH_ID);
      await expect(frame.locator(`#${FIRST_PARAGRAPH_ID}`)).toBeInViewport();
      await reader.close();

      const { known, unexpected } = splitKnownDifferences(
        externalUrls(await readFinishedNetLog(netLog.path)),
        process.platform,
      );
      for (const url of known) {
        test.info().annotations.push({ type: '既知の差（Linux だけ）', description: url });
      }

      expect(unexpected, `外向きの要求：\n${unexpected.join('\n')}`).toEqual([]);
    });
  });
});
