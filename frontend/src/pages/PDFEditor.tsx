import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Layout,
  Card,
  Upload,
  Button,
  Space,
  message,
  Input,
  InputNumber,
  Select,
  ColorPicker,
  Drawer,
  Typography,
  Divider,
  Row,
  Col,
  Spin,
  Alert,
} from 'antd';
import {
  UploadOutlined,
  SaveOutlined,
  DeleteOutlined,
  PlusOutlined,
  UndoOutlined,
  FontColorsOutlined,
  FilePdfOutlined,
  FileImageOutlined,
  SelectOutlined,
} from '@ant-design/icons';
import { Document, Page, pdfjs } from 'react-pdf';
import pdfEditorService, { isIdleShape, TextEditOperation } from '../services/pdfEditorService';
import fileService from '../services/fileService';
import ReplaceTextPanel from '../components/pdf-editor/ReplaceTextPanel';
import { CoverResult, coverText, PxRect, rgbToHex } from '../components/pdf-editor/textCover';
import { pickShape, ShapePick } from '../components/pdf-editor/pickShape';
import {
  DEFAULT_REPLACE_FONT,
  EDITOR_FONTS,
  EditorFont,
  cssFont,
  editorFont,
  fontForText,
  hasHangul,
  loadEditorFonts,
  loadFont,
} from '../components/pdf-editor/fonts';
import { canvasRenderer, matchFonts } from '../components/pdf-editor/fontMatch';
import { defaultShadow, fitFontSize, layoutLines, shadowOf, svgAnchor } from '../components/pdf-editor/textLayout';
import { EDITABLE_IMAGE_TYPES, IMAGE_DPI, imageFileToPdf } from '../components/pdf-editor/imageToPdf';

// Import react-pdf styles - must be imported before using Document/Page components
// react-pdf v10 requires these CSS files for text selection and annotations
// These imports are required even though react-pdf may show warnings
import 'react-pdf/dist/Page/TextLayer.css';
import 'react-pdf/dist/Page/AnnotationLayer.css';

const { Content } = Layout;
const { Title, Text } = Typography;
const { TextArea } = Input;

// Set up PDF.js worker
// Use worker matching react-pdf's pdfjs-dist version (5.4.296)
if (typeof window !== 'undefined') {
  // Use CDN with exact version matching react-pdf's pdfjs-dist
  pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;
}

type PDFDocumentProxy = Parameters<NonNullable<React.ComponentProps<typeof Document>['onLoadSuccess']>>[0];
type PDFPageProxy = Awaited<ReturnType<PDFDocumentProxy['getPage']>>;

interface EditMode {
  type: 'add' | 'edit' | 'delete' | null;
  operation: TextEditOperation | null;
}

/** The page is rendered this big (long side, pixels) to find the old lettering */
const ANALYSIS_LONG_SIDE = 2600;

function analysisScale(page: PDFPageProxy): number {
  const vp = page.getViewport({ scale: 1 });
  return Math.min(3, Math.max(1, ANALYSIS_LONG_SIDE / Math.max(vp.width, vp.height)));
}

async function renderPage(page: PDFPageProxy, scale: number): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  // Round, not ceil: a picture page is exactly its pixel size, give or take float error
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const canvasContext = canvas.getContext('2d', { willReadFrequently: true })!;
  await page.render({ canvas, canvasContext, viewport }).promise;
  return canvas;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read a cover image'));
    img.src = src;
  });
}

/**
 * Paint the covers of earlier changes, then the shapes moved, so a new change
 * is worked out on the page as it will look (the server stacks them the same way)
 */
async function drawCovers(ctx: CanvasRenderingContext2D, ops: TextEditOperation[], scale: number) {
  for (const op of ops) {
    if ((op.operation !== 'replace' && op.operation !== 'shape') || !op.width || !op.height) continue;
    if (op.fill === 'image' && op.fill_image) {
      ctx.drawImage(await loadImage(op.fill_image), op.x * scale, op.y * scale, op.width * scale, op.height * scale);
    } else if (op.fill === 'color') {
      ctx.fillStyle = op.fill_color || '#FFFFFF';
      ctx.fillRect(op.x * scale, op.y * scale, op.width * scale, op.height * scale);
    }
  }
  for (const op of ops) {
    if (op.operation !== 'shape' || op.element_removed || !op.element_image || !op.width || !op.height) continue;
    ctx.drawImage(
      await loadImage(op.element_image),
      (op.x + (op.element_dx || 0)) * scale,
      (op.y + (op.element_dy || 0)) * scale,
      op.width * scale,
      op.height * scale,
    );
  }
}

/** RGBA pixels as a PNG data URL */
function rgbaPng(pixels: Uint8ClampedArray, w: number, h: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0);
  return canvas.toDataURL('image/png');
}

/** The picked area as a see-through blue with a solid edge, to show what's selected */
function outlinePng(pick: ShapePick): string {
  const w = pick.box.x1 - pick.box.x0;
  const h = pick.box.y1 - pick.box.y0;
  const px = new Uint8ClampedArray(w * h * 4);
  const edge = 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!pick.mask[i]) continue;
      let onEdge = false;
      for (let dy = -edge; dy <= edge && !onEdge; dy++) {
        for (let dx = -edge; dx <= edge && !onEdge; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || !pick.mask[ny * w + nx]) onEdge = true;
        }
      }
      px[i * 4] = 24;
      px[i * 4 + 1] = 144;
      px[i * 4 + 2] = 255;
      px[i * 4 + 3] = onEdge ? 255 : 70;
    }
  }
  return rgbaPng(px, w, h);
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchPdfBlobUrl(fileId: string): Promise<string> {
  const token = localStorage.getItem('auth_token');
  const response = await fetch(fileService.getPreviewUrl(fileId), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`Failed to load PDF: ${response.status} ${response.statusText}`);
  }
  const blob = await response.blob();
  return URL.createObjectURL(blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' }));
}

let uidCounter = 0;
const newUid = () => `e${Date.now().toString(36)}${(uidCounter++).toString(36)}`;

/** Old letters are sent to be read at about this cap height (pixels): what OCR reads best */
const READ_CAP_PX = 48;
/** Below this confidence a reading isn't offered as the starting text */
const PREFILL_CONFIDENCE = 70;
/** A font must score at least this to replace the one already chosen */
const FONT_MATCH_MIN = 0.35;

/** The old letters as a black-on-white PNG, sized for reading */
function lettersPng(cover: CoverResult): string | null {
  const box = cover.inkBox;
  const mask = cover.inkMask;
  if (!box || !mask) return null;
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const src = document.createElement('canvas');
  src.width = w;
  src.height = h;
  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = mask[i] ? 0 : 255;
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  src.getContext('2d')!.putImageData(img, 0, 0);
  const k = Math.min(READ_CAP_PX / Math.max(1, cover.capHeight), 2400 / w, 4);
  const pad = 20;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * k)) + 2 * pad;
  out.height = Math.max(1, Math.round(h * k)) + 2 * pad;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, pad, pad, out.width - 2 * pad, out.height - 2 * pad);
  return out.toDataURL('image/png');
}

/** Move an edit by dx/dy points; a text change moves its new text and a shape the shape, never their covers */
function moveEdit(op: TextEditOperation, dx: number, dy: number): TextEditOperation {
  if (op.operation === 'shape') {
    if (op.element_removed) return op;
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return { ...op, element_dx: r1((op.element_dx || 0) + dx), element_dy: r1((op.element_dy || 0) + dy) };
  }
  if (op.operation === 'replace') {
    const box = op.text_box ?? { x: op.x, y: op.y, width: op.width || 0, height: op.height || 0 };
    return {
      ...op,
      text_box: { ...box, x: Math.round((box.x + dx) * 10) / 10, y: Math.round((box.y + dy) * 10) / 10 },
    };
  }
  return { ...op, x: Math.max(0, Math.round(op.x + dx)), y: Math.max(0, Math.round(op.y + dy)) };
}

