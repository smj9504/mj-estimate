"""
PDF Editor Service for editing PDF files
"""
import asyncio
import base64
import io
import logging
from pathlib import Path
from typing import Optional

from app.core.database_factory import get_database
from app.domains.file.service import FileService, get_storage_provider
from app.domains.pdf_editor.fonts import cap_height_ratio, font_path, resolve_font
from app.domains.pdf_editor.schemas import PDFEditRequest, TextBox, TextEditOperation

logger = logging.getLogger(__name__)


class PDFEditorService:
    """Service for editing PDF files"""

    def __init__(self):
        self.file_service = FileService(get_database())

    def edit_pdf(
        self,
        request: PDFEditRequest,
        uploaded_by: str,
        context: str = "pdf_editor",
        context_id: str = "default"
    ) -> dict:
        """
        Edit PDF file with text operations

        Args:
            request: PDF edit request with operations
            uploaded_by: User ID who is editing
            context: File context
            context_id: File context ID

        Returns:
            Dictionary with edited file information
        """
        try:
            # Load original PDF
            pdf_bytes = self._load_pdf(request)
            if not pdf_bytes:
                raise ValueError("Could not load PDF file")

            # Apply edits
            edited_pdf_bytes = self._apply_edits(pdf_bytes, request.edits)

            # Save edited PDF
            filename = "edited_document.pdf"
            if request.file_url:
                filename = f"edited_{Path(request.file_url).stem}.pdf"
            
            # upload_file is async; edit_pdf always runs in a worker thread
            # (sync route / asyncio.to_thread), where no event loop is running.
            file_record = asyncio.run(self.file_service.upload_file(
                file_data=io.BytesIO(edited_pdf_bytes),
                original_filename=filename,
                content_type="application/pdf",
                context=context,
                context_id=context_id,
                category="pdf_edited",
                description="PDF edited with text operations",
                uploaded_by=uploaded_by
            ))

            # Commit transaction
            self.file_service.repository.session.commit()

            return {
                "success": True,
                "file_id": file_record.get("id"),
                "file_url": file_record.get("url"),
                "message": "PDF edited successfully"
            }

        except Exception as e:
            logger.error(f"Error editing PDF: {e}", exc_info=True)
            if hasattr(self.file_service, 'repository'):
                self.file_service.repository.session.rollback()
            raise

    def _load_pdf(self, request: PDFEditRequest) -> Optional[bytes]:
        """Load PDF from file_id or file_url"""
        try:
            if request.file_id:
                # Load from file service
                file_record = (
                    self.file_service.repository.get_by_id(request.file_id)
                )
                if not file_record:
                    raise ValueError(f"File not found: {request.file_id}")

                file_url = file_record.get('url', '')
                storage = get_storage_provider()

                # Check if file is in cloud storage
                is_cloud = (
                    file_url.startswith('gs://') or
                    file_url.startswith('b2://') or
                    file_url.startswith('https://') or
                    file_url.startswith('http://')
                )
                if is_cloud:
                    # `filename` holds the storage provider's file ID
                    pdf_bytes = storage.download(file_record['filename'])
                else:
                    # Local file
                    file_path = Path(file_url)
                    if not file_path.exists():
                        raise ValueError(f"File not found on disk: {file_url}")
                    pdf_bytes = file_path.read_bytes()

                return pdf_bytes

            elif request.file_url:
                # Load from URL
                is_url = (
                    request.file_url.startswith('http://') or
                    request.file_url.startswith('https://')
                )
                if is_url:
                    import requests
                    response = requests.get(request.file_url)
                    response.raise_for_status()
                    return response.content
                else:
                    # Local file path
                    file_path = Path(request.file_url)
                    if not file_path.exists():
                        raise ValueError(f"File not found: {request.file_url}")
                    return file_path.read_bytes()

            return None

        except Exception as e:
            logger.error(f"Error loading PDF: {e}")
            raise

    def _apply_edits(self, pdf_bytes: bytes, edits: list[TextEditOperation]) -> bytes:
        """
        Apply text edits to PDF

        Args:
            pdf_bytes: Original PDF bytes
            edits: List of edit operations

        Returns:
            Edited PDF bytes
        """
        try:
            from pypdf import PdfReader, PdfWriter

            # Read original PDF
            pdf_reader = PdfReader(io.BytesIO(pdf_bytes))
            pdf_writer = PdfWriter()

            # Create overlay pages for edits
            overlay_pages = {}
            for edit in edits:
                page_num = edit.page_number - 1  # 0-based index
                if page_num < 0 or page_num >= len(pdf_reader.pages):
                    logger.warning(
                        f"Invalid page number: {edit.page_number}, skipping"
                    )
                    continue

                if page_num not in overlay_pages:
                    overlay_pages[page_num] = []

                overlay_pages[page_num].append(edit)

            # Process each page
            for page_num in range(len(pdf_reader.pages)):
                # Attach the page to the writer before merging: pypdf 7+
                # refuses to merge into a page still owned by a PdfReader.
                page = pdf_writer.add_page(pdf_reader.pages[page_num])

                # Create overlay if there are edits for this page
                if page_num in overlay_pages:
                    overlay_bytes = self._create_text_overlay(
                        page,
                        overlay_pages[page_num]
                    )
                    # Merge overlay with original page
                    overlay_reader = PdfReader(io.BytesIO(overlay_bytes))
                    page.merge_page(overlay_reader.pages[0])

            # Write edited PDF to bytes
            output = io.BytesIO()
            pdf_writer.write(output)
            return output.getvalue()

        except Exception as e:
            logger.error(f"Error applying edits: {e}", exc_info=True)
            raise

    def _create_text_overlay(
        self,
        original_page,
        edits: list[TextEditOperation]
    ) -> bytes:
        """
        Create PDF overlay with text edits

        Covers (white boxes, cover patches, flat fills) are drawn before
        anything else, then moved shapes, then text, so one edit's cover never
        hides another edit's shape or new text; the editor's preview stacks
        them the same way.

        Args:
            original_page: Original PDF page object
            edits: List of edit operations for this page

        Returns:
            PDF bytes with text overlay
        """
        try:
            from reportlab.pdfgen import canvas

            # Get page dimensions
            page_media_box = original_page.mediabox
            page_width = float(page_media_box.width)
            page_height = float(page_media_box.height)

            # Create canvas overlay
            overlay_buffer = io.BytesIO()
            c = canvas.Canvas(
                overlay_buffer,
                pagesize=(page_width, page_height)
            )
            # Edit coordinates are relative to the visible page, which need not start at 0,0
            c.translate(float(page_media_box.left), float(page_media_box.bottom))

            for edit in edits:
                if edit.operation == 'delete':
                    # Draw white rectangle to delete text
                    c.setFillColorRGB(1, 1, 1)  # White
                    c.rect(
                        edit.x,
                        page_height - edit.y - (edit.height or 12),
                        edit.width or 100,
                        edit.height or 12,
                        fill=1,
                        stroke=0
                    )
                elif edit.operation in ('replace', 'shape'):
                    self._draw_cover(c, edit, page_height)

            for edit in edits:
                if edit.operation == 'shape' and edit.element_image:
                    self._draw_moved_shape(c, edit, page_height)

            for edit in edits:
                if edit.operation in ('add', 'modify') and edit.text:
                    font_family = resolve_font(edit.font_family)
                    font_size = edit.font_size or 12
                    c.setFillColor(_hex_color(edit.color, "#000000"))
                    c.setFont(font_family, font_size)

                    # Calculate Y position (PDF coords start from bottom)
                    y_pos = page_height - edit.y - font_size

                    c.drawString(edit.x, y_pos, edit.text)
                elif edit.operation == 'replace' and edit.text and edit.text.strip():
                    self._draw_replacement_text(c, edit, page_height)

            c.save()
            return overlay_buffer.getvalue()

        except Exception as e:
            logger.error(f"Error creating text overlay: {e}", exc_info=True)
            raise

    def _draw_cover(self, c, edit: TextEditOperation, page_height: float) -> None:
        """Hide the old text under a 'replace' edit"""
        width = edit.width or 0
        height = edit.height or 0
        if width <= 0 or height <= 0:
            return
        bottom = page_height - edit.y - height
        if edit.fill == 'image' and edit.fill_image:
            from reportlab.lib.utils import ImageReader

            c.drawImage(
                ImageReader(_decode_cover_image(edit.fill_image)),
                edit.x, bottom, width=width, height=height,
                mask='auto',
            )
        elif edit.fill == 'color':
            c.setFillColor(_hex_color(edit.fill_color, "#FFFFFF"))
            c.rect(edit.x, bottom, width, height, fill=1, stroke=0)

    def _draw_moved_shape(self, c, edit: TextEditOperation, page_height: float) -> None:
        """Draw a 'shape' edit's shape at its new place (its old place is already covered)"""
        from reportlab.lib.utils import ImageReader

        width = edit.width or 0
        height = edit.height or 0
        if width <= 0 or height <= 0:
            return
        x = edit.x + (edit.element_dx or 0)
        y = edit.y + (edit.element_dy or 0)
        c.drawImage(
            ImageReader(_decode_cover_image(edit.element_image)),
            x, page_height - y - height, width=width, height=height,
            mask='auto',
        )

    def _draw_replacement_text(self, c, edit: TextEditOperation, page_height: float) -> None:
        from reportlab.lib.colors import Color

        font = resolve_font(edit.font_family)
        size = edit.font_size or 12
        box = edit.text_box or TextBox(
            x=edit.x, y=edit.y, width=edit.width or 0, height=edit.height or 0
        )
        lines = layout_lines(edit.text or "", font, size, edit.line_height, box, edit.align)
        draw = {
            'left': c.drawString,
            'right': c.drawRightString,
        }.get(edit.align or 'center', c.drawCentredString)

        c.setFont(font, size)
        if edit.shadow:
            dx, dy, blur, opacity, color = shadow_params(edit, size)
            path = font_path(font)
            if blur >= 0.05 and path is not None:
                from reportlab.lib.utils import ImageReader

                image, left, top, width, height = render_soft_shadow(
                    lines, font, path, size, edit.align, dx, dy, blur, opacity, color
                )
                c.drawImage(
                    ImageReader(image), left, page_height - top - height,
                    width=width, height=height, mask='auto',
                )
            else:
                # Crisp shadow (the PDF base fonts have no font file to draw a soft one from)
                rgb = _hex_color(color, "#000000")
                c.setFillColor(Color(rgb.red, rgb.green, rgb.blue, alpha=opacity))
                for line, x, baseline in lines:
                    draw(x + dx, page_height - baseline - dy, line)
        c.setFillColor(_hex_color(edit.color, "#000000"))
        for line, x, baseline in lines:
            draw(x, page_height - baseline, line)


