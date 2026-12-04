"""
PDF editor 'replace' edits: changing text that is part of the page itself.

The editor covers the old lettering (a PNG patch it painted from the background
around it, or a flat colour) and writes the new text in a bundled display font.
These tests build a small flyer-like page, apply edits through the service's
overlay code and look at the result with PyMuPDF.
"""
import base64
import io

import fitz
import pytest
from PIL import Image
from reportlab.pdfgen import canvas

from app.domains.pdf_editor.fonts import (
    BASE_FONTS, BUNDLED_FONTS, FONT_DIR, SERVER_ONLY_FONTS, cap_height_ratio, font_path, resolve_font,
)
from app.domains.pdf_editor.schemas import TextBox, TextEditOperation
from app.domains.pdf_editor import service as editor_service
from app.domains.pdf_editor.service import PDFEditorService, layout_lines, read_old_text

NAVY = (16, 24, 45)
YELLOW = (253, 223, 1)
PAGE_W, PAGE_H = 400, 300
# The old "lettering": a yellow bar standing in for heavy text
OLD_TEXT = (40, 100, 320, 60)  # x, y (from top), w, h in points


def _page_with_old_text() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(PAGE_W, PAGE_H))
    c.setFillColorRGB(*(v / 255 for v in NAVY))
    c.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)
    x, y, w, h = OLD_TEXT
    c.setFillColorRGB(*(v / 255 for v in YELLOW))
    c.rect(x, PAGE_H - y - h, w, h, fill=1, stroke=0)
    c.save()
    return buf.getvalue()


