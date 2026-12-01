"""
Credit kit exporter: the badges, embed and snippets for crediting OFD.

Publishes ``dist/credit/``: the badge SVGs and PNGs from ``docs/badges``, an
``index.html`` page with copy-paste snippets and downloads, an ``embed.html``
for iframes, and ``ofd-credit-kit.zip`` with everything in one download.
"""

import re
import shutil
import zipfile
from html import escape
from pathlib import Path

from ..attribution import HOMEPAGE_URL, REPO_URL

SITE_URL = "https://api.openfilamentdatabase.org"
KIT_URL = f"{SITE_URL}/credit"
CDN_URL = (
    "https://cdn.jsdelivr.net/gh/OpenFilamentCollective/open-filament-database@main/docs/badges"
)
ALT = "Filament data from Open Filament Database"
BADGES = ("ofd-badge-light", "ofd-badge-dark", "ofd-badge-flat")


def _svg_size(svg_path: Path) -> tuple[int, int]:
    head = svg_path.read_text(encoding="utf-8")[:300]
    w = re.search(r'width="([\d.]+)"', head)
    h = re.search(r'height="([\d.]+)"', head)
    return round(float(w.group(1))), round(float(h.group(1)))


def _snippet(label: str, code: str) -> str:
    return (
        f'<div class="snippet"><p class="snippet-label">{escape(label)}</p>'
        f'<pre class="code-block"><code>{escape(code)}</code></pre>'
        f'<button class="copy" type="button">Copy</button></div>'
    )


def _section(title: str, body: str) -> str:
    return (
        f'        <section class="view">\n'
        f'            <header class="view-header"><h2>{escape(title)}</h2></header>\n'
        f'            <div class="view-content">{body}</div>\n'
        f"        </section>\n"
    )


def _downloads(name: str) -> str:
    links = [
        f'<a href="{name}.svg" download class="primary">SVG</a>',
        f'<a href="{name}.png" download>PNG</a>',
        f'<a href="{name}@2x.png" download>PNG @2x</a>',
    ]
    return f'<div class="downloads">{"".join(links)}</div>'


def _sections(sizes: dict[str, tuple[int, int]]) -> str:
    lw, lh = sizes["ofd-badge-light"]
    fw, fh = sizes["ofd-badge-flat"]
    light, dark, flat = (f"{KIT_URL}/{n}.svg" for n in BADGES)

    text_html = f'Filament data from <a href="{HOMEPAGE_URL}">Open Filament Database</a>'
    text_md = f"Filament data from [Open Filament Database]({HOMEPAGE_URL})"
    out = [
        _section(
            "The short version",
            '<p class="tldr">Put a line like this wherever the data shows up, or in your footer:</p>'
            f'<p class="tldr"><strong>Filament data from <a href="{HOMEPAGE_URL}">Open Filament Database</a></strong></p>'
            + _snippet("HTML", text_html)
            + _snippet("Markdown", text_md)
            + "<p>Even better: add a line inviting your users to add missing filaments at "
            f'<a href="{HOMEPAGE_URL}">openfilamentdatabase.org</a>.</p>',
        )
    ]

    img_light = (
        f'<a href="{HOMEPAGE_URL}"><img src="{light}" alt="{ALT}" width="{lw}" height="{lh}"></a>'
    )
    img_dark = (
        f'<a href="{HOMEPAGE_URL}"><img src="{dark}" alt="{ALT}" width="{lw}" height="{lh}"></a>'
    )
    picture = (
        f'<a href="{HOMEPAGE_URL}">\n'
        f"  <picture>\n"
        f'    <source media="(prefers-color-scheme: dark)" srcset="{dark}">\n'
        f'    <img src="{light}" alt="{ALT}" width="{lw}" height="{lh}">\n'
        f"  </picture>\n"
        f"</a>"
    )
    out.append(
        _section(
            "Footer badge",
            '<div class="preview on-light"><img src="ofd-badge-light.svg" alt="'
            + ALT
            + '"></div>'
            + _downloads("ofd-badge-light")
            + "<br>"
            + _snippet("HTML, light", img_light)
            + '<div class="preview on-dark"><img src="ofd-badge-dark.svg" alt="'
            + ALT
            + '"></div>'
            + _downloads("ofd-badge-dark")
            + "<br>"
            + _snippet("HTML, dark", img_dark)
            + _snippet("HTML, follows the visitor's light/dark setting", picture),
        )
    )

    flat_md = f"[![{ALT}]({flat})]({HOMEPAGE_URL})"
    flat_html = (
        f'<a href="{HOMEPAGE_URL}"><img src="{flat}" alt="{ALT}" width="{fw}" height="{fh}"></a>'
    )
    out.append(
        _section(
            "README badge",
            '<div class="preview on-light"><img src="ofd-badge-flat.svg" alt="'
            + ALT
            + '"></div>'
            + _downloads("ofd-badge-flat")
            + "<br>"
            + _snippet("Markdown", flat_md)
            + _snippet("HTML", flat_html),
        )
    )

    iframe = (
        f'<iframe src="{KIT_URL}/embed.html?theme=auto" width="{lw}" height="{lh}" '
        f'style="border:0" title="{ALT}" loading="lazy"></iframe>'
    )
    out.append(
        _section(
            "iframe embed",
            "<p>Drop-in embed that follows the visitor's light/dark setting. Use "
            "<code>?theme=light</code> or <code>?theme=dark</code> to fix it. "
            "Where you can, prefer the image badge above: it's a real link, which "
            "search engines and screen readers handle better.</p>" + _snippet("HTML", iframe),
        )
    )

    out.append(
        _section(
            "Other hosting options",
            "<p>The URLs above are served from this site. The same files are on GitHub and "
            "jsDelivr if you'd rather use those, or download them and host them yourself.</p>"
            + _snippet("jsDelivr CDN", f"{CDN_URL}/ofd-badge-light.svg")
            + _snippet("GitHub", f"{REPO_URL}/raw/main/docs/badges/ofd-badge-light.svg")
            + '<div class="downloads"><a href="ofd-credit-kit.zip" download class="primary">'
            "Download all badges (.zip)</a></div>",
        )
    )
    return "".join(out)


