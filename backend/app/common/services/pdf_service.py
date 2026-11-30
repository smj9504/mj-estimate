"""
PDF Generation Service for React Backend
Separate from Streamlit's pdf_generator.py
"""

import io
import json
import logging
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from html import escape as html_escape, unescape as html_unescape
from pathlib import Path
from typing import Any, Dict, List, Optional

from jinja2 import Environment, FileSystemLoader, TemplateNotFound
from app.common.services.document_resources import (
    DOCUMENT_LOCK, DiskPDFWriter, DocumentResourceError, document_job, release_memory,
    require_memory, MIB,
)
from app.common.utils.deposit import balance_due_label, due_in_sentence, invoice_deposit, schedule_deposit
from app.common.utils.document_summary import summary_to_print
from app.common.utils.money import line_amount, to_cents

# ── Local disk cache for remote-storage photos used in report PDFs ──
# storage_path is stable per uploaded photo (a re-uploaded/replaced photo
# gets a new path), so caching by path alone is safe here — unlike the
# sketch background image, these photos aren't cropped/re-uploaded in
# place. Avoids re-downloading the same job's photos every time a report
# is previewed or regenerated.
import hashlib
import tempfile as _tempfile
_PHOTO_CACHE_DIR = Path(_tempfile.gettempdir()) / "mj_report_photo_cache"
_PHOTO_CACHE_DIR.mkdir(parents=True, exist_ok=True)


def _photo_cache_path(storage_provider: str, storage_path: str) -> Path:
    key = hashlib.sha256(f"{storage_provider}:{storage_path}".encode("utf-8")).hexdigest()
    return _PHOTO_CACHE_DIR / key


# Month names constant to avoid Windows locale/encoding issues with strftime %B
MONTH_NAMES = [
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
]


def safe_strftime(dt: datetime, fmt: str) -> str:
    """
    Format datetime safely, avoiding Windows strftime encoding issues.

    On Windows, strftime with %B (full month name) can produce corrupted
    characters due to locale/encoding issues. This function manually
    replaces %B with the English month name.

    Args:
        dt: datetime object to format
        fmt: strftime format string

    Returns:
        Formatted date string
    """
    if "%B" in fmt:
        month_name = MONTH_NAMES[dt.month]
        fmt = fmt.replace("%B", month_name)
    return dt.strftime(fmt)


# Add GTK+ path for WeasyPrint on Windows (development only)
# In production/Docker, GTK dependencies are installed system-wide
if sys.platform == 'win32' and os.environ.get('ENVIRONMENT', 'development') == 'development':
    gtk_path = r"C:\Program Files\GTK3-Runtime Win64\bin"
    if os.path.exists(gtk_path):
        current_path = os.environ.get('PATH', '')
        os.environ['PATH'] = f"{gtk_path};{current_path}"
        if hasattr(os, 'add_dll_directory'):
            try:
                os.add_dll_directory(gtk_path)
            except Exception:
                pass

# Lazy-load PDF libraries to speed up server startup (~1.5s saved)
# WeasyPrint, reportlab, pypdf are loaded on first use instead of import time
WEASYPRINT_AVAILABLE = None  # None = not checked yet
PYPDF_AVAILABLE = None
HTML = None
CSS = None
PdfReader = None
PdfWriter = None
RectangleObject = None
canvas = None
letter = None


def _ensure_weasyprint():
    global WEASYPRINT_AVAILABLE, HTML, CSS
    if WEASYPRINT_AVAILABLE is not None:
        return
    try:
        from weasyprint import CSS as _CSS
        from weasyprint import HTML as _HTML
        HTML = _HTML
        CSS = _CSS
        WEASYPRINT_AVAILABLE = True
    except Exception as e:
        print(f"WeasyPrint not available: {e}")
        WEASYPRINT_AVAILABLE = False


# Render's starter plan caps the container at 512MB and the app idles close
# to that, so PDF renders are serialized (two at once stack their peaks) and
# the freed heap is handed back to the OS right after each one.
_PDF_RENDER_LOCK = DOCUMENT_LOCK


def _ensure_pypdf():
    global PYPDF_AVAILABLE, PdfReader, PdfWriter
    global RectangleObject, canvas, letter
    if PYPDF_AVAILABLE is not None:
        return
    try:
        import io  # noqa: F811

        from pypdf import PdfReader as _PR
        from pypdf import PdfWriter as _PW
        from pypdf.generic import RectangleObject as _RO
        from reportlab import rl_config
        from reportlab.lib.pagesizes import letter as _letter
        from reportlab.pdfgen import canvas as _canvas

        # ReportLab defaults to wrapping every embedded image and content
        # stream in ASCII85, a text-safe encoding that costs a flat 25% in
        # size. Binary streams are valid PDF and every reader handles them,
        # so turning it off makes photo-heavy reports ~20% smaller for free
        # (no quality change at all). Set here rather than at module import
        # because reportlab itself is lazy-loaded.
        rl_config.useA85 = 0

        PdfReader = _PR
        PdfWriter = _PW
        RectangleObject = _RO
        canvas = _canvas
        letter = _letter
        PYPDF_AVAILABLE = True
    except Exception as e:
        print(f"pypdf/reportlab not available: {e}")
        PYPDF_AVAILABLE = False

# Template directory for React backend - correct path to backend/app/templates
TEMPLATE_DIR = Path(__file__).parent.parent.parent / "templates"
TEMPLATE_DIR.mkdir(parents=True, exist_ok=True)

# Locale-independent English month names for PDF/HTML templates
_EN_MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
]

def _format_date_en(dt: datetime) -> str:
    """Format a datetime as 'Month DD, YYYY' using English month names regardless of system locale."""
    return f"{_EN_MONTHS[dt.month - 1]} {dt.day}, {dt.year}"

# EWA Template Configuration
# Coordinates are in points (1/72 inch) from bottom-left corner
# Letter size: 612 x 792 points
# Templates live under backend/reference/ (not the repo root's reference/)
# so they're included in the Docker build context - render.yaml sets
# `dockerContext: ./backend`, so anything outside backend/ never reaches
# the production image and this path would silently resolve to nothing
# there even though it works fine in a local checkout of the full repo.
# backend/app/common/services -> ../../../.. -> backend
BACKEND_ROOT = Path(__file__).resolve().parent.parent.parent.parent
EWA_TEMPLATES_DIR = BACKEND_ROOT / "reference" / "ewa_templates"

# Company-specific EWA template configurations
# Each company can have different template PDF and field positions
EWA_TEMPLATE_CONFIGS = {
    # Enter Construction (default)
    "ENTER": {
        "template_path": EWA_TEMPLATES_DIR / "ENTER.pdf",
        "address_x": 270,
        "address_y": 635,
        "date_month_day_x": 278,
        "date_month_day_y": 625,
        "date_year_x": 375,
        "date_year_y": 625,
        "font_size": 8.5,
        "font_name": "Helvetica"
    },
    # Bethany Construction (company_code: BEYM)
    "BEYM": {
        "template_path": EWA_TEMPLATES_DIR / "BETHANY.pdf",
        "address_x": 270,  # Adjust coordinates as needed for Bethany template
        "address_y": 635,
        "date_month_day_x": 278,
        "date_month_day_y": 625,
        "date_year_x": 375,
        "date_year_y": 625,
        "font_size": 8.5,
        "font_name": "Helvetica"
    },
}

# Default template config (fallback to Enter Construction)
EWA_DEFAULT_COMPANY_CODE = "ENTER"

def get_ewa_template_config(company_code: Optional[str] = None) -> dict:
    """
    Get EWA template configuration for a specific company.

    Args:
        company_code: Company code (e.g., "ENTER", "BETHANY")
                     If None or not found, returns default template config.

    Returns:
        Template configuration dictionary
    """
    if company_code and company_code.upper() in EWA_TEMPLATE_CONFIGS:
        config = EWA_TEMPLATE_CONFIGS[company_code.upper()]
        # Verify template file exists
        if config["template_path"].exists():
            return config
        else:
            logging.warning(f"EWA template not found for {company_code}: {config['template_path']}, using default")

    # Return default template
    return EWA_TEMPLATE_CONFIGS[EWA_DEFAULT_COMPANY_CODE]

# Legacy compatibility - single template config (for backward compatibility)
EWA_TEMPLATE_CONFIG = EWA_TEMPLATE_CONFIGS[EWA_DEFAULT_COMPANY_CODE]


def _has_content(html: Optional[str]) -> bool:
    """Whether rich text prints anything: not only tags, spaces and line breaks"""
    html = html or ''
    return '<img' in html.lower() or bool(html_unescape(re.sub(r'<[^>]*>', '', html)).strip())


