import { DEFAULT_OUTPUT_DIRECTORY, writeFixtures } from './main.ts';

// Playwright の globalSetup（playwright.config.ts から呼ばれる）。試験を始める前に1回だけ、
// 合成EPUBを tests/fixtures/generated/ に書く（docs/05 §3.2）。
// 生成物は Git に入れない。macOS のCIのジョブは pnpm fixtures を動かさない（EPUBCheck に Java が要る）ので、
// Playwright の試験が使う本は、試験の側で用意する。
//
// あえてやらなかったこと：
// - EPUBCheck にかけない。検査は pnpm fixtures だけの仕事で、Java が要る。ここで検査すると、
//   macOS のCIのジョブに Java を足すことになる。生成は決定的で、同じ関数（writeFixtures）が書いた
//   本を、Linux のジョブが検査するので、検査を省いても、試験が読む本は、検査した本と同じになる。
// - 試験ごと・ファイルごとの生成にしない。全プロジェクトで1回で足りるし、並列のワーカーが同じファイルを
//   同時に書き直すと、読んでいる試験が、書きかけのファイルに当たりうる。
// - 失敗を握りつぶさない。本が無いまま試験を動かすと、原因（生成の失敗）でなく、結果（本を開けない）が
//   試験ごとの失敗として並び、どこから直すのか、読み取れなくなる。

export default function globalSetup(): void {
  writeFixtures(DEFAULT_OUTPUT_DIRECTORY);
}
