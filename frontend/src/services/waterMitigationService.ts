/**
 * Water Mitigation API Service
 * Handles all API calls to /api/water-mitigation endpoints
 */

import api, { publicApi } from './api';
import { isAxiosError } from 'axios';
import { saveAs } from 'file-saver';
import { compressIfNeeded } from '../utils/imageCompressor';
import { VIDEO_UPLOAD_TIMEOUT_MS, isVideoUpload } from '../components/common/FileGallery/videoFiles';
import type {
  CheckRecipient,
  WMPaymentBoardToken,
  WMPaymentRow,
  WMPublicBoardResponse,
  WaterMitigationJob,
  JobCreate,
  SameCustomerLead,
  JobUpdate,
  JobStatusUpdate,
  JobListResponse,
  JobFilters,
  PhotoCategory,
  CategoryCreate,
  JobStatusHistory,
  ReportConfig,
  ReportConfigCreate,
  ReportConfigUpdate,
  GenerateReportRequest,
  CompanyCamSyncResult,
  MagicPlanProjectSearchResponse,
  MagicPlanSyncProgress,
  MagicPlanFloorPlanInfo,
  MagicPlanFloorPlanImportResult,
  ReportTemplate,
  TemplateCreate,
  TemplateUpdate,
  TemplateListResponse,
  ScopeLocation,
  ScopeLocationCreate,
  ScopeLocationUpdate,
  ScopeLocationListResponse,
  ScopeItem,
  ScopeItemCreate,
  ScopeItemUpdate,
  WMDebrisCalculation,
  CalculateDebrisResponse,
  CalculateFormulaResponse,
  StandardScopeItem,
  StandardScopeItemCreate,
  StandardScopeItemUpdate,
  StandardScopeItemListResponse,
  StandardScopeItemFilters,
  ScopeItemCategory,
  ScopeItemCategoryCreate,
  ScopeItemCategoryUpdate,
  ScopeItemCategoryListResponse,
  ScopeItemCategoryFilters,
  MaterialWeight,
  MaterialWeightListResponse,
  MaterialCategory,
  // Invoice types
  GenerateInvoiceRequest,
  GenerateInvoiceResponse,
  JobInvoiceHistoryResponse,
  ScopeItemInvoiceStatusResponse,
  // Invoice config types
  InvoiceItemConfig,
  InvoiceItemConfigCreate,
  InvoiceItemConfigUpdate,
  InvoiceItemConfigListResponse,
  InvoicePreviewResponse,
  AutoGenerateConfigResult,
  // Standard Item Mapping types (New Approach)
  StandardItemMappingListResponse,
  StandardItemMappingUpdate,
  StandardItemMappingUpdateResult,
  StandardItemMappingPreviewResponse,
} from '../types/waterMitigation';

const BASE_URL = '/api/water-mitigation';

// JSON errors also arrive as Blobs on a download endpoint. Surface the
// safe-limit/busy message so the user knows what to do.
const blobRequestError = async (error: unknown): Promise<unknown> => {
  if (isAxiosError(error) && error.response?.data instanceof Blob) {
    let detail: unknown;
    try {
      detail = JSON.parse(await error.response.data.text()).detail;
    } catch {
      // Proxies may return HTML instead of the API's JSON response.
    }
    if (typeof detail === 'string') return new Error(detail);
  }
  return error;
};

// ─── AI Classification Types ───

export interface AIClassifyMetadata {
  meter_visible: boolean;
  /** As displayed: "LO", "HI" or a number */
  meter_reading?: string | null;
  /** Which of the meter's scales it was on; the same number can be dry on one and not on the other */
  meter_mode?: 'wood' | 'building' | null;
  moisture_state?: 'wet' | 'drying' | 'dry' | null;
  /** When the camera took it, in the camera's own time */
  taken_at?: string | null;
  is_demolished: boolean;
  equipment_count: number;
  equipment_status: 'operating' | 'stacked' | null;
  mold_visible: boolean;
}

export interface AIClassifyResult {
  photo_id: string;
  category: string;
  confidence: number;
  metadata: AIClassifyMetadata;
  analyzed_at?: string;
  cached?: boolean;
  original_category?: string;
  rule_applied?: string;
  /** A person has to choose the category; review_reason says why */
  needs_review?: boolean;
  review_reason?: string;
  /** Shots of one spot on one visit whose readings disagree share a number */
  spot_group?: number;
  /** Another photo of the same spot is kept, so this one becomes uncategorized */
  spare_reason?: string;
  error?: string;
}

export interface AIClassifyResponse {
  success: boolean;
  classified: number;
  failed: number;
  results: AIClassifyResult[];
}

// AI photo category labels for display
export const AI_CATEGORY_LABELS: Record<string, string> = {
  'property-overview': 'Property Overview',
  'wet-area': 'Wet Area',
  'personal-properties': 'Personal Properties',
  'pre-mitigation-moving': 'Pre-Mitigation Moving',
  'demolition': 'Demolition',
  'containment': 'Containment',
  'protection': 'Protection',
  'drying-process': 'Drying Process',
  'reading-wet': 'Reading - Wet',
  'reading-drying': 'Reading - Drying',
  'reading-dry': 'Reading - Dry',
  // Meter photos filed before they went by reading
  'day-1': 'Day 1',
  'day-2': 'Day 2',
  'day-3': 'Day 3',
  'documentation': 'Documentation',
  'uncategorized': 'Uncategorized',
};

export const AI_CATEGORY_COLORS: Record<string, string> = {
  'property-overview': '#597ef7',
  'wet-area': '#f5222d',
  'personal-properties': '#eb2f96',
  'pre-mitigation-moving': '#fa8c16',
  'demolition': '#faad14',
  'containment': '#a0d911',
  'protection': '#13c2c2',
  'drying-process': '#1890ff',
  'reading-wet': '#d44c47',
  'reading-drying': '#cb912f',
  'reading-dry': '#448361',
  'day-1': '#ff4d4f',
  'day-2': '#ffc53d',
  'day-3': '#52c41a',
  'documentation': '#722ed1',
  'uncategorized': '#bfbfbf',
};

