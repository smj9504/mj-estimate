/**
 * A deposit still to be paid. It never changes the document's total: it says
 * how much of the total is due first. The PDFs work it out the same way
 * (backend/app/common/utils/deposit.py).
 */
import { roundCurrency } from './money';
import type { PaymentScheduleItem } from '../services/estimateService';

export interface DepositTerms {
  /** What it's called: "Deposit" or "Down Payment" */
  label: string;
  type: 'percentage' | 'fixed';
  /** Percentage of the total (0-100), or dollars */
  value: number;
  /** When it's due, e.g. "Upon signing" */
  due_label?: string | null;
  /** When the rest is due, e.g. "Upon completion" (an invoice: in place of its due date) */
  balance_due_label?: string | null;
}

export const DEPOSIT_NAMES = ['Deposit', 'Down Payment'];

/** What an invoice calls the payment of its deposit */
export const depositPaidLabel = (deposit: DepositTerms | null): string =>
  `${deposit?.label || DEPOSIT_NAMES[0]} Paid`;

/** Whether a payment is an invoice's deposit, by either name */
export const isDepositPayment = (label?: string): boolean =>
  DEPOSIT_NAMES.some(name => label === `${name} Paid`);

/** Whether a payment typed into an estimate's schedule is one, by its name */
export const isDepositName = (label?: string): boolean =>
  DEPOSIT_NAMES.some(name => (label || '').trim().toLowerCase() === name.toLowerCase());

/** What turning the deposit on starts with; the amount is left to fill in */
export const NEW_DEPOSIT: DepositTerms = {
  label: DEPOSIT_NAMES[0],
  type: 'percentage',
  value: 0,
  due_label: 'Upon signing',
  balance_due_label: 'Upon completion',
};

/** A percentage of the total, or fixed dollars */
export const shareOfTotal = (terms: { type: string; value: number }, total: number): number =>
  roundCurrency(terms.type === 'percentage' ? (total * (terms.value || 0)) / 100 : terms.value || 0);

/** The deposit in dollars; never more than the total, 0 without one */
export const depositAmount = (deposit: DepositTerms | null | undefined, total: number): number =>
  deposit ? Math.max(0, Math.min(shareOfTotal(deposit, total), roundCurrency(total))) : 0;

/** What's left of an invoice's deposit; payments count toward it first */
export const depositStillDue = (
  deposit: DepositTerms | null | undefined,
  total: number,
  totalPaid: number,
): number => Math.max(0, roundCurrency(depositAmount(deposit, total) - totalPaid));

/** A deposit without an amount isn't one */
export const depositToSave = (deposit: DepositTerms | null): DepositTerms | null =>
  deposit && deposit.value > 0 ? deposit : null;

/** An estimate's payment schedule as its deposit and its other payments */
export const splitSchedule = (
  schedule: PaymentScheduleItem[] | null | undefined,
): { deposit: DepositTerms | null; rest: PaymentScheduleItem[] } => {
  const entries = schedule || [];
  const entry = entries.find(e => e.is_deposit);
  return {
    deposit: entry
      ? {
          label: entry.label || DEPOSIT_NAMES[0],
          type: entry.type,
          value: entry.value,
          due_label: entry.due_label,
          balance_due_label: entry.balance_due_label,
        }
      : null,
    rest: entries.filter(e => e !== entry),
  };
};

/** The schedule to save: the deposit first, then the other payments */
export const joinSchedule = (
  deposit: DepositTerms | null,
  rest: PaymentScheduleItem[],
): PaymentScheduleItem[] => {
  const kept = depositToSave(deposit);
  return [
    ...(kept ? [{ ...kept, is_deposit: true } as PaymentScheduleItem] : []),
    ...rest,
  ].map((entry, index) => ({ ...entry, sort_order: index }));
};