const PDFEditor: React.FC = () => {
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);

  // Cleanup blob URLs on unmount
  React.useEffect(() => {
    return () => {
      if (pdfUrl && pdfUrl.startsWith('blob:')) {
        URL.revokeObjectURL(pdfUrl);
      }
    };
  }, [pdfUrl]);
  const [docName, setDocName] = useState<string>('document');
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(false);
  const [edits, setEdits] = useState<TextEditOperation[]>([]);
  const [editMode, setEditMode] = useState<EditMode>({ type: null, operation: null });
  const [fileId, setFileId] = useState<string | null>(null);
  const [pageScale, setPageScale] = useState<number>(1.5);
  const canvasRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  // Drag state
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [pageSizePt, setPageSizePt] = useState<{ width: number; height: number } | null>(null);
  const [selectedEditIndex, setSelectedEditIndex] = useState<number | null>(null);

  // "Change text": draw a box around lettering that's part of the page
  const [replaceMode, setReplaceMode] = useState<boolean>(false);
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [drawRect, setDrawRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [lastFont, setLastFont] = useState<string>(DEFAULT_REPLACE_FONT);
  /** The text change just made, until another is selected */
  const [freshUid, setFreshUid] = useState<string | null>(null);
  // "Select Shape": click a shape that's part of the page to move it or take it away
  const [shapeMode, setShapeMode] = useState<boolean>(false);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const pageCanvasCache = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const fitOnLoad = useRef<boolean>(false);
  const editsRef = useRef<TextEditOperation[]>(edits);
  editsRef.current = edits;

  useEffect(() => {
    pageCanvasCache.current.clear();
  }, [pdfUrl]);

  useEffect(() => {
    loadEditorFonts().catch(() => {
      // The preview falls back to system fonts; saving still uses the right ones
    });
  }, []);

  // Form states for editing
  const [editForm, setEditForm] = useState({
    text: '',
    x: 0,
    y: 0,
    width: 200,
    height: 20,
    font_size: 12,
    font_family: 'Helvetica',
    color: '#000000',
  });

  const measureCtx = useMemo(() => document.createElement('canvas').getContext('2d'), []);
  const measureFor = useCallback(
    (fontId?: string) => (line: string, size: number) => {
      if (!measureCtx) return line.length * size * 0.5;
      measureCtx.font = cssFont(fontId, size);
      measureCtx.fontKerning = 'none'; // the PDF is written without kerning
      return measureCtx.measureText(line).width;
    },
    [measureCtx],
  );

  /** Size a text change like the old text, shrinking it to fit what it covers */
  const withAutoSize = useCallback(
    (op: TextEditOperation): TextEditOperation => {
      if (op.operation !== 'replace' || !op.auto_size || !op.detected_cap_height) return op;
      const font = editorFont(op.font_family);
      // Read-and-matched size for this font when there is one; else from the old capitals' height
      const sizeFromCap = op.detected_font_sizes?.[font.id] ?? op.detected_cap_height / font.cap;
      const line_height = op.detected_line_pitch ? op.detected_line_pitch / sizeFromCap : op.line_height;
      const font_size = fitFontSize({
        text: op.text || '',
        capRatio: font.cap,
        capHeight: sizeFromCap * font.cap,
        lineHeight: line_height,
        maxWidth: (op.width || 0) * 0.98,
        maxHeight: (op.height || 0) * 0.98,
        measure: measureFor(op.font_family),
      });
      return { ...op, font_size, line_height };
    },
    [measureFor],
  );

  /** Apply a change to a text change, keeping Korean text in a font that has Korean letters */
  const patchReplace = useCallback(
    (op: TextEditOperation, patch: Partial<TextEditOperation>): TextEditOperation => {
      const next = { ...op, ...patch };
      if (next.operation === 'replace') next.font_family = fontForText(next.font_family, next.text);
      return withAutoSize(next);
    },
    [withAutoSize],
  );

  const updateEdit = useCallback(
    (index: number, patch: Partial<TextEditOperation>) => {
      setEdits((prev) => prev.map((op, i) => (i === index ? patchReplace(op, patch) : op)));
      if (patch.font_family && !editorFont(patch.font_family).hangul) setLastFont(patch.font_family);
    },
    [patchReplace],
  );

  const updateByUid = useCallback(
    (uid: string, update: (op: TextEditOperation) => Partial<TextEditOperation> | null) => {
      setEdits((prev) =>
        prev.map((op) => {
          if (op.uid !== uid) return op;
          const patch = update(op);
          return patch ? patchReplace(op, patch) : op;
        }),
      );
    },
    [patchReplace],
  );

  // Fonts kept on the server (Korean) are downloaded when a change first uses
  // one; then sizes are worked out again with the real letters
  const usedRemoteFonts = useMemo(
    () => Array.from(new Set(edits.map((op) => op.font_family).filter((f) => editorFont(f).remote))).sort().join(','),
    [edits],
  );
  useEffect(() => {
    if (!usedRemoteFonts) return;
    let cancelled = false;
    Promise.all(usedRemoteFonts.split(',').map((f) => loadFont(f)))
      .then(() => {
        if (!cancelled) setEdits((prev) => prev.map((op) => (editorFont(op.font_family).remote ? withAutoSize(op) : op)));
      })
      .catch(() => message.warning('The Korean font did not load, so the preview may differ from the saved file'));
    return () => {
      cancelled = true;
    };
  }, [usedRemoteFonts, withAutoSize]);

  /**
   * Read what the old letters say (on the server), then offer it as the
   * starting text and pick the font that looks most like them. Runs after the
   * change is made, so typing can start at once; a reading that comes back
   * after the person has typed never overwrites what they typed.
   */
  const readOldLettering = async (uid: string, cover: CoverResult, scale: number) => {
    const png = lettersPng(cover);
    if (!png || !cover.inkBox || !cover.inkMask) return;
    let reading;
    try {
      reading = await pdfEditorService.readText(png, cover.lineCount);
    } catch {
      return; // reading is a convenience
    }
    const text = reading.text.trim();
    if (!text) return;
    const korean = hasHangul(text);
    const candidates: EditorFont[] = EDITOR_FONTS.filter((f) => f.file && (korean ? f.hangul : !f.remote));
    try {
      await Promise.all(candidates.map((f) => loadFont(f.id)));
    } catch {
      return;
    }
    const w = cover.inkBox.x1 - cover.inkBox.x0;
    const h = cover.inkBox.y1 - cover.inkBox.y0;
    const matches = matchFonts(cover.inkMask, w, h, text.split('\n'), candidates, canvasRenderer((f, px) => cssFont(f.id, px)));
    const sizes: Record<string, number> = {};
    matches.forEach((m) => {
      sizes[m.id] = Math.round((m.sizePx / scale) * 10) / 10;
    });
    const best = matches[0] && matches[0].score >= FONT_MATCH_MIN ? matches[0].id : undefined;
    updateByUid(uid, (op) => {
      const patch: Partial<TextEditOperation> = { old_text: text, detected_font_sizes: sizes, matched_font: best };
      if (best && !op.font_touched) patch.font_family = best;
      if (!op.text_touched && !op.text && reading.confidence >= PREFILL_CONFIDENCE) patch.text = text;
      return patch;
    });
  };

  const resetDocumentState = () => {
    setEdits([]);
    setSelectedEditIndex(null);
    setEditMode({ type: null, operation: null });
  };

  // Handle file upload
  const handleFileUpload = async (file: File) => {
    const isPdf = file.type === 'application/pdf';
    if (!isPdf && !EDITABLE_IMAGE_TYPES.includes(file.type)) {
      message.error('Upload a PDF, or a PNG, JPG or WebP picture');
      return;
    }
    try {
      setLoading(true);
      const pdfFile = isPdf ? file : await imageFileToPdf(file);

      const uploadedFiles = await fileService.uploadFiles([pdfFile], 'pdf_editor', 'default', 'pdf_upload');
      if (!uploadedFiles?.length) throw new Error('The upload returned no file');

      const url = await fetchPdfBlobUrl(uploadedFiles[0].id);
      fitOnLoad.current = true;
      setFileId(uploadedFiles[0].id);
      setPdfUrl(url);
      setDocName(file.name.replace(/\.[^.]+$/, '') || 'document');
      resetDocumentState();
      message.success(isPdf ? 'PDF uploaded successfully' : 'Picture ready. Use Change Text to rewrite its lettering.');
    } catch (error: any) {
      console.error('Upload error:', error);
      message.error(`Failed to upload: ${error?.message || 'Unknown error'}`);
    } finally {
      setLoading(false);
    }
  };

  // Handle PDF load
  const onDocumentLoadSuccess = (pdf: PDFDocumentProxy) => {
    pdfDocRef.current = pdf;
    setNumPages(pdf.numPages);
    setCurrentPage(1);
    if (fitOnLoad.current) {
      fitOnLoad.current = false;
      // Open a big page (like a flyer picture) at a zoom that fits the screen
      pdf.getPage(1).then((page) => {
        const width = page.getViewport({ scale: 1 }).width;
        const available = (canvasRef.current?.clientWidth ?? 900) - 48;
        setPageScale(Math.min(1.5, Math.max(0.5, Math.floor((available / width) * 4) / 4)));
      });
    }
  };

  // Reset selection when page changes
  React.useEffect(() => {
    setSelectedEditIndex(null);
    setEditMode({ type: null, operation: null });
  }, [currentPage]);

  // Handle page load to get dimensions
  const onPageLoadSuccess = (page: any) => {
    if (page) {
      const viewport = page.getViewport({ scale: 1 });
      setPageSizePt({ width: viewport.width, height: viewport.height });
    }
  };

  const pagePoint = useCallback(
    (clientX: number, clientY: number) => {
      const container = pageRef.current;
      const canvas = container?.querySelector('canvas');
      const rect = (canvas ?? container)!.getBoundingClientRect();
      return { x: (clientX - rect.left) / pageScale, y: (clientY - rect.top) / pageScale };
    },
    [pageScale],
  );

  // Handle drag start
  const handleDragStart = (e: React.MouseEvent, index: number) => {
    e.preventDefault();
    e.stopPropagation();

    const edit = edits[index];
    if (edit.page_number !== currentPage) return;

    setDraggingIndex(index);
    setSelectedEditIndex(index);
    setDragStart({ x: e.clientX, y: e.clientY });
  };

  // Handle drag end
  const handleDragEnd = () => {
    setDraggingIndex(null);
    setDragStart(null);
  };

  // Set up global mouse events for dragging
  React.useEffect(() => {
    if (draggingIndex !== null) {
      const handleMouseMove = (e: MouseEvent) => {
        if (draggingIndex === null || !dragStart) return;
        // by how far the mouse moved, so anything shifting the page mid-drag can't make it jump
        const current = { x: e.clientX, y: e.clientY };
        const deltaX = (current.x - dragStart.x) / pageScale;
        const deltaY = (current.y - dragStart.y) / pageScale;
        setEdits((prevEdits) => prevEdits.map((op, i) => (i === draggingIndex ? moveEdit(op, deltaX, deltaY) : op)));
        setDragStart(current);
      };

      const handleMouseUp = () => {
        handleDragEnd();
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);

      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [draggingIndex, dragStart, pageScale]);

  // A shape picked but then left alone (another one picked, or nothing selected) is dropped
  useEffect(() => {
    const idle = edits.findIndex((op, i) => i !== selectedEditIndex && isIdleShape(op));
    if (idle < 0) return;
    setEdits((prev) => prev.filter((_, i) => i !== idle));
    setSelectedEditIndex((s) => (s !== null && s > idle ? s - 1 : s));
  }, [edits, selectedEditIndex]);

  // Arrow keys nudge the selected edit; Delete takes a selected shape away; Esc leaves Change Text / Select Shape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"], .ant-select')) return;
      if (e.key === 'Escape' && (replaceMode || shapeMode)) {
        setReplaceMode(false);
        setShapeMode(false);
        return;
      }
      if (selectedEditIndex === null) return;
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        editsRef.current[selectedEditIndex]?.operation === 'shape'
      ) {
        e.preventDefault();
        setEdits((prev) => prev.map((op, i) => (i === selectedEditIndex ? { ...op, element_removed: true } : op)));
        return;
      }
      const step = e.shiftKey ? 10 : 1;
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const d = delta[e.key];
      if (!d) return;
      e.preventDefault();
      setEdits((prev) => prev.map((op, i) => (i === selectedEditIndex ? moveEdit(op, d[0], d[1]) : op)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedEditIndex, replaceMode, shapeMode]);

  /**
   * The current page as it will look with the other pending changes (leaving
   * out `skip`), at the size it's worked out at
   */
  const pageComposite = async (skip?: TextEditOperation): Promise<{ image: ImageData; scale: number } | null> => {
    const pdf = pdfDocRef.current;
    if (!pdf) return null;
    const page = await pdf.getPage(currentPage);
    const scale = analysisScale(page);
    const key = `${pdfUrl}#${currentPage}@${scale}`;
    let base = pageCanvasCache.current.get(key);
    if (!base) {
      base = await renderPage(page, scale);
      pageCanvasCache.current.set(key, base);
    }
    const composite = document.createElement('canvas');
    composite.width = base.width;
    composite.height = base.height;
    const ctx = composite.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(base, 0, 0);
    await drawCovers(
      ctx,
      editsRef.current.filter((op) => op.page_number === currentPage && op !== skip && !isIdleShape(op)),
      scale,
    );
    return { image: ctx.getImageData(0, 0, composite.width, composite.height), scale };
  };

  /**
   * Pick the shape(s) at these clicks or inside these boxes (page points) and
   * select it; with `extendIndex`, add them to that picked shape instead
   */
  const createShapeEdit = async (
    pick: { points: { x: number; y: number }[]; boxes: { x: number; y: number; width: number; height: number }[] },
    extendIndex: number | null,
  ) => {
    setAnalyzing(true);
    try {
      const base = extendIndex !== null ? editsRef.current[extendIndex] : undefined;
      const extending = base?.operation === 'shape' ? base : undefined;
      const points = [...(extending?.pick_points ?? []), ...pick.points];
      const boxes = [...(extending?.pick_boxes ?? []), ...pick.boxes];
      const comp = await pageComposite(extending);
      if (!comp) return;
      const { image, scale } = comp;
      const result = pickShape(image, {
        points: points.map((p) => ({ x: p.x * scale, y: p.y * scale })),
        boxes: boxes.map((b) => ({
          x0: b.x * scale,
          y0: b.y * scale,
          x1: (b.x + b.width) * scale,
          y1: (b.y + b.height) * scale,
        })),
      });
      if (!result) {
        message.info(
          pick.boxes.length
            ? 'Nothing inside that box stands out from what is around it'
            : 'Click right on the shape you want to move or take away',
        );
        return;
      }
      const w = result.box.x1 - result.box.x0;
      const h = result.box.y1 - result.box.y0;
      const op: TextEditOperation = {
        uid: extending?.uid ?? newUid(),
        operation: 'shape',
        page_number: currentPage,
        x: result.box.x0 / scale,
        y: result.box.y0 / scale,
        width: w / scale,
        height: h / scale,
        fill: 'image',
        fill_image: rgbaPng(result.patch, w, h),
        element_image: rgbaPng(result.cutout, w, h),
        element_dx: extending?.element_dx ?? 0,
        element_dy: extending?.element_dy ?? 0,
        element_removed: extending?.element_removed,
        pick_points: points,
        pick_boxes: boxes,
        outline_image: outlinePng(result),
      };
      if (extending) {
        setEdits((prev) => prev.map((o) => (o.uid === extending.uid ? op : o)));
      } else {
        const index = editsRef.current.length;
        setEdits((prev) => [...prev, op]);
        setSelectedEditIndex(index);
      }
      setFreshUid(null);
      setEditMode({ type: null, operation: null });
    } catch (error: any) {
      console.error('Select shape error:', error);
      message.error(`Could not pick the shape there: ${error?.message || 'Unknown error'}`);
    } finally {
      setAnalyzing(false);
    }
  };

  /** Work out the cover for the text inside `rect` (page points) and start a text change */
  const createReplaceEdit = async (rect: { x: number; y: number; width: number; height: number }) => {
    setAnalyzing(true);
    try {
      await loadEditorFonts().catch(() =>
        message.warning('The text fonts did not load, so the preview may differ from the saved file'),
      );
      const comp = await pageComposite();
      if (!comp) return;
      const { scale } = comp;
      const cover = coverText(comp.image, {
        x0: rect.x * scale,
        y0: rect.y * scale,
        x1: (rect.x + rect.width) * scale,
        y1: (rect.y + rect.height) * scale,
      });
      if (!cover) {
        message.info('Draw the box around the whole text you want to change');
        return;
      }
      const bw = cover.box.x1 - cover.box.x0;
      const bh = cover.box.y1 - cover.box.y0;
      const patchCanvas = document.createElement('canvas');
      patchCanvas.width = bw;
      patchCanvas.height = bh;
      patchCanvas.getContext('2d')!.putImageData(new ImageData(cover.patch, bw, bh), 0, 0);

      const toPt = (r: PxRect) => ({
        x: r.x0 / scale,
        y: r.y0 / scale,
        width: (r.x1 - r.x0) / scale,
        height: (r.y1 - r.y0) / scale,
      });
      const area = toPt(cover.box);
      const colors = cover.textColors.map(rgbToHex);
      const r1 = (v: number) => Math.round(v * 10) / 10;
      const shadow = cover.shadow && {
        dx: r1(cover.shadow.dx / scale),
        dy: r1(cover.shadow.dy / scale),
        blur: r1(cover.shadow.blur / scale),
        opacity: Math.round(cover.shadow.opacity * 100) / 100,
      };
      const uid = newUid();
      const op = withAutoSize({
        uid,
        operation: 'replace',
        page_number: currentPage,
        ...area,
        fill: 'image',
        fill_image: patchCanvas.toDataURL('image/png'),
        fill_color: rgbToHex(cover.background),
        text: '',
        color: colors[0] ?? '#000000',
        font_family: lastFont,
        font_size: 12,
        text_box: cover.inkBox ? toPt(cover.inkBox) : area,
        align: 'center',
        // The old text's shadow, matched; none if it had none
        shadow: !!shadow,
        ...(shadow && {
          shadow_dx: shadow.dx,
          shadow_dy: shadow.dy,
          shadow_blur: shadow.blur,
          shadow_opacity: shadow.opacity,
          shadow_color: '#000000',
          detected_shadow: shadow,
        }),
        detected_cap_height: cover.capHeight / scale,
        detected_line_pitch: cover.linePitch ? cover.linePitch / scale : undefined,
        detected_colors: colors,
        auto_size: true,
      });
      const index = editsRef.current.length;
      setEdits((prev) => [...prev, op]);
      setSelectedEditIndex(index);
      setFreshUid(uid);
      setEditMode({ type: null, operation: null });
      void readOldLettering(uid, cover, scale);
    } catch (error: any) {
      console.error('Change text error:', error);
      message.error(`Could not read the text there: ${error?.message || 'Unknown error'}`);
    } finally {
      setAnalyzing(false);
    }
  };

  // Drawing the box for Change Text; a click or a box for Select Shape
  const drawStart = useRef<{ x: number; y: number } | null>(null);
  /** Shift was held: add to the selected shape */
  const drawAdds = useRef<boolean>(false);
  const handlePageMouseDown = (e: React.MouseEvent) => {
    if ((!replaceMode && !shapeMode) || analyzing || e.button !== 0 || !pageSizePt) return;
    // a Shift+click on a picked shape adds what's under it, rather than dragging it
    if ((e.target as HTMLElement).closest('.pdf-text-overlay') && !(shapeMode && e.shiftKey)) return;
    e.preventDefault();
    const p = pagePoint(e.clientX, e.clientY);
    drawStart.current = p;
    drawAdds.current = shapeMode && e.shiftKey;
    setDrawRect({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  };
  const drawing = drawRect !== null;
  useEffect(() => {
    if (!drawing) return;
    const clamp = (p: { x: number; y: number }) => ({
      x: Math.max(0, Math.min(pageSizePt?.width ?? p.x, p.x)),
      y: Math.max(0, Math.min(pageSizePt?.height ?? p.y, p.y)),
    });
    const onMove = (e: MouseEvent) => {
      const p = clamp(pagePoint(e.clientX, e.clientY));
      setDrawRect((r) => r && { ...r, x1: p.x, y1: p.y });
    };
    const onUp = (e: MouseEvent) => {
      const start = drawStart.current;
      const p = clamp(pagePoint(e.clientX, e.clientY));
      drawStart.current = null;
      setDrawRect(null);
      if (!start) return;
      const rect = {
        x: Math.min(start.x, p.x),
        y: Math.min(start.y, p.y),
        width: Math.abs(p.x - start.x),
        height: Math.abs(p.y - start.y),
      };
      if (shapeMode) {
        const selected = selectedEditIndex !== null ? editsRef.current[selectedEditIndex] : undefined;
        const extend = drawAdds.current && selected?.operation === 'shape' ? selectedEditIndex : null;
        // barely moved: a click on a shape; otherwise a box around shapes
        void createShapeEdit(
          rect.width < 4 && rect.height < 4 ? { points: [start], boxes: [] } : { points: [], boxes: [rect] },
          extend,
        );
        return;
      }
      if (rect.width < 4 || rect.height < 4) return;
      void createReplaceEdit(rect);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    // createReplaceEdit and createShapeEdit read the latest state through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing, pagePoint, pageSizePt]);

  // Handle page click for adding text
  const handlePageClick = (event: React.MouseEvent<HTMLDivElement>) => {
    // Don't add text if clicking on a text overlay
    if ((event.target as HTMLElement).closest('.pdf-text-overlay')) {
      return;
    }
    if (replaceMode || shapeMode) return;

    if (editMode.type !== 'add') {
      // Deselect if clicking elsewhere
      setSelectedEditIndex(null);
      setEditMode({ type: null, operation: null });
      return;
    }

    // If in add mode and text is set, add text at clicked position
    if (editForm.text.trim()) {
      const p = pagePoint(event.clientX, event.clientY);
      const newEdit: TextEditOperation = {
        operation: 'add',
        page_number: currentPage,
        x: Math.max(0, Math.round(p.x)),
        y: Math.max(0, Math.round(p.y)),
        text: editForm.text,
        width: editForm.width,
        height: editForm.height,
        font_size: editForm.font_size,
        font_family: editForm.font_family,
        color: editForm.color,
      };

      setEdits([...edits, newEdit]);
      setEditForm({ ...editForm, text: '' }); // Clear text but keep other settings
      message.success('Text added. You can drag it to move.');
    }
  };

  // Load edit data into form when editing
  React.useEffect(() => {
    if (editMode.type === 'edit' && editMode.operation) {
      const edit = editMode.operation;
      setEditForm({
        text: edit.text || '',
        x: edit.x || 0, // Keep for reference but don't show in UI
        y: edit.y || 0, // Keep for reference but don't show in UI
        width: edit.width || 200,
        height: edit.height || 20,
        font_size: edit.font_size || 12,
        font_family: edit.font_family || 'Helvetica',
        color: edit.color || '#000000',
      });
    } else if (editMode.type === 'add') {
      // Keep current settings but clear text
      setEditForm((prev) => ({
        ...prev,
        text: '',
      }));
    }
  }, [editMode]);

  const selectEdit = (index: number) => {
    const edit = edits[index];
    setSelectedEditIndex(index);
    setFreshUid(null);
    setEditMode(
      edit.operation === 'replace' || edit.operation === 'shape'
        ? { type: null, operation: null }
        : { type: 'edit', operation: edit },
    );
  };

  // Delete edit
  const handleDeleteEdit = (index: number) => {
    const newEdits = edits.filter((_, i) => i !== index);
    setEdits(newEdits);
    if (selectedEditIndex === index) {
      setSelectedEditIndex(null);
    } else if (selectedEditIndex !== null && selectedEditIndex > index) {
      setSelectedEditIndex(selectedEditIndex - 1);
    }
    message.success('Edit removed');
  };

  /** Edits that change something (a shape only picked, not moved or taken away, changes nothing) */
  const savableEdits = edits.filter((op) => !isIdleShape(op));

  /** Write the pending edits into a new PDF and show it; returns its URL */
  const saveEdits = async (): Promise<string | null> => {
    if (!fileId) {
      message.error('Please upload a PDF first');
      return null;
    }
    if (savableEdits.length === 0) {
      message.warning('No edits to save');
      return null;
    }
    try {
      setLoading(true);
      const response = await pdfEditorService.editPDF({ file_id: fileId, edits });
      if (!response.success || !response.file_id) throw new Error(response.message || 'Save failed');
      const url = await fetchPdfBlobUrl(response.file_id);
      setFileId(response.file_id);
      setPdfUrl(url);
      resetDocumentState();
      message.success('PDF saved successfully!');
      return url;
    } catch (error: any) {
      console.error('Save error:', error);
      message.error(`Failed to save PDF: ${error?.response?.data?.detail || error?.message || 'Unknown error'}`);
      return null;
    } finally {
      setLoading(false);
    }
  };

  /** Downloads include pending edits: save them first */
  const currentFileUrl = async (): Promise<string | null> => (savableEdits.length ? saveEdits() : pdfUrl);

  const handleDownloadPdf = async () => {
    const url = await currentFileUrl();
    if (!url) return;
    downloadBlob(await (await fetch(url)).blob(), `${docName}-edited.pdf`);
  };

  const handleDownloadPng = async () => {
    const url = await currentFileUrl();
    if (!url) return;
    setLoading(true);
    try {
      const doc = await pdfjs.getDocument(url).promise;
      const page = await doc.getPage(currentPage);
      const canvas = await renderPage(page, IMAGE_DPI / 72);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the picture'))), 'image/png'),
      );
      await doc.destroy();
      downloadBlob(blob, `${docName}${numPages > 1 ? `-page${currentPage}` : ''}-edited.png`);
    } catch (error: any) {
      message.error(`Failed to make the PNG: ${error?.message || 'Unknown error'}`);
    } finally {
      setLoading(false);
    }
  };

  const selectedReplace =
    selectedEditIndex !== null && edits[selectedEditIndex]?.operation === 'replace' ? edits[selectedEditIndex] : null;
  const selectedShape =
    selectedEditIndex !== null && edits[selectedEditIndex]?.operation === 'shape' ? edits[selectedEditIndex] : null;
  const pageEdits = edits.map((edit, index) => ({ edit, index })).filter(({ edit }) => edit.page_number === currentPage);
  const replaceEdits = pageEdits.filter(({ edit }) => edit.operation === 'replace');
  const shapeEdits = pageEdits.filter(({ edit }) => edit.operation === 'shape');
  // Covers in the order the changes were made; a shape only picked doesn't change the page yet
  const coverEdits = pageEdits.filter(
    ({ edit }) => edit.operation === 'replace' || (edit.operation === 'shape' && !isIdleShape(edit)),
  );
  const pickingOnPage = replaceMode || shapeMode;

  return (
    <Content style={{ padding: '24px' }}>
      <Card>
        <Title level={2}>PDF Editor</Title>

        <Space direction="vertical" style={{ width: '100%' }} size="large">
          {/* Upload Section */}
          <Card title="Upload PDF or picture" size="small">
            <Space direction="vertical">
              <Upload
                accept={['application/pdf', ...EDITABLE_IMAGE_TYPES].join(',')}
                beforeUpload={(file) => {
                  handleFileUpload(file);
                  return false;
                }}
                showUploadList={false}
              >
                <Button icon={<UploadOutlined />} loading={loading}>
                  Upload PDF or Picture
                </Button>
              </Upload>
              <Text type="secondary" style={{ fontSize: 12 }}>
                A picture (PNG, JPG, WebP), such as a flyer, opens as a one-page PDF. Use Change Text to rewrite
                lettering that is part of the picture, and Select Shape to move or take away a shape in it.
              </Text>
            </Space>
          </Card>

          {pdfUrl && (
            <>
              {/* Editor Controls */}
              <Card title="Editor Tools" size="small">
                <Space wrap>
                  <Button
                    type={editMode.type === 'add' ? 'primary' : 'default'}
                    icon={<PlusOutlined />}
                    onClick={() => {
                      setReplaceMode(false);
                      setShapeMode(false);
                      setEditMode({ type: 'add', operation: null });
                    }}
                  >
                    Add Text
                  </Button>
                  <Button
                    type={replaceMode ? 'primary' : 'default'}
                    icon={<FontColorsOutlined />}
                    onClick={() => {
                      setEditMode({ type: null, operation: null });
                      setShapeMode(false);
                      setReplaceMode((on) => !on);
                    }}
                  >
                    Change Text
                  </Button>
                  <Button
                    type={shapeMode ? 'primary' : 'default'}
                    icon={<SelectOutlined />}
                    onClick={() => {
                      setEditMode({ type: null, operation: null });
                      setReplaceMode(false);
                      setShapeMode((on) => !on);
                    }}
                  >
                    Select Shape
                  </Button>
                  <Button
                    icon={<SaveOutlined />}
                    type="primary"
                    onClick={() => void saveEdits()}
                    loading={loading}
                  >
                    Save PDF
                  </Button>
                  <Button icon={<FilePdfOutlined />} onClick={() => void handleDownloadPdf()} disabled={loading}>
                    Download PDF
                  </Button>
                  <Button icon={<FileImageOutlined />} onClick={() => void handleDownloadPng()} disabled={loading}>
                    Download PNG
                  </Button>
                  <Button
                    icon={<UndoOutlined />}
                    onClick={() => {
                      setEdits([]);
                      setSelectedEditIndex(null);
                    }}
                    disabled={edits.length === 0}
                  >
                    Clear Edits
                  </Button>
                </Space>

                {replaceMode && (
                  <Alert
                    style={{ marginTop: 12 }}
                    type="info"
                    showIcon
                    message="Drag a box around the text you want to change. Include the whole line or word; the background around it is used to paint the old letters out. Press Esc when you're done."
                  />
                )}

                {shapeMode && (
                  <Alert
                    style={{ marginTop: 12 }}
                    type="info"
                    showIcon
                    message="Click a shape that's part of the picture (a sparkle, an icon, a quote sign) to select it, then drag it to move it or press Delete to take it away. Shift+click adds another piece; dragging a box takes everything inside it. Press Esc when you're done."
                  />
                )}

                {/* Edit Form Drawer */}
                <Drawer
                  title={editMode.type === 'edit' ? 'Edit Text' : 'Add Text'}
                  placement="right"
                  onClose={() => {
                    setEditMode({ type: null, operation: null });
                    setSelectedEditIndex(null);
                  }}
                  open={editMode.type === 'add' || editMode.type === 'edit'}
                  width={400}
                >
                  <Space direction="vertical" style={{ width: '100%' }} size="middle">
                    <div>
                      <Text strong>Text Content:</Text>
                      <TextArea
                        value={editForm.text}
                        onChange={(e) => setEditForm({ ...editForm, text: e.target.value })}
                        rows={3}
                        placeholder="Enter text to add"
                      />
                    </div>

                    {editMode.type === 'edit' && selectedEditIndex !== null && (
                      <div>
                        <Text strong>Position:</Text>
                        <Text style={{ display: 'block', marginTop: 4, color: '#666' }}>
                          X: {edits[selectedEditIndex]?.x || 0}, Y: {edits[selectedEditIndex]?.y || 0}
                        </Text>
                        <Text type="secondary" style={{ fontSize: '12px' }}>
                          Drag the text on PDF to change position
                        </Text>
                      </div>
                    )}

                    <Row gutter={16}>
                      <Col span={12}>
                        <Text strong>Width:</Text>
                        <InputNumber
                          value={editForm.width}
                          onChange={(val) => setEditForm({ ...editForm, width: val || 200 })}
                          style={{ width: '100%' }}
                        />
                      </Col>
                      <Col span={12}>
                        <Text strong>Height:</Text>
                        <InputNumber
                          value={editForm.height}
                          onChange={(val) => setEditForm({ ...editForm, height: val || 20 })}
                          style={{ width: '100%' }}
                        />
                      </Col>
                    </Row>

                    <Row gutter={16}>
                      <Col span={12}>
                        <Text strong>Font Size:</Text>
                        <InputNumber
                          value={editForm.font_size}
                          onChange={(val) => setEditForm({ ...editForm, font_size: val || 12 })}
                          min={4}
                          max={400}
                          style={{ width: '100%' }}
                        />
                      </Col>
                      <Col span={12}>
                        <Text strong>Font Family:</Text>
                        <Select
                          value={editForm.font_family}
                          onChange={(val) => setEditForm({ ...editForm, font_family: val })}
                          style={{ width: '100%' }}
                          popupMatchSelectWidth={false}
                          options={EDITOR_FONTS.map((f) => ({
                            value: f.id,
                            label: <span style={{ fontFamily: f.css, fontWeight: f.weight ?? 400 }}>{f.label}</span>,
                          }))}
                        />
                      </Col>
                    </Row>

                    <div>
                      <Text strong>Text Color:</Text>
                      <ColorPicker
                        value={editForm.color}
                        onChange={(color) => setEditForm({ ...editForm, color: color.toHexString() })}
                        showText
                      />
                    </div>

                    {editMode.type === 'edit' && selectedEditIndex !== null ? (
                      <>
                        <Button
                          type="primary"
                          block
                          onClick={() => {
                            if (selectedEditIndex !== null && editForm.text.trim()) {
                              const updatedEdits = [...edits];
                              updatedEdits[selectedEditIndex] = {
                                ...updatedEdits[selectedEditIndex],
                                text: editForm.text,
                                width: editForm.width,
                                height: editForm.height,
                                font_size: editForm.font_size,
                                font_family: editForm.font_family,
                                color: editForm.color,
                              };
                              setEdits(updatedEdits);
                              setEditMode({ type: null, operation: null });
                              setSelectedEditIndex(null);
                              message.success('Text updated');
                            }
                          }}
                          disabled={!editForm.text.trim()}
                        >
                          Update Text
                        </Button>
                        <Button
                          block
                          danger
                          style={{ marginTop: 8 }}
                          onClick={() => {
                            if (selectedEditIndex !== null) {
                              handleDeleteEdit(selectedEditIndex);
                              setEditMode({ type: null, operation: null });
                              setSelectedEditIndex(null);
                            }
                          }}
                        >
                          Delete Text
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="primary"
                          block
                          onClick={() => {
                            setEditMode({ type: 'add', operation: null });
                          }}
                          disabled={!editForm.text.trim()}
                        >
                          Ready to Add - Click on PDF
                        </Button>
                        <Text type="secondary" style={{ fontSize: '12px', display: 'block', marginTop: 8 }}>
                          Enter text above, then click anywhere on the PDF to place it. You can drag it to move.
                        </Text>
                      </>
                    )}

                    <Divider />

                    <Text type="secondary" style={{ fontSize: '12px' }}>
                      {editMode.type === 'add'
                        ? 'Enter text and click on PDF to place it. Position can be changed by dragging.'
                        : 'Drag the text on PDF to change its position.'}
                    </Text>
                  </Space>
                </Drawer>

                <ReplaceTextPanel
                  op={selectedReplace}
                  editKey={selectedEditIndex}
                  fresh={!!selectedReplace?.uid && selectedReplace.uid === freshUid}
                  onChange={(patch) => {
                    if (selectedEditIndex === null) return;
                    const touched: Partial<TextEditOperation> = {};
                    if (patch.text !== undefined) touched.text_touched = true;
                    if (patch.font_family !== undefined) touched.font_touched = true;
                    if (patch.shadow && selectedReplace?.shadow_dx === undefined) {
                      const d = defaultShadow(selectedReplace?.font_size || 12);
                      Object.assign(touched, { shadow_dx: d.dx, shadow_dy: d.dy, shadow_blur: d.blur, shadow_opacity: d.opacity, shadow_color: '#000000' });
                    }
                    updateEdit(selectedEditIndex, { ...touched, ...patch });
                  }}
                  onMatchSize={() => selectedEditIndex !== null && updateEdit(selectedEditIndex, { auto_size: true })}
                  onDelete={() => selectedEditIndex !== null && handleDeleteEdit(selectedEditIndex)}
                  onClose={() => {
                    setSelectedEditIndex(null);
                    setFreshUid(null);
                  }}
                />
              </Card>

              {/* PDF Viewer */}
              <Card
                title={`PDF Viewer - Page ${currentPage} of ${numPages}`}
                extra={
                  <Space>
                    <Button
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage(currentPage - 1)}
                    >
                      Previous
                    </Button>
                    <InputNumber
                      min={1}
                      max={numPages}
                      value={currentPage}
                      onChange={(val) => val && setCurrentPage(val)}
                    />
                    <Button
                      disabled={currentPage >= numPages}
                      onClick={() => setCurrentPage(currentPage + 1)}
                    >
                      Next
                    </Button>
                    <Select
                      value={pageScale}
                      onChange={setPageScale}
                      style={{ width: 100 }}
                      options={[
                        { value: 0.5, label: '50%' },
                        { value: 0.75, label: '75%' },
                        { value: 1.0, label: '100%' },
                        { value: 1.25, label: '125%' },
                        { value: 1.5, label: '150%' },
                        { value: 2.0, label: '200%' },
                      ]}
                    />
                  </Space>
                }
              >
                <div
                  ref={canvasRef}
                  onClick={handlePageClick}
                  style={{
                    position: 'relative',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'flex-start',
                    minHeight: '600px',
                    border: editMode.type === 'add' || pickingOnPage ? '2px dashed #1890ff' : '1px solid #d9d9d9',
                    borderRadius: '4px',
                    padding: '16px',
                    cursor: editMode.type === 'add' || pickingOnPage ? 'crosshair' : 'default',
                    background: '#fafafa',
                    overflow: 'auto',
                  }}
                >
                  <div
                    ref={pageRef}
                    data-testid="pdf-page"
                    style={{ position: 'relative', userSelect: pickingOnPage ? 'none' : undefined }}
                    onMouseDown={handlePageMouseDown}
                  >
                    <Document
                      file={pdfUrl}
                      onLoadSuccess={onDocumentLoadSuccess}
                      onLoadError={(error) => {
                        console.error('PDF Document load error:', error);
                        message.error(`Failed to load PDF: ${error?.message || 'Unknown error'}`);
                      }}
                      loading={
                        <div style={{ padding: '20px', textAlign: 'center' }}>
                          <Spin size="large" />
                          <Text style={{ display: 'block', marginTop: '16px' }}>
                            Loading PDF...
                          </Text>
                        </div>
                      }
                      error={
                        <div style={{ padding: '20px', textAlign: 'center' }}>
                          <Text type="danger">Failed to load PDF</Text>
                          <br />
                          <Text type="secondary" style={{ fontSize: '12px', display: 'block', marginTop: '8px' }}>
                            Please check the browser console for details
                          </Text>
                        </div>
                      }
                    >
                      <Page
                        pageNumber={currentPage}
                        scale={pageScale}
                        renderTextLayer={!pickingOnPage}
                        renderAnnotationLayer={true}
                        onLoadSuccess={onPageLoadSuccess}
                      />
                    </Document>

                    {/* Covers over the old text of each text change and where each shape was */}
                    {coverEdits.map(({ edit, index }) => {
                      const style: React.CSSProperties = {
                        position: 'absolute',
                        left: edit.x * pageScale,
                        top: edit.y * pageScale,
                        width: (edit.width || 0) * pageScale,
                        height: (edit.height || 0) * pageScale,
                        pointerEvents: 'none',
                      };
                      if (edit.fill === 'image' && edit.fill_image) {
                        return (
                          <img
                            key={`cover-${index}`}
                            data-testid={edit.operation === 'shape' ? 'shape-cover' : undefined}
                            src={edit.fill_image}
                            alt=""
                            style={style}
                          />
                        );
                      }
                      if (edit.fill === 'color') {
                        return <div key={`cover-${index}`} style={{ ...style, background: edit.fill_color }} />;
                      }
                      return null;
                    })}

                    {/* Each shape at its new place, over every cover; the selected one outlined */}
                    {shapeEdits.map(({ edit, index }) => {
                      const selected = selectedEditIndex === index;
                      const style: React.CSSProperties = {
                        position: 'absolute',
                        left: (edit.x + (edit.element_dx || 0)) * pageScale,
                        top: (edit.y + (edit.element_dy || 0)) * pageScale,
                        width: (edit.width || 0) * pageScale,
                        height: (edit.height || 0) * pageScale,
                        pointerEvents: 'none',
                      };
                      return (
                        <React.Fragment key={`shape-${index}`}>
                          {!isIdleShape(edit) && !edit.element_removed && edit.element_image && (
                            <img data-testid="shape-image" src={edit.element_image} alt="" style={style} />
                          )}
                          {selected && !edit.element_removed && edit.outline_image && (
                            <img data-testid="shape-outline" src={edit.outline_image} alt="" style={style} />
                          )}
                        </React.Fragment>
                      );
                    })}

                    {/* New text of each text change, laid out the way the server draws it */}
                    {pageSizePt && replaceEdits.length > 0 && (
                      <svg
                        width={pageSizePt.width * pageScale}
                        height={pageSizePt.height * pageScale}
                        viewBox={`0 0 ${pageSizePt.width} ${pageSizePt.height}`}
                        style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', overflow: 'visible' }}
                      >
                        {replaceEdits.map(({ edit, index }) => {
                          if (!edit.text?.trim()) return null;
                          const font = editorFont(edit.font_family);
                          const size = edit.font_size || 12;
                          const box = edit.text_box ?? { x: edit.x, y: edit.y, width: edit.width || 0, height: edit.height || 0 };
                          const lines = layoutLines(edit.text, font.cap, size, edit.line_height, box, edit.align);
                          const textProps = {
                            fontFamily: font.css,
                            fontWeight: font.weight ?? 400,
                            fontSize: size,
                            textAnchor: svgAnchor(edit.align),
                            style: { fontKerning: 'none', whiteSpace: 'pre' } as React.CSSProperties,
                          };
                          const sh = edit.shadow ? shadowOf(edit) : null;
                          // The server blurs the shadow only for fonts it has a file for
                          const soft = !!sh && sh.blur >= 0.05 && !!font.file;
                          const filterId = `pdfe-shadow-${index}`;
                          return (
                            <g key={`text-${index}`} data-testid="replacement-text">
                              {sh && soft && (
                                <filter
                                  id={filterId}
                                  filterUnits="userSpaceOnUse"
                                  x={0}
                                  y={0}
                                  width={pageSizePt.width}
                                  height={pageSizePt.height}
                                >
                                  <feGaussianBlur stdDeviation={sh.blur} />
                                </filter>
                              )}
                              {sh && (
                                <g
                                  data-testid="replacement-shadow"
                                  filter={soft ? `url(#${filterId})` : undefined}
                                  opacity={sh.opacity}
                                >
                                  {lines.map((l, i) => (
                                    <text key={`s${i}`} x={l.x + sh.dx} y={l.baseline + sh.dy} fill={edit.shadow_color || '#000'} {...textProps}>
                                      {l.text}
                                    </text>
                                  ))}
                                </g>
                              )}
                              {lines.map((l, i) => (
                                <text key={i} x={l.x} y={l.baseline} fill={edit.color || '#000'} {...textProps}>
                                  {l.text}
                                </text>
                              ))}
                            </g>
                          );
                        })}
                      </svg>
                    )}

                    {/* Handles to select and drag each shape */}
                    {shapeEdits.map(({ edit, index }) => {
                      if (edit.element_removed) return null;
                      const selected = selectedEditIndex === index;
                      return (
                        <div
                          key={`shape-handle-${index}`}
                          className="pdf-text-overlay"
                          data-testid="shape-handle"
                          title="Drag to move; Delete takes it away"
                          onMouseDown={(e) => {
                            // Shift+click adds to the shape instead (the page handles it)
                            if (shapeMode && e.shiftKey) return;
                            e.stopPropagation();
                            selectEdit(index);
                            handleDragStart(e, index);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            position: 'absolute',
                            left: (edit.x + (edit.element_dx || 0)) * pageScale,
                            top: (edit.y + (edit.element_dy || 0)) * pageScale,
                            width: (edit.width || 0) * pageScale,
                            height: (edit.height || 0) * pageScale,
                            outline: selected ? '1px dashed #1890ff' : undefined,
                            cursor: 'move',
                            zIndex: selected ? 10 : 2,
                          }}
                        />
                      );
                    })}

                    {/* What can be done with the selected shape, just above it (nothing on the page moves) */}
                    {selectedShape && selectedEditIndex !== null && selectedShape.page_number === currentPage && (
                      <div
                        className="pdf-text-overlay"
                        data-testid="shape-actions"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          position: 'absolute',
                          left: (selectedShape.x + (selectedShape.element_removed ? 0 : selectedShape.element_dx || 0)) * pageScale,
                          top: Math.max(
                            0,
                            (selectedShape.y + (selectedShape.element_removed ? 0 : selectedShape.element_dy || 0)) * pageScale - 34,
                          ),
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '3px 6px',
                          background: 'rgba(255, 255, 255, 0.95)',
                          border: '1px solid #d9d9d9',
                          borderRadius: 6,
                          boxShadow: '0 2px 6px rgba(0, 0, 0, 0.15)',
                          whiteSpace: 'nowrap',
                          zIndex: 25,
                        }}
                      >
                        <Text style={{ fontSize: 12 }}>
                          {selectedShape.element_removed ? 'Taken away' : isIdleShape(selectedShape) ? 'Selected' : 'Moved'}
                        </Text>
                        {selectedShape.element_removed ? (
                          <Button size="small" onClick={() => updateEdit(selectedEditIndex, { element_removed: false })}>
                            Put it back
                          </Button>
                        ) : (
                          <Button
                            size="small"
                            danger
                            icon={<DeleteOutlined />}
                            onClick={() => updateEdit(selectedEditIndex, { element_removed: true })}
                          >
                            Delete
                          </Button>
                        )}
                        {!isIdleShape(selectedShape) && (
                          <Button size="small" icon={<UndoOutlined />} onClick={() => handleDeleteEdit(selectedEditIndex)}>
                            Undo
                          </Button>
                        )}
                      </div>
                    )}

                    {/* Handles to select and drag the new text */}
                    {replaceEdits.map(({ edit, index }) => {
                      const box = edit.text_box ?? { x: edit.x, y: edit.y, width: edit.width || 0, height: edit.height || 0 };
                      const selected = selectedEditIndex === index;
                      return (
                        <React.Fragment key={`handle-${index}`}>
                          {selected && (
                            <div
                              style={{
                                position: 'absolute',
                                left: edit.x * pageScale,
                                top: edit.y * pageScale,
                                width: (edit.width || 0) * pageScale,
                                height: (edit.height || 0) * pageScale,
                                outline: '1px dashed rgba(250, 140, 22, 0.9)',
                                pointerEvents: 'none',
                              }}
                            />
                          )}
                          <div
                            className="pdf-text-overlay"
                            data-testid="replacement-handle"
                            title="Click to edit, drag to move"
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              selectEdit(index);
                              handleDragStart(e, index);
                            }}
                            onClick={(e) => e.stopPropagation()}
                            style={{
                              position: 'absolute',
                              left: box.x * pageScale,
                              top: box.y * pageScale,
                              width: box.width * pageScale,
                              height: box.height * pageScale,
                              border: selected ? '2px solid #1890ff' : '1px dashed transparent',
                              background: selected ? 'rgba(24, 144, 255, 0.06)' : 'transparent',
                              cursor: 'move',
                              zIndex: selected ? 10 : 2,
                            }}
                          />
                        </React.Fragment>
                      );
                    })}

                    {/* Text Overlays */}
                    {pageEdits
                      .filter(({ edit }) => edit.operation !== 'replace' && edit.operation !== 'shape')
                      .map(({ edit, index }) => {
                        const isSelected = selectedEditIndex === index;
                        const isDragging = draggingIndex === index;
                        const font = editorFont(edit.font_family);

                        return (
                          <div
                            key={index}
                            className="pdf-text-overlay"
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              handleDragStart(e, index);
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectEdit(index);
                            }}
                            style={{
                              position: 'absolute',
                              left: `${edit.x * pageScale}px`,
                              top: `${edit.y * pageScale}px`,
                              width: `${(edit.width || 200) * pageScale}px`,
                              minHeight: `${(edit.height || 20) * pageScale}px`,
                              padding: '2px 4px',
                              fontSize: `${(edit.font_size || 12) * pageScale}px`,
                              fontFamily: font.css,
                              fontWeight: font.weight ?? 400,
                              color: edit.color || '#000000',
                              backgroundColor: isSelected || isDragging
                                ? 'rgba(24, 144, 255, 0.2)'
                                : 'transparent',
                              border: isSelected || isDragging
                                ? '2px solid #1890ff'
                                : '1px dashed transparent',
                              borderRadius: '2px',
                              cursor: 'move',
                              pointerEvents: 'auto',
                              userSelect: 'none',
                              zIndex: isSelected || isDragging ? 10 : 1,
                              whiteSpace: 'pre-wrap',
                              wordWrap: 'break-word',
                              overflow: 'hidden',
                            }}
                            title={`${edit.text}\nClick to select, drag to move`}
                          >
                            {edit.text || '(Empty)'}
                          </div>
                        );
                      })}

                    {/* The box being drawn for Change Text */}
                    {drawRect && (
                      <div
                        style={{
                          position: 'absolute',
                          left: Math.min(drawRect.x0, drawRect.x1) * pageScale,
                          top: Math.min(drawRect.y0, drawRect.y1) * pageScale,
                          width: Math.abs(drawRect.x1 - drawRect.x0) * pageScale,
                          height: Math.abs(drawRect.y1 - drawRect.y0) * pageScale,
                          border: '2px dashed #1890ff',
                          background: 'rgba(24, 144, 255, 0.08)',
                          pointerEvents: 'none',
                          zIndex: 20,
                        }}
                      />
                    )}

                    {analyzing && (
                      <div
                        style={{
                          position: 'absolute',
                          inset: 0,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'rgba(255, 255, 255, 0.35)',
                          zIndex: 30,
                        }}
                      >
                        <Spin
                          tip={shapeMode ? 'Finding the shape and what is behind it...' : 'Reading the text and its background...'}
                          size="large"
                        >
                          <div style={{ width: 200, height: 80 }} />
                        </Spin>
                      </div>
                    )}
                  </div>
                </div>
              </Card>

              {/* Edits List, under the page so adding one never moves the page (a shape only picked isn't an edit) */}
              {savableEdits.length > 0 && (
                <Card title={`Pending Edits (${savableEdits.length})`} size="small">
                  {edits.map((edit, index) => isIdleShape(edit) ? null : (
                    <div
                      key={index}
                      onClick={() => {
                        if (edit.page_number === currentPage) {
                          selectEdit(index);
                        } else {
                          setCurrentPage(edit.page_number);
                          setTimeout(() => selectEdit(index), 100);
                        }
                      }}
                      style={{
                        marginBottom: '8px',
                        padding: '8px',
                        background: selectedEditIndex === index ? '#e6f7ff' : '#f5f5f5',
                        border: selectedEditIndex === index ? '2px solid #1890ff' : '1px solid #d9d9d9',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      <Space>
                        <Text>
                          {edit.operation === 'shape' ? (
                            <>
                              <strong>
                                {edit.element_removed ? 'shape taken away' : 'shape moved'}
                              </strong>{' '}
                              - Page {edit.page_number}
                            </>
                          ) : edit.operation === 'replace' ? (
                            <>
                              <strong>change text</strong> - Page {edit.page_number}:{' '}
                              {edit.text?.trim() ? `"${edit.text}"` : '(old text erased)'}
                            </>
                          ) : (
                            <>
                              <strong>{edit.operation}</strong> - Page {edit.page_number}: "{edit.text}"
                              (X: {edit.x}, Y: {edit.y})
                            </>
                          )}
                        </Text>
                        <Button
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label="Remove edit"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteEdit(index);
                          }}
                        />
                      </Space>
                    </div>
                  ))}
                </Card>
              )}
            </>
          )}
        </Space>
      </Card>
    </Content>
  );
};

export default PDFEditor;
