/** How a payment was made. It is saved as its code, which holds two letters. */
export const PAYMENT_METHODS = [
  { value: 'CA', label: 'Cash' },
  { value: 'CK', label: 'Check' },
  { value: 'CC', label: 'Credit Card' },
  { value: 'DC', label: 'Debit Card' },
  { value: 'BT', label: 'Bank Transfer' },
  { value: 'PP', label: 'PayPal' },
  { value: 'VM', label: 'Venmo' },
  { value: 'ZL', label: 'Zelle' },
  { value: 'OT', label: 'Other' },
];

/**
 * A method as written in imported data ("CK", "Check"), as its code. One that
 * isn't listed ("Money order") is Other, and its name is kept in the reference.
 */
export const readPaymentMethod = (method?: unknown, reference?: unknown): { method: string; reference: string } => {
  const written = String(method ?? '').trim();
  const ref = String(reference ?? '').trim();
  const listed = PAYMENT_METHODS.find(m =>
    [m.value, m.label].some(text => text.toLowerCase() === written.toLowerCase()));
  if (listed) return { method: listed.value, reference: ref };
  if (written.length <= 2) return { method: written, reference: ref };
  return { method: 'OT', reference: [written, ref].filter(Boolean).join(' - ') };
};