def _embed_html(size: tuple[int, int]) -> str:
    w, h = size
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{ALT}</title>
<style>html,body{{margin:0;padding:0;background:transparent;overflow:hidden}}a,img{{display:block}}</style>
</head>
<body>
<a href="{HOMEPAGE_URL}" target="_blank" rel="noopener">
<picture>
<source id="dark" media="(prefers-color-scheme: dark)" srcset="ofd-badge-dark.svg">
<img id="badge" src="ofd-badge-light.svg" alt="{ALT}" width="{w}" height="{h}">
</picture>
</a>
<script>
var t = new URLSearchParams(location.search).get('theme');
if (t === 'light' || t === 'dark') {{
  document.getElementById('dark').remove();
  document.getElementById('badge').src = 'ofd-badge-' + t + '.svg';
}}
</script>
</body>
</html>
"""


def _kit_readme() -> str:
    return f"""Open Filament Database: credit kit
==================================

Using the Open Filament Database? Please credit it where the data is used,
or in your website's footer:

  Filament data from Open Filament Database ({HOMEPAGE_URL})

HTML:
  Filament data from <a href="{HOMEPAGE_URL}">Open Filament Database</a>

Badges in this folder (link them to {HOMEPAGE_URL}):
  ofd-badge-light.*  footer badge for light backgrounds
  ofd-badge-dark.*   footer badge for dark backgrounds
  ofd-badge-flat.*   small badge for READMEs and docs

Snippets and an iframe embed: {KIT_URL}/
Attribution guide: {REPO_URL}/blob/main/ATTRIBUTION.md
"""


def export_credit_kit(output_dir: str, templates_dir: str, badges_dir: str, **kwargs):
    """Export the credit kit to ``dist/credit/``."""
    src = Path(badges_dir)
    out = Path(output_dir) / "credit"
    out.mkdir(parents=True, exist_ok=True)

    files = []
    for name in BADGES:
        for suffix in (".svg", ".png", "@2x.png"):
            source = src / f"{name}{suffix}"
            if not source.exists():
                print(f"  Warning: {source} missing, skipping credit kit")
                return
            shutil.copy2(source, out / source.name)
            files.append(out / source.name)

    sizes = {name: _svg_size(src / f"{name}.svg") for name in BADGES}

    template = (Path(templates_dir) / "credit.html").read_text(encoding="utf-8")
    (out / "index.html").write_text(
        template.replace("<CREDIT_SECTIONS/>", _sections(sizes)), encoding="utf-8"
    )
    (out / "embed.html").write_text(_embed_html(sizes["ofd-badge-light"]), encoding="utf-8")

    with zipfile.ZipFile(out / "ofd-credit-kit.zip", "w", zipfile.ZIP_DEFLATED) as zf:
        for f in files:
            zf.write(f, f"ofd-credit-kit/{f.name}")
        zf.writestr("ofd-credit-kit/README.txt", _kit_readme())

    print(f"  Written: credit kit ({len(files)} badge files, page, embed, zip) to {out}")
