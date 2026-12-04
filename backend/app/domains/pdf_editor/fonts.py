"""
Fonts the PDF editor can write with.

The display fonts are bundled TTFs (SIL Open Font License, see fonts/README.md).
The Latin ones are small, so the frontend serves its own identical copies from
public/fonts/pdf-editor/; the Korean ones are ~3 MB each, so they live only here
and the editor downloads them from GET /api/pdf-editor/fonts/{id} when Korean
text is typed. Either way the preview and this server's output use the same
glyphs. The four PDF base fonts need no file.

Cap height ratios (cap height / em) place a line's baseline so its capitals fill
the text box the same way on both sides. The frontend keeps the same numbers in
components/pdf-editor/fonts.ts; tests/test_pdf_editor_replace.py checks the
bundled files still agree with them.
"""
from pathlib import Path
from typing import Optional

FONT_DIR = Path(__file__).parent / "fonts"

# id -> cap height ratio
BUNDLED_FONTS: dict[str, float] = {
    "RobotoCondensed-Black": 0.7109,
    "Anton": 0.8594,
    "Oswald-Bold": 0.81,
    "BebasNeue": 0.70,
    "ArchivoBlack": 0.688,
    "BarlowCondensed-ExtraBold": 0.70,
    "Teko-SemiBold": 0.636,
    "Teko-Bold": 0.642,
    "SairaSemiCondensed-ExtraBold": 0.688,
    "Montserrat-ExtraBold": 0.70,
    # Hangul + Latin
    "NotoSansKR-Bold": 0.733,
    "NotoSansKR-Black": 0.733,
}

# Served to the editor by the API rather than kept twice in the repo
SERVER_ONLY_FONTS = frozenset({"NotoSansKR-Bold", "NotoSansKR-Black"})

# PDF base fonts, cap heights from their AFM files
BASE_FONTS: dict[str, float] = {
    "Helvetica": 0.718,
    "Helvetica-Bold": 0.718,
    "Times-Roman": 0.662,
    "Courier": 0.562,
}

DEFAULT_FONT = "Helvetica"

_registered: set[str] = set()


def font_path(name: Optional[str]) -> Optional[Path]:
    """The TTF behind a bundled font id; None for base fonts and unknown names"""
    if name in BUNDLED_FONTS:
        return FONT_DIR / f"{name}.ttf"
    return None


def resolve_font(name: str | None) -> str:
    """Return a font name reportlab can draw with, registering a bundled TTF on first use.

    Unknown names fall back to Helvetica rather than failing the whole save.
    """
    name = name or DEFAULT_FONT
    if name in BASE_FONTS:
        return name
    if name in BUNDLED_FONTS:
        if name not in _registered:
            from reportlab.pdfbase import pdfmetrics
            from reportlab.pdfbase.ttfonts import TTFont

            pdfmetrics.registerFont(TTFont(name, str(font_path(name))))
            _registered.add(name)
        return name
    return DEFAULT_FONT


def cap_height_ratio(name: str) -> float:
    return BUNDLED_FONTS.get(name) or BASE_FONTS.get(name) or BASE_FONTS[DEFAULT_FONT]