# Drop shadow under replacement text; the editor preview uses the same numbers
SHADOW_ALPHA = 0.45
DEFAULT_LINE_HEIGHT = 1.15


def shadow_offset(font_size: float) -> float:
    return max(1.0, font_size * 0.04)


def shadow_params(edit: TextEditOperation, font_size: float) -> tuple[float, float, float, float, str]:
    """(dx, dy, blur, opacity, colour) of a replace edit's drop shadow, in points"""
    if edit.shadow_dx is None and edit.shadow_dy is None and edit.shadow_blur is None:
        offset = shadow_offset(font_size)
        return offset, offset, 0.0, SHADOW_ALPHA, "#000000"
    opacity = SHADOW_ALPHA if edit.shadow_opacity is None else edit.shadow_opacity
    return (
        edit.shadow_dx or 0.0,
        edit.shadow_dy or 0.0,
        edit.shadow_blur or 0.0,
        opacity,
        edit.shadow_color or "#000000",
    )


# A soft shadow is drawn as a picture of at most this many pixels
MAX_SHADOW_PIXELS = 3_000_000


def render_soft_shadow(
    lines: list[tuple[str, float, float]],
    font: str,
    path: Path,
    font_size: float,
    align: Optional[str],
    dx: float,
    dy: float,
    blur: float,
    opacity: float,
    color: str,
):
    """Picture of the blurred shadow of `lines` (from layout_lines).

    Returns (RGBA image, left, top, width, height), the last four in points with
    top measured down from the page top. Each glyph sits at the position
    reportlab gives it (font advance widths, no kerning), so the shadow lines up
    with the text drawn on top of it. The editor previews the same shadow with
    an SVG Gaussian blur of the same standard deviation.
    """
    import math

    from PIL import Image, ImageDraw, ImageFilter, ImageFont
    from reportlab.pdfbase.pdfmetrics import stringWidth

    pad = 3 * blur + 2
    placed = []
    for line, x, baseline in lines:
        width = stringWidth(line, font, font_size)
        left = x if align == 'left' else x - width if align == 'right' else x - width / 2
        placed.append((line, left, baseline, width))
    x0 = min(p[1] for p in placed) + dx - pad
    x1 = max(p[1] + p[3] for p in placed) + dx + pad
    y0 = min(p[2] for p in placed) - font_size * 1.1 + dy - pad
    y1 = max(p[2] for p in placed) + font_size * 0.4 + dy + pad
    width_pt, height_pt = x1 - x0, y1 - y0
    scale = min(4.0, max(0.5, math.sqrt(MAX_SHADOW_PIXELS / max(1.0, width_pt * height_pt))))
    W, H = max(1, math.ceil(width_pt * scale)), max(1, math.ceil(height_pt * scale))

    mask = Image.new('L', (W, H), 0)
    pen = ImageDraw.Draw(mask)
    pil_font = ImageFont.truetype(str(path), font_size * scale)
    for line, left, baseline, _ in placed:
        cx = left
        for ch in line:
            pen.text(((cx + dx - x0) * scale, (baseline + dy - y0) * scale), ch, font=pil_font, fill=255, anchor='ls')
            cx += stringWidth(ch, font, font_size)
    mask = mask.filter(ImageFilter.GaussianBlur(blur * scale))
    alpha = mask.point(lambda v: round(v * opacity))
    rgb = _hex_color(color, "#000000")
    image = Image.new('RGBA', (W, H), (round(rgb.red * 255), round(rgb.green * 255), round(rgb.blue * 255), 0))
    image.putalpha(alpha)
    return image, x0, y0, width_pt, height_pt


