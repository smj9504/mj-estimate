/**
 * Supplement (re-estimation) types
 */

export type SupplementStatus = 'identified' | 'in_progress' | 'submitted' | 'under_review' | 'approved' | 'denied' | 'withdrawn';
export type BidItemStatus = 'draft' | 'sent' | 'approved' | 'revision_needed' | 'denied';
export type BidItemType = 'xactimate' | 'bathroom' | 'cabinet' | 'packing' | 'roofing' | 'kitchen' | 'flooring' | 'other';

export type RequestType = 'supplement' | 'estimate_request';

export interface SupplementRequest {
  id: string;
  claim_id: string;
  negotiation_id?: string;
  request_type: RequestType;
  title: string;
  reason?: string;
  description?: string;
  original_amount: number;
  supplement_amount: number;
  our_estimate_amount: number;
  difference: number;
  status: SupplementStatus;
  priority: string;
  submitted_to?: string;
  submitted_to_email?: string;
  submitted_date?: string;
  response_date?: string;
  response_notes?: string;
  required_estimates?: Record<string, boolean>;
  document_file_id?: string;
  document_file_name?: string;
  created_at?: string;
  updated_at?: string;
  // Enriched
  claim_number?: string;
  insurance_company?: string;
  homeowner_name?: string;
  property_address?: string;
  deductible?: number;
  /** Part of the deductible the company waived — comes out of company income */
  deductible_discount?: number;
  wm_company_id?: string;
  wm_company_name?: string;
  rebuild_company_id?: string;
  rebuild_company_name?: string;
  /** The claim's water mitigation jobs; on a single supplement, not the list */
  wm_jobs?: { id: string; property_address?: string; company_name?: string }[];
  bid_item_count: number;
  followup_count: number;
  bid_items: BidItemEstimate[];
  /** The carrier's answers, newest first */
  results?: SupplementResult[];
  review?: SupplementReview | null;
  /** What the claim settled on; set by hand once the answers are in */
  final_approved_amount?: number | null;
  approved_finalized_at?: string | null;
  /** The claim's Rebuild project; on a single supplement, not the list */
  rebuild_project?: { id: string; insurance_estimate_amount: number } | null;
}

export type ResultOutcome = 'approved' | 'denied' | 'revision_needed';

export interface SupplementResultLine {
  /** Empty when the supplement has no bid items and was answered as a whole */
  bid_item_id?: string | null;
  estimate_type?: BidItemType | null;
  title: string;
  /** What was asked for when the answer came */
  requested_amount: number;
  outcome: ResultOutcome;
  approved_amount?: number | null;
}

/** One answer from the carrier, for one bid item or for several */
export interface SupplementResult {
  id: string;
  supplement_id: string;
  result_date: string;
  received_from?: string | null;
  notes?: string | null;
  /** The one figure its approved lines were answered with, if they were */
  bundled_amount?: number | null;
  lines: SupplementResultLine[];
  /** Empty while the answer only asks for a revision */
  approved_amount?: number | null;
  negotiation_id?: string | null;
  document_file_id?: string | null;
  document_file_name?: string | null;
  created_at?: string;
}

export interface SupplementResultInput {
  result_date: string;
  received_from?: string | null;
  notes?: string | null;
  bundled_amount?: number | null;
  lines: { bid_item_id?: string | null; outcome: ResultOutcome; approved_amount?: number | null }[];
  negotiation_id?: string | null;
  document_file_id?: string | null;
  document_file_name?: string | null;
}

export type ReviewOutcome = ResultOutcome | 'partial' | 'pending';

/** What was sent against what was approved, for one bid item or for those answered in one figure */
export interface SupplementReviewRow {
  items: { bid_item_id?: string | null; estimate_type?: BidItemType | null; title: string }[];
  requested_amount: number;
  approved_amount?: number | null;
  outcome: ReviewOutcome;
}

export interface SupplementReview {
  rows: SupplementReviewRow[];
  requested_total: number;
  /** What was sent for the items with an approved or denied answer */
  answered_total: number;
  approved_total?: number | null;
  open_count: number;
}

