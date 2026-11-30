import { describe, expect, it } from 'vitest';
import { saveErrorMessage } from './saveError';

const FAILED = 'Failed to save invoice';
const refused = (status: number, detail: unknown) => ({ request: {}, response: { status, data: { detail } } });

describe('saveErrorMessage', () => {
  it('names the form field that is missing', () => {
    expect(saveErrorMessage({ errorFields: [{ name: ['x'], errors: ['Please select a client'] }] }, FAILED))
      .toBe('Failed to save invoice: Please select a client');
  });

  it('names the entry the server refused, counting from 1', () => {
    expect(saveErrorMessage(refused(422, [
      { loc: ['body', 'payments', 0, 'amount'], msg: 'Value error, Payment amount must be positive' },
    ]), FAILED)).toBe('Failed to save invoice. Payment 1, amount: Payment amount must be positive');
    expect(saveErrorMessage(refused(422, [
      { loc: ['body', 'items', 2, 'primary_group'], msg: 'String should have at most 255 characters' },
    ]), FAILED)).toBe('Failed to save invoice. Item 3, section name: use 255 characters or fewer');
  });

  it("says when the server didn't answer", () => {
    expect(saveErrorMessage({ request: {}, message: 'Network Error' }, FAILED)).toContain('no answer from the server');
  });

  it('shows a plain reason, but not what went wrong inside the server', () => {
    expect(saveErrorMessage(refused(404, 'Invoice not found'), FAILED)).toBe('Failed to save invoice: Invoice not found');
    expect(saveErrorMessage(refused(500, 'psycopg2.errors.Whatever [SQL: ...]'), FAILED)).toBe(FAILED);
    expect(saveErrorMessage(new Error('x is undefined'), FAILED)).toBe(FAILED);
    expect(saveErrorMessage(undefined, FAILED)).toBe(FAILED);
  });
});
