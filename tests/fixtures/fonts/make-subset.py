#!/usr/bin/env python3
"""試験用フォント（画像比較で強制するフォント）を、元の TTF から作り直す。使い方は README.md。

    python3 make-subset.py <NotoSansJP_400Regular.ttf> <NotoSerifJP_400Regular.ttf> <出力のフォルダ>

あえてやらなかったこと：
- 文字を、試験に出る文字だけに絞ること。試験の文章を変えるたびに、フォントの作り直しが要り、絞った文字から外れた
  字は、OS のフォントに落ちて、画像が OS によって変わる。日本語の文章に出る字を、ひととおり持たせる
  （JIS X 0208 の全体。漢字は第1・第2水準）。
- ヒンティングを残すこと。macOS の Chromium はヒンティングを使わず、置いても、大きさが増えるだけ。
- 字形の置き換え（`vert` など）を、落とすこと。縦書きの画像比較（M3-08）が、同じフォントで、縦書きの
  句読点・括弧の字形を使う。レイアウトの機能は、すべて残す。
- 太字・斜体の版を足すこと。太字の字は、Chromium が、Regular から作る（合成。どの OS でも同じ作り方）。
  足すと、ファイルが倍になる。太字の見た目の差は、計算済みスタイルの検査が受け持つ。
"""

import sys
from pathlib import Path

from fontTools import subset

# Unicode の範囲（両端を含む）。かなと記号は、範囲で丸ごと入れる。
RANGES = [
    (0x20, 0x7E),  # ASCII
    (0xA0, 0xFF),  # Latin-1
    (0x2000, 0x206F),  # 一般句読点
    (0x2190, 0x21FF),  # 矢印
    (0x2200, 0x22FF),  # 数学記号
    (0x2460, 0x24FF),  # 囲み英数
    (0x25A0, 0x25FF),  # 幾何学図形
    (0x2600, 0x26FF),  # 雑記号
    (0x3000, 0x303F),  # CJK の記号と句読点
    (0x3040, 0x309F),  # ひらがな
    (0x30A0, 0x30FF),  # カタカナ
    (0x31F0, 0x31FF),  # カタカナ拡張
    (0xFF00, 0xFFEF),  # 全角・半角
]

OUTPUTS = [
    ("NotoSansJP-Regular.subset.woff2"),
    ("NotoSerifJP-Regular.subset.woff2"),
]


def jis_x_0208_characters() -> set[str]:
    """JIS X 0208（記号と、第1・第2水準の漢字）。Shift_JIS の2バイトの領域を、すべて読み、読めたものを集める。"""
    found: set[str] = set()
    for lead in [*range(0x81, 0xA0), *range(0xE0, 0xF0)]:
        for trail in range(0x40, 0xFD):
            if trail == 0x7F:
                continue
            try:
                found.add(bytes([lead, trail]).decode("shift_jis"))
            except UnicodeDecodeError:
                continue
    return found


def build_charset() -> str:
    characters = jis_x_0208_characters()
    for first, last in RANGES:
        characters.update(chr(code) for code in range(first, last + 1))
    return "".join(sorted(characters))


def make_subset(source: Path, destination: Path, text: str) -> None:
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["*"]
    options.hinting = False
    options.name_IDs = ["*"]
    options.notdef_outline = True
    font = subset.load_font(str(source), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(text=text)
    subsetter.subset(font)
    subset.save_font(font, str(destination), options)


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(__doc__)
        return 2
    sans, serif, out = Path(argv[1]), Path(argv[2]), Path(argv[3])
    out.mkdir(parents=True, exist_ok=True)
    text = build_charset()
    print(f"文字の数：{len(text)}")
    for source, name in zip([sans, serif], OUTPUTS):
        make_subset(source, out / name, text)
        print(f"{name}：{(out / name).stat().st_size} バイト")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