class PDFService:
    """Service for generating PDF documents"""
    
    def __init__(self):
        _ensure_weasyprint()
        if not WEASYPRINT_AVAILABLE:
            raise RuntimeError("WeasyPrint is not available. Please install it with GTK+ runtime.")
        
        self.template_dir = TEMPLATE_DIR
        self.env = Environment(loader=FileSystemLoader(str(self.template_dir)))
        self._register_filters()
    
    def _register_filters(self):
        """Register custom Jinja2 filters"""
        self.env.filters['format_currency'] = self._format_currency
        self.env.filters['format_number'] = self._format_number
        self.env.filters['format_number_smart'] = self._format_number_smart
        self.env.filters['format_amount'] = self._format_amount
        self.env.filters['format_quantity'] = self._format_quantity
        self.env.filters['format_date'] = self._format_date
        self.env.filters['due_in_sentence'] = due_in_sentence
        self.env.filters['markdown_to_html'] = self._markdown_to_html

    def _load_invoice_template(self, template_variant: Optional[str]):
        """Resolve an invoice template variant to a Jinja2 template.

        Valid variants are 'a' (default), 'b' (formal) and 'c' (modern).
        Unknown variants fall back to the default template instead of
        raising TemplateNotFound, so a stale/invalid variant value never
        turns into a 500 on PDF/HTML generation.
        """
        logger = logging.getLogger(__name__)

        default_path = "invoice/general_invoice.html"
        variant_suffix = (
            f"_{template_variant}"
            if template_variant and template_variant != "a"
            else ""
        )
        template_path = f"invoice/general_invoice{variant_suffix}.html"

        try:
            return self.env.get_template(template_path), template_path
        except TemplateNotFound:
            if template_path == default_path:
                raise
            logger.warning(
                f"Invoice template '{template_path}' not found for variant "
                f"'{template_variant}', falling back to {default_path}"
            )
            return self.env.get_template(default_path), default_path
    
    @staticmethod
    def _format_currency(value: float) -> str:
        """Format number as currency with proper negative handling.
        Shows 2 decimal places if decimal part exists, otherwise shows integer only.
        Examples: 94.24 -> $94.24, 20.10 -> $20.10, 78.0 -> $78, 10.0 -> $10
        """
        import logging
        logger = logging.getLogger(__name__)
        
        try:
            # Round half up the way totals are summed, so a line shows the
            # same cents it contributes to the subtotal
            value = float(to_cents(value))

            # Check if value has decimal part (with small epsilon for floating point precision)
            has_decimal = abs(value % 1) > 1e-10

            if value < 0:
                # Format negative as -$X,XXX.XX instead of $-X,XXX.XX
                if has_decimal:
                    result = f"-${abs(value):,.2f}"
                else:
                    result = f"-${abs(int(value)):,}"
                logger.info(f"_format_currency: {value} -> {result}")
                return result
            else:
                if has_decimal:
                    result = f"${value:,.2f}"
                else:
                    result = f"${int(value):,}"
                return result
        except (ValueError, TypeError, ArithmeticError) as e:
            logger.error(f"_format_currency error for value {value}: {e}")
            return "$0"
    
    @staticmethod
    def _format_number(value: float, decimal_places: int = 2) -> str:
        """Format number with commas and decimal places.
        Shows decimal places if decimal part exists, otherwise shows integer only.
        Examples: 94.24 -> 94.24, 20.10 -> 20.10, 78.0 -> 78, 10.0 -> 10
        """
        try:
            if decimal_places == 2:
                # Money: round half up, and a balance of -0.004 shows as 0
                value = float(to_cents(value))

            # Check if value has decimal part (with small epsilon for floating point precision)
            has_decimal = abs(value % 1) > 1e-10

            if has_decimal:
                return f"{value:,.{decimal_places}f}"
            else:
                return f"{int(value):,}"
        except (ValueError, TypeError, ArithmeticError):
            return "0"
    
    @staticmethod
    def _format_number_smart(value: float) -> str:
        """Format number smartly: shows 2 decimal places if decimal part exists, otherwise shows integer only.
        This is the same as format_number but without the dollar sign, for use in templates with $ prefix.
        Examples: 94.24 -> 94.24, 20.10 -> 20.10, 78.0 -> 78, 10.0 -> 10
        """
        return PDFService._format_number(value, decimal_places=2)

    @staticmethod
    def _format_amount(value: float) -> str:
        """Format a money amount with commas and always two decimals, for
        an invoice's totals (use with a $ prefix in templates).
        Examples: 94.24 -> 94.24, 78.0 -> 78.00, 1234 -> 1,234.00
        """
        try:
            return f"{to_cents(value):,.2f}"
        except (ValueError, TypeError, ArithmeticError):
            return "0.00"

    @staticmethod
    def _format_quantity(value: float) -> str:
        """Format quantity: shows decimal places if decimal part exists, otherwise shows integer only.
        No thousand separators (commas) for quantities.
        Examples: 94.24 -> 94.24, 20.10 -> 20.10, 78.0 -> 78, 10.0 -> 10
        """
        try:
            num_value = float(value)
            # Check if value has decimal part (with small epsilon for floating point precision)
            has_decimal = abs(num_value % 1) > 1e-10
            
            if has_decimal:
                return f"{num_value:.2f}"
            else:
                return f"{int(num_value)}"
        except (ValueError, TypeError):
            return "0"
    
    @staticmethod
    def _format_date(value, output_format: str = "%B %d, %Y") -> str:
        """Format date string - accepts various date formats

        Supported input formats:
        - YYYY-MM-DD (ISO format)
        - MM-DD-YYYY
        - M-D-YYYY (without leading zeros)
        - MM/DD/YYYY
        - M/D/YYYY (without leading zeros)
        - YYYY/MM/DD

        Note: Uses safe_strftime to avoid Windows encoding issues.
        """
        if not value:
            return ""

        if isinstance(value, date):  # a datetime is a date too
            return safe_strftime(value, output_format)

        if isinstance(value, str):
            value = value.strip()
            if not value:
                return ""

            # List of formats to try (most specific first)
            date_formats = [
                "%Y-%m-%d",      # 2026-02-06 (ISO format)
                "%m-%d-%Y",      # 02-06-2026
                "%m/%d/%Y",      # 02/06/2026
                "%Y/%m/%d",      # 2026/02/06
                "%d-%m-%Y",      # 06-02-2026 (European)
                "%d/%m/%Y",      # 06/02/2026 (European)
            ]

            for fmt in date_formats:
                try:
                    dt = datetime.strptime(value, fmt)
                    return safe_strftime(dt, output_format)
                except ValueError:
                    continue

            # If none of the strict formats work, try dateutil parser
            try:
                from dateutil import parser as dateutil_parser
                dt = dateutil_parser.parse(value)
                return safe_strftime(dt, output_format)
            except Exception:
                pass

            # Return original value if all parsing fails
            return value

        return str(value) if value else ""
    
    def _markdown_to_html(self, text: str) -> str:
        """Convert basic markdown to HTML for notes section"""
        if not text:
            return ""

        # Preserve line breaks
        text = text.replace('\n', '<br>\n')

        # Convert bold text (**text** or __text__)
        text = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', text)
        text = re.sub(r'__([^_]+)__', r'<strong>\1</strong>', text)
        
        # Convert italic text (*text* or _text_)
        text = re.sub(r'\*([^*]+)\*', r'<em>\1</em>', text)
        text = re.sub(r'_([^_]+)_', r'<em>\1</em>', text)
        
        # Convert underline text (~~text~~)
        text = re.sub(r'~~([^~]+)~~', r'<u>\1</u>', text)
        
        # Convert headers (### Header)
        text = re.sub(r'^###\s+(.+)$', r'<h4>\1</h4>', text, flags=re.MULTILINE)
        text = re.sub(r'^##\s+(.+)$', r'<h3>\1</h3>', text, flags=re.MULTILINE)
        text = re.sub(r'^#\s+(.+)$', r'<h2>\1</h2>', text, flags=re.MULTILINE)
        
        # Convert unordered lists (- item)
        def convert_ul(match):
            items = match.group(0).split('\n')
            html = '<ul>\n'
            for item in items:
                if item.strip().startswith('- '):
                    html += f'  <li>{item.strip()[2:]}</li>\n'
            html += '</ul>'
            return html
        
        text = re.sub(r'(?:^- .+$\n?)+', convert_ul, text, flags=re.MULTILINE)
        
        # Convert ordered lists (1. item)
        def convert_ol(match):
            items = match.group(0).split('\n')
            html = '<ol>\n'
            for item in items:
                if re.match(r'^\d+\.\s+', item.strip()):
                    html += f'  <li>{re.sub(r"^\d+\.\s+", "", item.strip())}</li>\n'
            html += '</ol>'
            return html
        
        text = re.sub(r'(?:^\d+\.\s+.+$\n?)+', convert_ol, text, flags=re.MULTILINE)
        
        # Wrap paragraphs
        paragraphs = text.split('<br>\n<br>\n')
        text = ''.join(f'<p>{p}</p>' for p in paragraphs if p.strip())
        
        return text
    
    def generate_invoice_pdf(self, data: Dict[str, Any], output_path: str, template_variant: str = "a") -> str:
        """
        Generate invoice PDF from data

        Args:
            data: Invoice data dictionary
            output_path: Path to save the PDF
            template_variant: Template variant ('a', 'b', or 'c'; default: 'a')

        Returns:
            Path to the generated PDF
        """
        import logging
        import traceback
        logger = logging.getLogger(__name__)

        logger.info("=== INVOICE PDF GENERATION START ===")
        logger.info(f"Input data keys: {list(data.keys())}")

        # Validate and prepare data
        try:
            logger.info("Preparing invoice context...")
            context = self._prepare_invoice_context(data)
            logger.info(f"Context prepared successfully with {len(context)} keys")
        except Exception as e:
            logger.error(f"Error preparing invoice context: {e}")
            logger.error(traceback.format_exc())
            raise

        # Strip logo for subprocess PDF (base64 logos crash WeasyPrint
        # subprocess on Windows). Logo still renders fine in HTML preview.
        if 'company' in context and isinstance(context['company'], dict):
            context['company']['logo'] = None

        # Load template - select based on variant
        logger.info(f"Loading invoice template (variant={template_variant})")
        template, template_path = self._load_invoice_template(template_variant)
        logger.info(f"Loaded template: {template_path}")
        html_content = template.render(**context)
        logger.info(f"Template rendered, HTML length: {len(html_content)}")

        # Collect CSS strings for subprocess
        css_strings = []

        # Add invoice-specific header/footer CSS
        logger.info("Generating invoice header/footer CSS...")
        try:
            hf_css = self._generate_invoice_header_footer_css(context)
            css_strings.append(hf_css)
            logger.info("Invoice header/footer CSS added")
        except Exception as e:
            logger.error(f"Error generating header/footer CSS: {e}")
            logger.error(traceback.format_exc())

        # Generate PDF via subprocess
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        logger.info("Starting write_pdf for invoice...")
        try:
            self._write_pdf(
                html_content, css_strings, str(output_path)
            )
            logger.info(
                f"write_pdf completed. File size: "
                f"{output_path.stat().st_size} bytes"
            )
        except Exception as e:
            logger.error(f"write_pdf FAILED: {e}")
            logger.error(traceback.format_exc())
            raise

        return str(output_path)

    @staticmethod
    @document_job
    def _write_pdf(
        html_content: str, css_strings: list, output_path: str
    ) -> None:
        """Render HTML + CSS strings to a PDF file.

        Windows dev renders in a subprocess (GLib/event-loop conflicts with
        uvicorn). Everywhere else it renders in-process: WeasyPrint is
        already imported here, and a second interpreter importing it again
        costs ~80MB on top of the app's RSS - enough to get the container
        OOM-killed on Render's 512MB plan.
        """
        if sys.platform == 'win32':
            PDFService._write_pdf_subprocess(
                html_content, css_strings, output_path
            )
            return

        _ensure_weasyprint()
        with _PDF_RENDER_LOCK:
            try:
                _render_html_pdf(
                    html_content, output_path,
                    [CSS(string=s) for s in css_strings],
                )
            finally:
                release_memory()

    @staticmethod
    def _write_pdf_subprocess(
        html_content: str, css_strings: list, output_path: str
    ) -> None:
        """Run WeasyPrint write_pdf in a separate script file to avoid
        GLib/event-loop conflicts in the uvicorn process.

        Args:
            html_content: HTML string to render
            css_strings: List of raw CSS strings
            output_path: Output PDF file path
        """
        import json
        import subprocess
        import tempfile

        logger = logging.getLogger(__name__)

        # Save HTML to temp file
        with tempfile.NamedTemporaryFile(
            mode='w', suffix='.html', delete=False, encoding='utf-8'
        ) as f:
            f.write(html_content)
            html_path = f.name

        # Save CSS strings to temp file
        css_path = None
        if css_strings:
            with tempfile.NamedTemporaryFile(
                mode='w', suffix='.json', delete=False, encoding='utf-8'
            ) as f:
                json.dump(css_strings, f)
                css_path = f.name

        # Write a standalone script file instead of -c inline
        script_content = """
import sys, json, os

# Windows dev only - see app/main.py. On Linux the container's system
# fontconfig (+ fonts, installed in backend/Dockerfile) must be left alone:
# pointing FONTCONFIG_PATH at a non-existent anaconda dir leaves WeasyPrint
# with no font database, so text renders in a fallback face.
if sys.platform == 'win32':
    os.environ['FONTCONFIG_PATH'] = os.path.join(
        os.path.expanduser('~'), 'anaconda3', 'Library', 'etc', 'fonts'
    )
    os.environ.pop('FONTCONFIG_FILE', None)

html_path = sys.argv[1]
output_path = sys.argv[2]
css_path = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != 'None' else None
guard_path = sys.argv[4]
guard_options = json.loads(sys.argv[5])

import importlib.util
_spec = importlib.util.spec_from_file_location('pdf_fetch_guard', guard_path)
pdf_fetch_guard = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pdf_fetch_guard)

from weasyprint import HTML, CSS
from weasyprint.urls import URLFetcher

class GuardedURLFetcher(URLFetcher):
    def fetch(self, url, headers=None):
        pdf_fetch_guard.check_url(
            url, guard_options['file_roots'], guard_options['block_private_hosts'],
        )
        return super().fetch(url, headers)

stylesheets = []
if css_path:
    with open(css_path, 'r', encoding='utf-8') as f:
        for s in json.load(f):
            stylesheets.append(CSS(string=s))

with open(html_path, 'r', encoding='utf-8') as f:
    html = f.read()

HTML(string=html, url_fetcher=GuardedURLFetcher()).write_pdf(
    output_path, stylesheets=stylesheets,
)
print(os.path.getsize(output_path))
"""
        with tempfile.NamedTemporaryFile(
            mode='w', suffix='.py', delete=False, encoding='utf-8'
        ) as f:
            f.write(script_content)
            script_path = f.name

        try:
            import sys
            python_exe = sys.executable

            cmd = [python_exe, script_path, html_path, output_path]
            if css_path:
                cmd.append(css_path)
            else:
                cmd.append('None')
            from app.core.config import settings
            cmd.append(str(Path(__file__).with_name('pdf_fetch_guard.py')))
            cmd.append(json.dumps({
                'file_roots': [str(p) for p in pdf_fetch_file_roots()],
                'block_private_hosts': settings.ENVIRONMENT == 'production',
            }))

            logger.info(
                f"Subprocess PDF: html={len(html_content)} chars, "
                f"css_count={len(css_strings)}"
            )

            # Use clean environment to avoid inheriting GLib state
            env = os.environ.copy()
            env.pop('G_SLICE', None)
            # Windows dev only - see app/main.py. On Linux, leave the
            # container's system fontconfig alone.
            if sys.platform == 'win32':
                env['FONTCONFIG_PATH'] = os.path.join(
                    os.path.expanduser('~'),
                    'anaconda3', 'Library', 'etc', 'fonts'
                )
                env.pop('FONTCONFIG_FILE', None)

            result = subprocess.run(
                cmd, capture_output=True, text=True,
                timeout=60, env=env
            )

            logger.info(
                f"Subprocess result: rc={result.returncode}, "
                f"stdout={result.stdout.strip()}, "
                f"stderr={result.stderr[:300] if result.stderr else ''}"
            )

            out_path = Path(output_path)
            if not out_path.exists() or out_path.stat().st_size == 0:
                raise RuntimeError(
                    f"PDF subprocess failed (rc={result.returncode}): "
                    f"{result.stderr[:500]}"
                )

            # Validate PDF header
            with open(output_path, 'rb') as f:
                header = f.read(5)
            if header != b'%PDF-':
                raise RuntimeError(
                    f"Invalid PDF output (header={header!r})"
                )

        finally:
            for p in [html_path, css_path, script_path]:
                if p:
                    try:
                        os.unlink(p)
                    except Exception:
                        pass

    def generate_invoice_html(self, data: Dict[str, Any], template_variant: str = "a") -> str:
        """
        Generate invoice HTML from data (without converting to PDF)

        Args:
            data: Invoice data dictionary
            template_variant: Template variant ('a', 'b', or 'c')

        Returns:
            HTML content as string
        """
        import logging
        logger = logging.getLogger(__name__)

        logger.info("Starting invoice HTML generation...")
        logger.info(f"Input data keys: {list(data.keys())}")

        # Validate and prepare data
        try:
            context = self._prepare_invoice_context(data)
            logger.info(f"Context prepared with keys: {list(context.keys())}")
        except Exception as e:
            logger.error(f"Error preparing context: {e}")
            raise

        # Load template
        try:
            template, template_path = self._load_invoice_template(template_variant)
            logger.info(f"Using {template_path} template (variant={template_variant})")
        except Exception as e:
            logger.error(f"Could not load template: {e}")
            raise

        try:
            html_content = template.render(**context)
            logger.info(f"HTML content rendered, length: {len(html_content)}")
            return html_content
        except Exception as e:
            logger.error(f"Error rendering template: {e}")
            raise

    def generate_estimate_html(self, data: Dict[str, Any], template_type: str = "estimate") -> str:
        """
        Generate estimate HTML from data (without converting to PDF)

        Args:
            data: Estimate data dictionary
            template_type: Template type to use ("estimate" or "invoice")

        Returns:
            HTML content as string
        """
        import logging
        logger = logging.getLogger(__name__)

        logger.info("Starting HTML generation...")
        logger.info(f"Input data keys: {list(data.keys())}")
        logger.info(f"Template type: {template_type}")

        # Validate and prepare data
        try:
            if template_type == "invoice":
                # Use invoice context preparation for Invoice-style Estimate template
                context = self._prepare_invoice_context(data)
            else:
                context = self._prepare_estimate_context(data)

            # All estimates use estimate document type
            context['document_type'] = 'estimate'
            context['document_title'] = 'Estimate'
            logger.info(f"Context prepared with keys: {list(context.keys())}")
        except Exception as e:
            logger.error(f"Error preparing context: {e}")
            raise

        # Load template based on template_type
        try:
            if template_type == "invoice":
                template = self.env.get_template("estimate/invoice_style.html")
                logger.info("Using estimate/invoice_style.html template")
            else:
                template = self.env.get_template("estimate/standard.html")
                logger.info("Using estimate/standard.html template")
        except Exception as e:
            logger.warning(f"Could not load template: {e}, trying fallback")
            try:
                if template_type == "invoice":
                    template = self.env.get_template("invoice/general_invoice.html")
                    logger.info("Using invoice/general_invoice.html fallback template")
                else:
                    template = self.env.get_template("estimate.html")
                    logger.info("Using estimate.html fallback template")
            except Exception as e2:
                logger.error(f"Could not load any template: {e2}")
                raise

        try:
            # Debug: Log the exact context structure before rendering
            if 'sections' in context:
                logger.info(f"Context has {len(context['sections'])} sections before rendering")
                for i, section in enumerate(context['sections']):
                    logger.info(f"  Context Section {i}: type={type(section)}")
                    logger.info(f"    keys: {list(section.keys()) if hasattr(section, 'keys') else 'No keys method'}")
                    if 'items' in section:
                        logger.info(f"    items value type: {type(section['items'])}")
                        logger.info(f"    items is list: {isinstance(section['items'], list)}")

            html_content = template.render(**context)
            logger.info(f"HTML content rendered, length: {len(html_content)}")
            return html_content
        except Exception as e:
            logger.error(f"Error rendering template: {e}")
            raise
    
    @document_job
    def generate_estimate_pdf(self, data: Dict[str, Any], output_path: str, template_type: str = "estimate") -> str:
        """
        Generate estimate PDF from data

        Args:
            data: Estimate data dictionary
            output_path: Path to save the PDF
            template_type: Template type to use ("estimate" or "invoice")

        Returns:
            Path to the generated PDF
        """
        import logging
        logger = logging.getLogger(__name__)

        logger.info("Starting PDF generation...")
        logger.info(f"Input data keys: {list(data.keys())}")
        logger.info(f"Template type: {template_type}")

        # Validate and prepare data
        try:
            if template_type == "invoice":
                # Use invoice context preparation for Invoice-style Estimate template
                context = self._prepare_invoice_context(data)
            else:
                context = self._prepare_estimate_context(data)

            # All estimates use estimate document type
            context['document_type'] = 'estimate'
            context['document_title'] = 'Estimate'
            logger.info(f"Context prepared with keys: {list(context.keys())}")
        except Exception as e:
            logger.error(f"Error preparing context: {e}")
            raise

        # Load template based on template_type
        try:
            if template_type == "invoice":
                template = self.env.get_template("estimate/invoice_style.html")
                logger.info("Using estimate/invoice_style.html template")
            else:
                template = self.env.get_template("estimate/standard.html")
                logger.info("Using estimate/standard.html template")
        except Exception as e:
            logger.warning(f"Could not load template: {e}, trying fallback")
            try:
                if template_type == "invoice":
                    template = self.env.get_template("invoice/general_invoice.html")
                    logger.info("Using invoice/general_invoice.html fallback template")
                else:
                    template = self.env.get_template("estimate.html")
                    logger.info("Using estimate.html fallback template")
            except Exception as e2:
                logger.error(f"Could not load any template: {e2}")
                raise

        try:
            html_content = template.render(**context)
            logger.info(f"HTML content rendered, length: {len(html_content)}")
        except Exception as e:
            logger.error(f"Error rendering template: {e}")
            raise

        # Load CSS based on template type
        stylesheets = []

        if template_type == "invoice":
            # Invoice templates have inline CSS, so no external stylesheets needed
            logger.info("Invoice template uses inline CSS")
        else:
            # Load CSS for estimate template
            css_path = self.template_dir / "estimate" / "estimate.css"
            if not css_path.exists():
                css_path = self.template_dir / "estimate.css"

            if css_path.exists():
                logger.info(f"Loading CSS from: {css_path}")
                try:
                    with open(css_path, 'r', encoding='utf-8') as f:
                        stylesheets.append(CSS(string=f.read()))
                except Exception as e:
                    logger.warning(f"Error loading CSS: {e}")
            else:
                logger.warning(f"No CSS file found at: {css_path}")

        # Add header/footer CSS
        try:
            header_footer_css = self._generate_header_footer_css(context)
            stylesheets.append(CSS(string=header_footer_css))
            logger.info("Header/footer CSS added")
        except Exception as e:
            logger.warning(f"Error generating header/footer CSS: {e}")

        # Generate PDF
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        try:
            logger.info(f"Generating PDF at: {output_path}")
            _render_html_pdf(html_content, output_path, stylesheets)
            logger.info("PDF generation completed successfully")
        except Exception as e:
            logger.error(f"Error generating PDF: {e}")
            raise
        
        return str(output_path)
    
    def _prepare_invoice_context(self, data: Dict[str, Any]) -> Dict[str, Any]:
        """Prepare and validate invoice context for template"""
        import logging
        logger = logging.getLogger(__name__)
        
        context = data.copy()
        
        # Log sections before and after copy
        logger.info(f"_prepare_invoice_context - sections in input data: {len(data.get('sections', []))}")
        logger.info(f"_prepare_invoice_context - sections in context: {len(context.get('sections', []))}")

        # Set invoice defaults
        context.setdefault('invoice_number', self._generate_invoice_number())
        context.setdefault('date', datetime.now().strftime("%Y-%m-%d"))
        context.setdefault('due_date', datetime.now().strftime("%Y-%m-%d"))

        # Map to template variable names (keep in YYYY-MM-DD format, filter will format for display)
        context['date_of_issue'] = context.get('date', datetime.now().strftime("%Y-%m-%d"))
        context['date_due'] = context.get('due_date', datetime.now().strftime("%Y-%m-%d"))
        
        # Ensure required sections exist with safe defaults
        context.setdefault('company', {})
        context.setdefault('client', {})
        context.setdefault('items', [])

        # Add flat client address fields for page header (two lines)
        # Support both field name variations: street_address/address and zip_code/zip
        client = context.get('client', {})
        company = context.get('company', {})

        client_street = client.get('street_address') or client.get('address', '')
        client_zip = client.get('zip_code') or client.get('zip', '')

        context['client_address_line1'] = client_street
        context['client_address_line2'] = f"{client.get('city', '')}, {client.get('state', '')} {client_zip}".strip(', ')
        # Add full client_address for title tag (using direct field if available, otherwise construct from parts)
        context['client_address'] = context.get('client_address') or client_street
        logger.info(f"=== Client Address Debug ===")
        logger.info(f"client_street: {client_street}")
        logger.info(f"context['client_address']: {context.get('client_address')}")
        context['company_name'] = company.get('name', '')
        context['estimate_number'] = context.get('estimate_number', '')

        # Handle insurance data - map fields to template variables
        # Check if we have insurance data in nested dict OR as direct fields
        if 'insurance' in context and isinstance(context['insurance'], dict) and context['insurance']:
            insurance_data = context['insurance']
            # Map insurance fields to both nested and flat variables for template compatibility
            context['insurance'] = {
                'insurance_company': insurance_data.get('company') or insurance_data.get('insurance_company'),
                'insurance_policy_number': insurance_data.get('policy_number') or insurance_data.get('insurance_policy_number'),
                'insurance_claim_number': insurance_data.get('claim_number') or insurance_data.get('insurance_claim_number'),
                'insurance_deductible': insurance_data.get('deductible') or insurance_data.get('insurance_deductible')
            }
            # Also set flat variables for direct access (both prefixed and simple names)
            context['insurance_company'] = context['insurance']['insurance_company']
            context['insurance_policy_number'] = context['insurance']['insurance_policy_number']
            context['insurance_claim_number'] = context['insurance']['insurance_claim_number']
            context['insurance_deductible'] = context['insurance']['insurance_deductible']

            # Simple field names for Estimate templates (avoiding conflict with company info)
            context['insurance_company_name'] = context['insurance']['insurance_company']
            context['claim_number'] = context['insurance']['insurance_claim_number']
            context['policy_number'] = context['insurance']['insurance_policy_number']
            context['deductible'] = context['insurance']['insurance_deductible']
        else:
            # Check for direct insurance fields (Estimate data format)
            context['insurance'] = {
                'insurance_company': context.get('insurance_company'),
                'insurance_policy_number': context.get('policy_number') or context.get('insurance_policy_number'),
                'insurance_claim_number': context.get('claim_number') or context.get('insurance_claim_number'),
                'insurance_deductible': context.get('deductible') or context.get('insurance_deductible')
            }
            # Set all variable name variations for maximum template compatibility
            context['insurance_company'] = context['insurance']['insurance_company']
            context['insurance_policy_number'] = context['insurance']['insurance_policy_number']
            context['insurance_claim_number'] = context['insurance']['insurance_claim_number']
            context['insurance_deductible'] = context['insurance']['insurance_deductible']

            context['insurance_company_name'] = context['insurance']['insurance_company']
            context['claim_number'] = context['insurance']['insurance_claim_number']
            context['policy_number'] = context['insurance']['insurance_policy_number']
            context['deductible'] = context['insurance']['insurance_deductible']

        # Ensure company and client have safe name values
        if not context['company'].get('name'):
            context['company']['name'] = 'Unknown Company'
        # Don't set default for client name - let template handle empty values
        
        # Calculate totals - matching frontend logic
        items = context.get('items', [])
        sections = context.get('sections', [])

        # Document-level lump sum: item/section/tax/adjustment calculations
        # below still run (harmlessly) but their results are overwritten
        # further down with the single manually-entered amount.
        is_lump_sum_document = bool(
            context.get('is_lump_sum_document') or context.get('isLumpSumDocument')
        )
        context['is_lump_sum_document'] = is_lump_sum_document

        # Lump-sum sections contribute their manual subtotal instead of the
        # sum of their (still-displayed) items' quantity*rate. Match items to
        # sections by title (== primary_group), since that's the only link
        # between the flat items list and the section metadata at this point.
        lump_sum_titles = {
            s.get('title') for s in sections
            if s.get('isLumpSum') or s.get('is_lump_sum')
        }

        if items:
            items_subtotal = float(sum(
                line_amount(item.get('quantity', 0), item.get('rate', 0))
                for item in items
                if item.get('primary_group') not in lump_sum_titles
            ))
            items_subtotal += sum(
                float(s.get('subtotal', 0) or 0)
                for s in sections
                if s.get('title') in lump_sum_titles
            )
        elif sections:
            # When items is empty but sections exist (e.g. roofing invoice),
            # calculate subtotal from sections
            items_subtotal = sum(
                float(s.get('subtotal', 0)) or float(sum(
                    line_amount(i.get('quantity', 0), i.get('rate', 0))
                    for i in s.get('items', [])
                ))
                for s in sections
            )
        else:
            items_subtotal = 0

        # Process adjustments if provided (new flexible system)
        adjustments = context.get('adjustments', [])
        current_subtotal = items_subtotal
        calculated_adjustments = []
        
        if adjustments and len(adjustments) > 0:
            # Sort adjustments by order
            sorted_adjustments = sorted(adjustments, key=lambda x: x.get('order', 999))
            
            for adj in sorted_adjustments:
                percentage = float(adj.get('percentage', 0))
                fixed_amount = adj.get('fixed_amount')
                adj_type = adj.get('type', 'add')
                adj_name = adj.get('name', 'Adjustment')

                # Calculate adjustment amount: use fixed_amount when percentage is 0
                if percentage != 0:
                    adj_amount = current_subtotal * (abs(percentage) / 100)
                else:
                    adj_amount = abs(float(fixed_amount)) if fixed_amount else 0

                # Apply adjustment
                if adj_type == 'subtract' or percentage < 0:
                    current_subtotal -= adj_amount
                else:
                    current_subtotal += adj_amount

                calculated_adjustments.append({
                    'name': adj_name,
                    'percentage': percentage,
                    'fixed_amount': fixed_amount,
                    'type': adj_type,
                    'order': adj.get('order', 999),
                    'amount': adj_amount,
                    'note': adj.get('note') or '',
                })
            
            context['adjustments'] = calculated_adjustments
            op_percent = 0
            op_amount = 0
            discount = 0
        else:
            # Backward compatibility: use op_percent and discount
            op_percent = float(context.get('op_percent', 0))
            op_amount = items_subtotal * (op_percent / 100)
            current_subtotal = items_subtotal + op_amount
            discount = float(context.get('discount', 0))
            current_subtotal -= discount
            context['adjustments'] = []

        # Calculate tax on adjusted subtotal
        context.setdefault('tax_rate', 0)
        tax_method = context.get('tax_method', 'percentage')

        if tax_method == 'percentage':
            # Calculate tax on taxable items proportionally
            taxable_amount = float(sum(
                line_amount(item.get('quantity', 0), item.get('rate', 0))
                for item in items
                if item.get('taxable', True)  # Default to taxable
                and item.get('primary_group') not in lump_sum_titles
            ))
            # A lump-sum section is taxed on its own amount, not its items',
            # as the saved total is
            taxable_amount += sum(
                float(s.get('subtotal', 0) or 0)
                for s in sections
                if s.get('title') in lump_sum_titles and s.get('taxable', True) is not False
            )
            
            if taxable_amount > 0 and items_subtotal > 0:
                taxable_ratio = taxable_amount / items_subtotal
                
                # Apply adjustments proportionally to taxable amount
                taxable_current = taxable_amount
                
                if adjustments and len(adjustments) > 0:
                    for adj in sorted_adjustments:
                        percentage = float(adj.get('percentage', 0))
                        fixed_amt = adj.get('fixed_amount')
                        adj_type = adj.get('type', 'add')

                        if percentage != 0:
                            taxable_adj_amount = taxable_current * (abs(percentage) / 100)
                        else:
                            taxable_adj_amount = abs(float(fixed_amt)) * taxable_ratio if fixed_amt else 0

                        if adj_type == 'subtract' or percentage < 0:
                            taxable_current -= taxable_adj_amount
                        else:
                            taxable_current += taxable_adj_amount
                else:
                    # Legacy: apply op_percent and discount proportionally
                    taxable_op_amount = taxable_amount * (op_percent / 100)
                    taxable_current = taxable_amount + taxable_op_amount
                    taxable_discount = discount * taxable_ratio
                    taxable_current -= taxable_discount
                
                tax_amount = taxable_current * float(context['tax_rate']) / 100
            else:
                tax_amount = 0
        else:
            tax_amount = float(context.get('tax_amount', 0))

        # Final subtotal after adjustments and before tax
        subtotal_before_tax = current_subtotal
        
        # Subtotal includes Items + Adjustments + Tax
        subtotal = subtotal_before_tax + tax_amount

        context.setdefault('shipping', 0)

        # Total is subtotal plus shipping
        total = subtotal + float(context.get('shipping', 0))

        # Ensure values are properly set in context
        context['discount'] = discount
        context['shipping'] = float(context.get('shipping', 0))

        # Set all required context values
        context['items_subtotal'] = items_subtotal
        context['op_percent'] = op_percent
        context['op_amount'] = op_amount
        context['subtotal'] = subtotal
        context['subtotal_total'] = subtotal  # Template expects this name
        context['tax_amount'] = tax_amount
        context['tax_calculated'] = tax_amount  # Template expects this name
        context['total'] = total
        context['total_with_tax'] = total  # Template expects this name

        # Document-level lump sum: override all calculated totals with the
        # single manually-entered amount. Items/sections are still rendered
        # below (for description) but the template hides pricing columns
        # based on is_lump_sum_document.
        if is_lump_sum_document:
            lump_sum_amount = float(
                context.get('lump_sum_document_amount')
                or context.get('lumpSumDocumentAmount')
                or 0
            )
            context['adjustments'] = []
            context['items_subtotal'] = lump_sum_amount
            context['op_percent'] = 0
            context['op_amount'] = 0
            context['subtotal'] = lump_sum_amount
            context['subtotal_total'] = lump_sum_amount
            context['tax_amount'] = 0
            context['tax_calculated'] = 0
            context['discount'] = 0
            context['total'] = lump_sum_amount
            context['total_with_tax'] = lump_sum_amount

        # Modern template expects serviceSections structure (legacy)
        # But prefer 'sections' (new format with subtotals) if available
        if data.get('sections'):
            # Keep sections as-is (don't convert to serviceSections)
            # Template will use 'sections' with subtotals
            logger.info(f"Using 'sections' format with {len(data['sections'])} sections")
            pass  # sections already in context from data.copy()
        elif items:
            # Group items by primary_group if available
            sections_map = {}
            for item in items:
                group_name = item.get('primary_group', 'Services')
                if group_name not in sections_map:
                    sections_map[group_name] = []
                sections_map[group_name].append(item)

            # Convert to sections structure
            context['serviceSections'] = []
            for section_name, section_items in sections_map.items():
                context['serviceSections'].append({
                    'title': section_name,
                    'line_items': [
                        {
                            'name': str(item.get('name', '')),
                            'dec': str(item.get('description', '')) if item.get('description') else None,
                            'note': str(item.get('note', '')) if item.get('note') else None,
                            'qty': float(item.get('quantity', 0)),
                            'unit': str(item.get('unit', 'ea')),
                            'price': float(item.get('rate', 0)),
                            'hide_price': False
                        }
                        for item in section_items
                    ],
                    'subtotal': float(sum(
                        line_amount(item.get('quantity', 0), item.get('rate', 0))
                        for item in section_items
                    )),
                    'showSubtotal': len(section_items) > 1
                })
        else:
            context['serviceSections'] = []
            
        # Also keep 'items' for backward compatibility
        context['items'] = [
            {
                'name': str(item.get('name', '')),
                'description': str(item.get('description', '')) if item.get('description') else None,
                'note': str(item.get('note', '')) if item.get('note') else None,
                'quantity': float(item.get('quantity', 0)),
                'unit': str(item.get('unit', 'ea')),
                'rate': float(item.get('rate', 0))
            }
            for item in items
        ]
        
        # Set default values for template variables
        context.setdefault('top_note', '')
        context.setdefault('bottom_note', context.get('notes', ''))
        context.setdefault('disclaimer', '')
        context.setdefault('payments', [])
        context.setdefault('tax_type', 'percentage')

        # Calculate payment totals
        payments = context.get('payments', [])
        logger.info(f"=== PDF Context - Payments Debug ===")
        logger.info(f"Number of payments in context: {len(payments)}")
        for idx, payment in enumerate(payments):
            logger.info(f"Payment {idx}: {payment}")
        total_paid = sum(float(payment.get('amount', 0)) for payment in payments)
        context['total_paid'] = total_paid

        # Use explicit balance_due if provided, otherwise calculate
        if 'balance_due' in context and context['balance_due'] is not None:
            balance_due = float(context['balance_due'])
        else:
            balance_due = total - total_paid
        context['balance_due'] = balance_due

        # A deposit still to be paid: an invoice's own, or the one in an
        # estimate's payment schedule (the Standard estimate PDF)
        context['deposit_due'] = invoice_deposit(context.get('deposit'), context['total'], payments)
        context['balance_due_label'] = balance_due_label(context.get('deposit'), context['total'])
        context['schedule_deposit'] = schedule_deposit(context.get('payment_schedule'), context['total'])
        context['printed_summary'] = summary_to_print(context.get('summary_blocks'))

        # Convert markdown in notes and payment_terms
        if context.get('notes'):
            context['notes'] = self._markdown_to_html(context['notes'])
        if _has_content(context.get('payment_terms')):
            context['payment_terms'] = self._markdown_to_html(context['payment_terms'])
        else:
            # A cleared editor can still save a <br>, which would print an empty box
            context['payment_terms'] = None

        return context
    
    def _prepare_estimate_context(self, data: Dict[str, Any]) -> Dict[str, Any]:
        """Prepare and validate estimate context for template"""
        logger = logging.getLogger(__name__)
        context = data.copy()
        
        # Set defaults
        context.setdefault('estimate_number', self._generate_estimate_number())
        context.setdefault('date', datetime.now().strftime("%Y-%m-%d"))
        context.setdefault('valid_until', datetime.now().strftime("%Y-%m-%d"))
        
        # Ensure required sections exist
        company = context.get('company', {})
        client = context.get('client', {})

        # Set defaults for missing required fields but preserve all fields (including logo)
        # Don't clean empty values as templates need to check for their existence
        company.setdefault('name', 'Company Name Not Provided')
        # Don't set default for client name - let template handle it

        context['company'] = company
        context['client'] = client
        context.setdefault('items', [])
        context.setdefault('sections', [])

        # Add flat client address fields for page header (two lines)
        # Support both field name variations: street_address/address and zip_code/zip
        client_street = client.get('street_address') or client.get('address', '')
        client_zip = client.get('zip_code') or client.get('zip', '')

        context['client_address_line1'] = client_street
        context['client_address_line2'] = f"{client.get('city', '')}, {client.get('state', '')} {client_zip}".strip(', ')

        # Add flat company name for page header
        context['company_name'] = company.get('name', '')

        # Handle insurance data - same as invoice context
        if 'insurance' in context and isinstance(context['insurance'], dict) and context['insurance']:
            insurance_data = context['insurance']
            # Map insurance fields to both nested and flat variables for template compatibility
            context['insurance'] = {
                'insurance_company': insurance_data.get('company') or insurance_data.get('insurance_company'),
                'insurance_policy_number': insurance_data.get('policy_number') or insurance_data.get('insurance_policy_number'),
                'insurance_claim_number': insurance_data.get('claim_number') or insurance_data.get('insurance_claim_number'),
                'insurance_deductible': insurance_data.get('deductible') or insurance_data.get('insurance_deductible')
            }
            # Also set flat variables for direct access (both prefixed and simple names)
            context['insurance_company'] = context['insurance']['insurance_company']
            context['insurance_policy_number'] = context['insurance']['insurance_policy_number']
            context['insurance_claim_number'] = context['insurance']['insurance_claim_number']
            context['insurance_deductible'] = context['insurance']['insurance_deductible']

            # Simple field names for Estimate templates
            context['insurance_company_name'] = context['insurance']['insurance_company']
            context['claim_number'] = context['insurance']['insurance_claim_number']
            context['policy_number'] = context['insurance']['insurance_policy_number']
            context['deductible'] = context['insurance']['insurance_deductible']

            logger.info(f"Insurance data processed: company={context.get('insurance_company_name')}, claim={context.get('claim_number')}")
        else:
            # Check for direct insurance fields (Estimate data format)
            logger.info(f"No nested insurance dict, checking direct fields...")
            context['insurance'] = {
                'insurance_company': context.get('insurance_company'),
                'insurance_policy_number': context.get('policy_number') or context.get('insurance_policy_number'),
                'insurance_claim_number': context.get('claim_number') or context.get('insurance_claim_number'),
                'insurance_deductible': context.get('deductible') or context.get('insurance_deductible')
            }
            # Set all variable name variations for maximum template compatibility
            context['insurance_company'] = context['insurance']['insurance_company']
            context['insurance_policy_number'] = context['insurance']['insurance_policy_number']
            context['insurance_claim_number'] = context['insurance']['insurance_claim_number']
            context['insurance_deductible'] = context['insurance']['insurance_deductible']

            context['insurance_company_name'] = context['insurance']['insurance_company']
            context['claim_number'] = context['insurance']['insurance_claim_number']
            context['policy_number'] = context['insurance']['insurance_policy_number']
            context['deductible'] = context['insurance']['insurance_deductible']

            logger.info(f"Direct insurance fields: company={context.get('insurance_company_name')}, claim={context.get('claim_number')}")

        # Log sections data for debugging
        logger.info(f"PDF Service - Processing sections: {len(context.get('sections', []))} sections")
        for i, section in enumerate(context.get('sections', [])):
            logger.info(f"  Section {i+1}: '{section.get('title')}' with {len(section.get('items', []))} items")

        # The part of the subtotal that tax applies to: items not marked
        # non-taxable, and lump-sum sections not marked non-taxable
        taxable_subtotal = 0.0

        # Process sections and items to preserve HTML content
        if context.get('sections'):
            # Section-based structure
            processed_sections = []
            total_subtotal = 0

            for section in context['sections']:
                processed_items = []
                section_subtotal = 0
                section_taxable = 0
                is_lump_sum = bool(section.get('isLumpSum') or section.get('is_lump_sum'))

                for item in section.get('items', []):
                    # Preserve HTML in description and note fields
                    processed_item = item.copy()

                    # Keep description HTML as-is (from RichTextEditor)
                    if item.get('description'):
                        processed_item['description'] = item['description']

                    # Keep note HTML as-is (from RichTextEditor)
                    if item.get('note'):
                        processed_item['note'] = item['note']

                    # Calculate item total
                    quantity = float(item.get('quantity', 0))
                    unit_price = float(item.get('unit_price', item.get('rate', 0)))
                    item_total = float(line_amount(quantity, unit_price))
                    processed_item['total'] = item_total
                    section_subtotal += item_total
                    if item.get('taxable', True) is not False:
                        section_taxable += item_total

                    processed_items.append(processed_item)

                # Lump-sum sections use their manually-entered amount as the
                # subtotal instead of the sum of their (still-displayed) items.
                if is_lump_sum:
                    lump_amount = section.get('lumpSumAmount', section.get('lump_sum_amount', 0))
                    section_subtotal = float(lump_amount or 0)
                    section_taxable = section_subtotal if section.get('taxable', True) is not False else 0
                taxable_subtotal += section_taxable

                processed_section = {
                    'title': section.get('title', ''),
                    'items': processed_items,
                    'subtotal': section_subtotal,
                    'showSubtotal': section.get('showSubtotal', True),
                    # The template leaves a lump-sum section's item prices blank
                    'isLumpSum': is_lump_sum,
                }
                processed_sections.append(processed_section)
                total_subtotal += section_subtotal
            
            # Debug logging before assigning to context
            logger.info(f"Final processed_sections count: {len(processed_sections)}")
            for i, section in enumerate(processed_sections):
                logger.info(f"  Final Section {i+1}: type={type(section)}, keys={list(section.keys())}")
                logger.info(f"    items type: {type(section.get('items'))}, items count: {len(section.get('items', []))}")

            context['sections'] = processed_sections
            context['subtotal'] = total_subtotal
        else:
            # Legacy flat items structure
            processed_items = []
            subtotal = 0
            
            for item in context['items']:
                processed_item = item.copy()
                
                # Preserve HTML in description and note fields
                if item.get('description'):
                    processed_item['description'] = item['description']
                if item.get('note'):
                    processed_item['note'] = item['note']
                
                # Calculate item total
                quantity = float(item.get('quantity', 0))
                unit_price = float(item.get('unit_price', item.get('rate', 0)))
                item_total = float(line_amount(quantity, unit_price))
                processed_item['total'] = item_total
                subtotal += item_total
                if item.get('taxable', True) is not False:
                    taxable_subtotal += item_total

                processed_items.append(processed_item)

            context['items'] = processed_items
            context['subtotal'] = subtotal
        
        # Process adjustments if provided (new flexible system)
        adjustments = context.get('adjustments', [])
        current_subtotal = context['subtotal']
        
        if adjustments and len(adjustments) > 0:
            # Sort adjustments by order
            sorted_adjustments = sorted(adjustments, key=lambda x: x.get('order', 999))
            
            # Calculate adjustment amounts and apply to subtotal
            processed_adjustments = []
            for adj in sorted_adjustments:
                percentage = float(adj.get('percentage', 0))
                fixed_amount = adj.get('fixed_amount')
                adj_type = adj.get('type', 'add')

                if percentage != 0:
                    amount = current_subtotal * (abs(percentage) / 100)
                else:
                    amount = abs(float(fixed_amount)) if fixed_amount else 0

                if adj_type == 'subtract' or percentage < 0:
                    current_subtotal -= amount
                else:
                    current_subtotal += amount

                processed_adjustments.append({
                    'name': adj.get('name', ''),
                    'percentage': percentage,
                    'fixed_amount': fixed_amount,
                    'type': adj_type,
                    'order': adj.get('order', 999),
                    'amount': amount,
                    'note': adj.get('note') or '',
                })
            
            context['adjustments'] = processed_adjustments
            context['op_amount'] = 0  # No O&P when using adjustments
            context['op_percent'] = 0
        else:
            # Legacy O&P calculation (only if no adjustments)
            op_percent = float(context.get('op_percent', 0))
            op_amount = context['subtotal'] * (op_percent / 100)
            context['op_percent'] = op_percent
            context['op_amount'] = op_amount
            current_subtotal = context['subtotal'] + op_amount
        
        # Calculate tax
        context.setdefault('tax_rate', 0)
        tax_rate = float(context['tax_rate'])
        tax_method = context.get('tax_method', 'percentage')
        
        if tax_method == 'percentage':
            # Tax the taxable items with their share of the adjustments or
            # O&P, as the estimate page and the saved total do; non-taxable
            # items stay out of it
            items_subtotal = context['subtotal']
            if items_subtotal > 0 and taxable_subtotal > 0:
                taxable_ratio = taxable_subtotal / items_subtotal
                taxed = taxable_subtotal + (current_subtotal - items_subtotal) * taxable_ratio
                context['tax_amount'] = taxed * (tax_rate / 100)
            else:
                context['tax_amount'] = 0
        else:
            # Specific tax amount
            context['tax_amount'] = float(context.get('tax_amount', 0))
        
        # Final total
        context['total'] = current_subtotal + context['tax_amount']

        # Document-level lump sum: override all calculated totals with the
        # single manually-entered amount. Items/sections are still rendered
        # (for description) but the template hides pricing columns based on
        # is_lump_sum_document.
        is_lump_sum_document = bool(
            context.get('is_lump_sum_document') or context.get('isLumpSumDocument')
        )
        context['is_lump_sum_document'] = is_lump_sum_document
        if is_lump_sum_document:
            lump_sum_amount = float(
                context.get('lump_sum_document_amount')
                or context.get('lumpSumDocumentAmount')
                or 0
            )
            context['adjustments'] = []
            context['op_percent'] = 0
            context['op_amount'] = 0
            context['subtotal'] = lump_sum_amount
            context['tax_amount'] = 0
            context['discount_amount'] = 0
            context['total'] = lump_sum_amount

        context['schedule_deposit'] = schedule_deposit(context.get('payment_schedule'), context['total'])
        context['printed_summary'] = summary_to_print(context.get('summary_blocks'))

        # Preserve HTML in global notes fields
        if context.get('notes'):
            # Don't convert - keep as HTML from RichTextEditor
            pass
        if context.get('terms'):
            # Don't convert - keep as HTML from RichTextEditor  
            pass
        
        return context
    
    def _generate_header_footer_css(
        self, context: Dict[str, Any]
    ) -> str:
        """Generate CSS for estimate PDF headers and footers.
        Shows company info (top-left), client info (top-right),
        page number (bottom-center), and generated date (bottom-right).
        """
        company = context.get('company', {})
        client = context.get('client', {})

        company_lines = []
        if company.get('name'):
            company_lines.append(company['name'])
        if company.get('address'):
            company_lines.append(company['address'])
        if company.get('phone'):
            company_lines.append(f"Tel: {company['phone']}")
        if company.get('email'):
            company_lines.append(company['email'])
        company_text = '\\A '.join(company_lines)

        client_lines = []
        if client.get('name'):
            client_lines.append(client['name'])
        if client.get('address'):
            client_lines.append(client['address'])
        if client.get('phone'):
            client_lines.append(f"Tel: {client['phone']}")
        client_text = '\\A '.join(client_lines)

        return f"""
        @page {{
            size: A4;
            margin: 2.5cm 2cm 2cm 2cm;

            @top-left {{
                content: "{company_text}";
                font-family: Arial, sans-serif;
                font-size: 9pt;
                white-space: pre;
                padding-top: 10px;
            }}

            @top-right {{
                content: "{client_text}";
                font-family: Arial, sans-serif;
                font-size: 9pt;
                white-space: pre;
                text-align: right;
                padding-top: 10px;
            }}

            @bottom-center {{
                content: "Page " counter(page) "/" counter(pages);
                font-family: Arial, sans-serif;
                font-size: 9pt;
            }}

            @bottom-right {{
                content: "Generated on {datetime.now().strftime('%Y-%m-%d')}";
                font-family: Arial, sans-serif;
                font-size: 8pt;
                color: #666;
            }}
        }}

        @page :first {{
            margin: 1.2cm 2cm 2cm 2cm;
            @top-left {{
                content: none;
            }}
            @top-right {{
                content: none;
            }}
        }}
        """

    def _generate_invoice_header_footer_css(
        self, context: Dict[str, Any]
    ) -> str:
        """Generate CSS for invoice PDF - no header/footer content."""
        return """
        @page {
            size: A4;
            margin: 1.2cm 2cm 2cm 2cm;
        }
        """
    
    def _generate_invoice_number(self) -> str:
        """Generate unique invoice number"""
        return f"INV-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
    
    def _generate_estimate_number(self) -> str:
        """Generate unique estimate number"""
        return f"EST-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
    
    @staticmethod
    @document_job
    def generate_plumber_report_pdf(
        report_data: Dict[str, Any],
        include_photos: bool = True,
        include_financial: bool = True
    ) -> bytes:
        """Generate PDF for Plumber's Report"""
        _ensure_weasyprint()
        if not WEASYPRINT_AVAILABLE:
            raise RuntimeError("WeasyPrint is not available")
        
        # Setup template environment
        template_dir = TEMPLATE_DIR / "plumber_report" / "standard"
        env = Environment(loader=FileSystemLoader(str(template_dir)))
        
        # Register filters
        def date_filter(value):
            if isinstance(value, datetime):
                return _format_date_en(value)
            if isinstance(value, date):
                return f"{_EN_MONTHS[value.month - 1]} {value.day}, {value.year}"
            if isinstance(value, str):
                try:
                    dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
                    return _format_date_en(dt)
                except (ValueError, TypeError):
                    return value
            return value

        def nl2br_filter(value):
            if value:
                return value.replace('\n', '<br>')
            return value

        def safe_filter(value):
            # Allow HTML tags for rich text
            return value

        env.filters['date'] = date_filter
        env.filters['nl2br'] = nl2br_filter
        env.filters['safe'] = safe_filter
        
        # Prepare context
        context = report_data.copy()
        context['include_photos'] = include_photos
        context['include_financial'] = include_financial
        context['generated_date'] = datetime.now().strftime("%B %d, %Y")
        
        # Load template and render HTML
        template = env.get_template('template.html')
        html_content = template.render(**context)

        # Remove external CSS link - we load CSS via stylesheets param (same as invoice PDF)
        html_content = html_content.replace(
            '<link rel="stylesheet" href="style.css">', ''
        )

        # Load style.css as stylesheet object
        css_path = template_dir / 'style.css'
        stylesheets = []
        if css_path.exists():
            with open(css_path, 'r', encoding='utf-8') as f:
                stylesheets.append(CSS(string=f.read()))

        # Build header/footer text values
        report_number = report_data.get('report_number', '')
        report_label = f"Report #{report_number}" if report_number else ''

        prop = report_data.get('property', {}) or {}
        if isinstance(prop, dict):
            addr_parts = [p for p in [
                prop.get('address', ''),
                prop.get('city', ''),
                prop.get('state', ''),
                prop.get('zipcode', ''),
            ] if p]
            property_address = ', '.join(addr_parts)
        else:
            property_address = ''

        # Page CSS for footer (WeasyPrint PDF)
        # First page: no footer
        # Pages 2+: footer with report#, page number, address
        page_css = f"""
        @page {{
            size: letter;
            margin: 0.2in 0.4in 0.5in 0.4in;

            @bottom-left {{
                content: "{report_label}";
                font-size: 8pt;
                color: #666;
                border-top: 0.5pt solid #ccc;
                padding-top: 3px;
            }}

            @bottom-center {{
                content: "Page " counter(page) "/" counter(pages);
                font-size: 8pt;
                color: #666;
                border-top: 0.5pt solid #ccc;
                padding-top: 3px;
            }}

            @bottom-right {{
                content: "{property_address}";
                font-size: 8pt;
                color: #666;
                border-top: 0.5pt solid #ccc;
                padding-top: 3px;
            }}
        }}

        @page :first {{
            margin: 0.2in 0.4in 0.3in 0.4in;
            @bottom-left {{ content: none; }}
            @bottom-center {{ content: none; }}
            @bottom-right {{ content: none; }}
        }}

        .report-footer {{
            display: none !important;
        }}
        """
        stylesheets.append(CSS(string=page_css))

        # Generate PDF - same pattern as invoice: stylesheets param
        pdf_document = _render_html_pdf(
            html_content, stylesheets=stylesheets, base_url=str(template_dir),
        )

        return pdf_document

    @staticmethod
    def generate_plumber_report_html(
        report_data: Dict[str, Any],
        include_photos: bool = True,
        include_financial: bool = True
    ) -> str:
        """Generate HTML for Plumber's Report (browser-renderable preview)"""
        template_dir = TEMPLATE_DIR / "plumber_report" / "standard"
        env = Environment(loader=FileSystemLoader(str(template_dir)))

        def date_filter(value):
            if isinstance(value, datetime):
                return _format_date_en(value)
            if isinstance(value, date):
                return f"{_EN_MONTHS[value.month - 1]} {value.day}, {value.year}"
            if isinstance(value, str):
                try:
                    dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
                    return _format_date_en(dt)
                except (ValueError, TypeError):
                    return value
            return value

        def nl2br_filter(value):
            if value:
                return value.replace('\n', '<br>')
            return value

        def safe_filter(value):
            return value

        env.filters['date'] = date_filter
        env.filters['nl2br'] = nl2br_filter
        env.filters['safe'] = safe_filter

        context = report_data.copy()
        context['include_photos'] = include_photos
        context['include_financial'] = include_financial
        context['generated_date'] = datetime.now().strftime("%B %d, %Y")

        template = env.get_template('template.html')
        html_content = template.render(**context)

        # Inline the CSS so the HTML works as a standalone blob URL
        css_path = template_dir / 'style.css'
        css_content = css_path.read_text(encoding='utf-8', errors='replace') if css_path.exists() else ''

        # Build report info for print running header/footer
        report_number = report_data.get('report_number', '')
        report_label = f"Report #{report_number}" if report_number else ''

        prop = report_data.get('property', {}) or {}
        if isinstance(prop, dict):
            addr_parts = [p for p in [
                prop.get('address', ''),
                prop.get('city', ''),
                prop.get('state', ''),
                prop.get('zipcode', ''),
            ] if p]
            property_address = ', '.join(addr_parts)
        else:
            property_address = ''

        report_label_safe = html_escape(report_label)
        property_address_safe = html_escape(property_address)

        # Print button style (screen only — CSS already hides it on print)
        print_btn_style = """
        .print-btn {
            position: fixed; top: 12px; right: 16px; z-index: 9999;
            background: #1f2937; color: white; border: none;
            padding: 9px 18px; font-size: 13px; font-family: Arial, sans-serif;
            cursor: pointer; border-radius: 4px;
            box-shadow: 0 2px 6px rgba(0,0,0,0.3);
        }
        .print-btn:hover { background: #374151; }
        """

        # Print footer: hidden on first page / single-page reports.
        # JS (onbeforeprint) detects multi-page content and adds .footer-active
        # so the footer only appears starting from page 2 onwards.
        # Browser @page margin boxes are not supported in Chrome/Edge, so we use
        # position:fixed which repeats on every page — hidden by default until JS enables it.
        print_hf_css = """
        /* Screen: hide print-only footer */
        .print-running-footer { display: none; }

        @media print {
            /* Default: footer hidden (no footer on first page or single-page reports) */
            .print-running-footer {
                display: none;
            }
            /* JS adds .footer-active when content spans multiple pages */
            .print-running-footer.footer-active {
                display: flex;
                justify-content: space-between;
                align-items: center;
                position: fixed;
                bottom: 0;
                left: 0.3in;
                right: 0.3in;
                padding: 4px 0 0.2in 0;
                border-top: 0.5pt solid #ccc;
                font-size: 8pt;
                color: #666;
            }
            /* Hide the original template footer */
            .report-footer { display: none !important; }

            /* Top/bottom margins with extra bottom room for footer */
            .page-wrapper {
                padding: 0.25in 0.4in 0.45in 0.4in !important;
            }
        }

        @page {
            size: letter;
            margin: 0 !important;
        }
        """

        html_content = html_content.replace(
            '<link rel="stylesheet" href="style.css">',
            f'<style>{css_content}\n{print_btn_style}\n{print_hf_css}</style>'
        )

        # Inject print button
        html_content = html_content.replace(
            '<body>',
            '<body>'
            '<button class="print-btn" onclick="window.print()">&#128438; Print / Save as PDF</button>'
        )

        # Insert fixed footer (position:fixed in print CSS
        # renders on every page, anchored to page bottom).
        footer_div = (
            f'<div class="print-running-footer">'
            f'<span>{report_label_safe}</span>'
            f'<span>{property_address_safe}</span>'
            f'</div>'
        )
        html_content = html_content.replace(
            '<div class="page-wrapper">',
            f'{footer_div}<div class="page-wrapper">'
        )

        # Inject JS: show footer only when content spans multiple pages.
        # onbeforeprint fires before print layout; scrollHeight in screen units
        # approximates page count (letter = 11in = 1056px at 96dpi).
        js_snippet = (
            '<script>'
            '(function(){'
            'var PH=1056;'  # letter height at 96dpi
            'function rf(){'
            'var f=document.querySelector(".print-running-footer");'
            'var w=document.querySelector(".page-wrapper");'
            'if(!f||!w)return;'
            'if(w.scrollHeight>PH*0.9){'
            'f.classList.add("footer-active");'
            '}else{'
            'f.classList.remove("footer-active");'
            '}'
            '}'
            'window.onbeforeprint=rf;'
            'window.onafterprint=function(){'
            'var f=document.querySelector(".print-running-footer");'
            'if(f)f.classList.remove("footer-active");'
            '};'
            '})();'
            '</script>'
        )
        html_content = html_content.replace('</body>', js_snippet + '</body>')

        # Sanitize surrogate characters that Windows file paths/fonts can introduce
        html_content = html_content.encode('utf-8', errors='replace').decode('utf-8')

        return html_content

    # ================================================================
    # Electrician Inspection Report
    # ================================================================

    @staticmethod
    @document_job
    def generate_electrician_report_pdf(
        report_data: Dict[str, Any],
        include_photos: bool = True,
        include_financial: bool = True
    ) -> bytes:
        """Generate PDF for Electrician Inspection Report.
        Uses subprocess for WeasyPrint (same as invoice/estimate)
        to avoid GLib/event-loop issues on Windows.
        """
        import json
        import subprocess
        import sys
        import tempfile

        template_dir = TEMPLATE_DIR / "electrician_report" / "standard"
        env = Environment(loader=FileSystemLoader(str(template_dir)))

        def date_filter(value):
            if isinstance(value, datetime):
                return _format_date_en(value)
            if isinstance(value, date):
                return f"{_EN_MONTHS[value.month - 1]} {value.day}, {value.year}"
            if isinstance(value, str):
                try:
                    dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
                    return _format_date_en(dt)
                except (ValueError, TypeError):
                    return value
            return value

        def nl2br_filter(value):
            return value.replace('\n', '<br>') if value else value

        def currency_filter(value):
            try:
                return f"{float(value):,.2f}"
            except (ValueError, TypeError):
                return value

        env.filters['date'] = date_filter
        env.filters['nl2br'] = nl2br_filter
        env.filters['safe'] = lambda v: v
        env.filters['currency'] = currency_filter

        context = report_data.copy()
        context['include_photos'] = include_photos
        context['include_financial'] = include_financial
        context['generated_date'] = datetime.now().strftime("%B %d, %Y")

        # Strip base64 logo — crashes WeasyPrint on Windows
        if context.get('company_data') and isinstance(context['company_data'], dict):
            logo = context['company_data'].get('logo', '')
            if logo and logo.startswith('data:'):
                context['company_data'] = {**context['company_data'], 'logo': None}

        # Extract photos — WeasyPrint renders text only, photos appended via reportlab
        _logger = logging.getLogger(__name__)
        photos_for_append = []
        if include_photos and context.get('photos'):
            photos_for_append = context['photos']
            _logger.info(
                f"Electrician PDF: {len(photos_for_append)} photos to append, "
                f"URLs: {[p.get('url', '')[:60] for p in photos_for_append[:3]]}"
            )
        else:
            _logger.info(
                f"Electrician PDF: no photos (include_photos={include_photos}, "
                f"photos_count={len(context.get('photos', []))})"
            )
        context['include_photos'] = False  # always exclude from WeasyPrint HTML

        template = env.get_template('template.html')
        html_content = template.render(**context)
        html_content = html_content.replace('<link rel="stylesheet" href="style.css">', '')

        # Collect CSS strings
        css_strings = []

        css_file = template_dir / 'style.css'
        if css_file.exists():
            with open(css_file, 'r', encoding='utf-8') as f:
                css_strings.append(f.read())

        report_number = report_data.get('report_number', '')
        report_label = f"Report #{report_number}" if report_number else ''
        prop = report_data.get('property', {}) or {}
        if isinstance(prop, dict):
            addr_parts = [p for p in [
                prop.get('address', ''), prop.get('city', ''),
                prop.get('state', ''), prop.get('zipcode', '')
            ] if p]
            property_address = ', '.join(addr_parts)
        else:
            property_address = ''

        page_css = f"""
        @page {{
            size: letter;
            margin: 0.5in 0.4in 0.5in 0.4in;

            @bottom-left {{
                content: "{report_label}";
                font-size: 8pt;
                color: #666;
            }}

            @bottom-center {{
                content: "Page " counter(page) "/" counter(pages);
                font-size: 8pt;
                color: #666;
            }}

            @bottom-right {{
                content: "{property_address}";
                font-size: 8pt;
                color: #666;
            }}
        }}

        @page :first {{
            margin: 0.5in 0.4in 0.3in 0.4in;
            @bottom-left {{ content: none; }}
            @bottom-center {{ content: none; }}
            @bottom-right {{ content: none; }}
        }}

        .report-footer {{ display: none !important; }}
        """
        css_strings.append(page_css)

        # --- Render via the shared writer (same as invoice) ---
        out_tmp = tempfile.NamedTemporaryFile(
            suffix='.pdf', delete=False
        )
        out_tmp.close()

        try:
            PDFService._write_pdf(html_content, css_strings, out_tmp.name)
            pdf_document = Path(out_tmp.name).read_bytes()
        finally:
            try:
                os.unlink(out_tmp.name)
            except Exception:
                pass

        # Append photo pages using reportlab (much faster than WeasyPrint)
        if photos_for_append:
            pdf_document = PDFService._append_photo_pages(
                pdf_document, photos_for_append,
                footer_left=report_label,
                footer_right=property_address,
            )

        return pdf_document

    @staticmethod
    def _download_photo(photo: dict) -> tuple:
        """Download a single photo; return (photo, (jpeg bytes, width, height) or None).

        Only the 600px JPEG is kept, so a report's photos never sit in
        memory as decoded images or full-size downloads.
        """
        import base64 as b64

        url = photo.get('url', '')

        # Resolve gs:// URLs to signed HTTP URLs
        if url.startswith('gs://'):
            try:
                from app.domains.storage.factory import StorageFactory
                storage = StorageFactory.get_instance()
                url = storage.get_url(url, expires_in=3600)
            except Exception as e:
                logging.getLogger(__name__).warning(
                    f"Photo gs:// resolve failed: {e}")
                return (photo, None)

        try:
            if url.startswith('data:image'):
                _, data = url.split(',', 1)
                img_bytes = b64.b64decode(data)
            elif url.startswith('http'):
                import urllib.request
                req = urllib.request.Request(
                    url, headers={'User-Agent': 'Mozilla/5.0'}
                )
                with urllib.request.urlopen(req, timeout=15) as resp:
                    img_bytes = resp.read(_MAX_PHOTO_DOWNLOAD + 1)
                if len(img_bytes) > _MAX_PHOTO_DOWNLOAD:
                    raise ValueError('photo file is too large')
            else:
                logging.getLogger(__name__).warning(
                    f"Photo skipped, unsupported URL scheme: {url[:80]}")
                return (photo, None)

            img = _load_photo(io.BytesIO(img_bytes), 600)
            del img_bytes
            try:
                jpeg = io.BytesIO()
                img.save(jpeg, format='JPEG', quality=50)
                return (photo, (jpeg.getvalue(), img.width, img.height))
            finally:
                img.close()
        except DocumentResourceError:
            raise
        except Exception as e:
            logging.getLogger(__name__).warning(
                f"Photo download failed: {url[:80]} -> {e}")
            return (photo, None)

    @staticmethod
    def _append_photo_pages(
        pdf_bytes: bytes,
        photos: list,
        footer_left: str = '',
        footer_right: str = '',
    ) -> bytes:
        """Append photo pages to PDF using reportlab+pypdf."""
        _ensure_pypdf()
        if not PYPDF_AVAILABLE:
            return pdf_bytes

        from reportlab.lib.pagesizes import letter
        from reportlab.lib.units import inch
        from reportlab.lib.utils import ImageReader
        from reportlab.pdfgen import canvas as pdf_canvas

        # Download photos in parallel; few at once, since each worker holds
        # a full-size download and its decode until it is shrunk.
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=min(len(photos), 3)) as pool:
            results = list(pool.map(PDFService._download_photo, photos))

        prepared = [(photo, img) for photo, img in results
                     if img is not None]
        if not prepared:
            return pdf_bytes

        writer = PdfWriter()
        main_reader = PdfReader(io.BytesIO(pdf_bytes))
        for p in main_reader.pages:
            writer.add_page(p)

        # Count total pages for footer
        existing_pages = len(main_reader.pages)
        total_photo_pages = (len(prepared) + 3) // 4
        total_pages = existing_pages + total_photo_pages

        # Layout constants — 2x2 grid, compact
        W, H = letter
        margin = 0.5 * inch
        footer_h = 20
        gap_x, gap_y = 14, 20
        title_h = 28
        label_h = 36  # area name + items (2 lines)
        usable_w = W - 2 * margin
        col_w = (usable_w - gap_x) / 2

        for i in range(0, len(prepared), 4):
            page_num = existing_pages + (i // 4) + 1
            buf = io.BytesIO()
            c = pdf_canvas.Canvas(buf, pagesize=letter)

            # Title on first photo page
            if i == 0:
                c.setFont("Helvetica-Bold", 13)
                c.drawString(margin, H - margin - 13,
                             "Photo Documentation")
                grid_top = H - margin - title_h
            else:
                grid_top = H - margin

            avail_h = grid_top - margin - footer_h
            cell_h = (avail_h - gap_y) / 2

            batch = prepared[i:i + 4]
            for j, (photo, photo_img) in enumerate(batch):
                row = j // 2
                col_idx = j % 2
                cell_x = margin + col_idx * (col_w + gap_x)
                cell_top = grid_top - row * (cell_h + gap_y)
                img_pad = 8  # gap between photo and caption
                img_area_h = cell_h - label_h - img_pad

                try:
                    jpeg, img_w, img_h = photo_img
                    scale = min(col_w / img_w,
                                img_area_h / img_h, 1)
                    draw_w = img_w * scale
                    draw_h = min(img_h * scale, img_area_h)
                    draw_w = min(img_w * scale, col_w)

                    # Place image in top portion of cell
                    x = cell_x + (col_w - draw_w) / 2
                    y = cell_top - draw_h
                    c.drawImage(ImageReader(io.BytesIO(jpeg)),
                                x, y, draw_w, draw_h)

                    # Label below image at cell bottom
                    location = photo.get('location', '')
                    caption = photo.get('caption', '')
                    cell_bottom = cell_top - cell_h
                    label_y = cell_bottom + label_h - 6

                    # Parse area + items from caption
                    area_text = location
                    items_text = ''
                    if caption and ' — ' in caption:
                        parsed_area, items_text = caption.split(
                            ' — ', 1)
                        if not area_text:
                            area_text = parsed_area
                    elif not area_text and caption:
                        area_text = caption

                    if area_text:
                        c.setFont("Helvetica-Bold", 8)
                        c.drawString(cell_x + 2, label_y,
                                     area_text[:50])
                    if items_text:
                        c.setFont("Helvetica", 7)
                        c.setFillColorRGB(0.4, 0.4, 0.4)
                        c.drawString(
                            cell_x + 2, label_y - 10,
                            items_text[:65])
                        c.setFillColorRGB(0, 0, 0)
                except Exception:
                    pass

            # Footer
            footer_y = margin
            c.setStrokeColorRGB(0.8, 0.8, 0.8)
            c.setLineWidth(0.5)
            c.line(margin, footer_y + 12, W - margin,
                   footer_y + 12)
            c.setFont("Helvetica", 8)
            c.setFillColorRGB(0.4, 0.4, 0.4)
            if footer_left:
                c.drawString(margin, footer_y, footer_left)
            c.drawCentredString(
                W / 2, footer_y,
                f"Page {page_num}/{total_pages}")
            if footer_right:
                c.drawRightString(
                    W - margin, footer_y, footer_right)
            c.setFillColorRGB(0, 0, 0)

            c.save()
            buf.seek(0)
            page_reader = PdfReader(buf)
            if page_reader.pages:
                writer.add_page(page_reader.pages[0])

        out = io.BytesIO()
        writer.write(out)
        return out.getvalue()

    @staticmethod
    def generate_electrician_report_html(
        report_data: Dict[str, Any],
        include_photos: bool = True,
        include_financial: bool = True
    ) -> str:
        """Generate HTML for Electrician Report (browser preview)"""
        template_dir = TEMPLATE_DIR / "electrician_report" / "standard"
        env = Environment(loader=FileSystemLoader(str(template_dir)))

        def date_filter(value):
            if isinstance(value, datetime):
                return _format_date_en(value)
            if isinstance(value, date):
                return f"{_EN_MONTHS[value.month - 1]} {value.day}, {value.year}"
            if isinstance(value, str):
                try:
                    dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
                    return _format_date_en(dt)
                except (ValueError, TypeError):
                    return value
            return value

        def nl2br_filter(value):
            return value.replace('\n', '<br>') if value else value

        def currency_filter(value):
            try:
                return f"{float(value):,.2f}"
            except (ValueError, TypeError):
                return value

        env.filters['date'] = date_filter
        env.filters['nl2br'] = nl2br_filter
        env.filters['safe'] = lambda v: v
        env.filters['currency'] = currency_filter

        context = report_data.copy()
        context['include_photos'] = include_photos
        context['include_financial'] = include_financial
        context['generated_date'] = datetime.now().strftime("%B %d, %Y")

        template = env.get_template('template.html')
        html_content = template.render(**context)

        css_path = template_dir / 'style.css'
        css_content = css_path.read_text(encoding='utf-8', errors='replace') if css_path.exists() else ''

        report_number = report_data.get('report_number', '')
        report_label = f"Report #{report_number}" if report_number else ''
        prop = report_data.get('property', {}) or {}
        if isinstance(prop, dict):
            addr_parts = [p for p in [
                prop.get('address', ''), prop.get('city', ''),
                prop.get('state', ''), prop.get('zipcode', '')
            ] if p]
            property_address = ', '.join(addr_parts)
        else:
            property_address = ''

        report_label_safe = html_escape(report_label)
        property_address_safe = html_escape(property_address)

        # Override <title> for PDF filename (Jinja may have empty values)
        street = (prop.get('address') or '') if isinstance(prop, dict) else ''
        title_parts = ['Electrical Inspection Report']
        if report_number:
            title_parts.append(f'#{report_number}')
        if street:
            title_parts.append(html_escape(street))
        new_title = ' - '.join(title_parts)
        html_content = re.sub(
            r'<title>.*?</title>',
            f'<title>{new_title}</title>',
            html_content,
            count=1
        )

        print_btn_style = """
        .print-btn {
            position: fixed; top: 12px; right: 16px; z-index: 9999;
            background: #1f2937; color: white; border: none;
            padding: 9px 18px; font-size: 13px; font-family: Arial, sans-serif;
            cursor: pointer; border-radius: 4px;
            box-shadow: 0 2px 6px rgba(0,0,0,0.3);
        }
        .print-btn:hover { background: #374151; }
        """

        print_hf_css = """
        .print-running-footer { display: none; }

        @media print {
            .print-running-footer {
                display: none;
            }
            .print-running-footer.footer-active {
                display: flex;
                justify-content: space-between;
                align-items: center;
                position: fixed;
                bottom: 0;
                left: 0.3in;
                right: 0.3in;
                padding: 4px 0 0.2in 0;
                border-top: 0.5pt solid #ccc;
                font-size: 8pt;
                color: #666;
            }
            .report-footer { display: none !important; }
            .page-wrapper {
                box-shadow: none;
                max-width: none;
                margin: 0;
                padding: 0 !important;
            }
        }

        @page {
            size: letter;
            margin: 0.5in 0.4in 0.5in 0.4in;
        }
        """

        html_content = html_content.replace(
            '<link rel="stylesheet" href="style.css">',
            f'<style>{css_content}\n{print_btn_style}\n{print_hf_css}</style>'
        )
        html_content = html_content.replace(
            '<body>',
            '<body><button class="print-btn" onclick="window.print()">&#128438; Print / Save as PDF</button>'
        )

        footer_div = (
            f'<div class="print-running-footer">'
            f'<span>{report_label_safe}</span>'
            f'<span>{property_address_safe}</span>'
            f'</div>'
        )
        html_content = html_content.replace(
            '<div class="page-wrapper">',
            f'{footer_div}<div class="page-wrapper">'
        )

        # JS: show footer only when content spans multiple pages
        js_snippet = (
            '<script>'
            '(function(){'
            'var PH=1056;'
            'function rf(){'
            'var f=document.querySelector(".print-running-footer");'
            'var w=document.querySelector(".page-wrapper");'
            'if(!f||!w)return;'
            'if(w.scrollHeight>PH*0.9){'
            'f.classList.add("footer-active");'
            '}else{'
            'f.classList.remove("footer-active");'
            '}'
            '}'
            'window.onbeforeprint=rf;'
            'window.onafterprint=function(){'
            'var f=document.querySelector(".print-running-footer");'
            'if(f)f.classList.remove("footer-active");'
            '};'
            '})();'
            '</script>'
        )
        html_content = html_content.replace('</body>', js_snippet + '</body>')

        html_content = html_content.encode('utf-8', errors='replace').decode('utf-8')
        return html_content

    def generate_receipt_html(self, data: Dict[str, Any]) -> str:
        """
        Generate receipt HTML from data (without converting to PDF)

        Args:
            data: Receipt data dictionary (same structure as invoice)

        Returns:
            HTML content as string
        """
        import logging
        logger = logging.getLogger(__name__)

        logger.info("Starting receipt HTML generation...")
        logger.info(f"Input data keys: {list(data.keys())}")

        # Validate and prepare data (use same context preparation as invoice)
        try:
            context = self._prepare_invoice_context(data)
            logger.info(f"Context prepared with keys: {list(context.keys())}")
        except Exception as e:
            logger.error(f"Error preparing context: {e}")
            raise

        # Load receipt template
        try:
            template_path = "receipt/general_receipt.html"
            template = self.env.get_template(template_path)
            logger.info(f"Using {template_path} template")
        except Exception as e:
            logger.error(f"Could not load template: {e}")
            raise

        try:
            html_content = template.render(**context)
            logger.info(f"HTML content rendered, length: {len(html_content)}")
            return html_content
        except Exception as e:
            logger.error(f"Error rendering template: {e}")
            raise

    @document_job
    def generate_receipt_pdf(self, data: Dict[str, Any], output_path: str) -> str:
        """
        Generate receipt PDF from data

        Args:
            data: Receipt data dictionary
            output_path: Path to save the PDF

        Returns:
            Path to the generated PDF
        """
        # Validate and prepare data
        context = self._prepare_invoice_context(data)

        # Use provided receipt_number from data, or generate from invoice number as fallback
        if 'receipt_number' in data and data['receipt_number']:
            context['receipt_number'] = data['receipt_number']
        else:
            # Fallback: Generate receipt number from invoice number (INV → RCT)
            invoice_number = context.get('invoice_number') or ''
            if invoice_number.startswith('INV-'):
                context['receipt_number'] = invoice_number.replace('INV-', 'RCT-', 1)
            else:
                context['receipt_number'] = 'RCT-' + invoice_number

        # Format dates for receipt display (e.g., "Oct 12, 2025")
        context['date_of_issue_formatted'] = self._format_date_readable(context.get('date_of_issue', ''))
        context['date_due_formatted'] = self._format_date_readable(context.get('date_due', ''))

        # Format payment dates
        if context.get('payments'):
            for payment in context['payments']:
                if payment.get('date'):
                    payment['date_formatted'] = self._format_date_readable(payment['date'])

        # Load receipt template
        template_path = "receipt/general_receipt.html"
        template = self.env.get_template(template_path)

        html_content = template.render(**context)

        # general_receipt.html has inline CSS including @page headers/footers
        # No external stylesheets needed - template is self-contained
        stylesheets = []

        # Generate PDF
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        _render_html_pdf(html_content, output_path, stylesheets)

        return str(output_path)

    def _format_date_readable(self, date_str: str) -> str:
        """
        Format date string to readable format (e.g., "Oct 12, 2025")

        Args:
            date_str: Date string in ISO format

        Returns:
            Formatted date string
        """
        if not date_str:
            return ''

        try:
            # Parse ISO datetime string
            if 'T' in str(date_str):
                dt = datetime.fromisoformat(str(date_str).replace('Z', '+00:00'))
            else:
                dt = datetime.strptime(str(date_str), '%Y-%m-%d')

            # Format as "Oct 12, 2025"
            return dt.strftime('%b %d, %Y')
        except Exception as e:
            # Return original if parsing fails
            return str(date_str)


def perspective_crop(img, points: list[dict]) -> "Image.Image":
    """Apply perspective transform to crop a quadrilateral region from an image.

    Args:
        img: PIL Image object
        points: List of 4 corner points [{"x": float, "y": float}, ...] in order:
                top-left, top-right, bottom-right, bottom-left.
                Coordinates are in ratio (0.0-1.0) relative to image dimensions.

    Returns:
        Cropped and perspective-corrected PIL Image, as many pixels across as
        the photo has along the longer of each pair of opposite sides
    """
    import cv2
    import numpy as np
    from PIL import Image

    img_array = np.asarray(img.convert('RGB'))
    h, w = img_array.shape[:2]

    # Convert ratio coordinates to pixel coordinates
    src_pts = np.float32([
        [points[0]["x"] * w, points[0]["y"] * h],  # top-left
        [points[1]["x"] * w, points[1]["y"] * h],  # top-right
        [points[2]["x"] * w, points[2]["y"] * h],  # bottom-right
        [points[3]["x"] * w, points[3]["y"] * h],  # bottom-left
    ])

    # Calculate output dimensions from the quadrilateral
    width_top = np.linalg.norm(src_pts[1] - src_pts[0])
    width_bottom = np.linalg.norm(src_pts[2] - src_pts[3])
    out_w = round(max(width_top, width_bottom))

    height_left = np.linalg.norm(src_pts[3] - src_pts[0])
    height_right = np.linalg.norm(src_pts[2] - src_pts[1])
    out_h = round(max(height_left, height_right))

    # Ensure minimum dimensions
    out_w = max(out_w, 100)
    out_h = max(out_h, 100)

    dst_pts = np.float32([
        [0, 0],
        [out_w - 1, 0],
        [out_w - 1, out_h - 1],
        [0, out_h - 1],
    ])

    matrix = cv2.getPerspectiveTransform(src_pts, dst_pts)
    # warpPerspective defaults to bilinear, which took about 40% of the edge
    # contrast out of a photographed form. Replicating the border keeps a corner
    # dragged to the photo's edge from pulling in a black line.
    warped = cv2.warpPerspective(
        img_array, matrix, (out_w, out_h),
        flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REPLICATE,
    )

    return Image.fromarray(warped)


def cropped_photo_jpeg(img, points: list[dict], scan_effect: str | None = None) -> bytes:
    """A perspective crop as a JPEG that adds no loss of its own.

    Every crop is re-encoded once here, so it keeps full 4:4:4 colour at high
    quality (Pillow's default halves the colour resolution) and the photo's
    colour profile, without which an iPhone's colours come out dull.
    """
    cropped = perspective_crop(img, points)
    try:
        if scan_effect:
            processed = apply_scan_effect(cropped, mode=scan_effect)
            if processed is not cropped:
                cropped.close()
                cropped = processed
        icc_profile = img.info.get('icc_profile')
        output = io.BytesIO()
        cropped.save(
            output, format='JPEG', quality=95, subsampling=0, optimize=True,
            **({'icc_profile': icc_profile} if icc_profile else {}),
        )
        return output.getvalue()
    finally:
        cropped.close()


def apply_scan_effect(img, mode: str = "color_scan"):
    """Apply document scanner effect to a photo.

    Args:
        img: PIL Image object
        mode: 'color_scan' (enhanced color) or 'bw_scan' (black & white)

    Returns:
        Processed PIL Image
    """
    from PIL import ImageEnhance, ImageOps

    if mode == "bw_scan":
        img = img.convert('L')
        img = ImageOps.autocontrast(img, cutoff=2)
        img = ImageEnhance.Brightness(img).enhance(1.15)
        img = ImageEnhance.Contrast(img).enhance(1.4)
        img = ImageEnhance.Sharpness(img).enhance(1.5)
        img = img.convert('RGB')
    elif mode == "color_scan":
        if img.mode == 'RGBA':
            img = img.convert('RGB')
        img = ImageOps.autocontrast(img, cutoff=2)
        img = ImageEnhance.Color(img).enhance(0.85)
        img = ImageEnhance.Brightness(img).enhance(1.15)
        img = ImageEnhance.Contrast(img).enhance(1.2)
        img = ImageEnhance.Sharpness(img).enhance(1.3)

    return img


# A photo download beyond this is not a photo worth decoding.
_MAX_PHOTO_DOWNLOAD = 30 * MIB
# Longest side of a photo drawn as a whole letter page: ~180dpi on 11in,
# enough for the handwriting and signatures on a scanned form, and just under
# half a 12MP phone photo, so that photo decodes at half scale.
FULL_PAGE_PHOTO_PX = 2000
# Longest side of a photo in a report grid, as in the water mitigation report.
GRID_PHOTO_PX = 1800
# Longest side of a photo about to be cropped: a 12MP phone photo stays whole,
# since a crop only has the pixels inside its corners to fill a page with.
CROP_PHOTO_PX = 4096
_MAX_DECODE_PIXELS = 16_000_000
_PHOTO_TOO_LARGE = 'Photo resolution is too large. Resize this photo before generating the report.'


def _flatten_to_rgb(img):
    """RGB (or L) for JPEG, with any transparency on white like the page."""
    from PIL import Image

    if img.mode in ('RGB', 'L'):
        return img
    if img.mode not in ('RGBA', 'LA', 'PA') and 'transparency' not in img.info:
        return img.convert('RGB')
    rgba = img.convert('RGBA')
    flat = Image.new('RGB', rgba.size, 'white')
    flat.paste(rgba, mask=rgba.getchannel('A'))
    rgba.close()
    return flat


def load_photo_to_crop(source):
    """A photo upright and at full size for cropped_photo_jpeg, up to CROP_PHOTO_PX."""
    return _load_photo(source, CROP_PHOTO_PX)


def _load_photo(source, max_px: int):
    """Decode a photo upright at no more than max_px on its longest side.

    Downscales before EXIF orientation or any effect, so their copies are of
    the small image; thumbnail() lets a JPEG decode at reduced scale. Other
    formats decode in full first, so they are refused above 16MP.
    """
    from PIL import Image, ImageOps

    img = Image.open(source)
    try:
        if (img.format or '').upper() not in ('JPEG', 'MPO'):
            if img.width * img.height > _MAX_DECODE_PIXELS:
                raise DocumentResourceError(_PHOTO_TOO_LARGE)
        img.getexif()  # Read orientation now; thumbnail() keeps it on img.
        scale = max_px / max(img.size)
        if scale < 1:
            # The target box must keep the aspect ratio: draft() only reduces
            # when both sides stay at least as large as requested.
            img.draft('RGB', (int(img.width * scale), int(img.height * scale)))
        if img.width * img.height > _MAX_DECODE_PIXELS:
            raise DocumentResourceError(_PHOTO_TOO_LARGE)
        require_memory(max(32 * MIB, img.width * img.height * 12))
        img.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)
        for step in (ImageOps.exif_transpose, _flatten_to_rgb):
            result = step(img)
            if result is not img:
                img.close()
                img = result
        return img
    except BaseException:
        img.close()
        raise


