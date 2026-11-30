import { describe, expect, it } from 'vitest';
import { PAYMENT_METHODS, readPaymentMethod } from './paymentMethods';

describe('readPaymentMethod', () => {
  it('reads a listed method by its code or its name', () => {
    expect(readPaymentMethod('CK', '#12')).toEqual({ method: 'CK', reference: '#12' });
    expect(readPaymentMethod(' check ', '#12')).toEqual({ method: 'CK', reference: '#12' });
    expect(readPaymentMethod('Bank Transfer')).toEqual({ method: 'BT', reference: '' });
  });

  it('keeps the name of one that is not listed, in the reference', () => {
    expect(readPaymentMethod('Money order', '#77')).toEqual({ method: 'OT', reference: 'Money order - #77' });
  });

  it('leaves a missing method, and another two-letter code, as they are', () => {
    expect(readPaymentMethod()).toEqual({ method: '', reference: '' });
    expect(readPaymentMethod('WT')).toEqual({ method: 'WT', reference: '' });
  });

  it('always fits the two letters that can be saved', () => {
    const written = [...PAYMENT_METHODS.map(m => m.label), 'Money order', 12345];
    expect(written.every(m => readPaymentMethod(m).method.length <= 2)).toBe(true);
  });
});
