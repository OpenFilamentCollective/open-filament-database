"""
Credit kit exporter: the badge files, iframe embed and zip for crediting OFD.

Publishes ``dist/credit/``: the badge SVGs and PNGs from ``docs/badges`` (the
URLs other sites embed), an ``embed.html`` for iframes, ``ofd-credit-kit.zip``
with everything in one download, and an ``index.html`` that redirects to the
credit page on the main site (webui ``/credit``), which shows the snippets.
"""

import re
import shutil
import zipfile
from pathlib import Path

from ..attribution import HOMEPAGE_URL, REPO_URL

CREDIT_PAGE_URL = f"{HOMEPAGE_URL}/credit"
ALT = "Filament data from Open Filament Database"
BADGES = ("ofd-badge-light", "ofd-badge-dark", "ofd-badge-flat")


def _svg_size(svg_path: Path) -> tuple[int, int]:
    head = svg_path.read_text(encoding="utf-8")[:300]
    w = re.search(r'width="([\d.]+)"', head)
    h = re.search(r'height="([\d.]+)"', head)
    return round(float(w.group(1))), round(float(h.group(1)))


def _redirect_html() -> str:
    """The credit page lives on the main site; keep this URL working by redirecting."""
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Credit the Open Filament Database</title>
<meta http-equiv="refresh" content="0; url={CREDIT_PAGE_URL}">
<link rel="canonical" href="{CREDIT_PAGE_URL}">
</head>
<body>
<p>The credit kit has moved to <a href="{CREDIT_PAGE_URL}">{CREDIT_PAGE_URL}</a>.</p>
</body>
</html>
"""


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

Snippets and an iframe embed: {CREDIT_PAGE_URL}
Attribution guide: {REPO_URL}/blob/main/ATTRIBUTION.md
"""


def export_credit_kit(output_dir: str, badges_dir: str, **kwargs):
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

    (out / "index.html").write_text(_redirect_html(), encoding="utf-8")
    (out / "embed.html").write_text(
        _embed_html(_svg_size(src / "ofd-badge-light.svg")), encoding="utf-8"
    )

    with zipfile.ZipFile(out / "ofd-credit-kit.zip", "w", zipfile.ZIP_DEFLATED) as zf:
        for f in files:
            zf.write(f, f"ofd-credit-kit/{f.name}")
        zf.writestr("ofd-credit-kit/README.txt", _kit_readme())

    print(f"  Written: credit kit ({len(files)} badge files, embed, zip, redirect) to {out}")