def _photo_jpeg_file(source, max_px: int, quality: int, rotation: int = 0,
                     scan_effect: str | None = None) -> tuple:
    """Write a bounded, upright JPEG copy of a photo for ReportLab to embed.

    ReportLab copies a JPEG file into the PDF as-is, so this is what decides
    the photo's size in the output. Returns (path, width, height); the caller
    deletes the file.
    """
    import tempfile

    img = _load_photo(source, max_px)
    try:
        if scan_effect:
            processed = apply_scan_effect(img, mode=scan_effect)
            if processed is not img:
                img.close()
                img = processed
        if rotation:
            # PIL rotates counter-clockwise; rotation is clockwise.
            rotated = img.rotate(-rotation, expand=True)
            img.close()
            img = rotated
        with tempfile.NamedTemporaryFile(delete=False, suffix='.jpg') as temp:
            img.save(temp, format='JPEG', quality=quality, optimize=True, subsampling='4:2:0')
        return temp.name, img.width, img.height
    finally:
        img.close()


def _jpeg_fit_for_page(source, max_px: int) -> tuple | None:
    """(width, height) of a JPEG that can go into a PDF as it is, or None.

    Decoding and saving it again would lose quality to no purpose: a crop's
    second encode, or a browser-shrunk upload's. CMYK stays out because a PDF
    viewer shows it inverted, and an EXIF rotation because a PDF ignores it.
    """
    from PIL import Image

    with Image.open(source) as img:
        if (img.format == 'JPEG' and img.mode in ('RGB', 'L') and max(img.size) <= max_px
                and img.getexif().get(0x0112, 1) == 1):
            return img.size
    return None


