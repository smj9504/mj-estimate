/**
 * Fonts the PDF editor writes with.
 *
 * The display fonts are the same TTF files the server embeds
 * (backend/app/domains/pdf_editor/fonts/). The Latin ones are served from
 * public/fonts/pdf-editor/; the Korean ones are ~3 MB each, so only the server
 * keeps them and they're downloaded from the API the first time Korean is typed.
 * Either way the on-screen preview and the saved PDF use identical glyphs. Cap
 * height ratios must match backend/app/domains/pdf_editor/fonts.py.
 */
import pdfEditorService from '../../services/pdfEditorService';

export interface EditorFont {
  id: string;
  label: string;
  /** CSS font-family used for the preview and for measuring */
  css: string;
  /** cap height / em */
  cap: number;
  /** bundled TTF in public/fonts/pdf-editor/ (PDF base fonts have none) */
  file?: string;
  /** Downloaded from the server instead of public/ */
  remote?: boolean;
  /** Has Hangul (Korean) letters */
  hangul?: boolean;
  weight?: number;
}

export const EDITOR_FONTS: EditorFont[] = [
  { id: 'RobotoCondensed-Black', label: 'Roboto Condensed Black', css: '"pdfe-RobotoCondensed-Black"', cap: 0.7109, file: 'RobotoCondensed-Black.ttf' },
  { id: 'Anton', label: 'Anton', css: '"pdfe-Anton"', cap: 0.8594, file: 'Anton.ttf' },
  { id: 'Teko-SemiBold', label: 'Teko SemiBold', css: '"pdfe-Teko-SemiBold"', cap: 0.636, file: 'Teko-SemiBold.ttf' },
  { id: 'Teko-Bold', label: 'Teko Bold', css: '"pdfe-Teko-Bold"', cap: 0.642, file: 'Teko-Bold.ttf' },
  { id: 'Oswald-Bold', label: 'Oswald Bold', css: '"pdfe-Oswald-Bold"', cap: 0.81, file: 'Oswald-Bold.ttf' },
  { id: 'BebasNeue', label: 'Bebas Neue', css: '"pdfe-BebasNeue"', cap: 0.7, file: 'BebasNeue.ttf' },
  { id: 'BarlowCondensed-ExtraBold', label: 'Barlow Condensed ExtraBold', css: '"pdfe-BarlowCondensed-ExtraBold"', cap: 0.7, file: 'BarlowCondensed-ExtraBold.ttf' },
  { id: 'SairaSemiCondensed-ExtraBold', label: 'Saira Semi Condensed ExtraBold', css: '"pdfe-SairaSemiCondensed-ExtraBold"', cap: 0.688, file: 'SairaSemiCondensed-ExtraBold.ttf' },
  { id: 'ArchivoBlack', label: 'Archivo Black', css: '"pdfe-ArchivoBlack"', cap: 0.688, file: 'ArchivoBlack.ttf' },
  { id: 'Montserrat-ExtraBold', label: 'Montserrat ExtraBold', css: '"pdfe-Montserrat-ExtraBold"', cap: 0.7, file: 'Montserrat-ExtraBold.ttf' },
  // Korean (also has Latin letters)
  { id: 'NotoSansKR-Black', label: 'Noto Sans KR Black (한글)', css: '"pdfe-NotoSansKR-Black"', cap: 0.733, file: 'NotoSansKR-Black.ttf', remote: true, hangul: true },
  { id: 'NotoSansKR-Bold', label: 'Noto Sans KR Bold (한글)', css: '"pdfe-NotoSansKR-Bold"', cap: 0.733, file: 'NotoSansKR-Bold.ttf', remote: true, hangul: true },
  // PDF base fonts; Arial has Helvetica's widths
  { id: 'Helvetica', label: 'Helvetica', css: 'Helvetica, Arial, sans-serif', cap: 0.718 },
  { id: 'Helvetica-Bold', label: 'Helvetica Bold', css: 'Helvetica, Arial, sans-serif', cap: 0.718, weight: 700 },
  { id: 'Times-Roman', label: 'Times Roman', css: '"Times New Roman", Times, serif', cap: 0.662 },
  { id: 'Courier', label: 'Courier', css: '"Courier New", Courier, monospace', cap: 0.562 },
];

export const DEFAULT_REPLACE_FONT = 'RobotoCondensed-Black';
export const DEFAULT_KOREAN_FONT = 'NotoSansKR-Black';

export function editorFont(id: string | undefined): EditorFont {
  return EDITOR_FONTS.find((f) => f.id === id) ?? EDITOR_FONTS.find((f) => f.id === 'Helvetica')!;
}

/** CSS `font` shorthand for canvas measuring */
export function cssFont(id: string | undefined, sizePx: number): string {
  const f = editorFont(id);
  return `${f.weight ?? 400} ${sizePx}px ${f.css}`;
}

const HANGUL = /[ᄀ-ᇿㄱ-ㆎ가-힣]/;

export function hasHangul(text: string | undefined): boolean {
  return !!text && HANGUL.test(text);
}

/** The font to write `text` in: Korean text needs a Korean font, or it prints as empty boxes */
export function fontForText(fontId: string | undefined, text: string | undefined): string {
  const font = editorFont(fontId);
  if (hasHangul(text) && !font.hangul) return DEFAULT_KOREAN_FONT;
  return font.id;
}

async function addFace(f: EditorFont): Promise<void> {
  const source = f.remote ? await pdfEditorService.fetchFont(f.id) : `url(/fonts/pdf-editor/${f.file})`;
  const face = new FontFace(f.css.replace(/"/g, ''), source);
  await face.load();
  document.fonts.add(face);
}

let loading: Promise<void> | null = null;

/** Register the fonts kept in public/ with the document and wait until they can be drawn. */
export function loadEditorFonts(): Promise<void> {
  if (loading) return loading;
  loading = Promise.all(EDITOR_FONTS.filter((f) => f.file && !f.remote).map(addFace))
    .then(() => undefined)
    .catch((err) => {
      loading = null;
      throw err;
    });
  return loading;
}

const remoteLoads = new Map<string, Promise<void>>();

/** Make sure one font can be drawn, downloading it from the server if it's one of those */
export function loadFont(id: string | undefined): Promise<void> {
  const f = editorFont(id);
  if (!f.file) return Promise.resolve();
  if (!f.remote) return loadEditorFonts();
  let p = remoteLoads.get(f.id);
  if (!p) {
    p = addFace(f).catch((err) => {
      remoteLoads.delete(f.id);
      throw err;
    });
    remoteLoads.set(f.id, p);
  }
  return p;
}
