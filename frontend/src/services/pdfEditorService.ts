import api from './api';

export interface TextEditOperation {
  /** 'shape': a shape that is part of the page (a sparkle, a quote sign), moved or taken away */
  operation: 'add' | 'delete' | 'modify' | 'replace' | 'shape';
  page_number: number;
  /** Page points from the top left. For 'replace' and 'shape': the area covered over */
  x: number;
  y: number;
  text?: string;
  width?: number;
  height?: number;
  font_size?: number;
  font_family?: string;
  color?: string;

  // 'replace' only: change text that is part of the page (e.g. lettering in a flyer picture)
  /** How the old text is hidden: a painted-out patch, a flat colour, or not at all */
  fill?: 'image' | 'color' | 'none';
  fill_color?: string;
  /** PNG data URL the size of x/y/width/height; transparent where the page shows through */
  fill_image?: string;
  /** Where the new text goes (page points) */
  text_box?: { x: number; y: number; width: number; height: number };
  align?: 'left' | 'center' | 'right';
  /** Line pitch / font size */
  line_height?: number;
  shadow?: boolean;
  /** Drop shadow offset right/down and Gaussian blur, in points */
  shadow_dx?: number;
  shadow_dy?: number;
  shadow_blur?: number;
  /** 0-1 */
  shadow_opacity?: number;
  shadow_color?: string;

  // 'shape' only (the area is covered with `fill_image`, the shape painted out)
  /** PNG data URL the size of x/y/width/height: the shape alone, transparent around it */
  element_image?: string;
  /** Where the shape is drawn again: this far right/down of where it was (points) */
  element_dx?: number;
  element_dy?: number;

  // Editor-only (never sent to the server)
  /** 'shape': taken away rather than moved */
  element_removed?: boolean;
  /** 'shape': the clicks and boxes that picked it (page points), to add to it later */
  pick_points?: { x: number; y: number }[];
  pick_boxes?: { x: number; y: number; width: number; height: number }[];
  /** 'shape': the picked area, shown while it's selected */
  outline_image?: string;
  /** Stable id while the edit is pending (its place in the list can change) */
  uid?: string;
  /** Cap height of the old text, in points */
  detected_cap_height?: number;
  /** Distance between the old lines, in points, when there were 2+ */
  detected_line_pitch?: number;
  /** Colours found in the old text, for the colour picker */
  detected_colors?: string[];
  /** Keep resizing the text to match the old text while it's edited */
  auto_size?: boolean;
  /** The old text's drop shadow, as found (points) */
  detected_shadow?: { dx: number; dy: number; blur: number; opacity: number };
  /** What the old text says, as read from the picture */
  old_text?: string;
  /** Size each font needs to match the old letters (points), from reading the old text */
  detected_font_sizes?: Record<string, number>;
  /** The font that looks most like the old letters */
  matched_font?: string;
  /** The person has typed in the new-text box (so a late reading never overwrites it) */
  text_touched?: boolean;
  /** The person has picked a font themselves (so the matched font never replaces it) */
  font_touched?: boolean;
}

export interface PDFEditRequest {
  file_id?: string;
  file_url?: string;
  edits: TextEditOperation[];
}

export interface PDFEditResponse {
  success: boolean;
  file_id?: string;
  file_url?: string;
  message: string;
}

export interface ReadTextResponse {
  text: string;
  /** 0-100 */
  confidence: number;
  /** False when the server has no OCR */
  available: boolean;
}

const EDITOR_ONLY_FIELDS = [
  'uid',
  'detected_cap_height',
  'detected_line_pitch',
  'detected_colors',
  'auto_size',
  'detected_shadow',
  'old_text',
  'detected_font_sizes',
  'matched_font',
  'text_touched',
  'font_touched',
  'element_removed',
  'pick_points',
  'pick_boxes',
  'outline_image',
] as const;

/** A shape that was picked but not moved or taken away yet: nothing to save */
export function isIdleShape(op: TextEditOperation): boolean {
  return op.operation === 'shape' && !op.element_removed && !op.element_dx && !op.element_dy;
}

export const pdfEditorService = {
  // Edit existing PDF
  async editPDF(request: PDFEditRequest): Promise<PDFEditResponse> {
    const edits = request.edits
      .filter((edit) => !isIdleShape(edit))
      .map((edit) => {
        const copy: Record<string, unknown> = { ...edit };
        // a shape taken away is only covered over
        if (edit.operation === 'shape' && edit.element_removed) delete copy.element_image;
        EDITOR_ONLY_FIELDS.forEach((key) => delete copy[key]);
        return copy;
      });
    const response = await api.post('/api/pdf-editor/edit', { ...request, edits });
    return response.data;
  },

  /** Read old lettering: `image` is a PNG data URL of the letters, black on white */
  async readText(image: string, lines: number): Promise<ReadTextResponse> {
    const response = await api.post(
      '/api/pdf-editor/read-text',
      { image, lines },
      { suppressErrorNotification: true, timeout: 45000 },
    );
    return response.data;
  },

  /** A font file the server keeps (the Korean fonts) */
  async fetchFont(id: string): Promise<ArrayBuffer> {
    const response = await api.get(`/api/pdf-editor/fonts/${encodeURIComponent(id)}`, {
      responseType: 'arraybuffer',
      timeout: 120000,
    });
    return response.data;
  },

  // Upload and edit PDF in one operation
  async uploadAndEdit(
    file: File,
    edits?: TextEditOperation[]
  ): Promise<PDFEditResponse> {
    const formData = new FormData();
    formData.append('file', file);

    if (edits && edits.length > 0) {
      formData.append(
        'request',
        JSON.stringify({ edits })
      );
    }

    const response = await api.post('/api/pdf-editor/upload-and-edit', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });

    return response.data;
  },
};

export default pdfEditorService;