def _full_page_photo_pdf(source, max_px: int, quality: int, rotation: int = 0,
                         scan_effect: str | None = None, keep_jpeg: bool = False) -> io.BytesIO:
    """A one-page letter PDF with the photo fitted and centred.

    With keep_jpeg, a photo that fits goes in byte for byte and a rotation only
    turns it on the page; anything else is written out as a new JPEG first.
    """
    as_is = _jpeg_fit_for_page(source, max_px) if keep_jpeg and not scan_effect else None
    if as_is:
        path, width, height = str(source), *as_is
    else:
        path, width, height = _photo_jpeg_file(source, max_px, quality, rotation, scan_effect)
        rotation = 0
    try:
        buffer = io.BytesIO()
        c = canvas.Canvas(buffer, pagesize=letter)
        page_width, page_height = letter
        sideways = rotation % 180 == 90
        scale = min(page_width / (height if sideways else width),
                    page_height / (width if sideways else height))
        drawn_width, drawn_height = width * scale, height * scale
        c.translate(page_width / 2, page_height / 2)
        c.rotate(-rotation)  # Clockwise, as rotation is everywhere else.
        c.drawImage(path, -drawn_width / 2, -drawn_height / 2,
                    width=drawn_width, height=drawn_height, preserveAspectRatio=True)
        c.save()
        buffer.seek(0)
        return buffer
    finally:
        if not as_is:
            os.unlink(path)