def layout_lines(
    text: str,
    font: str,
    font_size: float,
    line_height: Optional[float],
    box: TextBox,
    align: Optional[str],
) -> list[tuple[str, float, float]]:
    """Place each line of replacement text in its box.

    Returns (line, anchor x, baseline y) with y measured down from the page top.
    The block of lines, measured from the first line's cap height to the last
    baseline, is centred vertically in the box; x is the left edge, centre or
    right edge of the box depending on `align`. The editor's preview
    (components/pdf-editor/textLayout.ts) uses the same rule.
    """
    lines = text.replace('\r', '').split('\n')
    cap = cap_height_ratio(font) * font_size
    pitch = (line_height or DEFAULT_LINE_HEIGHT) * font_size
    block = cap + (len(lines) - 1) * pitch
    first_baseline = box.y + (box.height - block) / 2 + cap
    x = {
        'left': box.x,
        'right': box.x + box.width,
    }.get(align or 'center', box.x + box.width / 2)
    return [(line, x, first_baseline + i * pitch) for i, line in enumerate(lines)]


def _hex_color(value: Optional[str], fallback: str):
    from reportlab.lib.colors import HexColor

    try:
        return HexColor(value or fallback)
    except Exception:
        return HexColor(fallback)


def _decode_cover_image(data_url: str):
    """PNG/JPEG data URL -> PIL image; anything else is a bad request"""
    from PIL import Image

    _, _, payload = data_url.partition('base64,')
    try:
        image = Image.open(io.BytesIO(base64.b64decode(payload or data_url, validate=True)))
        if image.format not in ('PNG', 'JPEG'):
            raise ValueError(f"unsupported image format {image.format}")
        image.load()
    except Exception as e:
        raise ValueError(f"A picture sent with the edits could not be read: {e}") from e
    return image