def _png_data_url(width: int, height: int, rgba) -> str:
    buf = io.BytesIO()
    Image.new('RGBA', (width, height), rgba).save(buf, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()


def _service() -> PDFEditorService:
    # _apply_edits needs no database; skip __init__'s FileService
    return PDFEditorService.__new__(PDFEditorService)


def _render(pdf_bytes: bytes):
    doc = fitz.open(stream=pdf_bytes, filetype='pdf')
    page = doc[0]
    return doc, page, page.get_pixmap(dpi=72)


def _pixel(pix, x, y):
    return tuple(pix.pixel(int(x), int(y))[:3])


def _close(a, b, tol=6):
    return all(abs(p - q) <= tol for p, q in zip(a, b))


def _replace(**overrides) -> TextEditOperation:
    x, y, w, h = OLD_TEXT
    fields = dict(
        operation='replace', page_number=1,
        x=x - 10, y=y - 10, width=w + 20, height=h + 20,
        fill='image', fill_image=_png_data_url(w + 20, h + 20, NAVY + (255,)),
        text='NEW 555', font_family='Anton', font_size=40, color='#FDDF01',
        text_box=TextBox(x=x, y=y, width=w, height=h), align='center',
    )
    fields.update(overrides)
    return TextEditOperation(**fields)


def test_replace_covers_old_text_and_writes_new_text_in_the_bundled_font():
    out = _service()._apply_edits(_page_with_old_text(), [_replace()])
    doc, page, pix = _render(out)

    assert page.get_text().strip() == 'NEW 555'
    assert any('Anton' in f[3] for f in page.get_fonts()), page.get_fonts()

    # Left end of the old bar: covered, and the new (narrower) text doesn't reach it
    x, y, w, h = OLD_TEXT
    assert _close(_pixel(pix, x + 5, y + h / 2), NAVY)
    # The middle of the box now carries the new yellow text
    words = page.get_text('words')
    wx0, wy0, wx1, wy1 = words[0][:4]
    assert x < wx0 and wx1 < x + w, 'new text centred inside the old text box'
    doc.close()


def test_transparent_parts_of_the_cover_keep_the_page_underneath():
    x, y, w, h = OLD_TEXT
    edit = _replace(text='', fill_image=_png_data_url(w + 20, h + 20, (0, 0, 0, 0)))
    doc, page, pix = _render(_service()._apply_edits(_page_with_old_text(), [edit]))
    assert _close(_pixel(pix, x + 5, y + h / 2), YELLOW)
    assert page.get_text().strip() == ''
    doc.close()


def test_flat_colour_cover():
    x, y, w, h = OLD_TEXT
    edit = _replace(fill='color', fill_color='#FF0000', fill_image=None, text='')
    doc, page, pix = _render(_service()._apply_edits(_page_with_old_text(), [edit]))
    assert _close(_pixel(pix, x + w / 2, y + h / 2), (255, 0, 0))
    doc.close()


def test_covers_are_drawn_before_any_new_text():
    """A later edit's cover must not hide an earlier edit's new text"""
    x, y, w, h = OLD_TEXT
    first = _replace(text='TOP')
    second = _replace(text='', fill='color', fill_color='#10182D')
    doc, page, pix = _render(_service()._apply_edits(_page_with_old_text(), [first, second]))
    # Text extraction ignores what's painted over it, so look at the pixels
    wx0, wy0, wx1, wy1 = page.get_text('words')[0][:4]
    visible = [
        _pixel(pix, px, py)
        for px in range(int(wx0), int(wx1))
        for py in range(int(wy0), int(wy1))
    ]
    assert any(_close(p, YELLOW, tol=20) for p in visible)
    doc.close()


def test_shadow_draws_the_text_twice():
    doc, page, _ = _render(_service()._apply_edits(_page_with_old_text(), [_replace(shadow=True)]))
    assert page.get_text().count('NEW 555') == 2
    doc.close()


def test_unreadable_cover_image_is_a_bad_request():
    edit = _replace(fill_image='data:image/png;base64,bm90IGFuIGltYWdl')
    with pytest.raises(ValueError, match='could not be read'):
        _service()._apply_edits(_page_with_old_text(), [edit])


def test_layout_centres_the_cap_height_block():
    box = TextBox(x=10, y=100, width=200, height=50)
    [(line, x, baseline)] = layout_lines('HELLO', 'Anton', 40, None, box, 'center')
    cap = 0.8594 * 40
    assert line == 'HELLO' and x == pytest.approx(110)
    # capitals span baseline-cap .. baseline, centred on the box's middle (y=125)
    assert baseline - cap / 2 == pytest.approx(125)


def test_layout_two_lines_left_and_right():
    box = TextBox(x=10, y=0, width=200, height=100)
    lines = layout_lines('NO FIX,\nNO FEE!', 'Helvetica', 20, 1.5, box, 'left')
    assert [l[0] for l in lines] == ['NO FIX,', 'NO FEE!']
    assert lines[0][1] == 10
    assert lines[1][2] - lines[0][2] == pytest.approx(30)
    block_top = lines[0][2] - 0.718 * 20
    assert block_top + (lines[1][2] - block_top) / 2 == pytest.approx(50)
    assert layout_lines('A', 'Helvetica', 20, None, box, 'right')[0][1] == 210


def test_unknown_font_falls_back_to_helvetica():
    assert resolve_font('Comic Sans') == 'Helvetica'
    assert resolve_font(None) == 'Helvetica'
    assert cap_height_ratio('Comic Sans') == BASE_FONTS['Helvetica']


@pytest.mark.parametrize('font', sorted(BUNDLED_FONTS))
def test_cap_heights_match_the_bundled_files(font):
    """The frontend keeps the same ratios (components/pdf-editor/fonts.ts)"""
    from reportlab.pdfbase.ttfonts import TTFont

    face = TTFont(f'check-{font}', str(FONT_DIR / f'{font}.ttf')).face
    assert face.capHeight / 1000 == pytest.approx(BUNDLED_FONTS[font], abs=0.001)


def test_frontend_serves_the_same_font_files():
    frontend_dir = FONT_DIR.parents[4] / 'frontend' / 'public' / 'fonts' / 'pdf-editor'
    for font in BUNDLED_FONTS:
        if font in SERVER_ONLY_FONTS:
            assert not (frontend_dir / f'{font}.ttf').exists(), 'served by the API, not kept twice'
            continue
        assert (frontend_dir / f'{font}.ttf').read_bytes() == (FONT_DIR / f'{font}.ttf').read_bytes()



# --- Soft drop shadow ---------------------------------------------------------

def _white_page() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(PAGE_W, PAGE_H))
    c.setFillColorRGB(1, 1, 1)
    c.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)
    c.save()
    return buf.getvalue()


def _darkness(pdf_bytes: bytes, dpi=288):
    """Per-pixel darkness (0-1) of the rendered page, and points per pixel"""
    import numpy as np

    doc = fitz.open(stream=pdf_bytes, filetype='pdf')
    pix = doc[0].get_pixmap(dpi=dpi)
    a = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3]
    doc.close()
    return 1 - a.mean(axis=2) / 255, 72 / dpi


def _centroid(dark):
    import numpy as np

    ys, xs = np.indices(dark.shape)
    total = dark.sum()
    return (xs * dark).sum() / total, (ys * dark).sum() / total


