/**
 * PDFs sent to the app from a phone's share sheet (backend phone_share).
 * Filing one on a claim, undoing that and dismissing it are Attachment
 * Review's calls: see emailIngestionService.
 */

import api from './api';
import type { IngestionStatus } from '../types/emailIngestion';

const BASE = '/api/phone-share';

export interface PhoneShareKeyStatus {
  has_key: boolean;
  created_at?: string | null;
  last_used_at?: string | null;
}

export interface SharedPdfInfo {
  log_id: string;
  file_name: string;
  file_size?: number | null;
  shared_at?: string | null;
  status: IngestionStatus;
  is_insurance_estimate?: boolean | null;
  /** The client and claim it looks like it belongs to, until it is filed */
  client_id?: string | null;
  client_name?: string | null;
  claim_id?: string | null;
  claim_number?: string | null;
  match_method?: string | null;
  /** What it was filed on the claim as, once filed */
  document_type?: string | null;
}

export const phoneShareService = {
  /** Where the shortcut sends a PDF */
  uploadUrl: () => `${api.defaults.baseURL || window.location.origin}${BASE}`,

  async getKey() {
    const { data } = await api.get(`${BASE}/key`);
    return data as PhoneShareKeyStatus;
  },

  /** A new key, shown this once; the one before it stops working */
  async createKey() {
    const { data } = await api.post(`${BASE}/key`);
    return (data as { key: string }).key;
  },

  async deleteKey() {
    await api.delete(`${BASE}/key`);
  },

  async getShared(logId: string) {
    const { data } = await api.get(`${BASE}/${logId}`);
    return data as SharedPdfInfo;
  },
};
