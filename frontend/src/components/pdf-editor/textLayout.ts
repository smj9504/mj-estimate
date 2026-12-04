/**
 * Where replacement text goes, and how big it is.
 *
 * `layoutLines` is the same rule the server draws with
 * (backend/app/domains/pdf_editor/service.py layout_lines): the block from the
 * first line's cap height down to the last baseline is centred in the text box.
 * All numbers are page points, y measured down from the top.
 */

export type TextAlign = 'left' | 'center' | 'right';

export interface BoxPt {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaidOutLine {
  text: string;
  x: number;
  baseline: number;
}

export const DEFAULT_LINE_HEIGHT = 1.15;
export const SHADOW_ALPHA = 0.45;

export function shadowOffset(fontSize: number): number {
  return Math.max(1, fontSize * 0.04);
}

export interface ShadowSettings {
  /** Offset right and down, points */
  dx: number;
  dy: number;
  /** Gaussian blur (standard deviation), points */
  blur: number;
  /** 0-1 */
  opacity: number;
}

/** A soft shadow for text whose old version had none */
export function defaultShadow(fontSize: number): ShadowSettings {
  const r = (v: number) => Math.round(v * 10) / 10;
  return { dx: r(fontSize * 0.03), dy: r(fontSize * 0.05), blur: r(Math.max(0.5, fontSize * 0.04)), opacity: 0.6 };
}

/**
 * The shadow a text change is drawn with, as the server reads its fields: one
 * saved without shadow settings gets the old crisp shadow.
 */
export function shadowOf(op: {
  font_size?: number;
  shadow_dx?: number;
  shadow_dy?: number;
  shadow_blur?: number;
  shadow_opacity?: number;
}): ShadowSettings {
  const size = op.font_size || 12;
  if (op.shadow_dx === undefined && op.shadow_dy === undefined && op.shadow_blur === undefined) {
    const off = shadowOffset(size);
    return { dx: off, dy: off, blur: 0, opacity: SHADOW_ALPHA };
  }
  return {
    dx: op.shadow_dx ?? 0,
    dy: op.shadow_dy ?? 0,
    blur: op.shadow_blur ?? 0,
    opacity: op.shadow_opacity ?? SHADOW_ALPHA,
  };
}

export function splitLines(text: string): string[] {
  return text.replace(/\r/g, '').split('\n');
}

export function layoutLines(
  text: string,
  capRatio: number,
  fontSize: number,
  lineHeight: number | undefined,
  box: BoxPt,
  align: TextAlign | undefined,
): LaidOutLine[] {
  const lines = splitLines(text);
  const cap = capRatio * fontSize;
  const pitch = (lineHeight || DEFAULT_LINE_HEIGHT) * fontSize;
  const block = cap + (lines.length - 1) * pitch;
  const firstBaseline = box.y + (box.height - block) / 2 + cap;
  const x = align === 'left' ? box.x : align === 'right' ? box.x + box.width : box.x + box.width / 2;
  return lines.map((line, i) => ({ text: line, x, baseline: firstBaseline + i * pitch }));
}

export function svgAnchor(align: TextAlign | undefined): 'start' | 'middle' | 'end' {
  return align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
}

/**
 * Font size for new text: capitals as tall as the old text's (`capHeight`),
 * shrunk if needed so every line fits `maxWidth` and the lines fit `maxHeight`.
 * `measure(line, size)` returns a line's width in points at that size.
 */
export function fitFontSize(opts: {
  text: string;
  capRatio: number;
  capHeight: number;
  lineHeight?: number;
  maxWidth: number;
  maxHeight: number;
  measure: (line: string, size: number) => number;
}): number {
  const { text, capRatio, capHeight, maxWidth, maxHeight, measure } = opts;
  const lineHeight = opts.lineHeight || DEFAULT_LINE_HEIGHT;
  let size = capHeight / capRatio;
  const lines = splitLines(text);
  const widest = Math.max(0, ...lines.map((l) => measure(l, size)));
  if (widest > maxWidth && widest > 0) size *= maxWidth / widest;
  const blockPerSize = capRatio + (lines.length - 1) * lineHeight;
  if (blockPerSize * size > maxHeight) size = maxHeight / blockPerSize;
  return Math.max(1, Math.round(size * 10) / 10);
}