def _shadow_edit(**overrides) -> TextEditOperation:
    fields = dict(
        operation='replace', page_number=1, x=20, y=80, width=360, height=100,
        fill='none', text='NEW 555', font_family='Anton', font_size=48,
        text_box=TextBox(x=40, y=100, width=320, height=60), align='center',
        shadow=True, shadow_dx=3, shadow_dy=5, shadow_blur=2.5, shadow_opacity=0.8,
    )
    fields.update(overrides)
    return TextEditOperation(**fields)


def test_soft_shadow_is_a_blurred_picture_under_the_text():
    out = _service()._apply_edits(_page_with_old_text(), [_shadow_edit()])
    doc = fitz.open(stream=out, filetype='pdf')
    page = doc[0]
    assert page.get_text().count('NEW 555') == 1, 'the shadow is a picture, not a second copy of the text'
    assert len(page.get_images()) == 1
    doc.close()


def test_soft_shadow_sits_under_the_text_at_its_offset():
    """The shadow picture's middle must be the text's middle moved by the shadow
    offset, so the two line up when stacked."""
    import numpy as np

    edit = _shadow_edit()
    font = resolve_font(edit.font_family)
    lines = layout_lines(edit.text, font, edit.font_size, None, edit.text_box, edit.align)
    image, left, top, width, _ = editor_service.render_soft_shadow(
        lines, font, font_path(font), edit.font_size, edit.align, 3, 5, 2.5, 0.8, '#000000'
    )
    alpha = np.asarray(image)[:, :, 3] / 255
    per_pt = image.width / width
    sx, sy = _centroid(alpha)

    text_only, step = _darkness(_service()._apply_edits(_white_page(), [_shadow_edit(shadow=False, color='#000000')]))
    tx, ty = _centroid(text_only)
    assert left + sx / per_pt - tx * step == pytest.approx(3, abs=0.3)
    assert top + sy / per_pt - ty * step == pytest.approx(5, abs=0.3)


def test_soft_shadow_is_soft_and_as_dark_as_asked():
    dark, step = _darkness(_service()._apply_edits(_white_page(), [_shadow_edit(color='#FFFFFF', shadow_blur=4)]))
    darkest = dark.max()
    assert 0.5 < darkest <= 0.8 + 0.02
    # a soft edge: plenty of pixels part-way between nothing and the darkest
    partial = ((dark > 0.05 * darkest) & (dark < 0.6 * darkest)).sum()
    full = (dark >= 0.6 * darkest).sum()
    assert partial > 0.5 * full


def test_shadow_in_a_base_font_stays_crisp():
    edit = _shadow_edit(font_family='Helvetica-Bold')
    doc = fitz.open(stream=_service()._apply_edits(_page_with_old_text(), [edit]), filetype='pdf')
    assert doc[0].get_text().count('NEW 555') == 2
    assert not doc[0].get_images()
    doc.close()


def test_korean_text_uses_the_korean_font():
    edit = _replace(text='누수 수리', font_family='NotoSansKR-Black')
    doc, page, _ = _render(_service()._apply_edits(_page_with_old_text(), [edit]))
    assert page.get_text().strip() == '누수 수리'
    assert any('NotoSansKR' in f[3] for f in page.get_fonts()), page.get_fonts()
    doc.close()


# --- Reading the old lettering ------------------------------------------------

needs_ocr = pytest.mark.skipif(editor_service._tesseract() is None, reason='Tesseract is not installed')