// Job Management
export const waterMitigationService = {
  // Create new job
  createJob: async (data: JobCreate): Promise<WaterMitigationJob> => {
    const response = await api.post(`${BASE_URL}/jobs`, data);
    return response.data;
  },

  // Lead jobs already here for the customer a new job is about to be made for
  findSameCustomerLeads: async (data: JobCreate): Promise<SameCustomerLead[]> => {
    const response = await api.post(`${BASE_URL}/jobs/same-customer-leads`, {
      property_address: data.property_address,
      property_street: data.property_street,
      property_city: data.property_city,
      property_state: data.property_state,
      property_zipcode: data.property_zipcode,
      homeowner_phone: data.homeowner_phone,
      homeowner_email: data.homeowner_email,
      claim_number: data.claim_number,
    });
    return response.data;
  },

  // Use that Lead instead: what the form has goes where the Lead has nothing yet
  fillInJob: async (jobId: string, data: JobCreate): Promise<WaterMitigationJob> => {
    const response = await api.post(`${BASE_URL}/jobs/${jobId}/fill-in`, data);
    return response.data;
  },

  // Get job list with filters
  getJobs: async (filters?: JobFilters): Promise<JobListResponse> => {
    const params = new URLSearchParams();

    if (filters?.client_id) params.append('client_id', filters.client_id);
    if (filters?.search) params.append('search', filters.search);
    if (filters?.status?.length) {
      filters.status.forEach(s => params.append('status', s));
    }
    if (filters?.active !== undefined) params.append('active', String(filters.active));
    if (filters?.hide_received) params.append('hide_received', 'true');
    if (filters?.with_insurance) params.append('with_insurance', 'true');
    if (filters?.has_supplement) params.append('has_supplement', 'true');
    if (filters?.page) params.append('page', String(filters.page));
    if (filters?.page_size) params.append('page_size', String(filters.page_size));

    const response = await api.get(`${BASE_URL}/jobs?${params.toString()}`);
    return response.data;
  },

  // Get single job by ID
  getJob: async (jobId: string): Promise<WaterMitigationJob> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}`);
    return response.data;
  },

  // The client the job is under, or null with none yet or one this person can't open
  getJobClient: async (jobId: string): Promise<{ id: string; name: string } | null> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}/client`);
    return response.data?.id ? response.data : null;
  },

  // Update job
  updateJob: async (jobId: string, data: JobUpdate): Promise<WaterMitigationJob> => {
    const response = await api.put(`${BASE_URL}/jobs/${jobId}`, data);
    return response.data;
  },

  // Update job status
  updateJobStatus: async (jobId: string, data: JobStatusUpdate): Promise<WaterMitigationJob> => {
    const response = await api.patch(`${BASE_URL}/jobs/${jobId}/status`, data);
    return response.data;
  },

  // Toggle job active status
  toggleJobActive: async (jobId: string, active: boolean): Promise<WaterMitigationJob> => {
    const response = await api.patch(`${BASE_URL}/jobs/${jobId}/active`, { active });
    return response.data;
  },

  // Delete job
  deleteJob: async (jobId: string): Promise<void> => {
    await api.delete(`${BASE_URL}/jobs/${jobId}`);
  },

  // Get job status history
  getJobStatusHistory: async (jobId: string): Promise<JobStatusHistory[]> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}/status-history`);
    return response.data;
  },

  // Category Management
  categories: {
    // Create new category
    create: async (data: CategoryCreate, clientId: string): Promise<PhotoCategory> => {
      const response = await api.post(`${BASE_URL}/categories`, data, {
        params: { client_id: clientId }
      });
      return response.data;
    },

    // Get all categories
    getAll: async (clientId: string): Promise<PhotoCategory[]> => {
      const response = await api.get(`${BASE_URL}/categories`, {
        params: { client_id: clientId }
      });
      return response.data;
    },

    // Delete category
    delete: async (categoryId: string): Promise<void> => {
      await api.delete(`${BASE_URL}/categories/${categoryId}`);
    }
  },

  // Photo Management
  photos: {
    // Upload photo to job
    upload: async (jobId: string, file: File, title?: string, description?: string): Promise<any> => {
      const formData = new FormData();
      formData.append('file', file);
      if (title) formData.append('title', title);
      if (description) formData.append('description', description);

      const response = await api.post(`${BASE_URL}/jobs/${jobId}/photos`, formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });
      return response.data;
    },

    // Upload multiple photos to job (concurrent batches)
    uploadMultiple: async (
      jobId: string,
      files: File[],
      category?: string,
      onProgress?: (completed: number, total: number, failed: number, currentPercent?: number) => void,
    ): Promise<{
      results: any[];
      failed: { file: File; name: string; error: string }[];
    }> => {
      const results: any[] = [];
      const failed: { file: File; name: string; error: string }[] = [];
      // The backend may decode/resize/re-encode an image in memory (PIL), and
      // the Render instance runs a single worker with a 512MB limit that
      // sits near 80% at idle - confirmed via Render metrics that even 2
      // concurrent uploads spike memory to 0% (OOM kill + restart). One at
      // a time is the only concurrency that doesn't crash the process.
      const CONCURRENCY = 1;
      const MAX_ATTEMPTS = 3;

      const uploadOne = async (uploadFile: File) => {
        const formData = new FormData();
        formData.append('file', uploadFile);
        if (category) formData.append('category', category);
        const isVideo = isVideoUpload(uploadFile);

        let lastError: any;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          try {
            const response = await api.post(`${BASE_URL}/jobs/${jobId}/photos`, formData, {
              headers: { 'Content-Type': 'multipart/form-data' },
              // Images can be several MB on a slow mobile connection - give this
              // more room than the global 30s default before giving up. A video
              // can run to a GB, and shows how far along it is meanwhile.
              timeout: isVideo ? VIDEO_UPLOAD_TIMEOUT_MS : 120000,
              onUploadProgress: isVideo
                ? (event) => {
                  if (event.total) {
                    onProgress?.(results.length, files.length, failed.length, Math.round((event.loaded / event.total) * 100));
                  }
                }
                : undefined,
              // This loop already retries transient failures on its own timer -
              // without this, the global axios interceptor pops a "server error"
              // notification on every failed attempt, even ones that succeed
              // moments later on retry, making a routine retry look like a crash.
              suppressErrorNotification: true,
            });
            return response.data;
          } catch (err: any) {
            lastError = err;
            const status = err?.response?.status;
            const isClientError = status && status >= 400 && status < 500;
            // 4xx won't succeed on retry (bad file, validation, etc). Anything
            // else (network drop, timeout, 5xx) is worth retrying with backoff.
            if (isClientError || attempt === MAX_ATTEMPTS) throw err;
            await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
          }
        }
        throw lastError;
      };

      // Resize/compress on the client (web worker, non-blocking) before
      // sending: a 5-15MB phone photo becomes a ~1MB JPEG the server stores
      // without decoding it. The next batch compresses while the current one
      // uploads, so compression time hides behind the network.
      const startCompressing = (start: number) =>
        files.slice(start, start + CONCURRENCY).map(f => compressIfNeeded(f));

      let compressing = startCompressing(0);
      for (let i = 0; i < files.length; i += CONCURRENCY) {
        const batch = files.slice(i, i + CONCURRENCY);
        const compressed = compressing;
        compressing = startCompressing(i + CONCURRENCY);
        const settled = await Promise.allSettled(
          compressed.map(async pending => uploadOne(await pending)),
        );
        settled.forEach((result, idx) => {
          if (result.status === 'fulfilled') {
            results.push(result.value);
          } else {
            const file = batch[idx];
            const errMsg = result.reason?.response?.data?.detail || result.reason?.message || 'Unknown error';
            console.error(`Failed to upload ${file.name}:`, errMsg);
            failed.push({ file, name: file.name, error: errMsg });
          }
        });
        onProgress?.(results.length, files.length, failed.length);
      }

      return { results, failed };
    },

    // Get all photos for a job with optional filtering
    getByJob: async (
      jobId: string,
      categoryFilter?: string | string[],
      uncategorizedOnly?: boolean
    ): Promise<any[]> => {
      const params = new URLSearchParams();

      // Handle multiple categories
      if (categoryFilter) {
        const categories = Array.isArray(categoryFilter)
          ? categoryFilter.join(',')
          : categoryFilter;
        params.append('category_filter', categories);
      }

      if (uncategorizedOnly) params.append('uncategorized_only', 'true');

      const response = await api.get(
        `${BASE_URL}/jobs/${jobId}/photos?${params.toString()}`
      );
      return response.data;
    },

    // Delete photo (hard delete - permanent)
    delete: async (photoId: string): Promise<void> => {
      await api.delete(`${BASE_URL}/photos/${photoId}`);
    },

    // Move photo to trash (soft delete - recoverable)
    trash: async (photoId: string): Promise<void> => {
      await api.post(`${BASE_URL}/photos/${photoId}/trash`);
    },

    // Restore photo from trash
    restore: async (photoId: string): Promise<void> => {
      await api.post(`${BASE_URL}/photos/${photoId}/restore`);
    },

    // Get trashed photos (optionally filtered by job)
    getTrashed: async (jobId?: string): Promise<{ items: any[]; total: number }> => {
      const params = new URLSearchParams();
      if (jobId) params.append('job_id', jobId);
      const response = await api.get(`${BASE_URL}/photos/trash?${params.toString()}`);
      return response.data;
    },

    // Bulk trash photos (single request)
    bulkTrash: async (photoIds: string[]): Promise<{ trashed: number; not_found: number; total: number }> => {
      const response = await api.post(`${BASE_URL}/photos/bulk-trash`, { photo_ids: photoIds });
      return response.data;
    },

    // Bulk restore photos from trash
    bulkRestore: async (photoIds: string[]): Promise<void> => {
      await Promise.all(photoIds.map(id => api.post(`${BASE_URL}/photos/${id}/restore`)));
    },

    // Bulk delete photos permanently
    bulkDelete: async (photoIds: string[]): Promise<void> => {
      await Promise.all(photoIds.map(id => api.delete(`${BASE_URL}/photos/${id}`)));
    },

    // Update photo category
    updateCategory: async (photoId: string, category: string): Promise<any> => {
      const response = await api.patch(
        `${BASE_URL}/photos/${photoId}/category?category=${encodeURIComponent(category || 'uncategorized')}`
      );
      return response.data;
    },

    // Bulk set individual categories for multiple photos (single request)
    bulkSetCategories: async (updates: { photo_id: string; category: string }[]): Promise<{ applied: number; failed: number }> => {
      const response = await api.post(`${BASE_URL}/photos/bulk-set-categories`, { updates });
      return response.data;
    },

    // Bulk update photo categories (can clear by passing empty string or undefined)
    bulkUpdateCategory: async (photoIds: string[], category?: string): Promise<any> => {
      const response = await api.post(`${BASE_URL}/photos/bulk-update-category`, {
        photo_ids: photoIds,
        category: category || ''  // Empty string to clear category
      });
      return response.data;
    },

    // Update a photo's location tag (level + room). Pass undefined to leave a field unchanged.
    updateLocation: async (photoId: string, locationLevel?: string, locationRoom?: string): Promise<any> => {
      const response = await api.patch(`${BASE_URL}/photos/${photoId}/location`, {
        location_level: locationLevel,
        location_room: locationRoom,
      });
      return response.data;
    },

    // Bulk set individual location tags for multiple photos (single request)
    bulkSetLocations: async (
      updates: { photo_id: string; location_level?: string; location_room?: string }[]
    ): Promise<{ applied: number; failed: number }> => {
      const response = await api.post(`${BASE_URL}/photos/bulk-set-locations`, { updates });
      return response.data;
    },

    // Distinct room-name tags previously used on this job's photos, for autocomplete
    getLocationSuggestions: async (jobId: string): Promise<{ rooms: string[] }> => {
      const response = await api.get(`${BASE_URL}/jobs/${jobId}/photos/location-suggestions`);
      return response.data;
    },

    // Bulk update photo dates (preserves time, only changes date)
    bulkUpdateDate: async (photoIds: string[], newDate: string): Promise<any> => {
      const response = await api.post(`${BASE_URL}/photos/bulk-update-date`, {
        photo_ids: photoIds,
        new_date: newDate  // Expected format: YYYY-MM-DD
      });
      return response.data;
    },

    // Sync photos from CompanyCam project
    syncFromCompanyCam: async (jobId: string): Promise<CompanyCamSyncResult> => {
      const response = await api.post(`${BASE_URL}/jobs/${jobId}/sync-companycam-photos`);
      return response.data;
    },

    // Export photos to Google Drive
    exportToGoogleDrive: async (jobId: string): Promise<{ success: boolean; message: string }> => {
      const response = await api.post(`${BASE_URL}/jobs/${jobId}/export-to-gdrive`);
      return response.data;
    },

    // Get export status
    getExportStatus: async (jobId: string): Promise<{
      status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
      message?: string;
      total_photos?: number;
      uploaded_count?: number;
      skipped_count?: number;
      error_count?: number;
      current_photo?: number;
      current_filename?: string;
      drive_folder_url?: string;
      errors?: string[];
    }> => {
      const response = await api.get(`${BASE_URL}/jobs/${jobId}/export-to-gdrive/status`);
      return response.data;
    },

    // Cancel export
    cancelExport: async (jobId: string): Promise<{ success: boolean; message: string }> => {
      const response = await api.post(`${BASE_URL}/jobs/${jobId}/export-to-gdrive/cancel`);
      return response.data;
    },

    // ─── AI Photo Classification ───

    // Classify multiple photos using AI
    // Backend processes photos sequentially, up to 2 AI calls each (2-phase
    // verification) - a batch of several photos can easily exceed the default
    // 30s client timeout even though the server is still working. Give it room.
    aiClassify: async (photoIds: string[], forceRefresh: boolean = false, signal?: AbortSignal): Promise<AIClassifyResponse> => {
      const response = await api.post(`${BASE_URL}/photos/ai-classify`, {
        photo_ids: photoIds,
        force_refresh: forceRefresh,
      }, { signal, timeout: 120000 });
      return response.data;
    },

    // Classify a single photo using AI
    aiClassifySingle: async (photoId: string, forceRefresh: boolean = false): Promise<AIClassifyResult> => {
      const response = await api.post(
        `${BASE_URL}/photos/${photoId}/ai-classify?force_refresh=${forceRefresh}`,
        undefined,
        { timeout: 60000 }
      );
      return response.data;
    },

    // Whether a job still has meter photos filed under Day 1-3
    hasOldDayPhotos: async (jobId: string): Promise<boolean> => {
      const response = await api.get(`${BASE_URL}/jobs/${jobId}/photos`, {
        params: { category_filter: 'day-1,day-2,day-3', page: 1, page_size: 1 },
      });
      return response.data.total > 0;
    },

    // Get cached AI classification results for a job
    aiResults: async (jobId: string): Promise<{ total: number; results: AIClassifyResult[] }> => {
      const response = await api.get(`${BASE_URL}/jobs/${jobId}/ai-results`);
      return response.data;
    },

    // Detect visually duplicate photos using perceptual hashing
    detectDuplicates: async (jobId: string, threshold: number = 10): Promise<{
      groups: Array<{
        best_photo_id: string;
        photos: Array<{
          photo_id: string;
          hash: string;
          file_name: string;
          file_size: number;
          category: string;
          captured_date: string | null;
        }>;
        count: number;
      }>;
      total_duplicates: number;
      total_photos_analyzed: number;
    }> => {
      const response = await api.post(`${BASE_URL}/jobs/${jobId}/photos/detect-duplicates?threshold=${threshold}`);
      return response.data;
    },

    // Fingerprint up to `limit` photos that lack one, for the gallery's
    // "Similar" sort. Call repeatedly until remaining is 0.
    computeVisualSignatures: async (jobId: string, limit: number = 30): Promise<{
      computed: number;
      failed: number;
      remaining: number;
    }> => {
      const response = await api.post(
        `${BASE_URL}/jobs/${jobId}/photos/visual-signatures`,
        null,
        { params: { limit }, timeout: 120000 },
      );
      return response.data;
    },

    // Apply AI classification to photo (updates the photo's category)
    aiApply: async (photoId: string): Promise<any> => {
      const response = await api.post(`${BASE_URL}/photos/${photoId}/ai-apply`);
      return response.data;
    },

    // Apply AI classification to multiple photos (batch)
    aiApplyBulk: async (photoIds: string[]): Promise<{ applied: number; failed: number }> => {
      let applied = 0;
      let failed = 0;
      for (const id of photoIds) {
        try {
          await api.post(`${BASE_URL}/photos/${id}/ai-apply`);
          applied++;
        } catch {
          failed++;
        }
      }
      return { applied, failed };
    },

    // Apply perspective crop to a photo (returns new cropped photo)
    perspectiveCrop: async (
      photoId: string,
      points: { x: number; y: number }[],
      scanEffect?: string
    ): Promise<any> => {
      const response = await api.post(`${BASE_URL}/photos/${photoId}/perspective-crop`, {
        points,
        scan_effect: scanEffect || null
      });
      return response.data;
    },
  },

  // Document Management
  documents: {
    // Generate PDF from selected photos
    generatePdf: async (
      jobId: string,
      photoIds: string[],
      documentType: string,
      jobAddress: string,
      dateOfLoss?: string,
      mitigationStartDate?: string,  // Used for EWA document
      rotations?: Record<string, number>,  // {photoId: degrees (0, 90, 180, 270)}
      customFilename?: string,  // Custom filename for Custom document type
      compress?: boolean,  // Compress PDF to reduce file size
      scanEffect?: string  // Scan effect: 'color_scan', 'bw_scan', or undefined
    ): Promise<{ id: string; filename: string; file_path: string; document_type: string }> => {
      const response = await api.post(`${BASE_URL}/jobs/${jobId}/documents/generate-pdf`, {
        photo_ids: photoIds,
        document_type: documentType,
        job_address: jobAddress,
        date_of_loss: dateOfLoss,
        mitigation_start_date: mitigationStartDate,
        rotations: rotations,
        custom_filename: customFilename,
        compress: compress || false,
        scan_effect: scanEffect || null
      });
      return response.data;
    },

    // Get all documents for a job
    getByJob: async (jobId: string, documentType?: string): Promise<any[]> => {
      const params = new URLSearchParams();
      if (documentType) params.append('document_type', documentType);

      const response = await api.get(
        `${BASE_URL}/jobs/${jobId}/documents?${params.toString()}`
      );
      return response.data;
    },

    // Update document type (the tag shown next to the filename)
    updateDocumentType: async (documentId: string, documentType: string): Promise<any> => {
      const response = await api.patch(
        `${BASE_URL}/documents/${documentId}/document-type`,
        { document_type: documentType }
      );
      return response.data;
    },

    // Update document invoice amount (also syncs to job)
    updateInvoiceAmount: async (documentId: string, invoiceAmount: number | null): Promise<any> => {
      const response = await api.patch(
        `${BASE_URL}/documents/${documentId}/invoice-amount`,
        { invoice_amount: invoiceAmount }
      );
      return response.data;
    },

    // Delete document
    delete: async (documentId: string): Promise<void> => {
      await api.delete(`${BASE_URL}/documents/${documentId}`);
    },

    // Get document download URL (includes backend base URL for production)
    getDownloadUrl: (documentId: string): string => {
      const base = api.defaults.baseURL || '';
      return `${base}${BASE_URL}/documents/${documentId}/download`;
    },

    // Fetched and saved as a blob, so several can be saved in a row. Opening
    // the download URL navigates to it, and a navigation started right after
    // another cancels it - only the last of several files arrived.
    download: async (documentId: string, filename: string): Promise<void> => {
      const response = await api.get(`${BASE_URL}/documents/${documentId}/download`, {
        responseType: 'blob',
        timeout: 120000,
      });
      saveAs(response.data, filename);
    },

    // The saved file itself, to show it in the page
    getBlob: async (documentId: string): Promise<Blob> => {
      try {
        const response = await api.get(`${BASE_URL}/documents/${documentId}/download`, {
          responseType: 'blob',
          timeout: 120000,
        });
        return response.data;
      } catch (error) {
        throw await blobRequestError(error);
      }
    },

    // Get document preview URL (opens in browser, includes backend base URL for production)
    getPreviewUrl: (documentId: string): string => {
      const base = api.defaults.baseURL || '';
      return `${base}${BASE_URL}/documents/${documentId}/preview`;
    },

    // Upload annotated PDF with annotation data for re-editing
    uploadAnnotatedPdf: async (
      jobId: string,
      pdfBlob: Blob,
      filename: string,
      annotationData?: string,
      documentId?: string,
      documentType?: string,
      sourcePdfBlob?: Blob,
      templateId?: string,
      /** The client's signature on file was put on it, with what the person confirmed */
      signedOnFile?: { authorizationText: string }
    ): Promise<any> => {
      const formData = new FormData();
      formData.append('pdf_file', pdfBlob, filename);
      formData.append('filename', filename);
      if (annotationData) formData.append('annotation_data', annotationData);
      if (documentId) formData.append('document_id', documentId);
      if (documentType) formData.append('document_type', documentType);
      if (sourcePdfBlob) formData.append('source_pdf_file', sourcePdfBlob, `source_${filename}`);
      if (templateId) formData.append('template_id', templateId);
      if (signedOnFile) {
        formData.append('signature_on_file', 'true');
        formData.append('authorized', 'true');
        formData.append('authorization_text', signedOnFile.authorizationText);
      }

      const response = await api.post(
        `${BASE_URL}/jobs/${jobId}/documents/upload-annotated-pdf`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } }
      );
      return response.data;
    },

    // Get source (unannotated) PDF URL for re-editing
    getSourcePdfUrl: (documentId: string): string => {
      const base = api.defaults.baseURL || '';
      return `${base}${BASE_URL}/documents/${documentId}/source-pdf`;
    },

    // Generate prefilled template: returns original PDF + text annotations
    // + positioned signature/initial/date_signed fields from the template's
    // field mappings, so the annotator can render clickable "Sign Here" boxes.
    generateFromTemplate: async (
      jobId: string,
      templateId: string,
    ): Promise<{ blob: Blob; annotations: any; signatureFields: any[]; filename: string; templateId: string }> => {
      const response = await api.post(
        `${BASE_URL}/jobs/${jobId}/documents/generate-from-template`,
        { template_id: templateId },
      );
      const { pdf_base64, annotations, signature_fields, template_id, filename } = response.data;
      // Convert base64 to Blob
      const byteChars = atob(pdf_base64);
      const byteArray = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteArray[i] = byteChars.charCodeAt(i);
      }
      const blob = new Blob([byteArray], { type: 'application/pdf' });
      return { blob, annotations, signatureFields: signature_fields || [], filename, templateId: template_id };
    },

    // Upload document file manually
    uploadDocument: async (
      jobId: string,
      file: File,
      documentType: string,
      title?: string,
      description?: string,
      invoiceAmount?: number
    ): Promise<any> => {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('document_type', documentType);
      if (title) formData.append('title', title);
      if (description) formData.append('description', description);
      if (invoiceAmount !== undefined && invoiceAmount !== null) {
        formData.append('invoice_amount', invoiceAmount.toString());
      }

      const response = await api.post(
        `${BASE_URL}/jobs/${jobId}/documents/upload`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 300000 }
      );
      return response.data;
    },

    // Bulk upload multiple document files at once
    bulkUploadDocuments: async (
      jobId: string,
      files: File[],
      documentType: string,
      title?: string,
      description?: string,
      invoiceAmount?: number
    ): Promise<any[]> => {
      const formData = new FormData();
      files.forEach((file) => {
        formData.append('files', file);
      });
      formData.append('document_type', documentType);
      if (title) formData.append('title', title);
      if (description) formData.append('description', description);
      if (invoiceAmount !== undefined && invoiceAmount !== null) {
        formData.append('invoice_amount', invoiceAmount.toString());
      }

      const response = await api.post(
        `${BASE_URL}/jobs/${jobId}/documents/bulk-upload`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 300000 }
      );
      return response.data;
    },

    // Upload source PDF for annotation
    uploadSourcePdf: async (jobId: string, file: File): Promise<{ filename: string; url: string }> => {
      const formData = new FormData();
      formData.append('pdf_file', file);

      const response = await api.post(
        `${BASE_URL}/jobs/${jobId}/documents/upload-source-pdf`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } }
      );
      return response.data;
    },
  },

  // Report Config Management
  report: {
    // Get report config for job
    getConfig: async (jobId: string): Promise<ReportConfig | null> => {
      try {
        const response = await api.get(`${BASE_URL}/jobs/${jobId}/report-config`);
        return response.data;
      } catch (error: any) {
        if (error.response?.status === 404) {
          return null;
        }
        throw error;
      }
    },

    // Create or update report config
    saveConfig: async (jobId: string, data: ReportConfigCreate): Promise<ReportConfig> => {
      const response = await api.post(`${BASE_URL}/jobs/${jobId}/report-config`, data);
      return response.data;
    },

    // Update report config
    updateConfig: async (jobId: string, data: ReportConfigUpdate): Promise<ReportConfig> => {
      const response = await api.put(`${BASE_URL}/jobs/${jobId}/report-config`, data);
      return response.data;
    },

    // Delete report config
    deleteConfig: async (jobId: string): Promise<void> => {
      await api.delete(`${BASE_URL}/jobs/${jobId}/report-config`);
    },

    // Generate photo report PDF
    // Downloads every photo from cloud storage and renders them into the
    // PDF server-side, which can take well over the default 30s timeout
    // for reports with many photos — give it much more room.
    generateReport: async (
      jobId: string,
      request: GenerateReportRequest
    ): Promise<Blob> => {
      try {
        const response = await api.post(`${BASE_URL}/jobs/${jobId}/generate-report`, request, {
          responseType: 'blob',
          timeout: 300000,
        });
        return response.data;
      } catch (error) {
        throw await blobRequestError(error);
      }
    }
  },

  // Template Management
  templates: {
    // List all templates
    list: async (): Promise<TemplateListResponse> => {
      const response = await api.get(`${BASE_URL}/templates`);
      return response.data;
    },

    // Get template by ID
    get: async (templateId: string): Promise<ReportTemplate> => {
      const response = await api.get(`${BASE_URL}/templates/${templateId}`);
      return response.data;
    },

    // Create new template
    create: async (data: TemplateCreate): Promise<ReportTemplate> => {
      const response = await api.post(`${BASE_URL}/templates`, data);
      return response.data;
    },

    // Update template
    update: async (templateId: string, data: TemplateUpdate): Promise<ReportTemplate> => {
      const response = await api.put(`${BASE_URL}/templates/${templateId}`, data);
      return response.data;
    },

    // Delete template
    delete: async (templateId: string): Promise<void> => {
      await api.delete(`${BASE_URL}/templates/${templateId}`);
    },

    // Clone template
    clone: async (templateId: string, newName: string): Promise<ReportTemplate> => {
      const response = await api.post(`${BASE_URL}/templates/${templateId}/clone`, { name: newName });
      return response.data;
    },

    // Get default template
    getDefault: async (): Promise<ReportTemplate> => {
      const response = await api.get(`${BASE_URL}/templates/default`);
      return response.data;
    },

    // Create report config from template
    createConfigFromTemplate: async (templateId: string, jobId: string): Promise<ReportConfig> => {
      const response = await api.post(`${BASE_URL}/templates/${templateId}/create-config`, { job_id: jobId });
      return response.data;
    }
  },

  // Scope of Work Management
  scope: {
    // Location Management
    locations: {
      // List locations for a job
      listByJob: async (jobId: string, includeItems: boolean = true): Promise<ScopeLocationListResponse> => {
        const response = await api.get(`${BASE_URL}/scope/jobs/${jobId}/locations`, {
          params: { include_items: includeItems }
        });
        return response.data;
      },

      // Create location
      create: async (data: ScopeLocationCreate): Promise<ScopeLocation> => {
        const response = await api.post(`${BASE_URL}/scope/locations`, data);
        return response.data;
      },

      // Update location
      update: async (locationId: string, data: ScopeLocationUpdate): Promise<ScopeLocation> => {
        const response = await api.put(`${BASE_URL}/scope/locations/${locationId}`, data);
        return response.data;
      },

      // Delete location
      delete: async (locationId: string): Promise<void> => {
        await api.delete(`${BASE_URL}/scope/locations/${locationId}`);
      },

      // Delete all scope locations and items for a job
      deleteAll: async (jobId: string): Promise<{ deleted_locations: number }> => {
        const response = await api.delete(`${BASE_URL}/scope/jobs/${jobId}/all`);
        return response.data;
      },

      // Add standard items to location
      addStandardItems: async (locationId: string): Promise<ScopeItem[]> => {
        const response = await api.post(`${BASE_URL}/scope/locations/${locationId}/add-standard-items`);
        return response.data;
      }
    },

    // Item Management
    items: {
      // Create item
      create: async (data: ScopeItemCreate): Promise<ScopeItem> => {
        const response = await api.post(`${BASE_URL}/scope/items`, data);
        return response.data;
      },

      // Update item
      update: async (itemId: string, data: ScopeItemUpdate): Promise<ScopeItem> => {
        const response = await api.put(`${BASE_URL}/scope/items/${itemId}`, data);
        return response.data;
      },

      // Delete item
      delete: async (itemId: string): Promise<void> => {
        await api.delete(`${BASE_URL}/scope/items/${itemId}`);
      }
    },

    // Debris Calculation
    debris: {
      // Get debris calculation for a job
      get: async (jobId: string): Promise<WMDebrisCalculation | null> => {
        try {
          const response = await api.get(`${BASE_URL}/scope/jobs/${jobId}/debris-calculation`);
          return response.data;
        } catch (error: any) {
          if (error?.response?.status === 404) {
            return null;
          }
          throw error;
        }
      },

      // Calculate debris for a job
      calculate: async (jobId: string, saveResult: boolean = true): Promise<CalculateDebrisResponse> => {
        const response = await api.post(`${BASE_URL}/scope/jobs/${jobId}/calculate-debris`, {
          save_result: saveResult
        });
        return response.data;
      }
    },

    // Formula Calculation
    calculateFormula: async (formula: string): Promise<CalculateFormulaResponse> => {
      const response = await api.post(`${BASE_URL}/scope/calculate-formula`, { formula });
      return response.data;
    }
  },

  // Standard Scope Items Management (Template Items)
  standardScopeItems: {
    // List standard scope items with filters
    list: async (filters?: StandardScopeItemFilters): Promise<StandardScopeItemListResponse> => {
      const params = new URLSearchParams();

      if (filters?.company_id) params.append('company_id', filters.company_id);
      if (filters?.item_type) params.append('item_type', filters.item_type);
      if (filters?.category_id) params.append('category_id', filters.category_id);
      if (filters?.is_active !== undefined) params.append('is_active', String(filters.is_active));
      if (filters?.search) params.append('search', filters.search);
      if (filters?.include_system !== undefined) params.append('include_system', String(filters.include_system));
      if (filters?.page) params.append('page', String(filters.page));
      if (filters?.page_size) params.append('page_size', String(filters.page_size));

      const response = await api.get(`${BASE_URL}/standard-scope-items?${params.toString()}`);
      return response.data;
    },

    // Get single item by ID
    get: async (itemId: string): Promise<StandardScopeItem> => {
      const response = await api.get(`${BASE_URL}/standard-scope-items/${itemId}`);
      return response.data;
    },

    // Create new item
    create: async (data: StandardScopeItemCreate): Promise<StandardScopeItem> => {
      const response = await api.post(`${BASE_URL}/standard-scope-items`, data);
      return response.data;
    },

    // Update item
    update: async (itemId: string, data: StandardScopeItemUpdate): Promise<StandardScopeItem> => {
      const response = await api.put(`${BASE_URL}/standard-scope-items/${itemId}`, data);
      return response.data;
    },

    // Delete item (soft delete by default)
    delete: async (itemId: string, hardDelete: boolean = false): Promise<void> => {
      await api.delete(`${BASE_URL}/standard-scope-items/${itemId}`, {
        params: { hard_delete: hardDelete }
      });
    },

    // Restore soft-deleted item
    restore: async (itemId: string): Promise<StandardScopeItem> => {
      const response = await api.post(`${BASE_URL}/standard-scope-items/${itemId}/restore`);
      return response.data;
    },

    // Duplicate item
    duplicate: async (itemId: string, newName?: string, targetCompanyId?: string): Promise<StandardScopeItem> => {
      const params = new URLSearchParams();
      if (newName) params.append('new_name', newName);
      if (targetCompanyId) params.append('target_company_id', targetCompanyId);

      const response = await api.post(`${BASE_URL}/standard-scope-items/${itemId}/duplicate?${params.toString()}`);
      return response.data;
    },

    // Reorder items
    reorder: async (itemOrders: Array<{ id: string; display_order: number }>): Promise<StandardScopeItem[]> => {
      const response = await api.post(`${BASE_URL}/standard-scope-items/reorder`, itemOrders);
      return response.data;
    },

    // Seed default items (migrate hardcoded items to database)
    seedDefaults: async (companyId?: string): Promise<StandardScopeItem[]> => {
      const params = new URLSearchParams();
      if (companyId) params.append('company_id', companyId);

      const response = await api.post(`${BASE_URL}/standard-scope-items/seed-defaults?${params.toString()}`);
      return response.data;
    }
  },

  // Scope Item Categories Management
  scopeItemCategories: {
    // List categories with filters
    list: async (filters?: ScopeItemCategoryFilters): Promise<ScopeItemCategoryListResponse> => {
      const params = new URLSearchParams();

      if (filters?.company_id) params.append('company_id', filters.company_id);
      if (filters?.is_active !== undefined) params.append('is_active', String(filters.is_active));
      if (filters?.search) params.append('search', filters.search);
      if (filters?.include_system !== undefined) params.append('include_system', String(filters.include_system));
      if (filters?.page) params.append('page', String(filters.page));
      if (filters?.page_size) params.append('page_size', String(filters.page_size));

      const response = await api.get(`${BASE_URL}/scope-item-categories?${params.toString()}`);
      return response.data;
    },

    // Get single category by ID
    get: async (categoryId: string): Promise<ScopeItemCategory> => {
      const response = await api.get(`${BASE_URL}/scope-item-categories/${categoryId}`);
      return response.data;
    },

    // Create new category
    create: async (data: ScopeItemCategoryCreate): Promise<ScopeItemCategory> => {
      const response = await api.post(`${BASE_URL}/scope-item-categories`, data);
      return response.data;
    },

    // Update category
    update: async (categoryId: string, data: ScopeItemCategoryUpdate): Promise<ScopeItemCategory> => {
      const response = await api.put(`${BASE_URL}/scope-item-categories/${categoryId}`, data);
      return response.data;
    },

    // Delete category (soft delete by default)
    delete: async (categoryId: string, hardDelete: boolean = false): Promise<void> => {
      await api.delete(`${BASE_URL}/scope-item-categories/${categoryId}`, {
        params: { hard_delete: hardDelete }
      });
    },

    // Restore soft-deleted category
    restore: async (categoryId: string): Promise<ScopeItemCategory> => {
      const response = await api.post(`${BASE_URL}/scope-item-categories/${categoryId}/restore`);
      return response.data;
    },

    // Duplicate category
    duplicate: async (categoryId: string, newName?: string, targetCompanyId?: string): Promise<ScopeItemCategory> => {
      const params = new URLSearchParams();
      if (newName) params.append('new_name', newName);
      if (targetCompanyId) params.append('target_company_id', targetCompanyId);

      const response = await api.post(`${BASE_URL}/scope-item-categories/${categoryId}/duplicate?${params.toString()}`);
      return response.data;
    },

    // Reorder categories
    reorder: async (categoryOrders: Array<{ id: string; display_order: number }>): Promise<ScopeItemCategory[]> => {
      const response = await api.post(`${BASE_URL}/scope-item-categories/reorder`, categoryOrders);
      return response.data;
    },

    // Seed default categories
    seedDefaults: async (companyId?: string): Promise<ScopeItemCategory[]> => {
      const params = new URLSearchParams();
      if (companyId) params.append('company_id', companyId);

      const response = await api.post(`${BASE_URL}/scope-item-categories/seed-defaults?${params.toString()}`);
      return response.data;
    }
  },

  // Material Weights (for debris calculation)
  materialWeights: {
    // List all material weights with optional filters
    list: async (filters?: {
      category_id?: string;
      active_only?: boolean;
      search?: string;
    }): Promise<MaterialWeightListResponse> => {
      const params = new URLSearchParams();
      if (filters?.category_id) params.append('category_id', filters.category_id);
      if (filters?.active_only !== undefined) params.append('active_only', String(filters.active_only));
      if (filters?.search) params.append('search', filters.search);

      const response = await api.get(`/api/reconstruction-estimate/materials?${params.toString()}`);
      return response.data;
    },

    // List material categories
    listCategories: async (): Promise<MaterialCategory[]> => {
      const response = await api.get('/api/reconstruction-estimate/categories');
      return response.data;
    }
  },

  // ============================================================================
  // Scope Invoice API
  // ============================================================================
  scopeInvoice: {
    // Generate invoice from scope items
    generateInvoice: async (
      jobId: string,
      request: GenerateInvoiceRequest
    ): Promise<GenerateInvoiceResponse> => {
      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/generate-invoice`,
        request
      );
      return response.data;
    },

    // Get invoice history for a job
    getInvoiceHistory: async (jobId: string): Promise<JobInvoiceHistoryResponse> => {
      const response = await api.get(`${BASE_URL}/scope/jobs/${jobId}/invoice-history`);
      return response.data;
    },

    // Get invoice status for all scope items in a job
    getScopeItemsInvoiceStatus: async (
      jobId: string
    ): Promise<ScopeItemInvoiceStatusResponse[]> => {
      const response = await api.get(
        `${BASE_URL}/scope/jobs/${jobId}/scope-items/invoice-status`
      );
      return response.data;
    },

    // Get count of uninvoiced scope items
    getUninvoicedCount: async (jobId: string): Promise<{ uninvoiced_count: number }> => {
      const response = await api.get(`${BASE_URL}/scope/jobs/${jobId}/uninvoiced-count`);
      return response.data;
    },

    // Reset scope items' invoiced status for a job
    resetInvoiceStatus: async (jobId: string): Promise<{
      success: boolean;
      items_reset: number;
      message: string;
    }> => {
      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/reset-invoice-status`
      );
      return response.data;
    },

    // Fetch invoice PDF as a blob (also saves as WMDocument). Used for both preview and download.
    getPdfBlob: async (jobId: string, invoiceId: string, templateVariant: string = 'a'): Promise<Blob> => {
      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/invoice-pdf/${invoiceId}`,
        {},
        {
          responseType: 'blob',
          params: { template_variant: templateVariant },
        }
      );
      return new Blob([response.data], { type: 'application/pdf' });
    },

    // Download invoice PDF (also saves as WMDocument)
    downloadPdf: async (jobId: string, invoiceId: string, filename?: string, templateVariant: string = 'a'): Promise<void> => {
      const blob = await waterMitigationService.scopeInvoice.getPdfBlob(jobId, invoiceId, templateVariant);
      saveAs(blob, filename || `invoice.pdf`);
    },

    // Delete a WM invoice and reset scope items
    deleteInvoice: async (invoiceId: string): Promise<{
      success: boolean;
      message: string;
      job_id?: string;
      items_reset?: boolean;
    }> => {
      const response = await api.delete(
        `${BASE_URL}/scope/invoices/${invoiceId}`
      );
      return response.data;
    }
  },

  // ============================================================================
  // Invoice Item Configuration API
  // ============================================================================
  invoiceConfig: {
    // Get all invoice item configurations for a job
    list: async (
      jobId: string,
      includeCalculated: boolean = true
    ): Promise<InvoiceItemConfigListResponse> => {
      const response = await api.get(
        `${BASE_URL}/scope/jobs/${jobId}/invoice-configs`,
        { params: { include_calculated: includeCalculated } }
      );
      return response.data;
    },

    // Create a new invoice item configuration
    create: async (
      jobId: string,
      data: Omit<InvoiceItemConfigCreate, 'job_id'>
    ): Promise<InvoiceItemConfig> => {
      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/invoice-configs`,
        data
      );
      return response.data;
    },

    // Bulk create invoice item configurations
    bulkCreate: async (
      jobId: string,
      configs: Array<Omit<InvoiceItemConfigCreate, 'job_id'>>
    ): Promise<{ created: number; items: InvoiceItemConfig[] }> => {
      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/invoice-configs/bulk`,
        configs
      );
      return response.data;
    },

    // Update an invoice item configuration
    update: async (
      configId: string,
      data: InvoiceItemConfigUpdate
    ): Promise<InvoiceItemConfig> => {
      const response = await api.put(
        `${BASE_URL}/scope/invoice-configs/${configId}`,
        data
      );
      return response.data;
    },

    // Delete an invoice item configuration
    delete: async (configId: string): Promise<void> => {
      await api.delete(`${BASE_URL}/scope/invoice-configs/${configId}`);
    },

    // Auto-generate invoice item configurations from scope items
    autoGenerate: async (
      jobId: string,
      templateId: string,
      overwrite: boolean = false
    ): Promise<AutoGenerateConfigResult> => {
      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/invoice-configs/auto-generate`,
        null,
        { params: { template_id: templateId, overwrite } }
      );
      return response.data;
    },

    // Preview invoice generation
    previewInvoice: async (
      jobId: string,
      templateId: string
    ): Promise<InvoicePreviewResponse> => {
      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/preview-invoice`,
        null,
        { params: { template_id: templateId } }
      );
      return response.data;
    }
  },

  // ============================================================================
  // Standard Scope Item Mapping API (New Approach)
  // ============================================================================
  standardItemMappings: {
    /**
     * Get all standard scope items with their invoice line item mappings.
     * This is the recommended approach for invoice configuration:
     * - Configure mappings once at the standard item level
     * - All jobs using these items will inherit the mappings
     */
    list: async (companyId?: string): Promise<StandardItemMappingListResponse> => {
      const params = new URLSearchParams();
      if (companyId) params.append('company_id', companyId);

      const response = await api.get(
        `${BASE_URL}/scope/standard-item-mappings?${params.toString()}`
      );
      return response.data;
    },

    /**
     * Update invoice mapping for a Standard Scope Item.
     * This configures how this scope item type maps to invoice line items.
     */
    update: async (
      standardItemId: string,
      data: StandardItemMappingUpdate
    ): Promise<StandardItemMappingUpdateResult> => {
      const response = await api.put(
        `${BASE_URL}/scope/standard-item-mappings/${standardItemId}`,
        data
      );
      return response.data;
    },

    /**
     * Preview invoice using standard scope item mappings.
     * Aggregates quantities per item type across all locations.
     */
    previewInvoice: async (
      jobId: string,
      companyId?: string
    ): Promise<StandardItemMappingPreviewResponse> => {
      const params = new URLSearchParams();
      if (companyId) params.append('company_id', companyId);

      const response = await api.post(
        `${BASE_URL}/scope/jobs/${jobId}/preview-invoice-from-mappings?${params.toString()}`
      );
      return response.data;
    }
  },

  // ============================================================================
  // General Conditions Template Management API
  // ============================================================================
  generalConditions: {
    /**
     * Get the status of the General Conditions template.
     * Returns whether the template exists and its line items.
     */
    getStatus: async (): Promise<{
      exists: boolean;
      template_id: string;
      template_name?: string;
      item_count: number;
      items: Array<{
        id: string;
        line_item_id: string | null;
        description: string;
        rate: number;
        unit: string;
        is_embedded?: boolean;
      }>;
    }> => {
      const response = await api.get(`${BASE_URL}/scope/general-conditions/status`);
      return response.data;
    },

    /**
     * Seed the General Conditions template with necessary line items.
     * Call this if GC items are not appearing in invoices.
     */
    seed: async (): Promise<{
      success: boolean;
      template_id: string;
      added_count: number;
      skipped_count: number;
      not_found: string[];
      message: string;
    }> => {
      const response = await api.post(`${BASE_URL}/scope/general-conditions/seed`);
      return response.data;
    }
  },

  // ── Sheet → PA Mapping ────────────────────────────────────────────────────

  sheetPAMappings: {
    list: async (): Promise<SheetPAMapping[]> => {
      const response = await api.get(`${BASE_URL}/sheet-pa-mappings`);
      return response.data;
    },

    upsert: async (sheetName: string, paContactId: string | null): Promise<void> => {
      await api.put(`${BASE_URL}/sheet-pa-mappings/${encodeURIComponent(sheetName)}`, {
        pa_contact_id: paContactId,
      });
    },

    delete: async (sheetName: string): Promise<void> => {
      await api.delete(`${BASE_URL}/sheet-pa-mappings/${encodeURIComponent(sheetName)}`);
    },

    apply: async (): Promise<{ applied: number; total_jobs: number }> => {
      const response = await api.post(`${BASE_URL}/sheet-pa-mappings/apply`);
      return response.data;
    },
  },
};

