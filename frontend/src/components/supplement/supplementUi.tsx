/**
 * Shared vocabulary for the Supplements list and detail pages: one status
 * tone map, the bid-type and required-estimate labels, and money formatting,
 * so both pages show a supplement the same way.
 */

import React from 'react';
import { Pill, humanize, type TagTone } from '../common/ui';
import type {
  ReviewOutcome, SupplementRequest, SupplementResultLine, SupplementReviewRow, SupplementStatus,
} from '../../types/supplement';

export const SUPPLEMENT_STATUSES: SupplementStatus[] = [
  'identified', 'in_progress', 'submitted', 'under_review', 'approved', 'denied', 'withdrawn',
];

/** Identified needs someone to act, so it is the warm tone; settled states are green/red/grey */
export const SUPPLEMENT_STATUS_TONES: Record<string, TagTone> = {
  identified: 'orange',
  in_progress: 'blue',
  submitted: 'purple',
  under_review: 'yellow',
  approved: 'green',
  denied: 'red',
  withdrawn: 'gray',
};

export const supplementStatusLabel = (status?: string) => (status ? humanize(status) : 'Unknown');

export const SupplementStatusPill: React.FC<{ status?: string }> = ({ status }) => (
  <Pill tone={SUPPLEMENT_STATUS_TONES[status || ''] || 'gray'}>{supplementStatusLabel(status)}</Pill>
);

export const BID_TYPE_LABELS: Record<string, string> = {
  xactimate: 'Xactimate', bathroom: 'Bathroom', cabinet: 'Cabinet', packing: 'Packing',
  roofing: 'Roofing', kitchen: 'Kitchen', flooring: 'Flooring', other: 'Other',
};

/** "Bathroom · Hall bath", or just the type when the title only repeats it */
export const bidItemName = (item: { estimate_type?: string | null; title?: string | null }) => {
  const type = item.estimate_type ? BID_TYPE_LABELS[item.estimate_type] || humanize(item.estimate_type) : '';
  const title = (item.title || '').trim();
  if (!type) return title || 'Whole supplement';
  return title && title.toLowerCase() !== type.toLowerCase() ? `${type} · ${title}` : type;
};

export const reviewRowName = (row: SupplementReviewRow) => row.items.map(bidItemName).join(' + ');

const REVIEW_OUTCOMES: Record<ReviewOutcome, { label: string; tone: TagTone }> = {
  approved: { label: 'Approved', tone: 'green' },
  partial: { label: 'Partly approved', tone: 'yellow' },
  denied: { label: 'Denied', tone: 'red' },
  revision_needed: { label: 'Revision needed', tone: 'orange' },
  pending: { label: 'Waiting', tone: 'gray' },
};

export const ReviewOutcomePill: React.FC<{ outcome: ReviewOutcome }> = ({ outcome }) => (
  <Pill tone={REVIEW_OUTCOMES[outcome].tone}>{REVIEW_OUTCOMES[outcome].label}</Pill>
);

/** "Sent $4,200, approved $3,900"; items approved in one figure have no amount of their own */
export const resultLineAnswer = (line: SupplementResultLine, together: boolean) => {
  const sent = `Sent ${formatCurrency(line.requested_amount)}`;
  if (line.outcome === 'denied') return `${sent}, denied`;
  if (line.outcome === 'revision_needed') return `${sent}, revision needed`;
  return together ? `${sent}, approved together` : `${sent}, approved ${formatCurrency(line.approved_amount || 0)}`;
};

/** The final approved amount, else what the answers so far come to; null when nothing is answered */
export const approvedAmount = (s: SupplementRequest): number | null =>
  s.final_approved_amount ?? s.review?.approved_total ?? null;

export const REQUIRED_ESTIMATE_OPTIONS = [
  { key: 'xactimate', label: 'Xactimate' },
  { key: 'pack_in_out', label: 'Pack-in / Pack-out' },
  { key: 'cabinet', label: 'Cabinet' },
  { key: 'bathroom', label: 'Bathroom' },
  { key: 'roofing', label: 'Roofing' },
  { key: 'kitchen', label: 'Kitchen' },
  { key: 'flooring', label: 'Flooring' },
];

/** Labels of the required estimates that are switched on, in checklist order */
export const requiredEstimateLabels = (required?: Record<string, boolean>) =>
  REQUIRED_ESTIMATE_OPTIONS.filter(o => required?.[o.key]).map(o => o.label);

export const formatCurrency = (val?: number) => {
  if (val == null) return '$0.00';
  return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** A difference carries its sign so it reads without colour: +$1,200.00 / −$300.00 */
export const formatSignedCurrency = (val?: number) => {
  if (!val) return formatCurrency(0);
  return `${val > 0 ? '+' : '−'}${formatCurrency(Math.abs(val))}`;
};