# --- Reading the old lettering of a text change -------------------------------

WINDOWS_TESSERACT = Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe")
# Below this, an English reading is probably wrong (or not English): try Korean too
CONFIDENT = 70


def _tesseract():
    """pytesseract, pointed at the binary; None when OCR isn't installed here"""
    import shutil

    try:
        import pytesseract
    except ImportError:
        return None
    if not shutil.which(pytesseract.pytesseract.tesseract_cmd):
        if not WINDOWS_TESSERACT.exists():
            return None
        pytesseract.pytesseract.tesseract_cmd = str(WINDOWS_TESSERACT)
    return pytesseract


_languages: Optional[set[str]] = None


def _ocr_languages(pytesseract) -> set[str]:
    global _languages
    if _languages is None:
        try:
            _languages = set(pytesseract.get_languages(config=''))
        except Exception:
            _languages = {'eng'}
    return _languages


def _clean_ocr_text(text: str) -> str:
    """Drop what OCR makes of pictures and icons (symbols, unreadable characters)"""
    import unicodedata

    kept = ''.join(
        ch for ch in text
        if ch in '\n ' or unicodedata.category(ch)[0] in 'LNPS' and unicodedata.category(ch) not in ('So', 'Co', 'Cn')
        and ch != '\ufffd'
    )
    lines = [' '.join(line.split()) for line in kept.split('\n')]
    return '\n'.join(line for line in lines if line)


