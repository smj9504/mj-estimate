import { describe, expect, it } from 'vitest';
import { fitFontSize, layoutLines } from './textLayout';

// Same cases as backend/tests/test_pdf_editor_replace.py: preview and saved PDF must agree
describe('layoutLines', () => {
  it('centres the capitals in the box', () => {
    const [line] = layoutLines('HELLO', 0.8594, 40, undefined, { x: 10, y: 100, width: 200, height: 50 }, 'center');
    expect(line.x).toBeCloseTo(110);
    expect(line.baseline - (0.8594 * 40) / 2).toBeCloseTo(125);
  });

  it('two lines, left and right', () => {
    const box = { x: 10, y: 0, width: 200, height: 100 };
    const lines = layoutLines('NO FIX,\nNO FEE!', 0.718, 20, 1.5, box, 'left');
    expect(lines.map((l) => l.text)).toEqual(['NO FIX,', 'NO FEE!']);
    expect(lines[0].x).toBe(10);
    expect(lines[1].baseline - lines[0].baseline).toBeCloseTo(30);
    const top = lines[0].baseline - 0.718 * 20;
    expect(top + (lines[1].baseline - top) / 2).toBeCloseTo(50);
    expect(layoutLines('A', 0.718, 20, undefined, box, 'right')[0].x).toBe(210);
  });
});

describe('fitFontSize', () => {
  const measure = (line: string, size: number) => line.length * size * 0.5;

  it('matches the old capitals when the text fits', () => {
    expect(fitFontSize({ text: 'ABC', capRatio: 0.7, capHeight: 35, maxWidth: 1000, maxHeight: 100, measure })).toBe(50);
  });

  it('shrinks to fit the width', () => {
    // 10 chars at size 50 = 250 wide; only 125 available
    expect(fitFontSize({ text: 'ABCDEFGHIJ', capRatio: 0.7, capHeight: 35, maxWidth: 125, maxHeight: 100, measure })).toBe(25);
  });

  it('shrinks to fit extra lines', () => {
    // two lines need (0.7 + 1.15) * size <= 74
    expect(fitFontSize({ text: 'AB\nCD', capRatio: 0.7, capHeight: 35, maxWidth: 1000, maxHeight: 74, measure })).toBe(40);
  });
});