def pdf_fetch_file_roots() -> list[Path]:
    """Folders a PDF render may read local files from (see pdf_fetch_guard)."""
    from app.core.config import settings
    return [TEMPLATE_DIR, Path(settings.UPLOAD_DIR)]


def check_pdf_fetch_url(url: str) -> None:
    """Raise PDFFetchRefused unless a PDF render may fetch ``url``."""
    from app.core.config import settings
    from app.common.services.pdf_fetch_guard import check_url
    check_url(
        url,
        pdf_fetch_file_roots(),
        block_private_hosts=settings.ENVIRONMENT == 'production',
    )


def guarded_url_fetcher():
    """A WeasyPrint URL fetcher that refuses what check_pdf_fetch_url refuses.

    Redirects come back through fetch() (URLFetcher.open calls it), so a
    redirect target is checked too.
    """
    from weasyprint.urls import URLFetcher

    class GuardedURLFetcher(URLFetcher):
        def fetch(self, url, headers=None):
            check_pdf_fetch_url(url)
            return super().fetch(url, headers)

    return GuardedURLFetcher()


def _shrinking_url_fetcher():
    """A WeasyPrint URL fetcher that hands over images no larger than drawn.

    WeasyPrint holds every image it fetches for the whole render at its
    original size - a phone photo pasted into an invoice as a data URI, a
    plumber report photo URL - so each is shrunk to GRID_PHOTO_PX first.
    Small images (logos, icons) pass through untouched. WeasyPrint turns any
    fetch error into a missing image, so a refusal for lack of memory is kept
    in .error for the caller to raise. URLs are checked by
    check_pdf_fetch_url before anything is fetched.
    """
    from PIL import Image, UnidentifiedImageError
    from weasyprint.urls import URLFetcher, URLFetcherResponse

    class ShrinkingURLFetcher(URLFetcher):
        error = None

        def fetch(self, url, headers=None):
            check_pdf_fetch_url(url)
            response = super().fetch(url, headers)
            content_type = response.content_type
            if not content_type.startswith('image/') or content_type == 'image/svg+xml':
                return response
            try:
                data = response.read(_MAX_PHOTO_DOWNLOAD + 1)
            finally:
                response.close()
            if len(data) > _MAX_PHOTO_DOWNLOAD:
                raise ValueError(f'Image file is too large to embed: {url[:80]}')
            try:
                with Image.open(io.BytesIO(data)) as probe:
                    small = max(probe.size) <= GRID_PHOTO_PX
            except UnidentifiedImageError:
                small = True  # Not for Pillow; leave it to WeasyPrint.
            if small and len(data) <= MIB:
                return URLFetcherResponse(response.url, data, {'Content-Type': content_type})
            try:
                img = _load_photo(io.BytesIO(data), GRID_PHOTO_PX)
            except DocumentResourceError as e:
                self.error = e
                raise
            del data
            try:
                jpeg = io.BytesIO()
                img.save(jpeg, format='JPEG', quality=85, optimize=True)
            finally:
                img.close()
            return URLFetcherResponse(response.url, jpeg.getvalue(), {'Content-Type': 'image/jpeg'})

    return ShrinkingURLFetcher()


def _render_html_pdf(html_content: str, target=None, stylesheets=(), base_url=None):
    """HTML(...).write_pdf() with images shrunk as they are fetched."""
    _ensure_weasyprint()
    fetcher = _shrinking_url_fetcher()
    pdf = HTML(string=html_content, base_url=base_url, url_fetcher=fetcher).write_pdf(
        target, stylesheets=list(stylesheets),
    )
    if fetcher.error:
        raise fetcher.error
    return pdf


@document_job
def generate_images_pdf(
    image_paths: list[str],
    output_path: str,
    rotations: dict[str, int] | None = None,
    scan_effect: str | None = None,
    compress: bool = False
) -> str:
    """
    Generate PDF from images with each image taking up one full page.
    Uses reportlab + pypdf instead of WeasyPrint to avoid GTK+ dependencies.

    Args:
        image_paths: List of paths to image files
        output_path: Path to save the generated PDF
        rotations: Optional dict mapping an image path to rotation degrees (0, 90, 180, 270)
        compress: If True, compress the images to reduce file size

    Returns:
        Path to the generated PDF
    """
    _ensure_pypdf()
    if not PYPDF_AVAILABLE:
        raise RuntimeError("pypdf and reportlab are required for PDF generation")

    import logging

    logger = logging.getLogger(__name__)
    logger.info(f"Starting PDF generation with {len(image_paths)} images using reportlab (scan_effect={scan_effect})")

    # Each page goes to disk as it is made, rather than every page's image
    # staying in a PdfWriter until the end.
    output = DiskPDFWriter(output_path)
    for img_path in image_paths:
        rotation = (rotations or {}).get(str(img_path), 0)

        logger.info(f"Processing image: {img_path} (rotation: {rotation})")
        try:
            output.append(_full_page_photo_pdf(
                img_path,
                1200 if compress else FULL_PAGE_PHOTO_PX,
                50 if compress else 85,
                rotation, scan_effect,
                keep_jpeg=not compress,
            ))
        except DocumentResourceError:
            raise
        except Exception as e:
            logger.error(f"Failed to process image {img_path}: {e}")
            raise RuntimeError(f"Failed to process image {img_path}: {str(e)}") from e

    if not output.started:
        with open(output.path, 'wb') as output_file:
            PdfWriter().write(output_file)

    logger.info(f"PDF generation completed: {output_path}")
    return str(output_path)


def _get_report_style(template_variant: str = "a") -> Dict[str, Any]:
    """Return style configuration for a photo report variant.

    Each variant produces a visually distinct PDF so that reports from
    different companies do not look identical.

    Variants:
        a (default) - Professional grayscale with Helvetica
        b           - Serif / warm tones with Georgia-like fonts
        c           - Modern blue accent with clean sans-serif
    """
    styles = {
        "a": {
            # ── fonts & sizes ──
            "font_title": "Helvetica-Bold",
            "font_body": "Helvetica",
            "font_body_bold": "Helvetica-Bold",
            "title_size": 24,
            "section_title_size": 16,
            # ── colors ──
            "color_black": "#000000",
            "color_dark": "#333333",
            "color_medium": "#666666",
            "color_light": "#CCCCCC",
            "color_very_light": "#F5F5F5",
            "color_accent": "#000000",
            # ── layout modes ──
            "cover_title_align": "center",
            "cover_line_style": "single",
            "cover_info_layout": "vertical",   # vertical | two_column | card
            "cover_prepared_pos": "center",     # center | bottom_left | top_right
            "section_header_mode": "underline", # underline | filled_box | left_bar
            "section_header_bg": None,
            "footer_style": "center",           # center | split | full_bar
            "logo_grayscale": True,
            "logo_position": "center",          # center | top_left | top_right
            # ── content / wording ──
            "default_title": "Water Mitigation Report",
            "info_heading": "JOB INFORMATION",
            "prepared_label": "PREPARED BY",
            "footer_date_label": "Report Generated",
            "label_property": "Property Address:",
            "label_client": "Client Name:",
            "label_dol": "Date of Loss:",
            "label_mitigation": "Water Mitigation Period:",
            "photo_date_prefix": "Captured",
        },
        "b": {
            # ── fonts & sizes ──
            "font_title": "Courier-Bold",
            "font_body": "Courier",
            "font_body_bold": "Courier-Bold",
            "title_size": 26,
            "section_title_size": 15,
            # ── colors ──
            "color_black": "#1a1a1a",
            "color_dark": "#2c2c2c",
            "color_medium": "#555555",
            "color_light": "#BBBBBB",
            "color_very_light": "#F0EFEB",
            "color_accent": "#6B4C3B",
            # ── layout modes ──
            "cover_title_align": "left",
            "cover_line_style": "double",
            "cover_info_layout": "two_column",
            "cover_prepared_pos": "bottom_left",
            "section_header_mode": "filled_box",
            "section_header_bg": "#F0EFEB",
            "footer_style": "split",
            "logo_grayscale": False,
            "logo_position": "top_right",
            # ── content / wording ──
            "default_title": "Moisture Remediation Documentation",
            "info_heading": "Project Details",
            "prepared_label": "Submitted by",
            "footer_date_label": "Document Date",
            "label_property": "Site Address:",
            "label_client": "Homeowner:",
            "label_dol": "Loss Date:",
            "label_mitigation": "Remediation Period:",
            "photo_date_prefix": "Date",
        },
        "c": {
            # ── fonts & sizes ──
            "font_title": "Helvetica-Bold",
            "font_body": "Helvetica",
            "font_body_bold": "Helvetica-Bold",
            "title_size": 22,
            "section_title_size": 14,
            # ── colors ──
            "color_black": "#0D47A1",
            "color_dark": "#1565C0",
            "color_medium": "#42A5F5",
            "color_light": "#BBDEFB",
            "color_very_light": "#E3F2FD",
            "color_accent": "#0D47A1",
            # ── layout modes ──
            "cover_title_align": "left",
            "cover_line_style": "thick",
            "cover_info_layout": "card",
            "cover_prepared_pos": "top_right",
            "section_header_mode": "left_bar",
            "section_header_bg": "#E3F2FD",
            "footer_style": "full_bar",
            "logo_grayscale": False,
            "logo_position": "top_left",
            # ── content / wording ──
            "default_title": "Water Damage Restoration Report",
            "info_heading": "Claim Information",
            "prepared_label": "Documented by",
            "footer_date_label": "Date of Report",
            "label_property": "Property:",
            "label_client": "Insured Name:",
            "label_dol": "Date of Loss:",
            "label_mitigation": "Restoration Period:",
            "photo_date_prefix": "Taken",
        },
    }
    return styles.get(template_variant, styles["a"])