def _is_hangul(ch: str) -> bool:
    code = ord(ch)
    return 0xAC00 <= code <= 0xD7A3 or 0x3131 <= code <= 0x318E


def _word_gaps(ink, words) -> list[float]:
    """x of each blank column run in a line wide enough to be a space between words"""
    top = min(w[3] for w in words)
    bottom = max(w[3] + w[4] for w in words)
    left = min(w[1] for w in words)
    right = max(w[1] + w[2] for w in words)
    band = ink[top:bottom, left:right]
    columns = band.any(axis=0)
    inked_rows = band.any(axis=1).nonzero()[0]  # the letters' own height; OCR boxes run tall
    wide = 0.22 * max(1, inked_rows[-1] - inked_rows[0] + 1 if len(inked_rows) else bottom - top)
    gaps, start = [], None
    for x, has_ink in enumerate(columns):
        if not has_ink and start is None:
            start = x
        elif has_ink and start is not None:
            if x - start >= wide:
                gaps.append(left + (start + x) / 2)
            start = None
    return gaps


def _read(pytesseract, image, lang: str, lines: int) -> tuple[str, float]:
    import numpy as np

    data = pytesseract.image_to_data(
        image, lang=lang, config=f'--psm {7 if lines <= 1 else 6}',
        output_type=pytesseract.Output.DICT, timeout=20,
    )
    rows: dict[tuple, list[tuple[str, int, int, int, int]]] = {}
    weight = 0.0
    total = 0.0
    for i, word in enumerate(data['text']):
        word = (word or '').strip()
        conf = float(data['conf'][i])
        if not word or conf < 0:
            continue
        key = (data['block_num'][i], data['par_num'][i], data['line_num'][i])
        rows.setdefault(key, []).append(
            (word, data['left'][i], data['width'][i], data['top'][i], data['height'][i])
        )
        weight += len(word)
        total += conf * len(word)
    ink = np.asarray(image) < 128
    out = []
    for _, words in sorted(rows.items()):
        words.sort(key=lambda w: w[1])
        # Korean comes back a syllable per "word", with boxes that overlap: a
        # space goes between two syllables only where the letters have a gap
        # as wide as a space between them
        gaps = _word_gaps(ink, words)

        def segment(w):
            return sum(1 for g in gaps if g < w[1] + w[2] / 2)

        line = words[0][0]
        for prev, word in zip(words, words[1:]):
            hangul = _is_hangul(prev[0][-1]) or _is_hangul(word[0][0])
            line += word[0] if hangul and segment(prev) == segment(word) else ' ' + word[0]
        out.append(line)
    text = _clean_ocr_text('\n'.join(out))
    return text, (total / weight if weight else 0.0)


def read_old_text(image_data_url: str, lines: int = 1) -> dict:
    """Read black-on-white lettering: {'text', 'confidence', 'available'}"""
    image = _decode_cover_image(image_data_url).convert('L')
    pytesseract = _tesseract()
    if pytesseract is None:
        return {'text': '', 'confidence': 0.0, 'available': False}
    try:
        text, conf = _read(pytesseract, image, 'eng', lines)
        if conf < CONFIDENT and 'kor' in _ocr_languages(pytesseract):
            k_text, k_conf = _read(pytesseract, image, 'kor+eng', lines)
            if k_conf > conf:
                text, conf = k_text, k_conf
    except Exception as e:  # a reading is a convenience; never fail the editor over it
        logger.warning(f"Reading old text failed: {e}")
        return {'text': '', 'confidence': 0.0, 'available': True}
    return {'text': text, 'confidence': round(conf, 1), 'available': True}
