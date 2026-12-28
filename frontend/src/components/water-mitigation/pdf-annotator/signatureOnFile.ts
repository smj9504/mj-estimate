/**
 * Where a client's signature on file goes on a document (kept on the client,
 * backend client/client_signatures.py): on the client's own lines, the same as
 * on contracts (backend contract/signature_on_file.py). Someone else's lines
 * (the company's, a witness's) are left for them, and so is a line of the
 * client's that is already signed.
 */

import type {
  PageAnnotations, PdfSignatureAnnotation, PdfTextAnnotation, SignatureFieldPlacement,
} from './types';

export const CLIENT_ROLE = 'homeowner';

export interface Size {
  width: number;
  height: number;
}

/** An image on file, with its own size in pixels */
export interface FileMark extends Size {
  image: string;
}

type Annotations = Record<number, PageAnnotations>;
type Line = Pick<SignatureFieldPlacement, 'fieldType' | 'signerRole'>;

export const clientLines = <T extends Line>(fields?: T[] | null): T[] =>
  (fields || []).filter(field => field.signerRole === CLIENT_ROLE);

/** The lines a document has for the client to sign: a date alone isn't one */
export const hasClientSignatureLine = (fields?: Line[] | null) =>
  clientLines(fields).some(field => field.fieldType === 'signature');

/** The mark centred in the line's box at its own proportions, in page ratios.
 *  Fit in points, since a ratio of the width isn't one of the height. */
export const fitInBox = (box: { x: number; y: number } & Size, mark: Size, page: Size) => {
  const boxW = box.width * page.width;
  const boxH = box.height * page.height;
  const fit = Math.min(boxW / mark.width, boxH / mark.height);
  const width = (mark.width * fit) / page.width;
  const height = (mark.height * fit) / page.height;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
};

export const dateTextId = (field: Pick<SignatureFieldPlacement, 'id'>) => `field_${field.id}`;

/** A date line's day, as the text the annotator shows and prints */
export const dateAnnotation = (field: SignatureFieldPlacement, today: string): PdfTextAnnotation => ({
  id: dateTextId(field),
  pageIndex: field.pageIndex,
  x: field.x,
  y: field.y + (field.height - 0.02) / 2,
  text: today,
  fontSize: 12,
  fontFamily: 'Arial',
  color: '#000000',
  bold: false,
  italic: false,
});

interface FillInput {
  fields?: SignatureFieldPlacement[] | null;
  marks: { signature?: FileMark | null; initial?: FileMark | null };
  /** Each page's size in points */
  pages: Size[];
  annotations: Annotations;
  today: string;
  newId: () => string;
}

export interface FillResult {
  annotations: Annotations;
  /** The marks this put on, by annotation id, with the image each shows */
  placed: { id: string; image: string }[];
  /** The first line signed, to show */
  first: SignatureFieldPlacement | null;
  /** The client's lines still to sign: nothing on file fills them */
  left: number;
}

/** The client's empty lines filled from the file: signature, initials, and
 *  the day on their date lines once a mark went on */
export const fillFromFile = ({ fields, marks, pages, annotations, today, newId }: FillInput): FillResult => {
  const next: Annotations = { ...annotations };
  const pageOf = (index: number) => next[index] || { texts: [], signatures: [] };
  const lines = clientLines(fields).filter(field => pages[field.pageIndex]);
  const signed = new Set(
    Object.values(annotations).flatMap(page => page.signatures.map(mark => mark.fieldId)).filter(Boolean),
  );
  const placed: FillResult['placed'] = [];
  let first: SignatureFieldPlacement | null = null;
  let left = 0;

  lines.filter(field => field.fieldType !== 'date_signed' && !signed.has(field.id)).forEach(field => {
    const mark = field.fieldType === 'initial' ? marks.initial : marks.signature;
    if (!mark) {
      left += 1;
      return;
    }
    const annotation: PdfSignatureAnnotation = {
      id: newId(),
      pageIndex: field.pageIndex,
      ...fitInBox(field, mark, pages[field.pageIndex]),
      imageData: mark.image,
      fieldId: field.id,
      fieldType: field.fieldType,
      signerRole: field.signerRole,
      onFile: true,
    };
    const page = pageOf(field.pageIndex);
    next[field.pageIndex] = { ...page, signatures: [...page.signatures, annotation] };
    placed.push({ id: annotation.id, image: mark.image });
    if (!first || field.pageIndex < first.pageIndex) first = field;
  });

  if (placed.length > 0) {
    lines.filter(field => field.fieldType === 'date_signed').forEach(field => {
      const page = pageOf(field.pageIndex);
      if (page.texts.some(text => text.id === dateTextId(field))) return;
      next[field.pageIndex] = { ...page, texts: [...page.texts, dateAnnotation(field, today)] };
    });
  }

  return { annotations: next, placed, first, left };
};