def _lettering(text: str, font='Anton', size=48) -> str:
    from PIL import ImageDraw, ImageFont

    face = ImageFont.truetype(str(font_path(font)), size)
    width = int(face.getlength(text)) + 40
    image = Image.new('L', (width, int(size * 1.8)), 255)
    ImageDraw.Draw(image).text((20, int(size * 1.3)), text, font=face, fill=0, anchor='ls')
    buf = io.BytesIO()
    image.save(buf, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()


@needs_ocr
def test_reads_english_lettering():
    result = read_old_text(_lettering('CALL 555-0123 NOW!'), 1)
    assert result['available']
    assert result['text'] == 'CALL 555-0123 NOW!'
    assert result['confidence'] > 70


@needs_ocr
def test_reads_korean_lettering_with_its_spaces():
    if 'kor' not in editor_service._ocr_languages(editor_service._tesseract()):
        pytest.skip('Korean OCR data is not installed')
    result = read_old_text(_lettering('무료 견적!', font='NotoSansKR-Black'), 1)
    assert result['text'] == '무료 견적!'


def test_reading_without_ocr_installed_returns_nothing(monkeypatch):
    monkeypatch.setattr(editor_service, '_tesseract', lambda: None)
    assert read_old_text(_lettering('HELLO'), 1) == {'text': '', 'confidence': 0.0, 'available': False}


def test_reading_a_broken_image_is_a_bad_request():
    with pytest.raises(ValueError, match='could not be read'):
        read_old_text('data:image/png;base64,bm90IGFuIGltYWdl', 1)


def test_ocr_text_loses_icons_and_unreadable_characters():
    clean = editor_service._clean_ocr_text
    assert clean('��ACME PLUMBING') == 'ACME PLUMBING'
    assert clean('© 24/7  CALL!\n \n$99') == '24/7 CALL!\n$99'


# --- Fonts the editor downloads -------------------------------------------------

def test_font_download_serves_bundled_fonts_only():
    from fastapi import HTTPException

    from app.domains.pdf_editor.api import get_font

    response = get_font('NotoSansKR-Bold', current_user={'id': 'u1'})
    assert response.path == font_path('NotoSansKR-Bold')
    assert response.media_type == 'font/ttf'
    for bad in ('Helvetica', '../service', 'nope'):
        with pytest.raises(HTTPException) as err:
            get_font(bad, current_user={'id': 'u1'})
        assert err.value.status_code == 404


# --- Shapes that are part of the page, moved or taken away ---------------------

SHAPE_AREA = (40, 100, 60, 60)  # x, y (from top), w, h in points: a corner of the yellow bar


def _shape_png(rgba, inner=40) -> str:
    """The shape alone: a square of `rgba` in the middle, transparent around it"""
    x, y, w, h = SHAPE_AREA
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    m = (w - inner) // 2
    img.paste(Image.new('RGBA', (inner, inner), rgba), (m, m))
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()


def _shape(**overrides) -> TextEditOperation:
    x, y, w, h = SHAPE_AREA
    fields = dict(
        operation='shape', page_number=1, x=x, y=y, width=w, height=h,
        fill='image', fill_image=_png_data_url(w, h, NAVY + (255,)),
        element_image=_shape_png(YELLOW + (255,)), element_dx=200, element_dy=100,
    )
    fields.update(overrides)
    return TextEditOperation(**fields)


def test_moved_shape_is_painted_out_and_drawn_at_its_new_place():
    x, y, w, h = SHAPE_AREA
    doc, page, pix = _render(_service()._apply_edits(_page_with_old_text(), [_shape()]))
    assert _close(_pixel(pix, x + w / 2, y + h / 2), NAVY)  # old place painted out
    assert _close(_pixel(pix, x + 200 + w / 2, y + 100 + h / 2), YELLOW)  # drawn again
    # the transparent margin around it keeps the page underneath
    assert _close(_pixel(pix, x + 200 + 3, y + 100 + 3), NAVY)
    doc.close()


def test_see_through_shape_stays_see_through():
    x, y, w, h = SHAPE_AREA
    edit = _shape(element_image=_shape_png((255, 255, 255, 128)))
    doc, page, pix = _render(_service()._apply_edits(_page_with_old_text(), [edit]))
    seen = _pixel(pix, x + 200 + w / 2, y + 100 + h / 2)
    half = tuple(round(n + (255 - n) * 128 / 255) for n in NAVY)
    assert _close(seen, half, tol=10)
    doc.close()


def test_shape_taken_away_is_only_painted_out():
    x, y, w, h = SHAPE_AREA
    doc, page, pix = _render(_service()._apply_edits(_page_with_old_text(), [_shape(element_image=None)]))
    assert _close(_pixel(pix, x + w / 2, y + h / 2), NAVY)
    assert _close(_pixel(pix, x + 200 + w / 2, y + 100 + h / 2), NAVY)
    doc.close()


def test_moved_shape_sits_over_every_cover_and_under_new_text():
    """A later change's cover never hides a shape moved onto it; new text goes on top of it"""
    x, y, w, h = SHAPE_AREA
    tx, ty, tw, th = OLD_TEXT
    # moved into the middle of the text change's covered area
    shape = _shape(element_dx=150, element_dy=0)
    change = _replace(text='', fill='color', fill_color='#FF0000')
    doc, page, pix = _render(_service()._apply_edits(_page_with_old_text(), [shape, change]))
    assert _close(_pixel(pix, x + 150 + w / 2, y + h / 2), YELLOW)
    assert _close(_pixel(pix, tx + tw - 20, ty + th / 2), (255, 0, 0))
    doc.close()


def test_unreadable_shape_picture_is_a_bad_request():
    with pytest.raises(ValueError, match='could not be read'):
        _service()._apply_edits(_page_with_old_text(), [_shape(element_image='data:image/png;base64,bm90IGFuIGltYWdl')])