// ============================================================
// Financial Comparison
// ============================================================

export interface WMFinancialComparison {
  our_invoice: {
    invoice_id: string | null;
    invoice_number: string | null;
    total_amount: number;
    subtotal: number;
    tax_amount: number;
    generated_at: string | null;
  } | null;
  insurance_estimate: {
    /** WM estimate revisions on the claim; Clear removes them all */
    wm_revision_count: number;
    /** There is a WM estimate on the claim that Clear can take back */
    can_clear: boolean;
    wm_cost_status: string | null;
    wm_estimate_amount: number | null;
    /** What the carrier approved on our invoice (set when paid_per_invoice) */
    approved_amount: number | null;
    wm_section: {
      section_name: string;
      rcv: number;
      depreciation: number;
      net_acv: number;
      line_item_total: number;
      overhead_amount: number;
      profit_amount: number;
      deductible: number;
    } | null;
    estimate_category: string | null;
    document_file_id: string | null;
    document_name: string | null;
    claim_rcv: number;
    claim_acv: number;
    claim_depreciation: number;
    negotiation_revision: number | null;
    negotiation_type: string | null;
    negotiation_date: string | null;
    // The latest WM figure is an amount typed in, not an estimate received
    is_manual?: boolean;
  } | null;
  comparison: {
    our_total: number;
    insurance_total: number;
    difference: number | null;
    difference_pct: number | null;
  };
}

