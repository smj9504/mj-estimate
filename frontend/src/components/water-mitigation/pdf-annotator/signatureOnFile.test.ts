import { describe, expect, it } from 'vitest';
import { fillFromFile, fitInBox, hasClientSignatureLine } from './signatureOnFile';
import type { PageAnnotations, SignatureFieldPlacement } from './types';

const LETTER = { width: 612, height: 792 };
const SIGNATURE = { image: 'data:image/png;base64,c2ln', width: 300, height: 100 };
const INITIAL = { image: 'data:image/png;base64,aW5p', width: 80, height: 80 };

const line = (
  id: string, fieldType: SignatureFieldPlacement['fieldType'], over: Partial<SignatureFieldPlacement> = {},
): SignatureFieldPlacement => ({
  id, fieldType, signerRole: 'homeowner', pageIndex: 0, x: 0.1, y: 0.8, width: 0.3, height: 0.05, label: '', ...over,
});

const fill = (
  fields: SignatureFieldPlacement[],
  marks: Parameters<typeof fillFromFile>[0]['marks'] = { signature: SIGNATURE, initial: INITIAL },
  annotations: Record<number, PageAnnotations> = {},
) => {
  let n = 0;
  return fillFromFile({
    fields, marks, annotations, pages: [LETTER, LETTER], today: '12/28/2026', newId: () => `new${++n}`,
  });
};

describe('fitInBox', () => {
  it('keeps the proportions and stays inside, centred', () => {
    const box = { x: 0.1, y: 0.8, width: 0.3, height: 0.05 };
    const at = fitInBox(box, SIGNATURE, LETTER);
    expect((at.width * LETTER.width) / (at.height * LETTER.height)).toBeCloseTo(3);
    expect(at.height).toBeCloseTo(box.height);
    expect(at.x + at.width / 2).toBeCloseTo(0.25);
    expect(at.y).toBeCloseTo(0.8);
  });
});

describe('fillFromFile', () => {
  it("signs, initials and dates the client's lines on every page", () => {
    const result = fill([
      line('i', 'initial'),
      line('s', 'signature', { pageIndex: 1 }),
      line('d', 'date_signed', { pageIndex: 1 }),
    ]);
    expect(result.annotations[0].signatures).toMatchObject([{ fieldId: 'i', imageData: INITIAL.image, onFile: true }]);
    expect(result.annotations[1].signatures).toMatchObject([{ fieldId: 's', imageData: SIGNATURE.image, onFile: true }]);
    expect(result.annotations[1].texts).toMatchObject([{ id: 'field_d', text: '12/28/2026', pageIndex: 1 }]);
    expect(result).toMatchObject({ first: { id: 'i' }, left: 0 });
    expect(result.placed).toHaveLength(2);
  });

  it("leaves the company's and a witness's lines", () => {
    const result = fill([
      line('c', 'signature', { signerRole: 'company_rep' }),
      line('cd', 'date_signed', { signerRole: 'company_rep' }),
      line('w', 'signature', { signerRole: 'witness' }),
    ]);
    expect(result).toMatchObject({ annotations: {}, placed: [], first: null, left: 0 });
  });

  it('counts the initials lines left when there are no initials on file', () => {
    const result = fill([line('s', 'signature'), line('i', 'initial')], { signature: SIGNATURE });
    expect(result.annotations[0].signatures.map(mark => mark.fieldId)).toEqual(['s']);
    expect(result.left).toBe(1);
  });

  it('keeps what is already on the page, and the lines already signed and dated', () => {
    const drawn = { id: 'a', pageIndex: 0, x: 0, y: 0, width: 0.1, height: 0.1, imageData: 'drawn', fieldId: 's' };
    const date = {
      id: 'field_d', pageIndex: 0, x: 0, y: 0, text: '01/02/2026', fontSize: 12, fontFamily: 'Arial',
      color: '#000000', bold: false, italic: false,
    };
    const before = { 0: { texts: [date], signatures: [drawn] } };
    const result = fill([line('s', 'signature'), line('i', 'initial'), line('d', 'date_signed')], undefined, before);
    expect(result.annotations[0].signatures.map(mark => mark.fieldId)).toEqual(['s', 'i']);
    expect(result.annotations[0].signatures[0]).toBe(drawn);
    expect(result.annotations[0].texts).toEqual([date]);
    expect(before[0].signatures).toHaveLength(1);
  });

  it('dates nothing when nothing was signed', () => {
    expect(fill([line('d', 'date_signed')]).annotations).toEqual({});
  });
});

describe('hasClientSignatureLine', () => {
  it("is the client's signature line only", () => {
    expect(hasClientSignatureLine([line('s', 'signature')])).toBe(true);
    expect(hasClientSignatureLine([line('i', 'initial'), line('c', 'signature', { signerRole: 'company_rep' })])).toBe(false);
    expect(hasClientSignatureLine(undefined)).toBe(false);
  });
});
