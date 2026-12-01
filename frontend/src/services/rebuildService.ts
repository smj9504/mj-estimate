/**
 * Rebuild API service
 */

import api from './api';
import type {
  RebuildContractor,
  RebuildProject,
  RebuildProjectPage,
  RebuildProjectCreate,
  RebuildCompletionDoc,
  RebuildDashboardStats,
  RebuildScopeDraft,
  RebuildInvoicePreview,
  RebuildDocsEmailInfo,
  RebuildSendDocsPayload,
} from '../types/rebuild';

const BASE = '/api/rebuild';
const PHOTOS_TO_PDF_TIMEOUT_MS = 10 * 60 * 1000;

export const rebuildService = {
  // Contractors
  async listContractors(): Promise<RebuildContractor[]> {
    const { data } = await api.get(`${BASE}/contractors`);
    return data;
  },
  async getContractor(id: string): Promise<RebuildContractor> {
    const { data } = await api.get(`${BASE}/contractors/${id}`);
    return data;
  },
  async createContractor(payload: Partial<RebuildContractor>): Promise<RebuildContractor> {
    const { data } = await api.post(`${BASE}/contractors`, payload);
    return data;
  },
  async updateContractor(id: string, payload: Partial<RebuildContractor>): Promise<RebuildContractor> {
    const { data } = await api.patch(`${BASE}/contractors/${id}`, payload);
    return data;
  },
  async deleteContractor(id: string): Promise<void> {
    await api.delete(`${BASE}/contractors/${id}`);
  },

  // Projects
  async listProjects(params?: {
    status?: string; contractor_id?: string; claim_id?: string; search?: string;
    /** true lists only the customer's own builds; left out, only ours */
    customer_managed?: boolean;
    page?: number; page_size?: number;
  }): Promise<RebuildProjectPage> {
    const { data } = await api.get(`${BASE}/projects`, { params });
    return data;
  },
  async getProjectsByClaim(claimId: string): Promise<RebuildProject[]> {
    const { data } = await api.get(`${BASE}/projects/by-claim/${claimId}`);
    return data;
  },
  async getProject(id: string): Promise<RebuildProject> {
    const { data } = await api.get(`${BASE}/projects/${id}`);
    return data;
  },
  async createProject(payload: RebuildProjectCreate): Promise<RebuildProject> {
    const { data } = await api.post(`${BASE}/projects`, payload);
    return data;
  },
  async updateProject(id: string, payload: Partial<RebuildProject>): Promise<RebuildProject> {
    const { data } = await api.patch(`${BASE}/projects/${id}`, payload);
    return data;
  },
  /** A rough scope of work from the claim's estimate PDF (the latest rebuild estimate unless one is named); not saved */
  async draftScope(id: string, negotiationId?: string): Promise<RebuildScopeDraft> {
    const { data } = await api.post(`${BASE}/projects/${id}/scope-draft`, { negotiation_id: negotiationId || null });
    return data;
  },
  /** What an invoice made from the claim's estimate will say; nothing is saved */
  async previewInvoice(id: string, negotiationId?: string): Promise<RebuildInvoicePreview> {
    const { data } = await api.post(`${BASE}/projects/${id}/invoice-preview`, { negotiation_id: negotiationId || null });
    return data;
  },
  /** Make the invoice (dated the completion day) and keep its PDF as the Invoice document */
  async createInvoice(id: string, completionDate: string, negotiationId?: string): Promise<RebuildCompletionDoc> {
    const { data } = await api.post(`${BASE}/projects/${id}/invoice-from-estimate`, {
      negotiation_id: negotiationId || null,
      completion_date: completionDate,
    });
    return data;
  },
  /** Print the document's invoice again; opening it already does once the invoice is edited */
  async refreshInvoicePdf(id: string, docId: string): Promise<RebuildCompletionDoc> {
    const { data } = await api.post(`${BASE}/projects/${id}/docs/${docId}/refresh-invoice`);
    return data;
  },
  /** The completion documents at once: a ZIP of the files, or one PDF of them all */
  async downloadDocs(id: string, format: 'zip' | 'pdf', docIds?: string[]): Promise<void> {
    const response = await api.get(`${BASE}/projects/${id}/docs/bundle`, {
      params: { format, ids: docIds?.length ? docIds.join(',') : undefined },
      responseType: 'blob',
    });
    const disposition = (response.headers?.['content-disposition'] as string | undefined) || '';
    const utf8 = disposition.match(/filename\*=UTF-8''([^;\n]+)/i);
    const plain = disposition.match(/filename="?([^";\n]+)"?/);
    const name = utf8 ? decodeURIComponent(utf8[1]) : plain?.[1] || `Completion Documents.${format}`;
    const url = window.URL.createObjectURL(new Blob([response.data], {
      type: format === 'pdf' ? 'application/pdf' : 'application/zip',
    }));
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', name);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  },
  async docsEmailInfo(id: string): Promise<RebuildDocsEmailInfo> {
    const { data } = await api.get(`${BASE}/projects/${id}/email-info`);
    return data;
  },
  async sendDocs(id: string, payload: RebuildSendDocsPayload): Promise<{ success: boolean; attachments_count: number }> {
    const { data } = await api.post(`${BASE}/projects/${id}/send-docs`, payload);
    return data;
  },
  async deleteProject(id: string): Promise<void> {
    await api.delete(`${BASE}/projects/${id}`);
  },
  async getStats(): Promise<RebuildDashboardStats> {
    const { data } = await api.get(`${BASE}/projects/stats`);
    return data;
  },

  // Completion Docs
  async listDocs(projectId: string): Promise<RebuildCompletionDoc[]> {
    const { data } = await api.get(`${BASE}/projects/${projectId}/docs`);
    return data;
  },
  async createDoc(projectId: string, payload: Partial<RebuildCompletionDoc>): Promise<RebuildCompletionDoc> {
    const { data } = await api.post(`${BASE}/projects/${projectId}/docs`, payload);
    return data;
  },
  async updateDoc(projectId: string, docId: string, payload: Partial<RebuildCompletionDoc>): Promise<RebuildCompletionDoc> {
    const { data } = await api.patch(`${BASE}/projects/${projectId}/docs/${docId}`, payload);
    return data;
  },
  async deleteDoc(projectId: string, docId: string): Promise<void> {
    await api.delete(`${BASE}/projects/${projectId}/docs/${docId}`);
  },

  // Document Generation
  async getAvailableTemplates(projectId: string): Promise<any[]> {
    const { data } = await api.get(`${BASE}/projects/${projectId}/available-templates`);
    return data;
  },
  async getPrefillData(projectId: string): Promise<Record<string, any>> {
    const { data } = await api.get(`${BASE}/projects/${projectId}/prefill-data`);
    return data;
  },
  async generateDocument(projectId: string, payload: {
    template_id: string;
    doc_type: string;
    title: string;
    overrides?: Record<string, string>;
    additional_text?: string;
    signature_image?: string;
    signature_name?: string;
    /** Template signature box to sign in, e.g. signature.homeowner */
    signature_field_key?: string;
  }): Promise<RebuildCompletionDoc> {
    const { data } = await api.post(`${BASE}/projects/${projectId}/generate-doc`, payload);
    return data;
  },
  async photosToPdf(projectId: string, formData: FormData): Promise<RebuildCompletionDoc> {
    const { data } = await api.post(`${BASE}/projects/${projectId}/photos-to-pdf`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      // A hundred photos take minutes, and the server carries on after the
      // browser gives up (30s by default)
      timeout: PHOTOS_TO_PDF_TIMEOUT_MS,
      // Its retry button would send the same build again; the dialog says what happened
      suppressErrorNotification: true,
    });
    return data;
  },
};