@document_job
def generate_water_mitigation_report_pdf(
    job_data: Dict[str, Any],
    config: Dict[str, Any],
    photos: List[Dict[str, Any]],
    output_path: str,
    company_data: Optional[Dict[str, Any]] = None,
    report_date: Optional[str] = None,
    compress: bool = False,
    template_variant: str = "a",
    show_photo_dates: bool = True,
    show_photo_locations: bool = True,
) -> str:
    """
    Generate professional Water Mitigation photo report PDF using ReportLab

    Creates a comprehensive report with:
    - Cover page with job/company information
    - Section pages with titles and summaries
    - Photo grids with captions and dates
    - Page footers with numbers and generation date

    Args:
        job_data: Water mitigation job data (may include 'company' relationship)
        config: Report configuration (cover page, sections)
        photos: List of all photos for the job
        output_path: Path to save the PDF
        company_data: Company information (name, logo, etc.) - if not provided, will use job.company
        report_date: Custom report date in ISO format (YYYY-MM-DD). If not provided, uses current date.
        compress: If True, compress images for smaller file size (quality=50, max 1200px)
        show_photo_dates: If False, suppresses the captured-date overlay on every photo,
            overriding each photo's individual show_date setting.
        show_photo_locations: If False, suppresses the level/room location tag in every
            photo's caption, overriding each photo's individual show_location setting.

    Returns:
        Path to the generated PDF
    """
    _ensure_pypdf()
    if not PYPDF_AVAILABLE:
        raise RuntimeError("pypdf and reportlab are required for PDF generation")

    import base64
    import io
    import logging
    import tempfile
    from datetime import datetime

    from PIL import Image, ImageOps
    from pypdf import PdfReader, PdfWriter
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER, TA_LEFT
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import inch
    from reportlab.pdfgen import canvas as pdf_canvas
    from reportlab.platypus import Paragraph, Table, TableStyle

    logger = logging.getLogger(__name__)
    logger.info(f"Generating photo report for job {job_data.get('id', 'unknown')} (compress={compress}, variant={template_variant})")

    # TEMPORARY: process RSS instrumentation to pin down where memory grows
    # during report generation (OOM investigation, safe to remove once the
    # real cause is confirmed from production logs).
    try:
        import psutil
        _proc = psutil.Process()

        def _log_rss(label: str):
            try:
                rss_mb = _proc.memory_info().rss / 1024 / 1024
                logger.info(f"[MEM] {label}: RSS={rss_mb:.1f}MB")
            except Exception:
                pass
    except ImportError:
        def _log_rss(label: str):
            pass

    _log_rss("function start")

    # Load style variant
    style = _get_report_style(template_variant)

    # Compression settings - balanced quality and file size
    if compress:
        IMAGE_QUALITY = 50  # Balanced quality (25=low, 95=original)
        IMAGE_MAX_SIZE = 1200  # Maximum dimension in pixels
    else:
        # 85 is the usual "high quality" JPEG setting - visually
        # indistinguishable from 95 at any normal viewing size, but roughly
        # a third of the bytes. 95 was spending most of the file on detail
        # no adjuster can see, and re-encoding an already-compressed phone
        # photo at 95 can even make it *larger* than the original.
        IMAGE_QUALITY = 85
        IMAGE_MAX_SIZE = None  # No extra cap beyond the dpi budget below

    # ReportLab embeds a JPEG byte-for-byte, so the report's size is just
    # the sum of the images we hand it - which makes resolution the single
    # biggest lever we have.
    #
    # TARGET_DPI is resolved against the size each photo is actually drawn
    # at (see max_px in the photo loop), not against the original pixel
    # count. A 2x2 grid prints each photo under 4.5in, so a flat cap was
    # far beyond print quality there. 300dpi is full print quality; a
    # full-page photo still gets the whole MAX_DECODE_SIZE budget because
    # its cell is that much bigger.
    TARGET_DPI = 300

    # Hard cap on decoded pixel dimensions regardless of `compress`, so a
    # handful of full-resolution originals can't blow up process memory -
    # lowered from 2400 after a 150MB photo-heavy report OOM-killed the
    # Render instance while attaching it to an email.
    MAX_DECODE_SIZE = 1800

    # Get storage provider from settings
    from app.core.config import settings
    storage_provider = settings.STORAGE_PROVIDER
    logger.info(f"Using storage provider: {storage_provider}")

    # Use job's assigned company if available, otherwise use provided company_data
    if not company_data and job_data.get('company'):
        logger.info("Using job's assigned company data for report")
        company_obj = job_data['company']
        company_data = {
            'name': company_obj.get('name', '') if isinstance(company_obj, dict) else getattr(company_obj, 'name', ''),
            'logo': company_obj.get('logo', '') if isinstance(company_obj, dict) else getattr(company_obj, 'logo', '')
        }
        logger.info(f"Company name: {company_data['name']}, Logo: {company_data.get('logo', 'N/A')}")

    # Page settings
    page_width, page_height = letter
    margin = 0.4 * inch  # Reduced margin for wider photo display area

    # Color palette from style variant
    COLOR_BLACK = colors.HexColor(style["color_black"])
    COLOR_DARK_GRAY = colors.HexColor(style["color_dark"])
    COLOR_MEDIUM_GRAY = colors.HexColor(style["color_medium"])
    COLOR_LIGHT_GRAY = colors.HexColor(style["color_light"])
    COLOR_VERY_LIGHT_GRAY = colors.HexColor(style["color_very_light"])
    COLOR_ACCENT = colors.HexColor(style["color_accent"])
    COLOR_WHITE = colors.white

    # Font configuration from style variant
    FONT_TITLE = style["font_title"]
    FONT_BODY = style["font_body"]
    FONT_BODY_BOLD = style["font_body_bold"]
    TITLE_SIZE = style["title_size"]
    SECTION_TITLE_SIZE = style["section_title_size"]

    # Create PDF writer
    writer = DiskPDFWriter(output_path)

    # Track temp files (downloaded + compressed/downscaled copies) for
    # cleanup. Declared once at function scope — must NOT be reset inside
    # the per-photo loop below, or earlier photos' temp files lose their
    # only reference and leak on disk for the life of the process.
    temp_files = []

    # TEMPORARY: counts photo downloads across the whole report for the
    # every-5th-photo RSS log below (OOM investigation).
    _photo_download_count = 0

    # Format dates
    def format_date(date_value):
        if not date_value:
            return ""
        try:
            if isinstance(date_value, str):
                dt = datetime.fromisoformat(date_value.replace('Z', '+00:00'))
            else:
                dt = date_value
            return safe_strftime(dt, "%B %d, %Y")
        except Exception:
            return str(date_value)

    # Use custom report_date if provided, otherwise use current date
    if report_date:
        try:
            custom_date = datetime.fromisoformat(report_date.replace('Z', '+00:00'))
            report_date_formatted = format_date(custom_date)
        except (ValueError, AttributeError):
            report_date_formatted = format_date(datetime.now())
    else:
        report_date_formatted = format_date(datetime.now())

    # ===== COVER PAGE =====
    logger.info("Creating cover page")
    cover_buffer = io.BytesIO()
    c = pdf_canvas.Canvas(cover_buffer, pagesize=letter)

    # ── Helper: draw company logo, returns (logo_width, logo_h) or None ──
    def _draw_logo(lx, ly, max_w=2.5 * inch):
        if not (company_data and company_data.get('logo')):
            return None
        logo_value = company_data['logo']
        try:
            if logo_value.startswith('data:'):
                import base64
                _, encoded = logo_value.split(',', 1)
                logo_img = Image.open(io.BytesIO(base64.b64decode(encoded)))
            else:
                logo_path = Path(logo_value)
                if not logo_path.exists():
                    return None
                logo_img = Image.open(logo_path)
            if style["logo_grayscale"]:
                logo_img = logo_img.convert('L')
            elif logo_img.mode in ('RGBA', 'P', 'LA'):
                logo_img = logo_img.convert('RGB')
            lw, lh = logo_img.size
            if lw > max_w:
                s = max_w / lw
                lw, lh = max_w, lh * s
            else:
                lw = lw * (inch / 100)
                lh = lh * (inch / 100)
            tmp = tempfile.NamedTemporaryFile(delete=False, suffix='.jpg')
            logo_img.save(tmp.name, 'JPEG')
            c.drawImage(tmp.name, lx, ly, width=lw, height=lh)
            tmp.close()
            return lw, lh
        except Exception as e:
            logger.warning(f"Failed to load company logo: {e}")
            return None

    # ── Helper: wrap description text ──
    def _wrap_lines(text, max_chars=80):
        result = []
        for para in text.split('\n'):
            para = para.strip()
            if not para:
                result.append('')
                continue
            if len(para) <= max_chars:
                result.append(para)
                continue
            words = para.split()
            cur = []
            for w in words:
                cur.append(w)
                if len(' '.join(cur)) > max_chars:
                    if len(cur) > 1:
                        cur.pop()
                        result.append(' '.join(cur))
                        cur = [w]
                    else:
                        result.append(w)
                        cur = []
            if cur:
                result.append(' '.join(cur))
        return result

    # ── Build job info rows using variant labels ──
    mitigation_start = job_data.get('mitigation_start_date')
    mitigation_end = job_data.get('mitigation_end_date')
    mitigation_period = ''
    if mitigation_start or mitigation_end:
        start_str = format_date(mitigation_start) if mitigation_start else 'N/A'
        end_str = format_date(mitigation_end) if mitigation_end else 'N/A'
        mitigation_period = f"{start_str} - {end_str}"

    job_info = [
        (style.get("label_property", "Property Address:"),
         job_data.get('property_address', 'N/A')),
        (style.get("label_client", "Client Name:"),
         job_data.get('homeowner_name', 'N/A')),
        (style.get("label_dol", "Date of Loss:"),
         format_date(job_data.get('date_of_loss'))),
    ]
    if mitigation_period:
        job_info.append((
            style.get("label_mitigation", "Water Mitigation Period:"),
            mitigation_period,
        ))
    job_info = [(l, v) for l, v in job_info if v and v != 'N/A']

    title = config.get('cover_title', style.get(
        "default_title", "Water Mitigation Report"
    ))
    description = config.get('cover_description', '')
    info_heading = style.get("info_heading", "JOB INFORMATION")
    prepared_label = style.get("prepared_label", "PREPARED BY")
    company_name = (company_data or {}).get('name', '')

    # ─────────────────────────────────────────────────────
    # Variant A: centered layout (original)
    # ─────────────────────────────────────────────────────
    if template_variant == "a" or template_variant not in ("b", "c"):
        # Logo (centered)
        logo_height = 0
        logo_result = _draw_logo(
            0, 0, max_w=2.5 * inch  # dummy position, measure first
        )
        # Re-draw at correct position
        if logo_result:
            lw, lh = logo_result
            logo_x = (page_width - lw) / 2
            logo_y = page_height - margin - lh - 0.5 * inch
            # Clear and redraw
            c = pdf_canvas.Canvas(cover_buffer, pagesize=letter)
            _draw_logo(logo_x, logo_y, max_w=2.5 * inch)
            logo_height = lh + 1.2 * inch

        y_position = page_height - margin - logo_height - 0.5 * inch

        # Title (centered)
        c.setFillColor(COLOR_ACCENT)
        c.setFont(FONT_TITLE, TITLE_SIZE)
        c.drawCentredString(page_width / 2, y_position, title)
        y_position -= 0.25 * inch

        # Single line
        c.setStrokeColor(COLOR_MEDIUM_GRAY)
        c.setLineWidth(0.5)
        lm = 2 * inch
        c.line(lm, y_position, page_width - lm, y_position)
        y_position -= 0.6 * inch

        # Description
        if description:
            c.setFillColor(COLOR_DARK_GRAY)
            c.setFont(FONT_BODY, 11)
            for line in _wrap_lines(description):
                if line:
                    c.drawCentredString(page_width / 2, y_position, line)
                y_position -= 0.22 * inch
            y_position -= 0.3 * inch

        # Job info header
        y_position -= 0.6 * inch
        c.setFillColor(COLOR_VERY_LIGHT_GRAY)
        c.rect(margin - 0.1 * inch, y_position,
               page_width - 2 * margin + 0.2 * inch,
               0.4 * inch, fill=1, stroke=0)
        c.setFillColor(COLOR_ACCENT)
        c.setFont(FONT_BODY_BOLD, 14)
        c.drawString(margin + 0.1 * inch,
                     y_position + 0.12 * inch, info_heading)
        y_position -= 0.3 * inch

        # Job info table (vertical)
        if job_info:
            table_data = [[l, v] for l, v in job_info]
            table = Table(table_data,
                          colWidths=[2.2 * inch, 4 * inch])
            table.setStyle(TableStyle([
                ('FONT', (0, 0), (0, -1), FONT_BODY_BOLD, 10),
                ('FONT', (1, 0), (1, -1), FONT_BODY, 10),
                ('TEXTCOLOR', (0, 0), (-1, -1), COLOR_DARK_GRAY),
                ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('LINEBELOW', (0, 0), (-1, -2), 0.5,
                 COLOR_VERY_LIGHT_GRAY),
                ('TOPPADDING', (0, 0), (-1, 0), 4),
                ('TOPPADDING', (0, 1), (-1, -1), 8),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
                ('LEFTPADDING', (0, 0), (0, -1), 0),
                ('RIGHTPADDING', (1, 0), (1, -1), 0),
            ]))
            tw, th = table.wrapOn(c, page_width, page_height)
            table.drawOn(c, margin, y_position - th)
            y_position -= th
            c.setStrokeColor(COLOR_LIGHT_GRAY)
            c.setLineWidth(1)
            c.line(margin - 0.1 * inch, y_position,
                   page_width - margin + 0.1 * inch, y_position)

        # Prepared By (centered)
        if company_name:
            y_position -= 1.4 * inch
            c.setFillColor(COLOR_MEDIUM_GRAY)
            c.setFont(FONT_BODY, 10)
            c.drawCentredString(page_width / 2, y_position,
                                prepared_label)
            y_position -= 0.3 * inch
            c.setFillColor(COLOR_ACCENT)
            c.setFont(FONT_TITLE, 13)
            c.drawCentredString(page_width / 2, y_position,
                                company_name)

    # ─────────────────────────────────────────────────────
    # Variant B: formal / left-aligned / two-column info
    # ─────────────────────────────────────────────────────
    elif template_variant == "b":
        y_position = page_height - margin - 0.5 * inch

        # Logo (top-right)
        if company_data and company_data.get('logo'):
            _draw_logo(page_width - margin - 1.8 * inch,
                       y_position - 0.6 * inch, max_w=1.8 * inch)

        # Title (left-aligned, large)
        c.setFillColor(COLOR_ACCENT)
        c.setFont(FONT_TITLE, TITLE_SIZE)
        c.drawString(margin, y_position, title)
        y_position -= 0.3 * inch

        # Double line
        c.setStrokeColor(COLOR_MEDIUM_GRAY)
        c.setLineWidth(0.5)
        c.line(margin, y_position, page_width - margin, y_position)
        c.line(margin, y_position - 3,
               page_width - margin, y_position - 3)
        y_position -= 0.7 * inch

        # Description (left-aligned)
        if description:
            c.setFillColor(COLOR_DARK_GRAY)
            c.setFont(FONT_BODY, 11)
            for line in _wrap_lines(description):
                if line:
                    c.drawString(margin, y_position, line)
                y_position -= 0.22 * inch
            y_position -= 0.3 * inch

        # Job info heading
        y_position -= 0.3 * inch
        c.setFillColor(COLOR_ACCENT)
        c.setFont(FONT_BODY_BOLD, 13)
        c.drawString(margin, y_position, info_heading)
        y_position -= 0.08 * inch
        c.setStrokeColor(COLOR_ACCENT)
        c.setLineWidth(0.8)
        c.line(margin, y_position,
               margin + 2.5 * inch, y_position)
        y_position -= 0.25 * inch

        # Two-column job info — draw as label/value pairs stacked vertically per column
        if job_info:
            # Split into two columns
            mid = (len(job_info) + 1) // 2
            col1 = job_info[:mid]
            col2 = job_info[mid:]

            # Use Paragraph for automatic text wrapping (Courier is wide)
            label_style = ParagraphStyle(
                'info_label_b', fontName=FONT_BODY_BOLD, fontSize=9,
                textColor=COLOR_DARK_GRAY, leading=12,
            )
            value_style = ParagraphStyle(
                'info_value_b', fontName=FONT_BODY, fontSize=10,
                textColor=COLOR_DARK_GRAY, leading=13,
            )

            max_rows = max(len(col1), len(col2))
            table_data = []
            content_width = page_width - 2 * margin
            col_gap = 0.3 * inch
            half_width = (content_width - col_gap) / 2
            label_w = half_width * 0.42
            value_w = half_width * 0.58

            for i in range(max_rows):
                row = []
                if i < len(col1):
                    row.append(Paragraph(col1[i][0], label_style))
                    row.append(Paragraph(col1[i][1], value_style))
                else:
                    row += ['', '']
                if i < len(col2):
                    row.append(Paragraph(col2[i][0], label_style))
                    row.append(Paragraph(col2[i][1], value_style))
                else:
                    row += ['', '']
                table_data.append(row)

            table = Table(table_data, colWidths=[
                label_w, value_w, label_w, value_w,
            ], spaceBefore=0, spaceAfter=0)
            table.setStyle(TableStyle([
                ('TEXTCOLOR', (0, 0), (-1, -1), COLOR_DARK_GRAY),
                ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
                ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                ('TOPPADDING', (0, 0), (-1, -1), 5),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
                ('LEFTPADDING', (0, 0), (-1, -1), 0),
                ('LEFTPADDING', (2, 0), (2, -1), col_gap),
                ('LINEBELOW', (0, 0), (1, -1), 0.3,
                 COLOR_VERY_LIGHT_GRAY),
                ('LINEBELOW', (2, 0), (3, -1), 0.3,
                 COLOR_VERY_LIGHT_GRAY),
            ]))
            tw, th = table.wrapOn(c, content_width, page_height)
            table.drawOn(c, margin, y_position - th)
            y_position -= th + 0.2 * inch

        # Prepared By (bottom-left block)
        if company_name:
            by = 1.5 * inch
            c.setStrokeColor(COLOR_LIGHT_GRAY)
            c.setLineWidth(0.5)
            c.line(margin, by + 0.4 * inch,
                   margin + 3 * inch, by + 0.4 * inch)
            c.setFillColor(COLOR_MEDIUM_GRAY)
            c.setFont(FONT_BODY, 9)
            c.drawString(margin, by + 0.5 * inch, prepared_label)
            c.setFillColor(COLOR_ACCENT)
            c.setFont(FONT_BODY_BOLD, 12)
            c.drawString(margin, by + 0.15 * inch, company_name)

    # ─────────────────────────────────────────────────────
    # Variant C: modern / blue accent / card info
    # ─────────────────────────────────────────────────────
    elif template_variant == "c":
        # Full-width accent bar at top
        c.setFillColor(COLOR_ACCENT)
        c.rect(0, page_height - 0.35 * inch,
               page_width, 0.35 * inch, fill=1, stroke=0)

        y_position = page_height - 0.35 * inch - margin

        # Logo + company name on same line (top-left)
        logo_offset = 0
        if company_data and company_data.get('logo'):
            res = _draw_logo(margin, y_position - 0.5 * inch,
                             max_w=1.2 * inch)
            if res:
                logo_offset = res[0] + 0.15 * inch

        if company_name:
            c.setFillColor(COLOR_DARK_GRAY)
            c.setFont(FONT_BODY, 10)
            c.drawString(margin + logo_offset,
                         y_position - 0.2 * inch,
                         f"{prepared_label}:")
            c.setFont(FONT_BODY_BOLD, 12)
            c.drawString(margin + logo_offset,
                         y_position - 0.4 * inch, company_name)

        y_position -= 0.9 * inch

        # Title (left-aligned, large)
        c.setFillColor(COLOR_ACCENT)
        c.setFont(FONT_TITLE, TITLE_SIZE)
        c.drawString(margin, y_position, title)
        y_position -= 0.15 * inch

        # Thick accent line
        c.setStrokeColor(COLOR_ACCENT)
        c.setLineWidth(3)
        c.line(margin, y_position,
               page_width - margin, y_position)
        y_position -= 0.6 * inch

        # Description (left-aligned)
        if description:
            c.setFillColor(COLOR_DARK_GRAY)
            c.setFont(FONT_BODY, 11)
            for line in _wrap_lines(description):
                if line:
                    c.drawString(margin, y_position, line)
                y_position -= 0.22 * inch
            y_position -= 0.2 * inch

        # Job info as "cards" with left accent bar
        y_position -= 0.3 * inch
        c.setFillColor(COLOR_ACCENT)
        c.setFont(FONT_BODY_BOLD, 13)
        c.drawString(margin + 0.15 * inch, y_position, info_heading)
        y_position -= 0.3 * inch

        if job_info:
            card_h = 0.45 * inch
            for label, value in job_info:
                # Card background
                c.setFillColor(COLOR_VERY_LIGHT_GRAY)
                c.rect(margin, y_position - 0.05 * inch,
                       page_width - 2 * margin, card_h,
                       fill=1, stroke=0)
                # Left accent bar
                c.setFillColor(COLOR_ACCENT)
                c.rect(margin, y_position - 0.05 * inch,
                       4, card_h, fill=1, stroke=0)
                # Label
                c.setFillColor(COLOR_MEDIUM_GRAY)
                c.setFont(FONT_BODY, 8)
                c.drawString(margin + 0.15 * inch,
                             y_position + 0.22 * inch, label)
                # Value
                c.setFillColor(COLOR_DARK_GRAY)
                c.setFont(FONT_BODY_BOLD, 11)
                c.drawString(margin + 0.15 * inch,
                             y_position + 0.04 * inch, value)
                y_position -= card_h + 0.08 * inch

    # Cover page footer
    _fdate_label = style.get(
        "footer_date_label", "Report Generated"
    )
    footer_y = 0.8 * inch
    ft_mode = style.get("footer_style", "center")

    if ft_mode == "full_bar":
        c.setFillColor(COLOR_ACCENT)
        c.rect(0, footer_y - 0.1 * inch,
               page_width, 0.35 * inch,
               fill=1, stroke=0)
        c.setFillColor(colors.white)
        c.setFont(FONT_BODY, 9)
        c.drawCentredString(
            page_width / 2, footer_y - 0.02 * inch,
            f"{_fdate_label}: {report_date_formatted}")
    elif ft_mode == "split":
        c.setStrokeColor(COLOR_ACCENT)
        c.setLineWidth(1)
        c.line(margin, footer_y,
               page_width - margin, footer_y)
        c.setFillColor(COLOR_DARK_GRAY)
        c.setFont(FONT_BODY, 9)
        c.drawString(
            margin, 0.4 * inch,
            f"{_fdate_label}: {report_date_formatted}")
    else:
        c.setStrokeColor(COLOR_LIGHT_GRAY)
        c.setLineWidth(0.5)
        c.line(margin, footer_y,
               page_width - margin, footer_y)
        c.setFillColor(COLOR_MEDIUM_GRAY)
        c.setFont(FONT_BODY, 9)
        c.drawCentredString(
            page_width / 2, 0.4 * inch,
            f"{_fdate_label}: {report_date_formatted}")

    c.save()
    cover_buffer.seek(0)

    # Add cover page to writer
    writer.append(cover_buffer)
    cover_buffer.close()

    # ===== PHOTO SECTIONS =====
    # Create photo lookup dictionary
    photo_dict = {photo['id']: photo for photo in photos}

    # Photos per page layout mapping
    photos_per_page_map = {
        'single': 1,
        'two': 2,
        'three': 3,
        'four': 4,
        'six': 6
    }

    # Grid layouts (rows, cols)
    grid_layouts = {
        'single': (1, 1),
        'two': (2, 1),
        'three': (3, 1),
        'four': (2, 2),
        'six': (3, 2)
    }

    total_pages = 1  # Start at 1 for cover page

    # Build page metadata only; download originals one at a time when needed.
    page_jobs = []
    for section_data in config.get('sections', []):
        section_title = section_data.get('title', 'Section')
        section_summary = section_data.get('summary', '')
        section_date = section_data.get('section_date')
        layout = section_data.get('layout', 'four')
        max_photos = photos_per_page_map.get(layout, 4)
        rows, cols = grid_layouts.get(layout, (2, 2))

        # Collect photo METADATA only for this section — do NOT download
        # yet. Downloading every photo in the section up front (sometimes
        # 20-30+ full-resolution originals) spikes memory/disk before a
        # single page is even drawn.
        section_photos = []
        for photo_meta in section_data.get('photos', []):
            photo_id = photo_meta.get('photo_id')
            if photo_id not in photo_dict:
                continue

            photo = photo_dict[photo_id]
            file_path_str = photo.get('file_path', '')
            if not file_path_str:
                continue

            photo_storage = photo.get('storage_provider', '') or storage_provider
            photo_storage = (photo_storage or 'local').lower()

            if photo_storage == 'local' and not Path(file_path_str).exists():
                logger.warning(f"Local file not found: {file_path_str}")
                continue

            # Location tag: a per-report override (photo_meta.location_override)
            # takes precedence over the photo's own level/room tag.
            _location_text = photo_meta.get('location_override') or ' – '.join(
                filter(None, [photo.get('location_level'), photo.get('location_room')])
            )
            _show_location = show_photo_locations and photo_meta.get('show_location', True)

            section_photos.append({
                'storage_path': file_path_str,
                'storage_provider': photo_storage,
                'caption': photo_meta.get('caption', ''),
                'captured_date': photo.get('captured_date'),
                'show_date': show_photo_dates and photo_meta.get('show_date', True),
                'location_text': _location_text if _show_location else '',
            })

        if not section_photos:
            logger.warning(f"No photos found for section: {section_title}")
            continue

        for page_num, i in enumerate(range(0, len(section_photos), max_photos), start=1):
            page_jobs.append({
                'section_title': section_title,
                'section_summary': section_summary,
                'section_date': section_date,
                'layout': layout,
                'rows': rows,
                'cols': cols,
                'page_num': page_num,
                'page_photo_meta': section_photos[i:i + max_photos],
            })

    def _download_page_photos(page_photo_meta):
        page_photos = []
        for pm in page_photo_meta:
            path = pm['storage_path']
            if pm['storage_provider'] != 'local':
                cache_path = _photo_cache_path(pm['storage_provider'], path)
                if not cache_path.exists():
                    from app.common.utils.storage_helpers import download_from_storage
                    photo_data = download_from_storage(
                        path, pm['storage_provider'], max_bytes=20 * MIB,
                    )
                    cache_path.write_bytes(photo_data)
                    del photo_data
                path = str(cache_path)
            page_photos.append({**pm, 'file_path': path, 'is_temp': False})
        return page_photos

    try:
        for job_idx, page_job in enumerate(page_jobs):
            section_title = page_job['section_title']
            section_summary = page_job['section_summary']
            section_date = page_job.get('section_date')
            layout = page_job['layout']
            rows, cols = page_job['rows'], page_job['cols']
            page_num = page_job['page_num']

            if page_num == 1:
                logger.info(f"Processing section: {section_title} (layout: {layout})")
                _log_rss(f"section start: {section_title}")

            require_memory()
            page_photos = _download_page_photos(page_job['page_photo_meta'])
            _photo_download_count += len(page_photos)

            page_buffer = io.BytesIO()
            c = pdf_canvas.Canvas(page_buffer, pagesize=letter)

            # Simple header with section name (small, top)
            header_height = 0.3 * inch

            # Only show section header with description on first page of each section
            if page_num == 1:
                sh_mode = style.get(
                    "section_header_mode", "underline"
                )
                title_y = page_height - margin - 0.25 * inch

                if sh_mode == "filled_box":
                    # ── Filled box behind title ──
                    bg = style.get("section_header_bg")
                    if bg:
                        c.setFillColor(colors.HexColor(bg))
                    else:
                        c.setFillColor(COLOR_VERY_LIGHT_GRAY)
                    c.rect(
                        margin - 0.1 * inch,
                        page_height - margin - 0.4 * inch,
                        page_width - 2 * margin + 0.2 * inch,
                        0.4 * inch, fill=1, stroke=0,
                    )
                    c.setFillColor(COLOR_ACCENT)
                    c.setFont(FONT_TITLE, SECTION_TITLE_SIZE)
                    c.drawString(
                        margin + 0.1 * inch, title_y,
                        section_title,
                    )
                elif sh_mode == "left_bar":
                    # ── Left accent bar + title ──
                    c.setFillColor(COLOR_ACCENT)
                    c.rect(
                        margin - 0.05 * inch,
                        title_y - 0.05 * inch,
                        4, 0.25 * inch,
                        fill=1, stroke=0,
                    )
                    c.setFont(FONT_TITLE, SECTION_TITLE_SIZE)
                    c.drawString(
                        margin + 0.15 * inch, title_y,
                        section_title,
                    )
                else:
                    # ── Default: underline ──
                    c.setFillColor(COLOR_ACCENT)
                    c.setFont(FONT_TITLE, SECTION_TITLE_SIZE)
                    c.drawString(margin, title_y, section_title)

                # Section date, right-aligned on the title baseline. Uses the
                # same format_date as the per-photo overlay so both read
                # identically ("September 01, 2026").
                if section_date:
                    _section_date_str = format_date(section_date)
                    if _section_date_str:
                        c.setFillColor(COLOR_DARK_GRAY)
                        c.setFont(FONT_BODY, 10)
                        _sd_x = page_width - margin
                        if sh_mode == "filled_box":
                            _sd_x -= 0.1 * inch
                        c.drawRightString(
                            _sd_x, title_y, _section_date_str
                        )

                # Section description
                if section_summary:
                    c.setFillColor(COLOR_DARK_GRAY)
                    c.setFont(FONT_BODY, 10)
                    summary_lines = _wrap_lines(
                        section_summary, max_chars=100
                    )
                    y_pos = page_height - margin - 0.65 * inch
                    # Cap the summary so a long one can't grow the header
                    # into the photo grid below (header_height feeds
                    # content_height / photo y further down). 6 lines costs
                    # at most an extra 0.45" of header vs the old 3-line cap,
                    # which every layout incl. 'six' still has room for.
                    # Anything beyond the cap is ellipsized rather than
                    # silently dropped.
                    MAX_SUMMARY_LINES = 6
                    visible_lines = summary_lines[:MAX_SUMMARY_LINES]
                    if len(summary_lines) > MAX_SUMMARY_LINES and visible_lines:
                        visible_lines[-1] = visible_lines[-1].rstrip() + '...'
                    for line in visible_lines:
                        if line:
                            c.drawString(margin, y_pos, line)
                        y_pos -= 0.15 * inch

                    separator_y = y_pos - 0.1 * inch
                    c.setStrokeColor(COLOR_LIGHT_GRAY)
                    c.setLineWidth(0.5)
                    c.line(margin, separator_y,
                           page_width - margin, separator_y)
                    header_height = page_height - separator_y
                else:
                    sep_y = page_height - margin - 0.35 * inch
                    c.setStrokeColor(COLOR_LIGHT_GRAY)
                    c.setLineWidth(0.5)
                    c.line(margin, sep_y,
                           page_width - margin, sep_y)
                    header_height = 0.5 * inch
            else:
                # Continuation pages: section name with divider
                c.setFillColor(COLOR_DARK_GRAY)
                c.setFont(FONT_BODY_BOLD, 11)
                c.drawString(margin, page_height - margin - 0.25 * inch, section_title)

                # Add divider line below section name
                c.setStrokeColor(COLOR_LIGHT_GRAY)
                c.setLineWidth(0.5)
                divider_y = page_height - margin - 0.35 * inch
                c.line(margin, divider_y, page_width - margin, divider_y)

                # Calculate header height same as first page: from top to divider
                header_height = page_height - divider_y

            # Calculate photo grid dimensions
            # Minimize reserved space to maximize photo area
            footer_reserve = 0.7 * inch  # Reduced footer reserve
            content_height = page_height - header_height - margin - footer_reserve
            content_width = page_width - 2 * margin

            # Minimal horizontal gap for wider photos
            h_gap = 0.1 * inch  # Reduced gap between columns
            photo_width = (content_width - h_gap * (cols - 1)) / cols  # Full width minus gaps
            photo_height = content_height / rows - 0.15 * inch  # Reduced vertical gap for more height per photo

            # Space one photo gets, minus the strip reserved for its caption.
            # Used both to size the drawn image and to budget its pixels.
            caption_reserve = 0.35 * inch
            available_photo_height = photo_height - caption_reserve

            # Draw photos in grid
            for idx, photo_item in enumerate(page_photos):
                row = idx // cols
                col = idx % cols

                # Calculate position with minimal horizontal gap
                x = margin + col * (photo_width + h_gap)
                # Tighter vertical spacing
                y = page_height - header_height - 0.15 * inch - (row + 1) * (photo_height + 0.25 * inch)

                # Draw photo with caption below and date overlay at bottom-right
                img = None
                try:
                    img = Image.open(photo_item['file_path'])
                    source_format = (img.format or '').upper()
                    # PNG getexif() can trigger a full decode, so check before it.
                    if source_format not in ('JPEG', 'MPO'):
                        if img.width * img.height > 16_000_000:
                            raise DocumentResourceError('Photo resolution is too large. Resize this photo before generating the report.')
                        require_memory(max(32 * MIB, img.width * img.height * 12))

                    # Pixel budget for THIS photo. Image.open() reads only
                    # the header, so the dimensions are known before any
                    # decode: work out how big it will actually be drawn
                    # (same fit-to-cell maths as below, aspect ratio is
                    # preserved by thumbnail()) and keep only enough pixels
                    # to hit TARGET_DPI at that size. On a 2x2 grid that is
                    # ~1150px; the old flat 2400px cap was ~630dpi there,
                    # i.e. four times the pixels a screen can show and
                    # twice what a printer can.
                    # EXIF orientations 5-8 swap width/height once
                    # exif_transpose() runs below, so budget against the
                    # displayed orientation.
                    disp_w, disp_h = img.width, img.height
                    if img.getexif().get(0x0112) in (5, 6, 7, 8):
                        disp_w, disp_h = disp_h, disp_w
                    fit_scale = min(
                        photo_width / disp_w,
                        available_photo_height / disp_h,
                    )
                    drawn_longest_inches = (
                        max(disp_w, disp_h) * fit_scale / inch
                    )
                    max_px = max(
                        800,
                        min(
                            MAX_DECODE_SIZE,
                            int(drawn_longest_inches * TARGET_DPI),
                        ),
                    )

                    # Use draft mode to decode oversized JPEGs at a reduced
                    # resolution directly (avoids fully decoding a huge
                    # original into memory before we downscale it).
                    original_size = img.size
                    orientation = img.getexif().get(0x0112, 1)
                    if img.width > max_px or img.height > max_px:
                        img.draft('RGB', (max_px, max_px))
                    if img.width * img.height > 16_000_000:
                        raise DocumentResourceError('Photo resolution is too large. Resize this photo before generating the report.')
                    require_memory(max(32 * MIB, img.width * img.height * 12))
                    # Apply EXIF orientation (phone/CompanyCam photos are
                    # frequently stored with the sensor's raw landscape
                    # buffer plus a rotate-90 EXIF tag). Without this,
                    # width/height and the pixel data itself stay in the
                    # unrotated orientation, producing a squashed/rotated
                    # image once placed into the aspect-ratio-preserving
                    # slot below.
                    source_img = img
                    img = ImageOps.exif_transpose(source_img)
                    if img is not source_img:
                        source_img.close()
                    was_transposed = orientation != 1
                    was_downscaled = img.size != original_size
                    if img.width > max_px or img.height > max_px:
                        img.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)
                        was_downscaled = True

                    # Apply compression if enabled (resize and reduce quality)
                    actual_photo_path = photo_item['file_path']
                    if compress and IMAGE_MAX_SIZE:
                        original_size = f"{img.width}x{img.height}"
                        # Resize if image is larger than max size
                        if img.width > IMAGE_MAX_SIZE or img.height > IMAGE_MAX_SIZE:
                            img.thumbnail((IMAGE_MAX_SIZE, IMAGE_MAX_SIZE), Image.Resampling.LANCZOS)
                            logger.debug(f"Resized image from {original_size} to {img.width}x{img.height}")

                        # Save compressed image to temp file with aggressive compression
                        compressed_temp = tempfile.NamedTemporaryFile(delete=False, suffix='.jpg')
                        # Convert to RGB if necessary (for PNG with alpha)
                        if img.mode in ('RGBA', 'P'):
                            img = img.convert('RGB')
                        # subsampling='4:2:0' for maximum compression
                        img.save(compressed_temp.name, format='JPEG', quality=IMAGE_QUALITY, optimize=True, subsampling='4:2:0')
                        compressed_temp.close()
                        actual_photo_path = compressed_temp.name
                        temp_files.append(compressed_temp.name)
                    elif was_downscaled or was_transposed or source_format != 'JPEG':
                        # Not compressing, but this photo still can't go in
                        # as-is: it exceeded the dpi budget above, its EXIF
                        # orientation required rotating the pixel data (the
                        # on-disk original no longer matches img_width/
                        # img_height below), or it isn't a JPEG. ReportLab
                        # embeds a JPEG file byte-for-byte but has to
                        # re-encode anything else losslessly (a PNG photo
                        # becomes tens of MB), so write out a JPEG copy.
                        downscale_temp = tempfile.NamedTemporaryFile(delete=False, suffix='.jpg')
                        save_img = img.convert('RGB') if img.mode in ('RGBA', 'P') else img
                        save_img.save(downscale_temp.name, format='JPEG', quality=IMAGE_QUALITY, optimize=True)
                        downscale_temp.close()
                        actual_photo_path = downscale_temp.name
                        temp_files.append(downscale_temp.name)

                    img_width, img_height = img.size
                    img.close()
                    img = None

                    # All photos use full cell width for maximum size
                    # This ensures portrait and landscape photos have the same width
                    # (caption_reserve / available_photo_height come from the
                    # per-page block above, where they also drive the dpi budget)
                    target_photo_width = photo_width

                    # Calculate scaling to fit within available space while maintaining aspect ratio
                    width_scale = target_photo_width / img_width
                    height_scale = available_photo_height / img_height
                    scale = min(width_scale, height_scale)  # Use smaller scale to fit both dimensions

                    # Calculate actual scaled dimensions (preserves aspect ratio)
                    scaled_width = img_width * scale
                    scaled_height = img_height * scale

                    # Center image horizontally within cell, position at top of available space
                    img_x = x + (photo_width - scaled_width) / 2
                    img_y = y + caption_reserve + (available_photo_height - scaled_height) / 2

                    c.drawImage(
                        actual_photo_path,
                        img_x, img_y,
                        width=scaled_width,
                        height=scaled_height,
                        preserveAspectRatio=True,
                        mask='auto'
                    )

                    # Draw date overlay at bottom-right of image
                    if photo_item.get('show_date') and photo_item.get('captured_date'):
                        date_str = format_date(photo_item['captured_date'])
                        _dp = style.get("photo_date_prefix", "Captured")
                        date_text = f"{_dp}: {date_str}"

                        # Date overlay styling
                        c.setFont(FONT_BODY, 7)
                        date_text_width = c.stringWidth(date_text, FONT_BODY, 7)

                        # Position at bottom-right corner of actual image
                        date_padding = 4  # padding in points
                        date_bg_width = date_text_width + date_padding * 2
                        date_bg_height = 12  # height in points

                        date_x = img_x + scaled_width - date_bg_width - 3
                        date_y = img_y + 3  # 3 points from bottom of image

                        # Draw semi-transparent dark background
                        c.setFillColor(colors.Color(0, 0, 0, alpha=0.6))
                        c.rect(date_x, date_y, date_bg_width, date_bg_height, fill=1, stroke=0)

                        # Draw date text in white
                        c.setFillColor(COLOR_WHITE)
                        c.drawString(date_x + date_padding, date_y + 3, date_text)

                    # Caption below image (centered under the image)
                    # Skip filename-like captions (UUIDs, raw filenames)
                    caption_text = photo_item.get('caption', '') or photo_item.get('description', '')
                    if caption_text:
                        import re
                        _is_filename = bool(re.match(
                            r'^[0-9a-fA-F\-]{20,}\.\w{2,4}$', caption_text.strip()
                        )) or bool(re.match(
                            r'^.+\.(jpg|jpeg|png|gif|bmp|webp|tiff?)$', caption_text.strip(), re.IGNORECASE
                        ))
                        if _is_filename:
                            caption_text = ''

                    location_text = photo_item.get('location_text', '')
                    if location_text:
                        caption_text = f"{caption_text} ({location_text})" if caption_text else location_text

                    if caption_text:
                        c.setFillColor(colors.HexColor(style["color_black"]))
                        c.setFont(FONT_BODY, 8)

                        # Calculate caption area
                        caption_y = y + caption_reserve - 0.12 * inch
                        line_height = 0.12 * inch
                        max_caption_width = scaled_width + 0.3 * inch  # Slightly wider than image

                        # Wrap text to fit
                        words = caption_text.split()
                        lines = []
                        current_line = []
                        for word in words:
                            current_line.append(word)
                            test_line = ' '.join(current_line)
                            # Estimate text width (approx 5 points per char at 8pt)
                            if len(test_line) * 5 > max_caption_width * 72 / inch:
                                if len(current_line) > 1:
                                    current_line.pop()
                                    lines.append(' '.join(current_line))
                                    current_line = [word]
                                else:
                                    lines.append(word)
                                    current_line = []
                        if current_line:
                            lines.append(' '.join(current_line))

                        # Draw caption lines (max 2 lines), centered under image
                        for line in lines[:2]:
                            line_width = c.stringWidth(line, FONT_BODY, 8)
                            line_x = img_x + (scaled_width - line_width) / 2
                            c.drawString(line_x, caption_y, line)
                            caption_y -= line_height

                except DocumentResourceError:
                    raise
                except Exception as e:
                    logger.error(f"Failed to draw photo: {e}")
                    # Draw professional placeholder
                    c.setStrokeColor(COLOR_LIGHT_GRAY)
                    c.setFillColor(COLOR_VERY_LIGHT_GRAY)
                    c.rect(x, y + 0.3 * inch, photo_width, photo_height - 0.3 * inch, fill=1)
                    c.setFillColor(COLOR_MEDIUM_GRAY)
                    c.setFont(FONT_BODY, 10)
                    c.drawCentredString(x + photo_width / 2, y + photo_height / 2, "Image not available")
                    c.setFillColor(colors.HexColor(style["color_black"]))
                finally:
                    if img is not None:
                        try:
                            img.close()
                        except Exception:
                            pass
                    # Release this photo's downloaded temp file immediately
                    # (never the original local-storage file — is_temp
                    # guards that). Photos are now downloaded per-page
                    # rather than per-section, so at most one page's worth
                    # of temp files exist at a time.
                    if photo_item.get('is_temp'):
                        photo_temp_path = photo_item['file_path']
                        try:
                            import os
                            os.unlink(photo_temp_path)
                        except Exception:
                            pass
                        if photo_temp_path in temp_files:
                            temp_files.remove(photo_temp_path)

            # Page footer — variant layout
            total_pages += 1
            ft_mode = style.get("footer_style", "center")
            footer_y = 0.65 * inch
            footer_text_y = 0.4 * inch
            prop_addr = job_data.get('property_address', '')

            if ft_mode == "full_bar":
                # ── Full accent bar + 3 columns ──
                c.setFillColor(COLOR_ACCENT)
                c.rect(0, footer_y - 0.05 * inch,
                       page_width, 0.35 * inch,
                       fill=1, stroke=0)
                c.setFillColor(colors.white)
                c.setFont(FONT_BODY, 8)
                c.drawString(margin, footer_text_y,
                             f"Page {total_pages}")
                c.drawCentredString(
                    page_width / 2, footer_text_y,
                    section_title)
                c.drawRightString(
                    page_width - margin, footer_text_y,
                    prop_addr)
            elif ft_mode == "split":
                # ── Split: page left, address right, no center ──
                c.setStrokeColor(COLOR_ACCENT)
                c.setLineWidth(1)
                c.line(margin, footer_y,
                       page_width - margin, footer_y)
                c.setFillColor(COLOR_DARK_GRAY)
                c.setFont(FONT_BODY, 8)
                c.drawString(
                    margin, footer_text_y,
                    f"Page {total_pages} — {section_title}")
                c.setFont(FONT_BODY, 8)
                c.drawRightString(
                    page_width - margin, footer_text_y,
                    prop_addr)
            else:
                # ── Default center ──
                c.setStrokeColor(COLOR_LIGHT_GRAY)
                c.setLineWidth(0.5)
                c.line(margin, footer_y,
                       page_width - margin, footer_y)
                c.setFillColor(COLOR_MEDIUM_GRAY)
                c.setFont(FONT_BODY, 8)
                c.drawString(
                    margin, footer_text_y,
                    f"Page {total_pages}")
                c.drawCentredString(
                    page_width / 2, footer_text_y,
                    section_title)
                c.drawRightString(
                    page_width - margin, footer_text_y,
                    prop_addr)

            c.save()
            page_buffer.seek(0)

            # Add page to writer
            writer.append(page_buffer)
            page_buffer.close()
            release_memory()
    finally:
        for temp_file_path in temp_files:
            try:
                Path(temp_file_path).unlink(missing_ok=True)
            except OSError:
                logger.warning("Failed to remove report temporary file %s", temp_file_path)
        temp_files.clear()

    _log_rss(f"all {total_pages} pages saved to disk")

    logger.info(f"Report PDF generated successfully: {output_path} ({total_pages} pages)")
    return str(output_path)


