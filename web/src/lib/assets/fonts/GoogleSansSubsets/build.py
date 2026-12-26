import hashlib
import json
import sys
import textwrap
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.unicodedata import script, script_name

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent / "GoogleSans" / "GoogleSans.ttf"
MAIN_SCRIPTS = {"Latn", "Cyrl", "Grek", "Zyyy", "Zinh", "Zzzz", "Arab"}
VEDIC_ACCENTS = {0x951, 0x952, 0x953, 0x954}
ZERO_WIDTH_JOINER = 0x200D
DOTTED_CIRCLE = 0x25CC
CSS_LINE_WIDTH = 120
SCRIPTS_WITH_JOINER_LIGATURES = {"bengali", "devanagari", "malayalam", "sinhala"}

FONT_FACE = """@font-face {{
  font-family: 'GoogleSans';
  src: url('./{file}') format('woff2');
  font-weight: 410 900;
  font-style: normal;
  ascent-override: 106.25%;
  size-adjust: 106.25%;
  unicode-range:{ranges};
}}
"""


def group_by_script(codepoints):
    groups = {"main": set()}
    for codepoint in codepoints:
        code = "Deva" if codepoint in VEDIC_ACCENTS else script(chr(codepoint))
        name = "main" if code in MAIN_SCRIPTS else script_name(code).lower()
        groups.setdefault(name, set()).add(codepoint)
    return groups


def to_ranges(codepoints):
    ranges = []
    for codepoint in sorted(codepoints):
        if ranges and ranges[-1][1] == codepoint - 1:
            ranges[-1][1] = codepoint
        else:
            ranges.append([codepoint, codepoint])
    text = ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in ranges)
    if len(f"  unicode-range: {text};") <= CSS_LINE_WIDTH:
        return f" {text}"
    indent = " " * 4
    return "\n" + textwrap.fill(f"{text};", CSS_LINE_WIDTH, initial_indent=indent, subsequent_indent=indent)[:-1]


def build(name, codepoints, output):
    options = subset.Options(flavor="woff2", layout_features=["*"], name_IDs=["*"], notdef_outline=True)
    # Without glyph names, Chrome draws 16px text slightly differently from the original font.
    options.glyph_names = True
    font = subset.load_font(str(SOURCE), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    path = output / f"GoogleSans-{name}.woff2"
    subset.save_font(font, str(path), options)
    return path.name, path.stat().st_size


def main():
    output = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE
    output.mkdir(parents=True, exist_ok=True)
    groups = group_by_script(TTFont(SOURCE, lazy=True).getBestCmap())
    names = sorted(groups, key=lambda name: (name == "main", name))
    for name in names:
        groups[name].add(DOTTED_CIRCLE)
        if name in SCRIPTS_WITH_JOINER_LIGATURES:
            groups[name].add(ZERO_WIDTH_JOINER)

    with ProcessPoolExecutor(4) as pool:
        files = dict(pool.map(build, groups.keys(), groups.values(), [output] * len(names)))

    for old in output.glob("GoogleSans-*.woff2"):
        if old.name not in files:
            old.unlink()

    faces = [FONT_FACE.format(file=f"GoogleSans-{name}.woff2", ranges=to_ranges(groups[name])) for name in names]
    (output / "google-sans.css").write_text("\n".join(faces))
    source_hash = hashlib.sha256(SOURCE.read_bytes()).hexdigest()
    (output / "source.json").write_text(json.dumps({"sha256": source_hash}, indent=2) + "\n")

    for file, size in files.items():
        print(f"{size:>8} {file}")


if __name__ == "__main__":
    main()