export interface SupplementRequestCreate {
  claim_id: string;
  negotiation_id?: string;
  request_type?: RequestType;
  title: string;
  reason?: string;
  description?: string;
  original_amount?: number;
  supplement_amount?: number;
  our_estimate_amount?: number;
  priority?: string;
  submitted_to?: string;
  submitted_to_email?: string;
  required_estimates?: Record<string, boolean>;
}

export interface BidItemEstimate {
  id: string;
  supplement_id: string;
  estimate_type: BidItemType;
  title: string;
  description?: string;
  bathroom_estimate_id?: string;
  cabinet_estimate_id?: string;
  pack_calculation_id?: string;
  roofing_estimate_id?: string;
  custom_amount?: number;
  custom_document_file_id?: string;
  custom_document_file_name?: string;
  included_in_xactimate: boolean;
  status: BidItemStatus;
  sent_to_pa_date?: string;
  pa_response_date?: string;
  pa_response_notes?: string;
  created_at?: string;
  /** A public adjuster login may change only items a public adjuster added */
  added_by_public_adjuster?: boolean;
}

export interface BidItemEstimateCreate {
  supplement_id: string;
  estimate_type: BidItemType;
  title?: string;
  description?: string;
  bathroom_estimate_id?: string;
  cabinet_estimate_id?: string;
  pack_calculation_id?: string;
  roofing_estimate_id?: string;
  custom_amount?: number;
  custom_document_file_id?: string;
  custom_document_file_name?: string;
  included_in_xactimate?: boolean;
}

export interface SupplementFollowUp {
  id: string;
  supplement_id: string;
  followup_type?: string;
  contact_method: string;
  contact_name?: string;
  contact_email?: string;
  summary?: string;
  items_needed?: Array<{ description: string; resolved: boolean }>;
  request_to_type?: string;
  info_status?: string;
  response_received: boolean;
  response_date?: string;
  response_summary?: string;
  reply_body_html?: string;
  reply_attachment_ids?: string[];
  conversation?: Array<{
    type: 'sent' | 'received';
    date: string;
    sender: string;
    body_html: string;
    summary?: string;
  }>;
  sent_email_id?: string;
  follow_up_count?: number;
  last_follow_up_date?: string;
  created_at?: string;
}

export interface SupplementDashboardStats {
  total: number;
  identified: number;
  in_progress: number;
  submitted: number;
  under_review: number;
  approved: number;
  denied: number;
  total_supplement_amount: number;
  total_difference: number;
}

export const SUPPLEMENT_STATUS_COLORS: Record<SupplementStatus, string> = {
  identified: 'blue',
  in_progress: 'processing',
  submitted: 'orange',
  under_review: 'geekblue',
  approved: 'green',
  denied: 'red',
  withdrawn: 'default',
};

export const SUPPLEMENT_STATUS_LABELS: Record<SupplementStatus, string> = {
  identified: 'Identified',
  in_progress: 'In Progress',
  submitted: 'Submitted',
  under_review: 'Under Review',
  approved: 'Approved',
  denied: 'Denied',
  withdrawn: 'Withdrawn',
};

// Statuses that still require action — used to flag "supplement in progress" states
export const SUPPLEMENT_PENDING_STATUSES: SupplementStatus[] = [
  'identified', 'in_progress', 'submitted', 'under_review',
];

export const BID_ITEM_TYPE_LABELS: Record<BidItemType, string> = {
  xactimate: 'Xactimate',
  bathroom: 'Bathroom',
  cabinet: 'Cabinet',
  packing: 'Packing',
  roofing: 'Roofing',
  kitchen: 'Kitchen',
  flooring: 'Flooring',
  other: 'Other',
};

export const BID_ITEM_STATUS_COLORS: Record<BidItemStatus, string> = {
  draft: 'default',
  sent: 'blue',
  approved: 'green',
  revision_needed: 'orange',
  denied: 'red',
};