@document_job
def generate_completion_report_pdf(
    work_order_data: Dict[str, Any],
    photos: List[Dict[str, Any]],
    output_path: str,
    company_data: Optional[Dict[str, Any]] = None,
    client_data: Optional[Dict[str, Any]] = None,
    claim_data: Optional[Dict[str, Any]] = None,
    title: str = "Completion Photo Report",
    description: Optional[str] = None,
    report_date: Optional[str] = None,
    compress: bool = False,
) -> str:
    """
    Generate Completion Photo Report PDF using ReportLab.

    Creates a professional report with:
    - Cover page with company/client/claim/work order information
    - Photo pages with grid layout and captions
    - Page footers with numbers and generation date

    Args:
        work_order_data: Work order dict (work_order_number, job_site_address, etc.)
        photos: List of photo dicts [{file_path, filename, caption, category}]
        output_path: Path to save the PDF
        company_data: Company info (name, logo, address, phone, email)
        client_data: Client info (display_name, address, phone, email)
        claim_data: Claim info (claim_number, insurance_company, policy_number, etc.)
        title: Report title for cover page
        description: Optional cover page description
        report_date: Custom report date (YYYY-MM-DD)
        compress: If True, compress images for smaller file size

    Returns:
        Path to the generated PDF
    """
    _ensure_pypdf()
    if not PYPDF_AVAILABLE:
        raise RuntimeError("pypdf and reportlab are required for PDF generation")

    import io
    import logging
    import tempfile
    from datetime import datetime
    from pathlib import Path

    from PIL import Image
    from pypdf import PdfReader, PdfWriter
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.units import inch
    from reportlab.pdfgen import canvas as pdf_canvas
    from reportlab.platypus import Table, TableStyle

    logger = logging.getLogger(__name__)
    logger.info(f"Generating completion report for WO {work_order_data.get('work_order_number', 'unknown')} (compress={compress})")

    style = _get_report_style("a")

    if compress:
        IMAGE_QUALITY = 50
        IMAGE_MAX_SIZE = 1200
    else:
        # As in the water mitigation report: 85 looks the same as 95 at any
        # viewing size for a third of the bytes, and an original phone photo
        # is never embedded as-is.
        IMAGE_QUALITY = 85
        IMAGE_MAX_SIZE = GRID_PHOTO_PX

    page_width, page_height = letter
    margin = 0.4 * inch

    COLOR_ACCENT = colors.HexColor(style["color_accent"])
    COLOR_BLACK = colors.HexColor(style["color_black"])
    COLOR_DARK_GRAY = colors.HexColor(style["color_dark"])
    COLOR_MEDIUM_GRAY = colors.HexColor(style["color_medium"])
    COLOR_LIGHT_GRAY = colors.HexColor(style["color_light"])
    COLOR_VERY_LIGHT_GRAY = colors.HexColor(style["color_very_light"])
    COLOR_WHITE = colors.white

    FONT_TITLE = style["font_title"]
    FONT_BODY = style["font_body"]
    FONT_BODY_BOLD = style["font_body_bold"]
    TITLE_SIZE = style["title_size"]

    # Pages go to disk as they are made, not all held until the end.
    output = DiskPDFWriter(output_path)
    temp_files = []

    def format_date(date_value):
        if not date_value:
            return ""
        try:
            if isinstance(date_value, str):
                dt = datetime.fromisoformat(date_value.replace('Z', '+00:00'))
            else:
                dt = date_value
            return safe_strftime(dt, "%B %d, %Y")
        except Exception:
            return str(date_value)

    if report_date:
        try:
            custom_date = datetime.fromisoformat(report_date.replace('Z', '+00:00'))
            report_date_formatted = format_date(custom_date)
        except (ValueError, AttributeError):
            report_date_formatted = format_date(datetime.now())
    else:
        report_date_formatted = format_date(datetime.now())

    # ===== COVER PAGE =====
    cover_buffer = io.BytesIO()
    c = pdf_canvas.Canvas(cover_buffer, pagesize=letter)

    def _draw_logo(lx, ly, max_w=2.5 * inch):
        if not (company_data and company_data.get('logo')):
            return None
        logo_value = company_data['logo']
        try:
            if logo_value.startswith('data:'):
                import base64
                _, encoded = logo_value.split(',', 1)
                logo_img = Image.open(io.BytesIO(base64.b64decode(encoded)))
            else:
                logo_path = Path(logo_value)
                if not logo_path.exists():
                    return None
                logo_img = Image.open(logo_path)
            if logo_img.mode in ('RGBA', 'P', 'LA'):
                logo_img = logo_img.convert('RGB')
            lw, lh = logo_img.size
            if lw > max_w:
                s = max_w / lw
                lw, lh = max_w, lh * s
            else:
                lw = lw * (inch / 100)
                lh = lh * (inch / 100)
            tmp = tempfile.NamedTemporaryFile(delete=False, suffix='.jpg')
            logo_img.save(tmp.name, 'JPEG')
            c.drawImage(tmp.name, lx, ly, width=lw, height=lh)
            tmp.close()
            temp_files.append(tmp.name)
            return lw, lh
        except Exception as e:
            logger.warning(f"Failed to load company logo: {e}")
            return None

    def _wrap_lines(text, max_chars=80):
        result = []
        for para in text.split('\n'):
            para = para.strip()
            if not para:
                result.append('')
                continue
            if len(para) <= max_chars:
                result.append(para)
                continue
            words = para.split()
            cur = []
            for w in words:
                cur.append(w)
                if len(' '.join(cur)) > max_chars:
                    if len(cur) > 1:
                        cur.pop()
                        result.append(' '.join(cur))
                        cur = [w]
                    else:
                        result.append(w)
                        cur = []
            if cur:
                result.append(' '.join(cur))
        return result

    # Build job info rows from work order, client, and claim data
    wo = work_order_data or {}
    cl = client_data or {}
    cm = claim_data or {}
    company = company_data or {}

    job_info = []

    # Client info
    client_name = cl.get('display_name') or wo.get('client_name', '')
    if client_name:
        job_info.append(("Client Name:", client_name))

    # Job site address
    job_site = wo.get('job_site_address', '')
    job_city = wo.get('job_site_city', '')
    job_state = wo.get('job_site_state', '')
    job_zip = wo.get('job_site_zipcode', '')
    if job_site:
        addr_parts = [job_site]
        city_state = ', '.join(filter(None, [job_city, job_state]))
        if city_state:
            addr_parts.append(city_state)
        if job_zip:
            addr_parts[-1] = addr_parts[-1] + ' ' + job_zip
        job_info.append(("Job Site Address:", ' '.join(addr_parts) if len(addr_parts) == 1 else ', '.join(addr_parts)))

    # Work order number
    wo_number = wo.get('work_order_number', '')
    if wo_number:
        job_info.append(("Work Order #:", wo_number))

    # Insurance / Claim info
    claim_number = cm.get('claim_number') or wo.get('insurance_claim_number', '')
    if claim_number:
        job_info.append(("Claim Number:", claim_number))

    insurance_company = cm.get('insurance_company') or wo.get('insurance_company', '')
    if insurance_company:
        job_info.append(("Insurance Company:", insurance_company))

    policy_number = cm.get('policy_number') or wo.get('insurance_policy_number', '')
    if policy_number:
        job_info.append(("Policy Number:", policy_number))

    date_of_loss = cm.get('date_of_loss') or wo.get('insurance_date_of_loss', '')
    if date_of_loss:
        job_info.append(("Date of Loss:", format_date(date_of_loss)))

    adjuster = cm.get('adjuster_name') or wo.get('insurance_adjuster_name', '')
    if adjuster:
        job_info.append(("Adjuster:", adjuster))

    company_name = company.get('name', '')

    # Logo (centered)
    logo_height = 0
    logo_result = _draw_logo(0, 0, max_w=2.5 * inch)
    if logo_result:
        lw, lh = logo_result
        logo_x = (page_width - lw) / 2
        logo_y = page_height - margin - lh - 0.5 * inch
        c = pdf_canvas.Canvas(cover_buffer, pagesize=letter)
        _draw_logo(logo_x, logo_y, max_w=2.5 * inch)
        logo_height = lh + 1.2 * inch

    y_position = page_height - margin - logo_height - 0.5 * inch

    # Title (centered)
    c.setFillColor(COLOR_ACCENT)
    c.setFont(FONT_TITLE, TITLE_SIZE)
    c.drawCentredString(page_width / 2, y_position, title)
    y_position -= 0.25 * inch

    # Divider line
    c.setStrokeColor(COLOR_MEDIUM_GRAY)
    c.setLineWidth(0.5)
    lm = 2 * inch
    c.line(lm, y_position, page_width - lm, y_position)
    y_position -= 0.6 * inch

    # Description
    if description:
        c.setFillColor(COLOR_DARK_GRAY)
        c.setFont(FONT_BODY, 11)
        for line in _wrap_lines(description):
            if line:
                c.drawCentredString(page_width / 2, y_position, line)
            y_position -= 0.22 * inch
        y_position -= 0.3 * inch

    # Job info header
    y_position -= 0.4 * inch
    c.setFillColor(COLOR_VERY_LIGHT_GRAY)
    c.rect(margin - 0.1 * inch, y_position,
           page_width - 2 * margin + 0.2 * inch,
           0.4 * inch, fill=1, stroke=0)
    c.setFillColor(COLOR_ACCENT)
    c.setFont(FONT_BODY_BOLD, 14)
    c.drawString(margin + 0.1 * inch, y_position + 0.12 * inch, "PROJECT INFORMATION")
    y_position -= 0.3 * inch

    # Job info table
    if job_info:
        table_data = [[l, v] for l, v in job_info]
        table = Table(table_data, colWidths=[2.2 * inch, 4 * inch])
        table.setStyle(TableStyle([
            ('FONT', (0, 0), (0, -1), FONT_BODY_BOLD, 10),
            ('FONT', (1, 0), (1, -1), FONT_BODY, 10),
            ('TEXTCOLOR', (0, 0), (-1, -1), COLOR_DARK_GRAY),
            ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('LINEBELOW', (0, 0), (-1, -2), 0.5, COLOR_VERY_LIGHT_GRAY),
            ('TOPPADDING', (0, 0), (-1, 0), 4),
            ('TOPPADDING', (0, 1), (-1, -1), 8),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
            ('LEFTPADDING', (0, 0), (0, -1), 0),
            ('RIGHTPADDING', (1, 0), (1, -1), 0),
        ]))
        tw, th = table.wrapOn(c, page_width, page_height)
        table.drawOn(c, margin, y_position - th)
        y_position -= th
        c.setStrokeColor(COLOR_LIGHT_GRAY)
        c.setLineWidth(1)
        c.line(margin - 0.1 * inch, y_position,
               page_width - margin + 0.1 * inch, y_position)

    # Prepared By
    if company_name:
        y_position -= 1.4 * inch
        c.setFillColor(COLOR_MEDIUM_GRAY)
        c.setFont(FONT_BODY, 10)
        c.drawCentredString(page_width / 2, y_position, "PREPARED BY")
        y_position -= 0.3 * inch
        c.setFillColor(COLOR_ACCENT)
        c.setFont(FONT_TITLE, 13)
        c.drawCentredString(page_width / 2, y_position, company_name)
        # Company contact info
        y_position -= 0.25 * inch
        contact_parts = []
        if company.get('phone'):
            contact_parts.append(company['phone'])
        if company.get('email'):
            contact_parts.append(company['email'])
        if contact_parts:
            c.setFillColor(COLOR_DARK_GRAY)
            c.setFont(FONT_BODY, 9)
            c.drawCentredString(page_width / 2, y_position, ' | '.join(contact_parts))

    # Cover page footer
    footer_y = 0.65 * inch
    c.setStrokeColor(COLOR_LIGHT_GRAY)
    c.setLineWidth(0.5)
    c.line(margin, footer_y, page_width - margin, footer_y)
    c.setFillColor(COLOR_MEDIUM_GRAY)
    c.setFont(FONT_BODY, 9)
    c.drawCentredString(page_width / 2, 0.4 * inch,
                        f"Report Date: {report_date_formatted}")

    c.save()
    cover_buffer.seek(0)
    output.append(cover_buffer)

    # ===== PHOTO PAGES =====
    rows, cols = 2, 2
    max_photos_per_page = 4
    total_pages = 1
    section_title = "Completion Photos"

    job_site_display = wo.get('job_site_address', '')

    for page_start in range(0, len(photos), max_photos_per_page):
        page_photos = photos[page_start:page_start + max_photos_per_page]
        page_temp_files = []
        page_buffer = io.BytesIO()
        c = pdf_canvas.Canvas(page_buffer, pagesize=letter)

        # Header
        is_first_photo_page = (page_start == 0)
        if is_first_photo_page:
            title_y = page_height - margin - 0.25 * inch
            c.setFillColor(COLOR_ACCENT)
            c.setFont(FONT_TITLE, style["section_title_size"])
            c.drawString(margin, title_y, section_title)
            sep_y = page_height - margin - 0.35 * inch
            c.setStrokeColor(COLOR_LIGHT_GRAY)
            c.setLineWidth(0.5)
            c.line(margin, sep_y, page_width - margin, sep_y)
            header_height = 0.5 * inch
        else:
            c.setFillColor(COLOR_DARK_GRAY)
            c.setFont(FONT_BODY_BOLD, 11)
            c.drawString(margin, page_height - margin - 0.25 * inch, section_title)
            divider_y = page_height - margin - 0.35 * inch
            c.setStrokeColor(COLOR_LIGHT_GRAY)
            c.setLineWidth(0.5)
            c.line(margin, divider_y, page_width - margin, divider_y)
            header_height = page_height - divider_y

        # Photo grid
        footer_reserve = 0.7 * inch
        content_height = page_height - header_height - margin - footer_reserve
        content_width = page_width - 2 * margin
        h_gap = 0.1 * inch
        photo_width = (content_width - h_gap * (cols - 1)) / cols
        photo_height_cell = content_height / rows - 0.15 * inch

        for idx, photo_item in enumerate(page_photos):
            row = idx // cols
            col = idx % cols

            x = margin + col * (photo_width + h_gap)
            y = page_height - header_height - 0.15 * inch - (row + 1) * (photo_height_cell + 0.25 * inch)

            try:
                actual_photo_path, img_width, img_height = _photo_jpeg_file(
                    photo_item['file_path'], IMAGE_MAX_SIZE, IMAGE_QUALITY,
                )
                page_temp_files.append(actual_photo_path)
                caption_reserve = 0.35 * inch
                available_photo_height = photo_height_cell - caption_reserve

                width_scale = photo_width / img_width
                height_scale = available_photo_height / img_height
                scale = min(width_scale, height_scale)

                scaled_width = img_width * scale
                scaled_height = img_height * scale

                img_x = x + (photo_width - scaled_width) / 2
                img_y = y + caption_reserve + (available_photo_height - scaled_height) / 2

                c.drawImage(actual_photo_path, img_x, img_y,
                            width=scaled_width, height=scaled_height,
                            preserveAspectRatio=True, mask='auto')

                # Caption
                caption_text = photo_item.get('caption', '') or photo_item.get('description', '')
                if caption_text:
                    _is_filename = bool(re.match(
                        r'^[0-9a-fA-F\-]{20,}\.\w{2,4}$', caption_text.strip()
                    )) or bool(re.match(
                        r'^.+\.(jpg|jpeg|png|gif|bmp|webp|tiff?)$', caption_text.strip(), re.IGNORECASE
                    ))
                    if _is_filename:
                        caption_text = ''

                location_text = photo_item.get('location_text', '')
                if location_text:
                    caption_text = f"{caption_text} ({location_text})" if caption_text else location_text

                if caption_text:
                    c.setFillColor(COLOR_BLACK)
                    c.setFont(FONT_BODY, 8)
                    caption_y = y + caption_reserve - 0.12 * inch
                    max_caption_width = scaled_width + 0.3 * inch
                    words = caption_text.split()
                    lines = []
                    current_line = []
                    for word in words:
                        current_line.append(word)
                        test_line = ' '.join(current_line)
                        if len(test_line) * 5 > max_caption_width * 72 / inch:
                            if len(current_line) > 1:
                                current_line.pop()
                                lines.append(' '.join(current_line))
                                current_line = [word]
                            else:
                                lines.append(word)
                                current_line = []
                    if current_line:
                        lines.append(' '.join(current_line))
                    for line in lines[:2]:
                        line_width = c.stringWidth(line, FONT_BODY, 8)
                        line_x = img_x + (scaled_width - line_width) / 2
                        c.drawString(line_x, caption_y, line)
                        caption_y -= 0.12 * inch

            except DocumentResourceError:
                for temp_file_path in page_temp_files:
                    os.unlink(temp_file_path)
                raise
            except Exception as e:
                logger.error(f"Failed to draw photo: {e}")
                c.setStrokeColor(COLOR_LIGHT_GRAY)
                c.setFillColor(COLOR_VERY_LIGHT_GRAY)
                c.rect(x, y + 0.3 * inch, photo_width, photo_height_cell - 0.3 * inch, fill=1)
                c.setFillColor(COLOR_MEDIUM_GRAY)
                c.setFont(FONT_BODY, 10)
                c.drawCentredString(x + photo_width / 2, y + photo_height_cell / 2, "Image not available")

        # Page footer
        total_pages += 1
        footer_y = 0.65 * inch
        footer_text_y = 0.4 * inch
        c.setStrokeColor(COLOR_LIGHT_GRAY)
        c.setLineWidth(0.5)
        c.line(margin, footer_y, page_width - margin, footer_y)
        c.setFillColor(COLOR_MEDIUM_GRAY)
        c.setFont(FONT_BODY, 8)
        c.drawString(margin, footer_text_y, f"Page {total_pages}")
        c.drawCentredString(page_width / 2, footer_text_y, section_title)
        if job_site_display:
            c.drawRightString(page_width - margin, footer_text_y, job_site_display)

        c.save()
        page_buffer.seek(0)
        for temp_file_path in page_temp_files:
            os.unlink(temp_file_path)
        output.append(page_buffer)

    # Cleanup temp files
    for temp_file_path in temp_files:
        try:
            os.unlink(temp_file_path)
        except Exception:
            pass

    logger.info(f"Completion report PDF generated: {output_path} ({total_pages} pages)")
    return str(output_path)


