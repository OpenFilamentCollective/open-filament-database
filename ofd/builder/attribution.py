"""
Licence and attribution metadata embedded in the published exports.

Keeps the credit request travelling with the data, so anyone who downloads
an export sees where it came from and how to give back. See ATTRIBUTION.md.
"""

REPO_URL = "https://github.com/OpenFilamentCollective/open-filament-database"
HOMEPAGE_URL = "https://openfilamentdatabase.org"

LICENSE = "MIT"
LICENSE_URL = f"{REPO_URL}/blob/main/LICENSE"
ATTRIBUTION_TEXT = (
    "Filament data from the Open Filament Database (https://openfilamentdatabase.org). "
    "Missing or wrong filament? Add it at https://openfilamentdatabase.org"
)
ATTRIBUTION_GUIDE_URL = f"{REPO_URL}/blob/main/ATTRIBUTION.md"
CONTRIBUTE_URL = HOMEPAGE_URL
FACILITATED_BY = {"name": "SimplyPrint", "url": "https://simplyprint.io"}


def attribution_fields() -> dict:
    """Top-level ``license``/``attribution`` fields for JSON exports."""
    return {
        "license": LICENSE,
        "attribution": {
            "text": ATTRIBUTION_TEXT,
            "guide": ATTRIBUTION_GUIDE_URL,
            "contribute": CONTRIBUTE_URL,
            "license_url": LICENSE_URL,
            "facilitated_by": dict(FACILITATED_BY),
        },
    }


def attribution_meta_rows() -> list[tuple[str, str]]:
    """Key/value rows for the SQLite ``meta`` table."""
    return [
        ("license", LICENSE),
        ("license_url", LICENSE_URL),
        ("attribution", ATTRIBUTION_TEXT),
        ("attribution_guide", ATTRIBUTION_GUIDE_URL),
        ("contribute_url", CONTRIBUTE_URL),
        ("facilitated_by", f"{FACILITATED_BY['name']} ({FACILITATED_BY['url']})"),
    ]
