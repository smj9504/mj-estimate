/** "payments", 0, "top_note" -> "Payment 1, top note" */
const fieldName = (loc: Array<string | number>): string => {
  const parts: string[] = [];
  loc.forEach((part, i) => {
    if (typeof part === 'number') {
      const list = parts.pop() || '';
      parts.push(`${list.replace(/s$/, '')} ${part + 1}`.trim());
    } else if (!(i === 0 && part === 'body')) {
      parts.push(part === 'primary_group' ? 'section name' : part.replace(/_/g, ' '));
    }
  });
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/**
 * Why a save failed, in words the person can act on: the form field that is
 * missing, or the one the server refused ("Payment 1, amount: Payment amount
 * must be positive"). Otherwise the fallback.
 */
export const saveErrorMessage = (error: any, fallback: string): string => {
  // The form's own check
  const formError = error?.errorFields?.[0]?.errors?.[0];
  if (formError) return `${fallback}: ${formError}`;

  // Sent, but nothing came back
  if (error?.request && !error.response) {
    return `${fallback}: no answer from the server. Your changes are still here; check your connection and try again.`;
  }

  const detail = error?.response?.data?.detail;
  if (Array.isArray(detail) && detail[0]?.msg) {
    const { loc = [], msg } = detail[0];
    const field = fieldName(loc);
    const reason = String(msg)
      .replace(/^Value error, /, '')
      .replace(/^String should have at most (\d+) characters?$/, 'use $1 characters or fewer');
    return `${fallback}. ${field ? `${field}: ` : ''}${reason}`;
  }
  // A 5xx detail is about the server's insides
  if (typeof detail === 'string' && detail && error.response.status < 500) return `${fallback}: ${detail}`;
  return fallback;
};