@document_job
def generate_ewa_pdf(
    job_address: str,
    date_of_loss: str,
    photo_path: str,
    output_path: str,
    rotation: int = 0,
    company_code: Optional[str] = None,
    compress: bool = False,
    scan_effect: str | None = None
) -> str:
    """
    Generate EWA (Emergency Work Agreement & Authorization) PDF

    Creates a PDF with:
    1. First page: EWA template with overlaid job address and date of loss
    2. Second page: Selected photo (full page)

    Args:
        job_address: Property address to overlay on template
        date_of_loss: Date of loss in ISO format (will be formatted as "January 23, 2025")
        photo_path: Path to photo file to append as second page
        output_path: Path to save the generated PDF
        rotation: Rotation degrees for the photo (0, 90, 180, 270)
        company_code: Company code to select company-specific template (e.g., "ENTER", "BETHANY")
                     If None, uses default template (Enter Construction)
        compress: If True, compress the photo to reduce file size

    Returns:
        Path to the generated PDF

    Raises:
        RuntimeError: If pypdf or reportlab is not available
        FileNotFoundError: If template or photo file not found
    """
    _ensure_pypdf()
    if not PYPDF_AVAILABLE:
        raise RuntimeError("pypdf and reportlab are required for EWA PDF generation")

    import logging
    logger = logging.getLogger(__name__)

    # Get company-specific template configuration
    template_config = get_ewa_template_config(company_code)
    template_path = template_config["template_path"]
    logger.info(f"Using EWA template for company '{company_code or 'default'}': {template_path}")

    # Validate template exists
    if not template_path.exists():
        raise FileNotFoundError(f"EWA template not found: {template_path}")

    # Validate photo exists
    photo_path = Path(photo_path)
    if not photo_path.exists():
        raise FileNotFoundError(f"Photo not found: {photo_path}")

    logger.info(f"Generating EWA PDF: {output_path}")
    logger.info(f"  Address: {job_address}")
    logger.info(f"  Date of Loss: {date_of_loss}")
    logger.info(f"  Photo: {photo_path}")

    # Format date_of_loss - split into "Month Day" and "YY" parts
    try:
        if isinstance(date_of_loss, str):
            dt = datetime.fromisoformat(date_of_loss.replace('Z', '+00:00'))
        else:
            dt = date_of_loss
        # "October 25" format for first blank (use safe_strftime for %B)
        date_month_day = safe_strftime(dt, "%B %d")
        # "25" format for year (last 2 digits) for second blank after "20"
        date_year = dt.strftime("%y")
    except Exception as e:
        logger.warning(f"Failed to format date: {e}, using as-is")
        date_month_day = str(date_of_loss)
        date_year = ""

    # Step 1: Create overlay PDF with text fields
    overlay_buffer = io.BytesIO()
    c = canvas.Canvas(overlay_buffer, pagesize=letter)

    # Set font and text color using company-specific config
    c.setFont(template_config["font_name"], template_config["font_size"])
    c.setFillColorRGB(0, 0, 0)  # Black color
    c.setStrokeColorRGB(0, 0, 0)

    # Log what we're drawing
    logger.info(f"Drawing address at ({template_config['address_x']}, {template_config['address_y']}): '{job_address}'")
    logger.info(f"Drawing date (month/day) at ({template_config['date_month_day_x']}, {template_config['date_month_day_y']}): '{date_month_day}'")
    logger.info(f"Drawing date (year) at ({template_config['date_year_x']}, {template_config['date_year_y']}): '{date_year}'")

    # Draw address
    c.drawString(
        template_config["address_x"],
        template_config["address_y"],
        job_address
    )

    # Draw date - month and day part (e.g., "October 25")
    c.drawString(
        template_config["date_month_day_x"],
        template_config["date_month_day_y"],
        date_month_day
    )

    # Draw date - year part (e.g., "25" for 2025)
    c.drawString(
        template_config["date_year_x"],
        template_config["date_year_y"],
        date_year
    )

    c.save()
    overlay_buffer.seek(0)

    # Step 2: Read template PDF and overlay
    template_reader = PdfReader(str(template_path))
    overlay_reader = PdfReader(overlay_buffer)

    # Create writer and add first page with overlay
    writer = PdfWriter()

    # Get overlay page first. Attach it to the writer before merging:
    # pypdf 7+ refuses to merge into a page still owned by a PdfReader.
    overlay_page = writer.add_page(overlay_reader.pages[0])

    # Get template page and merge it UNDER the overlay
    # This ensures text is on top of the template
    template_page = template_reader.pages[0]
    overlay_page.merge_page(template_page)

    # Step 3: Convert photo to PDF page and append
    if compress:
        logger.info("Compression enabled: quality=50, max_size=1200px")
    photo_pdf_buffer = _full_page_photo_pdf(
        photo_path,
        1200 if compress else FULL_PAGE_PHOTO_PX,
        50 if compress else 85,
        rotation, scan_effect,
        keep_jpeg=not compress,
    )
    photo_reader = PdfReader(photo_pdf_buffer)
    writer.add_page(photo_reader.pages[0])

    # Step 4: Write final PDF
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    with open(output_path, 'wb') as output_file:
        writer.write(output_file)

    logger.info(f"EWA PDF generated successfully: {output_path}")
    return str(output_path)


# Lazy singleton - initialized on first access to avoid loading WeasyPrint at import time
_pdf_service = None


def get_pdf_service():
    global _pdf_service
    if _pdf_service is None:
        _ensure_weasyprint()
        if WEASYPRINT_AVAILABLE:
            _pdf_service = PDFService()
    return _pdf_service


# Keep backward-compatible module-level name via property-like access
# Code importing `pdf_service` directly will get None initially;
# callers should use get_pdf_service() or the attribute will be populated on first call
pdf_service = None