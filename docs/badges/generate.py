# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools>=4.47", "uharfbuzz>=0.39"]
# ///
"""
Regenerate the "Filament data from Open Filament Database" badges in this folder.

Text is converted to outlines so the badges look identical everywhere, with no
font loading. Needs the Inter variable font (SIL Open Font License) and
``rsvg-convert`` (librsvg) for the PNGs:

    curl -LO "https://github.com/google/fonts/raw/main/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf"
    uv run --script docs/badges/generate.py "Inter[opsz,wght].ttf"
"""

import base64
import io
import subprocess
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

HERE = Path(__file__).resolve().parent
LOGO = HERE.parent / "img" / "logo.png"
NAVY = "#19456d"


class Face:
    """One static weight of the variable font, able to shape and outline text."""

    def __init__(self, font_path: Path, wght: int, opsz: int):
        font = instantiateVariableFont(TTFont(font_path), {"wght": wght, "opsz": opsz})
        buf = io.BytesIO()
        font.save(buf)
        self.font = TTFont(io.BytesIO(buf.getvalue()))
        self.hb_font = hb.Font(hb.Face(buf.getvalue()))
        self.upem = self.font["head"].unitsPerEm
        self.glyphs = self.font.getGlyphSet()
        self.order = self.font.getGlyphOrder()

    def _shape(self, text: str):
        b = hb.Buffer()
        b.add_str(text)
        b.guess_segment_properties()
        hb.shape(self.hb_font, b, {"kern": True, "liga": True})
        return b.glyph_infos, b.glyph_positions

    def width(self, text: str, size: float) -> float:
        _, pos = self._shape(text)
        return sum(p.x_advance for p in pos) * size / self.upem

    def path(self, text: str, size: float, x: float, baseline: float) -> str:
        """SVG path data for ``text`` with its left edge at ``x`` on ``baseline``."""
        infos, pos = self._shape(text)
        scale = size / self.upem
        pen = SVGPathPen(self.glyphs, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
        cursor = 0
        for info, p in zip(infos, pos, strict=True):
            gx = x + (cursor + p.x_offset) * scale
            gy = baseline - p.y_offset * scale
            self.glyphs[self.order[info.codepoint]].draw(
                TransformPen(pen, (scale, 0, 0, -scale, gx, gy))
            )
            cursor += p.x_advance
        return pen.getCommands()


def logo_image(x: float, y: float, size: float) -> str:
    data = base64.b64encode(LOGO.read_bytes()).decode()
    return f'<image x="{x}" y="{y}" width="{size}" height="{size}" href="data:image/png;base64,{data}"/>'


def footer_badge(bold: Face, medium: Face, theme: str) -> str:
    """The 44px tall badge for website footers and credits pages."""
    light = theme == "light"
    bg, border = ("#ffffff", "#d3dbe4") if light else ("#0f1f30", "#2b4157")
    small_c, big_c = ("#5a6b7d", NAVY) if light else ("#a3b4c6", "#ffffff")
    small, big = "Filament data from", "Open Filament Database"
    text_x = 46
    w = round(text_x + max(medium.width(small, 10), bold.width(big, 13.5)) + 14)
    h = 44
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" '
        f'role="img" aria-label="Filament data from Open Filament Database">'
        f"<title>Filament data from Open Filament Database</title>"
        f'<rect x="0.5" y="0.5" width="{w - 1}" height="{h - 1}" rx="8" fill="{bg}" stroke="{border}"/>'
        f"{logo_image(8, 7, 30)}"
        f'<path fill="{small_c}" d="{medium.path(small, 10, text_x, 19)}"/>'
        f'<path fill="{big_c}" d="{bold.path(big, 13.5, text_x, 34.5)}"/>'
        f"</svg>\n"
    )


def flat_badge(semibold: Face) -> str:
    """A shields.io-style 20px badge for READMEs and docs."""
    label, value = "filament data", "Open Filament Database"
    size = 11
    left_text_x = 22
    left_w = round(left_text_x + semibold.width(label, size) + 7)
    right_w = round(semibold.width(value, size) + 14)
    w, h = left_w + right_w, 20
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" '
        f'role="img" aria-label="filament data: Open Filament Database">'
        f"<title>filament data: Open Filament Database</title>"
        f'<clipPath id="r"><rect width="{w}" height="{h}" rx="3"/></clipPath>'
        f'<g clip-path="url(#r)"><rect width="{left_w}" height="{h}" fill="#555"/>'
        f'<rect x="{left_w}" width="{right_w}" height="{h}" fill="{NAVY}"/></g>'
        f"{logo_image(4, 3, 14)}"
        f'<path fill="#fff" d="{semibold.path(label, size, left_text_x, 14)}"/>'
        f'<path fill="#fff" d="{semibold.path(value, size, left_w + 7, 14)}"/>'
        f"</svg>\n"
    )


def main(font_path: str) -> None:
    bold = Face(Path(font_path), 700, 14)
    semibold = Face(Path(font_path), 600, 14)
    medium = Face(Path(font_path), 500, 14)
    badges = {
        "ofd-badge-light": footer_badge(bold, medium, "light"),
        "ofd-badge-dark": footer_badge(bold, medium, "dark"),
        "ofd-badge-flat": flat_badge(semibold),
    }
    for name, svg in badges.items():
        svg_path = HERE / f"{name}.svg"
        svg_path.write_text(svg, encoding="utf-8")
        for suffix, zoom in (("", "1"), ("@2x", "2")):
            png_path = HERE / f"{name}{suffix}.png"
            subprocess.run(
                ["rsvg-convert", "-z", zoom, "-o", str(png_path), str(svg_path)], check=True
            )
        print(f"wrote {svg_path.name} + PNGs")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
