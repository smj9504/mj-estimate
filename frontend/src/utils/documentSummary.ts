/**
 * The optional summary an invoice or estimate prints below its totals. It
 * never changes the document's total. The PDFs add it up the same way
 * (backend/app/common/utils/document_summary.py).
 */
import { roundCurrency } from './money';

export interface SummaryLine {
  label: string;
  amount: number;
  /** Taken off the subtotal; its amount is entered without a minus sign */
  is_deduction: boolean;
}

export interface SummaryBlock {
  type: 'amounts' | 'text';
  title: string;
  lines: SummaryLine[];   // amounts
  total_label: string;    // amounts, e.g. "Work Completed to Date"
  text: string;           // text
}

export const newLine = (is_deduction = false): SummaryLine => ({
  label: is_deduction ? 'Deduction' : '',
  amount: 0,
  is_deduction,
});

export const newBlock = (type: SummaryBlock['type']): SummaryBlock => ({
  type,
  title: '',
  lines: type === 'amounts' ? [newLine()] : [],
  total_label: '',
  text: '',
});

const lineIsEmpty = (line: SummaryLine) => !line.label.trim() && !line.amount;

/** An amounts block added up, and which of its sums print */
export const addUp = (block: SummaryBlock) => {
  const lines = block.lines.filter(line => !lineIsEmpty(line));
  const sum = (of: SummaryLine[]) => of.reduce((total, line) => total + roundCurrency(line.amount || 0), 0);
  const deductions = lines.filter(line => line.is_deduction);
  const subtotal = roundCurrency(sum(lines.filter(line => !line.is_deduction)));
  const taken = deductions.reduce((total, line) => total + Math.abs(roundCurrency(line.amount || 0)), 0);
  return {
    subtotal,
    total: roundCurrency(subtotal - taken),
    showSubtotal: deductions.length > 0,
    showTotal: lines.length > 0 && (deductions.length > 0 || !!block.total_label.trim()),
  };
};

/** What to save: the blocks and lines with something in them ([] for none) */
export const summaryToSave = (blocks: SummaryBlock[] | null): SummaryBlock[] =>
  (blocks || [])
    .map(block => ({ ...block, lines: block.lines.filter(line => !lineIsEmpty(line)) }))
    .filter(block => (block.type === 'text' ? block.title.trim() || block.text.trim() : block.lines.length > 0));

/** As the editor holds a saved summary; null when there isn't one */
export const summaryFromSaved = (saved: SummaryBlock[] | null | undefined): SummaryBlock[] | null =>
  saved && saved.length > 0 ? saved : null;