/** One summary section parsed out of an insurance estimate PDF */
export interface WMEstimateSection {
  section_name: string;
  rcv?: number;
  depreciation?: number;
  net_acv?: number;
  deductible?: number;
  line_item_total?: number;
  overhead_amount?: number;
  profit_amount?: number;
  [key: string]: any;
}

export interface WMEstimateParseResult {
  sections: WMEstimateSection[];
  totals: {
    rcv_amount?: number;
    acv_amount?: number;
    depreciation_amount?: number;
    deductible?: number;
  };
  validation?: { is_valid: boolean; warnings: string[] };
  /** Index of the auto-detected water mitigation section, if any */
  wm_section_index: number | null;
  /** True when the PDF covers rebuild + WM rather than WM alone */
  is_combined: boolean;
  file_name: string;
}

export const financialComparisonService = {
  get: async (jobId: string): Promise<WMFinancialComparison> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}/financial-comparison`);
    return response.data;
  },

  /** Parse an insurance estimate PDF without saving it */
  parseInsuranceEstimate: async (
    jobId: string,
    file: File,
  ): Promise<WMEstimateParseResult> => {
    const formData = new FormData();
    formData.append('file', file);
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/insurance-estimate/parse`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000 },
    );
    return response.data;
  },

  /** Save the estimate PDF + the confirmed WM amount */
  saveInsuranceEstimate: async (
    jobId: string,
    params: {
      file: File;
      wmAmount: number;
      wmSection?: WMEstimateSection | null;
      isCombined?: boolean;
      allSections?: WMEstimateSection[] | null;
      notes?: string;
    },
  ): Promise<{
    success: boolean;
    negotiation_id: string;
    revision_number: number;
    wm_amount: number;
    file_id: string | null;
    file_name: string;
    is_combined: boolean;
  }> => {
    const formData = new FormData();
    formData.append('file', params.file);
    formData.append('wm_amount', String(params.wmAmount));
    formData.append('is_combined', String(!!params.isCombined));
    if (params.wmSection) {
      formData.append('wm_section', JSON.stringify(params.wmSection));
    }
    if (params.allSections) {
      formData.append('sections_data', JSON.stringify(params.allSections));
    }
    if (params.notes) formData.append('notes', params.notes);

    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/insurance-estimate`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000 },
    );
    return response.data;
  },

  /** Record a hand-entered WM amount without a PDF */
  saveManualInsuranceEstimate: async (
    jobId: string,
    params: { wmAmount: number; notes?: string },
  ): Promise<{
    success: boolean;
    negotiation_id: string;
    revision_number: number;
    wm_amount: number;
    is_manual: boolean;
  }> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/insurance-estimate/manual`,
      { wm_amount: params.wmAmount, notes: params.notes },
    );
    return response.data;
  },

  /**
   * Clear a WM estimate entered by mistake: every WM revision on the claim
   * goes and the claim (and so the client's stage) goes back to before it.
   */
  clearInsuranceEstimate: async (
    jobId: string,
  ): Promise<{ success: boolean; removed: number; wm_cost_status: string | null }> => {
    const response = await api.delete(`${BASE_URL}/jobs/${jobId}/insurance-estimate`);
    return response.data;
  },

  /**
   * The carrier pays our WM invoice as billed, so no WM estimate is coming
   * (paidPerInvoice false takes the marking back).
   */
  setPaidPerInvoice: async (
    jobId: string,
    params: { paidPerInvoice: boolean; approvedAmount?: number | null; notes?: string },
  ): Promise<{ success: boolean; wm_cost_status: string | null; approved_amount: number | null }> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/insurance-estimate/paid-per-invoice`,
      {
        paid_per_invoice: params.paidPerInvoice,
        approved_amount: params.approvedAmount ?? null,
        notes: params.notes,
      },
    );
    return response.data;
  },
};

// ============================================================
// Adjuster Email
// ============================================================

export interface DocumentReadiness {
  photo_report: { ready: boolean; document?: { id: string; filename: string; created_at: string } | null };
  invoice: { ready: boolean; invoice_id?: string | null; document?: { id: string; filename: string; created_at: string } | null };
  w9: { ready: boolean; document?: { id: string; filename: string; created_at: string } | null };
  cos: { ready: boolean; document?: { id: string; filename: string; created_at: string } | null };
  ewa: { ready: boolean; document?: { id: string; filename: string; created_at: string } | null };
  sketch: { ready: boolean; stale?: boolean; document?: { id: string; filename: string; created_at: string } | null };
  all_ready: boolean;
}

export interface PresetEmail {
  name: string;
  email: string;
  role: string; // 'adjuster' | 'insurance' | 'pa' | 'other'
}

// A document manually pinned to a required email slot.
export interface SlotOverrideDocument {
  id: string;
  filename: string;
  created_at: string | null;
}

export interface AdjusterEmailInfo {
  adjuster: { name: string; email: string; phone: string };
  pa: { name: string; email: string; company: string };
  job: {
    property_address: string;
    homeowner_name: string;
    claim_number: string;
    insurance_company: string;
    date_of_loss: string;
    documents_sent_date: string | null;
  };
  email_accounts: { id: string; email_address: string; display_name: string }[];
  documents: DocumentReadiness;
  preset_emails?: PresetEmail[];
  reply_to?: { name: string; email: string; phone: string };
}

export interface SendToAdjusterPayload {
  to_addresses: string[];
  cc_addresses?: string[];
  bcc_addresses?: string[];
  subject: string;
  body_html: string;
  email_account_id?: string;
  from_address?: string;
  selected_documents?: string[];
}

// Documents picked by id rather than by adjuster slot, attached as saved.
export interface SendDocumentsPayload {
  to_addresses: string[];
  cc_addresses?: string[];
  bcc_addresses?: string[];
  subject: string;
  body_html: string;
  email_account_id?: string;
  from_address?: string;
  document_ids: string[];
}

export interface WMFollowUpTask {
  id: string;
  status: string;
  contact_count: number;
  last_contacted_at: string | null;
  next_followup_date: string | null;
}

// Inbound mail about a job, matched by its claim, claim number or the
// adjuster's address. from_adjuster: sent by one of the job's adjuster contacts.
export interface WMAdjusterEmail {
  id: string;
  subject?: string;
  sender?: string;
  received_at?: string;
  snippet?: string;
  attachment_names: string[];
  /** reply_thread | claim_number | adjuster_email | ... (see ReceivedEmail) */
  match_method?: string;
  account_email?: string;
  from_adjuster: boolean;
}

export interface WMAdjusterEmails {
  items: WMAdjusterEmail[];
  adjuster_addresses: string[];
}

export interface WMAdjusterInboxCheck extends WMAdjusterEmails {
  checked_at: string;
  accounts_checked: number;
  saved: number;
  errors: { account: string; error: string }[];
  /** Set when nothing could be searched: no adjuster email / claim number, or no inbox */
  skipped_reason: string | null;
}

// Where the adjuster went quiet: no receipt confirmation, received but no
// review status, or said it's under review and nothing since.
export type FollowUpTemplate = 'receipt' | 'review_status' | 'review_update';

// The adjuster email a default template was read from ("still under review").
export interface FollowUpSuggestion {
  template: FollowUpTemplate;
  email_id: string;
  sender?: string;
  received_at?: string;
  /** The sentence that says where the documents stand */
  sentence: string;
}

export const adjusterEmailService = {
  getInfo: async (jobId: string): Promise<AdjusterEmailInfo> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}/adjuster-email-info`);
    return response.data;
  },

  generateEmail: async (jobId: string, customNotes: string = ''): Promise<{ subject: string; body_html: string }> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/generate-adjuster-email?custom_notes=${encodeURIComponent(customNotes)}`
    );
    return response.data;
  },

  // Manual slot -> document mappings, for when the automatic
  // document_type matching doesn't fill a required slot.
  getSlotOverrides: async (jobId: string): Promise<Record<string, SlotOverrideDocument>> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}/document-slot-overrides`);
    return response.data;
  },

  // Pass documentId = null to clear the mapping.
  setSlotOverride: async (
    jobId: string,
    slotKey: string,
    documentId: string | null
  ): Promise<{ slot_key: string; document: SlotOverrideDocument | null }> => {
    const response = await api.put(
      `${BASE_URL}/jobs/${jobId}/document-slot-overrides/${slotKey}`,
      { document_id: documentId }
    );
    return response.data;
  },

  // The file a send would attach for this slot. Can render a sketch report
  // that hasn't been saved yet, so it gets more than the default 30s.
  getAttachmentPreview: async (jobId: string, slotKey: string): Promise<Blob> => {
    try {
      const response = await api.get(`${BASE_URL}/jobs/${jobId}/email-attachments/${slotKey}`, {
        responseType: 'blob',
        timeout: 120000,
      });
      return response.data;
    } catch (error) {
      throw await blobRequestError(error);
    }
  },

  // Downloads every selected document from cloud storage, compresses the
  // PDFs down to the email size limit and then uploads them over SMTP —
  // comfortably past the default 30s timeout for a photo-heavy job.
  send: async (jobId: string, payload: SendToAdjusterPayload): Promise<{
    success: boolean;
    email_id: string;
    attachments_count: number;
    status: string;
    documents_sent_date: string;
  }> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/send-to-adjuster`,
      payload,
      { timeout: 300000 }
    );
    return response.data;
  },

  // Without a template the backend picks one from the job status and the
  // adjuster's latest email, and echoes it back.
  generateFollowUp: async (
    jobId: string, customNotes: string = '', template?: FollowUpTemplate,
  ): Promise<{
    subject: string;
    body_html: string;
    template: FollowUpTemplate;
    /** Set when the default came from an adjuster email */
    suggested_by: FollowUpSuggestion | null;
    followup_count: number;
    days_since_sent: number | null;
    documents_sent_date: string;
    followup_task: WMFollowUpTask | null;
  }> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/generate-followup-email`,
      null,
      { params: { custom_notes: customNotes, template } }
    );
    return response.data;
  },

  // The claim's unresolved WM docs follow-up for this job; a follow-up sent
  // from the WM screen counts as a contact on it.
  getOpenFollowUpTask: async (jobId: string): Promise<WMFollowUpTask | null> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}/followup-task`);
    return response.data.task;
  },

  // Same as send() above — re-attaching documents makes this a long call.
  sendFollowUp: async (jobId: string, payload: SendToAdjusterPayload): Promise<{
    success: boolean;
    email_id: string;
    attachments_count: number;
    followup_task_id: string | null;
  }> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/send-followup`,
      payload,
      { timeout: 300000 }
    );
    return response.data;
  },

  // Emails exactly the documents picked in the Documents tab, to anyone.
  // Long for the same reason as send() above.
  sendDocuments: async (jobId: string, payload: SendDocumentsPayload): Promise<{
    success: boolean;
    email_id: string;
    attachments_count: number;
  }> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/send-documents`,
      payload,
      { timeout: 300000 }
    );
    return response.data;
  },

  // Mail about the job the inbox polls have already found.
  getAdjusterEmails: async (jobId: string): Promise<WMAdjusterEmails> => {
    const response = await api.get(`${BASE_URL}/jobs/${jobId}/adjuster-emails`);
    return response.data;
  },

  // Searches every connected inbox for the job now instead of waiting for
  // the morning poll — an IMAP round-trip per account.
  checkAdjusterEmails: async (jobId: string): Promise<WMAdjusterInboxCheck> => {
    const response = await api.post(
      `${BASE_URL}/jobs/${jobId}/adjuster-emails/check`,
      null,
      { timeout: 120000 }
    );
    return response.data;
  },
};

export interface SheetPAMapping {
  sheet_name: string;
  pa_contact_id: string | null;
  contact: {
    id: string;
    name: string;
    title?: string;
    email?: string;
    phone?: string;
    company_id?: string;
    company_name?: string;
  } | null;
}

// ── MagicPlan Integration ────────────────────────────────────

export const magicPlanService = {
  searchProjects: async (
    jobId: string,
    query?: string
  ): Promise<MagicPlanProjectSearchResponse> => {
    const params = query
      ? `?job_id=${jobId}&query=${encodeURIComponent(query)}`
      : `?job_id=${jobId}`;
    const response = await api.get(
      `/api/integrations/magicplan/projects/search${params}`
    );
    return response.data;
  },

  // Starts it on the server: photos and videos take minutes, so follow it with getSyncStatus
  syncPhotos: async (
    jobId: string,
    projectId: string,
    projectName?: string
  ): Promise<MagicPlanSyncProgress> => {
    const response = await api.post(
      `/api/integrations/magicplan/jobs/${jobId}/sync`,
      {
        magicplan_project_id: projectId,
        magicplan_project_name: projectName || '',
        sync_photos: true,
        sync_floor_plans: true,
      }
    );
    return response.data;
  },

  getSyncStatus: async (jobId: string): Promise<MagicPlanSyncProgress> => {
    // suppressErrorNotification: a poll retries by itself, and a toast for each blip would repeat
    const response = await api.get(`/api/integrations/magicplan/jobs/${jobId}/sync/status`, {
      suppressErrorNotification: true,
    });
    return response.data;
  },

  cancelSync: async (jobId: string): Promise<MagicPlanSyncProgress> => {
    const response = await api.post(`/api/integrations/magicplan/jobs/${jobId}/sync/cancel`);
    return response.data;
  },

  getFloorPlans: async (
    projectId: string
  ): Promise<MagicPlanFloorPlanInfo[]> => {
    const response = await api.get(
      `/api/integrations/magicplan/projects/${projectId}/floor-plans`
    );
    return response.data;
  },

  importFloorPlan: async (
    jobId: string,
    projectId: string,
    planId: string,
    floorIndex: number = 0,
    targetWmFloorId?: string
  ): Promise<MagicPlanFloorPlanImportResult> => {
    const response = await api.post(
      `/api/integrations/magicplan/jobs/${jobId}/import-floor-plan`,
      {
        magicplan_project_id: projectId,
        plan_id: planId,
        floor_index: floorIndex,
        target_wm_floor_id: targetWmFloorId,
      }
    );
    return response.data;
  },

  healthCheck: async (): Promise<{
    service: string;
    configured: boolean;
    healthy: boolean;
  }> => {
    const response = await api.get(
      '/api/integrations/magicplan/health'
    );
    return response.data;
  },
};

// ── WM Payment Board (manager link) ──────────────────────────
// Amount / recipient edits go through waterMitigationService.updateJob.
// The public calls MUST use publicApi: the default `api` client redirects
// to /login on a 401, which would eject a manager who isn't logged in.

const PAYMENT_BOARD_URL = '/api/wm-payment-board';

export const wmPaymentBoardService = {
  // Admin (authenticated)
  getToken: async (): Promise<WMPaymentBoardToken> => {
    const response = await api.get(`${PAYMENT_BOARD_URL}/admin/token`);
    return response.data;
  },

  regenerateToken: async (): Promise<WMPaymentBoardToken> => {
    const response = await api.post(`${PAYMENT_BOARD_URL}/admin/token/regenerate`);
    return response.data;
  },

  // Public (no auth)
  getPublicBoard: async (token: string): Promise<WMPublicBoardResponse> => {
    const response = await publicApi.get(`${PAYMENT_BOARD_URL}/${token}`);
    return response.data;
  },

  setPublicReceived: async (
    token: string,
    jobId: string,
    received: boolean
  ): Promise<WMPaymentRow> => {
    const response = await publicApi.patch(
      `${PAYMENT_BOARD_URL}/${token}/jobs/${jobId}/received`,
      { payment_received: received }
    );
    return response.data;
  },

  setPublicCheckRecipient: async (
    token: string,
    jobId: string,
    checkRecipient: CheckRecipient | null
  ): Promise<WMPaymentRow> => {
    const response = await publicApi.patch(
      `${PAYMENT_BOARD_URL}/${token}/jobs/${jobId}/check-recipient`,
      { check_recipient: checkRecipient }
    );
    return response.data;
  },

  setPublicNote: async (
    token: string,
    jobId: string,
    note: string | null
  ): Promise<WMPaymentRow> => {
    const response = await publicApi.patch(
      `${PAYMENT_BOARD_URL}/${token}/jobs/${jobId}/note`,
      { payment_note: note }
    );
    return response.data;
  },
};

export default waterMitigationService;
