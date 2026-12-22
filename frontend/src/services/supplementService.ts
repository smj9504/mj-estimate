/**
 * Supplement API service
 */

import api from './api';
import type {
  SupplementRequest,
  SupplementRequestCreate,
  BidItemEstimate,
  BidItemEstimateCreate,
  SupplementFollowUp,
  SupplementDashboardStats,
  SupplementResultInput,
} from '../types/supplement';
import type { ClaimNegotiation } from '../types/client';

const BASE_URL = '/api/supplements';

export const supplementService = {
  // Supplement Requests
  async list(params?: {
    status?: string;
    claim_id?: string;
    priority?: string;
    request_type?: string;
    page?: number;
    page_size?: number;
  }): Promise<SupplementRequest[]> {
    const { data } = await api.get(BASE_URL, { params });
    return data;
  },

  async getPendingReview(): Promise<SupplementRequest[]> {
    const { data } = await api.get(`${BASE_URL}/pending-review`);
    return data;
  },

  async getByClaim(claimId: string): Promise<SupplementRequest[]> {
    const { data } = await api.get(`${BASE_URL}/by-claim/${claimId}`);
    return data;
  },

  async get(id: string): Promise<SupplementRequest> {
    const { data } = await api.get(`${BASE_URL}/${id}`);
    return data;
  },

  async create(payload: SupplementRequestCreate): Promise<SupplementRequest> {
    const { data } = await api.post(BASE_URL, payload);
    return data;
  },

  async update(id: string, payload: Partial<SupplementRequest>): Promise<SupplementRequest> {
    const { data } = await api.patch(`${BASE_URL}/${id}`, payload);
    return data;
  },

  async delete(id: string): Promise<void> {
    await api.delete(`${BASE_URL}/${id}`);
  },

  async getStats(): Promise<SupplementDashboardStats> {
    const { data } = await api.get(`${BASE_URL}/stats`);
    return data;
  },

  // Bid Item Estimates
  async listBidItems(supplementId: string): Promise<BidItemEstimate[]> {
    const { data } = await api.get(`${BASE_URL}/${supplementId}/bid-items`);
    return data;
  },

  async createBidItem(supplementId: string, payload: BidItemEstimateCreate): Promise<BidItemEstimate> {
    const { data } = await api.post(`${BASE_URL}/${supplementId}/bid-items`, payload);
    return data;
  },

  async updateBidItem(supplementId: string, itemId: string, payload: Partial<BidItemEstimate>): Promise<BidItemEstimate> {
    const { data } = await api.patch(`${BASE_URL}/${supplementId}/bid-items/${itemId}`, payload);
    return data;
  },

  async deleteBidItem(supplementId: string, itemId: string): Promise<void> {
    await api.delete(`${BASE_URL}/${supplementId}/bid-items/${itemId}`);
  },

  // Review results: each answers with the supplement as it is after the change
  async saveResult(supplementId: string, payload: SupplementResultInput, resultId?: string): Promise<SupplementRequest> {
    const url = `${BASE_URL}/${supplementId}/results`;
    const { data } = resultId ? await api.put(`${url}/${resultId}`, payload) : await api.post(url, payload);
    return data;
  },

  async deleteResult(supplementId: string, resultId: string): Promise<SupplementRequest> {
    const { data } = await api.delete(`${BASE_URL}/${supplementId}/results/${resultId}`);
    return data;
  },

  /** Settle the supplement at the final approved amount; it can go on the Rebuild project too */
  async setFinalApproval(supplementId: string, amount: number, updateRebuild: boolean): Promise<SupplementRequest> {
    const { data } = await api.put(`${BASE_URL}/${supplementId}/final-approval`, {
      amount, update_rebuild: updateRebuild,
    });
    return data;
  },

  // Insurance Estimate (latest negotiation for claim)
  async getInsuranceEstimate(claimId: string): Promise<ClaimNegotiation | null> {
    const { data } = await api.get(`${BASE_URL}/insurance-estimate/${claimId}`);
    return data;
  },

  // Insurance Estimate Versions (all negotiations for claim)
  async listInsuranceEstimates(claimId: string): Promise<(ClaimNegotiation & { file_download_id?: string | null })[]> {
    const { data } = await api.get(`${BASE_URL}/insurance-estimates/${claimId}`);
    return data;
  },

  async uploadInsuranceEstimate(claimId: string, payload: {
    revision_type: string;
    estimate_category?: string;
    acv_amount?: number;
    rcv_amount?: number;
    depreciation_amount?: number;
    deductible?: number;
    date_received?: string;
    received_from?: string;
    notes?: string;
    file_id?: string;
    sections_data?: any[];
  }): Promise<ClaimNegotiation> {
    const { data } = await api.post(`${BASE_URL}/insurance-estimates/${claimId}`, payload);
    return data;
  },

  async updateInsuranceEstimate(claimId: string, negotiationId: string, payload: {
    acv_amount?: number;
    rcv_amount?: number;
    depreciation_amount?: number;
    deductible?: number;
    revision_type?: string;
    estimate_category?: string | null;
    date_received?: string;
    received_from?: string;
    notes?: string;
    sections_data?: any[];
  }) {
    const { data } = await api.patch(
      `${BASE_URL}/insurance-estimates/${claimId}/${negotiationId}`,
      payload
    );
    return data;
  },

  async deleteInsuranceEstimate(claimId: string, negotiationId: string) {
    const { data } = await api.delete(
      `${BASE_URL}/insurance-estimates/${claimId}/${negotiationId}`
    );
    return data;
  },

  async extractInsuranceEstimatePdf(fileId: string): Promise<{
    success: boolean;
    totals?: { rcv_amount: number; acv_amount: number; depreciation_amount: number; deductible: number; net_claim: number };
    sections?: any[];
    header?: Record<string, any>;
    error?: string;
  }> {
    // Same allowance as the other estimate PDF parsers: a long estimate takes a while to read
    const { data } = await api.post(`${BASE_URL}/insurance-estimates/extract-pdf/${fileId}`, undefined, { timeout: 120000 });
    return data;
  },

  async replaceInsuranceEstimatePdf(claimId: string, negotiationId: string, fileId: string) {
    const { data } = await api.patch(
      `${BASE_URL}/insurance-estimates/${claimId}/${negotiationId}/replace-pdf`,
      { file_id: fileId }
    );
    return data;
  },

  // Follow-ups
  async listFollowups(supplementId: string): Promise<SupplementFollowUp[]> {
    const { data } = await api.get(`${BASE_URL}/${supplementId}/followups`);
    return data;
  },

  async createFollowup(supplementId: string, payload: Partial<SupplementFollowUp>): Promise<SupplementFollowUp> {
    const { data } = await api.post(`${BASE_URL}/${supplementId}/followups`, payload);
    return data;
  },

  async updateFollowup(supplementId: string, followupId: string, payload: Partial<SupplementFollowUp>): Promise<SupplementFollowUp> {
    const { data } = await api.patch(`${BASE_URL}/${supplementId}/followups/${followupId}`, payload);
    return data;
  },

  async replyToInfoRequest(supplementId: string, followupId: string, payload: {
    body_html: string;
    email_account_id?: string;
  }): Promise<{ success: boolean; email_id: string }> {
    const { data } = await api.post(`${BASE_URL}/${supplementId}/followups/${followupId}/reply`, payload);
    return data;
  },

  // Info Requests
  async sendInfoRequest(supplementId: string, payload: {
    to_email: string;
    to_name: string;
    request_to_type: string;
    items_needed: Array<{ description: string }>;
    subject?: string;
    body_html?: string;
    email_account_id?: string;
  }): Promise<{ success: boolean; followup_id: string; email_id: string }> {
    const { data } = await api.post(`${BASE_URL}/${supplementId}/send-info-request`, payload);
    return data;
  },

  async resendInfoRequest(supplementId: string, followupId: string, payload?: {
    additional_message?: string;
    email_account_id?: string;
  }): Promise<{ success: boolean; followup_id: string; follow_up_count: number }> {
    const { data } = await api.post(`${BASE_URL}/${supplementId}/followups/${followupId}/resend`, payload || {});
    return data;
  },

  // Rebuild Company Assignment
  async assignRebuildCompany(claimId: string, companyId: string): Promise<{ company_id: string; company_name: string }> {
    const { data } = await api.put(`${BASE_URL}/claim/${claimId}/rebuild-company`, { company_id: companyId });
    return data;
  },

  async getClaimPaInfo(claimId: string): Promise<{
    pa_name: string;
    pa_email: string;
    pa_contact_id: string | null;
    has_public_adjuster: boolean;
  }> {
    const { data } = await api.get(`${BASE_URL}/claim-pa/${claimId}`);
    return data;
  },

  // Send to PA
  async getPaInfo(supplementId: string): Promise<{
    pa_name: string;
    pa_email: string;
    pa_phone: string;
    pa_company: string;
    has_public_adjuster: boolean;
    claim_number: string;
    insurance_company: string;
    property_address: string;
    homeowner_name: string;
    cc_emails: Array<{ name: string; email: string }>;
  }> {
    const { data } = await api.get(`${BASE_URL}/${supplementId}/pa-info`);
    return data;
  },

  async generatePaEmail(supplementId: string, customNotes?: string): Promise<{
    subject: string;
    body_html: string;
  }> {
    const { data } = await api.post(
      `${BASE_URL}/${supplementId}/generate-pa-email`,
      null,
      { params: { custom_notes: customNotes || '' } },
    );
    return data;
  },

  async sendToPa(supplementId: string, payload: {
    to_addresses: string[];
    cc_addresses?: string[];
    subject: string;
    body_html: string;
    pa_name?: string;
    email_account_id?: string;
    from_address?: string;
    extra_file_ids?: string[];
  }): Promise<{ success: boolean; email_id: string; attachments_count: number; status: string }> {
    const { data } = await api.post(`${BASE_URL}/${supplementId}/send-to-pa`, payload);
    return data;
  },

  async polishScopeNotes(notes: string, estimateType?: string): Promise<{ polished: string }> {
    // LLM call (Anthropic) - can exceed the default 30s client timeout.
    const { data } = await api.post(`${BASE_URL}/polish-scope-notes`, {
      notes,
      estimate_type: estimateType || '',
    }, { timeout: 60000 });
    return data;
  },

  async polishDescriptionForEmail(descriptions: string): Promise<{ polished_html: string }> {
    // LLM call (Anthropic) - can exceed the default 30s client timeout.
    const { data } = await api.post(`${BASE_URL}/polish-description-for-email`, {
      descriptions,
    }, { timeout: 60000 });
    return data;
  },

  async extractBidItemTotal(file: File): Promise<{ total_amount: number | null; source: string }> {
    const formData = new FormData();
    formData.append('file', file);
    const { data } = await api.post(`${BASE_URL}/bid-items/extract-total`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60000,
    });
    return data;
  },
};
