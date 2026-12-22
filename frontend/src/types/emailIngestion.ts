/**
 * Email Ingestion types
 */

export interface EmailAccount {
  id: string;
  display_name: string;
  email_address: string;
  provider_type: 'gmail' | 'outlook' | 'yahoo' | 'custom';
  imap_server: string;
  imap_port: number;
  use_ssl: boolean;
  username: string;
  auth_method: 'password' | 'oauth';
  company_id?: string;
  company_name?: string;
  /** Whose mailbox it is; shown on that person's My Profile */
  owner_staff_id?: string | null;
  sender_name?: string;
  sender_phone?: string;
  can_send?: boolean;
  is_active: boolean;
  auto_schedule?: string;
  smtp_server?: string;
  smtp_port?: number;
  last_synced_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface EmailAccountOAuthConnect {
  code: string;
  company_id?: string;
  sender_name?: string;
  sender_phone?: string;
}

export interface EmailAccountCreate {
  display_name: string;
  email_address: string;
  provider_type: string;
  imap_server: string;
  imap_port: number;
  use_ssl: boolean;
  username: string;
  password: string;
  company_id?: string;
  sender_name?: string;
  sender_phone?: string;
  can_send?: boolean;
  is_active?: boolean;
  auto_schedule?: string;
  smtp_server?: string;
  smtp_port?: number;
}

export interface EmailAccountUpdate {
  display_name?: string;
  email_address?: string;
  provider_type?: string;
  imap_server?: string;
  imap_port?: number;
  use_ssl?: boolean;
  username?: string;
  password?: string;
  company_id?: string;
  sender_name?: string;
  sender_phone?: string;
  can_send?: boolean;
  is_active?: boolean;
  auto_schedule?: string;
  smtp_server?: string;
  smtp_port?: number;
}

export interface EmailAccountTestResult {
  success: boolean;
  message: string;
  inbox_count?: number;
}

export interface IngestionLog {
  id: string;
  /** Null for a PDF someone shared from their phone, which has shared_by_staff_id */
  email_account_id?: string | null;
  shared_by_staff_id?: string | null;
  message_id: string;
  subject?: string;
  sender?: string;
  received_at?: string;
  attachment_name?: string;
  status: IngestionStatus;
  is_insurance_estimate?: boolean;
  classification_reason?: string;
  matched_client_id?: string;
  matched_claim_id?: string;
  match_method?: string;
  match_confidence?: number;
  claim_created: boolean;
  negotiation_id?: string;
  file_id?: string;
  skip_reason?: string;
  error_message?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  created_at?: string;
  // Joined fields
  client_name?: string;
  client_address?: string;
  claim_number?: string;
  account_email?: string;
  file_name?: string;
  file_size?: number;
  file_content_type?: string;
  /** What it was filed as on the claim; unset until confirmed. */
  document_type?: string;
}

export type IngestionStatus =
  | 'pending'
  | 'uploaded'
  | 'skipped'
  | 'failed'
  | 'duplicate';

export interface ManualAssignRequest {
  client_id: string;
  claim_id?: string;
  create_claim?: boolean;
  claim_number?: string;
  reviewed_by?: string;
  /** A value from CLAIM_DOCUMENT_TYPES; only an insurance estimate makes a revision. */
  document_type?: string;
}

export interface SkipRequest {
  reason: string;
  reviewed_by?: string;
}

export interface PollResult {
  account_id: string;
  account_email: string;
  emails_found: number;
  processed: number;
  uploaded: number;
  /** Matched and queued for review; the revision is created on confirm. */
  pending?: number;
  skipped: number;
  duplicates: number;
  errors: number;
  /** Every inbound message scanned / newly stored, attachment or not. */
  emails_scanned?: number;
  emails_saved?: number;
}

export interface BatchPollResult {
  accounts_polled: number;
  results: PollResult[];
  total_processed: number;
  total_uploaded: number;
  total_pending?: number;
  total_saved?: number;
}

export interface IngestionStats {
  total: number;
  uploaded: number;
  pending: number;
  skipped: number;
  failed: number;
  duplicates: number;
}

export const PROVIDER_PRESETS: Record<string, { imap_server: string; imap_port: number; use_ssl: boolean }> = {
  gmail: { imap_server: 'imap.gmail.com', imap_port: 993, use_ssl: true },
  outlook: { imap_server: 'outlook.office365.com', imap_port: 993, use_ssl: true },
  yahoo: { imap_server: 'imap.mail.yahoo.com', imap_port: 993, use_ssl: true },
};

/** Any inbound message stored by a poll, with or without attachments. */
export interface ReceivedEmail {
  id: string;
  email_account_id: string;
  account_email?: string;
  message_id: string;
  in_reply_to?: string;
  subject?: string;
  sender?: string;
  to_addresses?: string;
  cc_addresses?: string;
  received_at?: string;
  snippet?: string;
  attachment_names: string[];
  matched_client_id?: string;
  matched_claim_id?: string;
  /** reply_thread | claim_number | policy_number | address | contact_street | name | manual | adjuster_email */
  match_method?: string;
  match_confidence?: number;
  /** The water mitigation job it's about, when one matched */
  matched_wm_job_id?: string;
  client_name?: string;
  claim_number?: string;
  created_at?: string;
}

export interface ReceivedEmailDetail extends ReceivedEmail {
  body_text?: string;
  body_html?: string;
}

export interface ReceivedEmailList {
  items: ReceivedEmail[];
  total: number;
}

/**
 * One file on a received email. `pdf`: a PDF's review log; `file`: another
 * file kept with mail on a claim; `missing`: a name with no stored file.
 */
export interface ReceivedAttachment {
  kind: 'pdf' | 'file' | 'missing';
  name: string;
  log_id?: string | null;
  /** Opens it; null when it isn't stored */
  file_id?: string | null;
  size?: number | null;
  content_type?: string | null;
  /** The review log's status (PDFs only) */
  status?: IngestionStatus | null;
  /** What it was filed on the claim as, once filed */
  document_type?: string | null;
  is_insurance_estimate?: boolean | null;
  note?: string | null;
  /** Waiting for review: can be filed on the claim */
  can_file: boolean;
  /** Filed on the claim: undo puts it back to waiting */
  can_unfile?: boolean;
  /** The estimate revision it became; undo deletes it */
  revision_number?: number | null;
}

/** An on-demand search of the connected inboxes */
export interface InboxCheckResult {
  checked_at: string;
  accounts_checked: number;
  /** Messages newly stored, on this claim or another one */
  saved: number;
  /** Of those, the ones filed on the claim checked */
  new_on_claim?: number | null;
  errors: { account: string; error: string }[];
  /** Why nothing was searched, when nothing was */
  skipped_reason?: string | null;
  /** Stored as the claim's last check; null when no inbox could be searched */
  inbox_checked_at?: string | null;
}
