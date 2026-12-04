"""
Schemas for PDF Editor API
"""
from typing import List, Optional

from pydantic import BaseModel, Field

# A cover patch is a PNG of one text block; a whole flyer page at print size is
# well under this.
MAX_FILL_IMAGE_CHARS = 12_000_000


class TextBox(BaseModel):
    """Rectangle in page points, origin at the top left"""
    x: float
    y: float
    width: float
    height: float


class TextEditOperation(BaseModel):
    """Text edit operation (add, delete, modify, replace, shape)

    Coordinates are page points from the top left corner.

    'replace' changes text that is part of the page itself (for example lettering
    in a scanned flyer): it first covers x/y/width/height, with `fill_image` (a PNG
    the editor made by painting the old letters out with the background around
    them) or a flat `fill_color`, then writes `text` inside `text_box`.

    'shape' moves or takes away a shape that is part of the page (a sparkle, a
    quote sign): x/y/width/height is covered with `fill_image` (the shape painted
    out), then `element_image` (the shape alone, transparent around it, the same
    size) is drawn again `element_dx`/`element_dy` points away. Without
    `element_image` the shape is just taken away.
    """
    operation: str  # 'add', 'delete', 'modify', 'replace', 'shape'
    page_number: int
    x: float  # X coordinate
    y: float  # Y coordinate
    text: Optional[str] = None  # Text content for add/modify/replace
    width: Optional[float] = None  # Width of text box
    height: Optional[float] = None  # Height of text box
    font_size: Optional[float] = 12
    font_family: Optional[str] = "Helvetica"
    color: Optional[str] = "#000000"  # Hex color

    # 'replace' only
    fill: Optional[str] = None  # 'image' | 'color' | 'none'
    fill_color: Optional[str] = None
    fill_image: Optional[str] = Field(default=None, max_length=MAX_FILL_IMAGE_CHARS)  # data:image/png;base64,...
    text_box: Optional[TextBox] = None  # where the new text goes; defaults to the covered area
    align: Optional[str] = "center"  # 'left' | 'center' | 'right'
    line_height: Optional[float] = None  # line pitch / font size
    shadow: Optional[bool] = False
    # Drop shadow, in points (offset right/down, Gaussian blur) and 0-1 opacity.
    # Left out: the old crisp shadow (offset 4% of the font size, 45% black).
    shadow_dx: Optional[float] = None
    shadow_dy: Optional[float] = None
    shadow_blur: Optional[float] = Field(default=None, ge=0, le=100)
    shadow_opacity: Optional[float] = Field(default=None, ge=0, le=1)
    shadow_color: Optional[str] = None

    # 'shape' only
    element_image: Optional[str] = Field(default=None, max_length=MAX_FILL_IMAGE_CHARS)  # data:image/png;base64,...
    element_dx: Optional[float] = 0
    element_dy: Optional[float] = 0


# The old letters as a black-on-white picture, a few hundred pixels wide
MAX_READ_IMAGE_CHARS = 3_000_000


class ReadTextRequest(BaseModel):
    """Read the old lettering of a text change (black letters on white)"""
    image: str = Field(max_length=MAX_READ_IMAGE_CHARS)  # data:image/png;base64,...
    lines: int = Field(default=1, ge=1, le=20)


class ReadTextResponse(BaseModel):
    text: str
    # Tesseract's mean word confidence, 0-100 (0 when nothing was read)
    confidence: float
    # False when this server can't read text (no OCR installed)
    available: bool = True


class PDFEditRequest(BaseModel):
    """Request to edit PDF"""
    file_id: Optional[str] = None  # If editing existing file
    file_url: Optional[str] = None  # If editing from URL
    edits: List[TextEditOperation]


class PDFEditResponse(BaseModel):
    """Response after PDF edit"""
    success: bool
    file_id: Optional[str] = None
    file_url: Optional[str] = None
    message: str
