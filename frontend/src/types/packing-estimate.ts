/**
 * Packing Estimate Types
 *
 * TypeScript types for the integrated packing estimation system.
 * Supports Quick Estimate and Photo AI modes with
 * client/company DB integration.
 */

// ── Enums ────────────────────────────────────

export type RoomSize = 'small' | 'large' | 'xlarge';
export type Density = 'light' | 'normal' | 'dense' | 'heavy' | 'extreme';
export type Floor = 'basement' | '1st' | '2nd' | '3rd' | '4th+';
export type Region = 'mid_atlantic' | 'northeast' | 'west' | 'midwest' | 'southwest' | 'southeast';
export type ContaminationLevel = 'clean' | 'gray_water' | 'black_water';
export type StagingType = 'off_site' | 'on_site';
export type PackingMode = 'quick' | 'photo_ai';
export type PackEstimateStatus = 'draft' | 'completed' | 'approved';
/** Materials on the estimate: a line per material, or a few grouped lumps */
export type MaterialDisplay = 'itemized' | 'grouped';

export type ContentHint =
  | 'clothing_hanging' | 'clothing_folded' | 'bedding'
  | 'books' | 'documents' | 'electronics' | 'kitchenware'
  | 'fragile' | 'artwork' | 'collectibles' | 'valuables'
  | 'wine_collection' | 'furniture' | 'rugs' | 'lamps_lighting'
  | 'appliances_small' | 'appliances_large'
  | 'toys' | 'sports' | 'bicycles'
  | 'tools' | 'equipment_heavy' | 'boxes_stored'
  | 'holiday_decor' | 'instruments' | 'baby_items'
  | 'outdoor_furniture' | 'plants' | 'chemicals';

/** One unit of a content item */
export type ItemSize = 'small' | 'medium' | 'large' | 'xlarge';
export type ItemWeight = 'light' | 'medium' | 'heavy' | 'very_heavy';

/** What the analysis couldn't settle and leaves to the estimator */
export type ItemReviewField =
  | 'presence' | 'name' | 'quantity' | 'category'
  | 'size' | 'weight' | 'fragile' | 'disassembly';

export const ITEM_CATEGORIES = [
  'Furniture', 'Electronics', 'Books', 'Kitchenware',
  'Clothing', 'Fragile', 'Artwork', 'Collectibles',
  'Appliances', 'Tools', 'Sports', 'Other',
] as const;

export type ItemCategory = (typeof ITEM_CATEGORIES)[number];

// ── Room Preset ──────────────────────────────

export interface RoomPreset {
  key: string;
  name: string;
  category: string;
  size: RoomSize;
  base_items: number;
  default_hints: string[];
  mattress: string | null;
}

// ── Quick Estimate ───────────────────────────

export interface CustomSpecialItem {
  name: string;
  price: number;
}

export interface RoomInput {
  preset: string;
  floor: Floor;
  density: Density;
  hints: string[];
  contamination: ContaminationLevel;
  hint_volume: Record<string, number>;
  hint_qty: Record<string, number>;
  special_items?: string[];
  custom_special_items?: CustomSpecialItem[];
}

export interface QuickEstimateRequest {
  client_id?: string;
  company_id?: string;
  claim_id?: string;
  calculation_name?: string;
  project_address?: string;
  /** The estimate this saves over; without it, the claim's own is saved over */
  estimate_id?: string;
  rooms: RoomInput[];
  crew_size: number;
  storage_months: number;
  staging_type: StagingType;
  include_packback: boolean;
  include_op: boolean;
  op_rate: number;
  include_contingency?: boolean;
  contingency_rate?: number;
  region: Region;
  special_items: string[];
  custom_special_items: CustomSpecialItem[];
  material_display?: MaterialDisplay;
  /** Supplements the estimator adds: key -> amount (null for the usual one) */
  supplement_choices?: Record<string, number | null>;
}

// ── Estimate Response ────────────────────────

export interface SectionDetailLine {
  name: string;
  qty: number;
  unit: string;
  rate: number;
  detail: string;
  amount: number;
}

export interface MaterialItem {
  code: string;
  name: string;
  quantity: number;
  unit: string;
  unit_price: number;
  total: number;
  detail?: string;
  /** Its lump when materials are grouped */
  group?: string | null;
}

export interface RoomItemSummary {
  room_name: string;
  notable_items: string[];
  categories_present: string[];
  high_value_items: string[];
  packing_notes: string[];
  item_count: number;
}

export interface SupplementItem {
  key: string;
  name: string;
  description: string;
  amount: number;
  /** The job shows what it's for */
  triggered: boolean;
  enabled: boolean;
  /** The estimator added it; older estimates added every triggered one themselves */
  chosen?: boolean;
  /** What in this job it's for, printed under it */
  reason?: string;
}

export interface EstimateResponse {
  id?: string;
  created_at?: string;
  total_rooms: number;
  total_items: number;
  total_hours: number;
  crew_size: number;
  sections: Record<string, number>;
  section_details?: Record<string, { lines: SectionDetailLine[] }>;
  materials: Record<string, number>;
  material_details?: MaterialItem[];
  materials_detail?: Record<string, string>;
  material_display?: MaterialDisplay;
  storage_sf: number;
  staging_type: StagingType;
  room_summaries?: RoomItemSummary[];
  subtotal: number;
  include_op: boolean;
  op_rate: number;
  op_amount: number;
  include_contingency: boolean;
  contingency_rate: number;
  contingency_amount: number;
  supplements: SupplementItem[];
  supplements_total: number;
  grand_total: number;
  /** What to look at before sending it. Only a fresh calculation has these. */
  notices?: string[];
}

// ── Photo AI / Detected Items ────────────────

export interface DetectedContentItem {
  name: string;
  category: string;
  quantity: number;
  is_high_value: boolean;
  estimated_value?: string;
  is_fragile: boolean;
  needs_disassembly: boolean;
  size?: ItemSize | null;
  weight?: ItemWeight | null;
  /** A key of PACKING_METHOD_OPTIONS; older estimates hold the AI's own words */
  packing_method?: string | null;
  /** The estimator chose packing_method; otherwise it follows the attributes */
  packing_locked?: boolean;
  uncertain_fields?: ItemReviewField[];
  review_note?: string | null;
  /** Its place on screen; not part of the estimate */
  uid?: string;
  required_materials?: string[] | null;
  base_labor_hours?: number;
  /** The first unit's hours; more of the same add less */
  per_unit_labor_hours?: number;
  /** A room's units of one size packed one way take (their count) ** this unit-times */
  quantity_exponent?: number | null;
  estimated_labor_hours?: number;
  special_instructions?: string;
  estimator_flags?: string[];
  match_confidence?: number;
}

export interface RoomAnalysisResponse {
  room_name: string;
  items: DetectedContentItem[];
  density: string;
  room_size: string;
  confidence_score: number;
  total_labor_hours: number;
  fragile_count: number;
  high_value_count: number;
  field_notes: string[];
}

// ── Content Estimate (Photo AI mode) ─────────

export interface ContentRoomInput {
  room_name: string;
  preset_id?: string;
  items: DetectedContentItem[];
  /** The room's photos as saved files, kept with the estimate */
  photo_ids?: string[];
  density: Density;
  floor: Floor;
  contamination: ContaminationLevel;
  special_items?: string[];
  custom_special_items?: CustomSpecialItem[];
}

export interface ContentEstimateRequest {
  client_id?: string;
  company_id?: string;
  claim_id?: string;
  calculation_name?: string;
  project_address?: string;
  /** The estimate this saves over; without it, the claim's own is saved over */
  estimate_id?: string;
  rooms: ContentRoomInput[];
  crew_size: number;
  storage_months: number;
  staging_type: StagingType;
  include_packback: boolean;
  include_op: boolean;
  op_rate: number;
  include_contingency?: boolean;
  contingency_rate?: number;
  region: Region;
  special_items: string[];
  custom_special_items: CustomSpecialItem[];
  material_display?: MaterialDisplay;
  supplement_choices?: Record<string, number | null>;
}

// ── Packing Room State ───────────────────────

/** Room for Quick Estimate mode (preset-based) */
export interface PackingRoom {
  id: string;
  preset: string;
  floor: Floor;
  density: Density;
  hints: string[];
  hint_volume: Record<string, number>;
  hint_qty: Record<string, number>;
  contamination: ContaminationLevel;
  items: DetectedContentItem[];
  photos: string[];
  special_items: string[];
  custom_special_items: CustomSpecialItem[];
}

/** Room for Photo AI mode (item-based) */
export interface PhotoRoom {
  id: string;
  room_name: string;
  preset_id?: string;
  floor: Floor;
  density: Density;
  contamination: ContaminationLevel;
  photos: string[];
  items: DetectedContentItem[];
  analyzed: boolean;
  analyzing: boolean;
  /** While analyzing: queued behind other rooms, sending its photos, or with the AI */
  analysis_stage?: 'waiting' | 'uploading' | 'reading';
  /** When this room's own request started, for the clock on its card */
  analysis_started_at?: number;
  /** Why the last analysis failed, until the room is analyzed again */
  analysis_error?: string;
  confidence_score?: number;
  room_size?: string;
  field_notes: string[];
  special_items: string[];
  custom_special_items: CustomSpecialItem[];
}

// ── Settings ─────────────────────────────────

export interface PackingSettings {
  crew_size: number;
  storage_months: number;
  staging_type: StagingType;
  include_packback: boolean;
  include_op: boolean;
  op_rate: number;
  include_contingency: boolean;
  contingency_rate: number;
  region: Region;
  special_items: string[];
  custom_special_items: CustomSpecialItem[];
  material_display: MaterialDisplay;
  supplement_choices: Record<string, number | null>;
}

// ── Pricing ──────────────────────────────────

export interface PackingPrice {
  id: string;
  code: string;
  name: string;
  unit: string;
  unit_price: number;
  cat: string;
  is_taxable?: boolean;
}

// ── List/Detail ──────────────────────────────

export interface PackEstimateSummary {
  id: string;
  calculation_name: string | null;
  project_address: string | null;
  client_id: string | null;
  client_name: string | null;
  company_id: string | null;
  company_name: string | null;
  mode: PackingMode | null;
  status: PackEstimateStatus | null;
  total_rooms: number;
  total_items: number | null;
  total_hours: number | null;
  grand_total: number | null;
  created_at: string | null;
}

export interface PackEstimateListResponse {
  total: number;
  items: PackEstimateSummary[];
}

// ── Batch Analysis ───────────────────────────

export type BatchRoomStatus = 'success' | 'error';

export interface BatchRoomEvent {
  event: 'room_result';
  batch_id?: string;
  room_index: number;
  total_rooms: number;
  status: BatchRoomStatus;
  room_name: string;
  result?: RoomAnalysisResponse;
  error_code?: string;
  error_message?: string;
}

export interface BatchCompleteEvent {
  event: 'batch_complete';
  batch_id?: string;
  total_rooms: number;
  succeeded: number;
  failed: number;
  failed_rooms: string[];
}

// ── Claim Packing Photos ─────────────────────

/** Where a claim photo lives: a water mitigation job photo or a claim photo */
export type PackingPhotoSource = 'wm' | 'claim';

/** A claim photo picked for the packing estimate, filed by room */
export interface ClaimPackingPhoto {
  id: string;
  source: PackingPhotoSource;
  photo_id: string;
  room_name: string;
  file_name?: string;
  /** API paths; prefix with the API base URL */
  thumbnail_url: string;
  preview_url: string;
  /** The WM photo's location tag, if it has one */
  location_level?: string | null;
  location_room?: string | null;
}

export interface PackingPhotoRef {
  source: PackingPhotoSource;
  photo_id: string;
  /** This photo's own room; otherwise the request's room_name */
  room_name?: string;
}

/** A claim with packing photos, for the builder's Load from claim */
export interface PackingPhotoClaim {
  claim_id: string;
  claim_number: string;
  insurance_company?: string | null;
  client_id: string;
  client_name: string;
  project_address: string;
  /** The company its pack-out goes under: its moving company, else its only company */
  company_id?: string | null;
  photo_count: number;
  rooms: { room_name: string; photo_count: number }[];
}

// ── Report ───────────────────────────────────

/**
 * What a saved estimate's report can show, room by room: its items, and the
 * claim's packing photos of the room of the same name
 */
export interface PackingReportOptions {
  /** Photos come from the estimate's claim; without one there are none */
  has_claim: boolean;
  rooms: { room_name: string; item_count: number; photo_count: number }[];
  item_count: number;
  photo_count: number;
}

/** The report shows the contents list, the photos, or both */
export interface PackingReportRequest {
  contents_list: boolean;
  photos: boolean;
  /** The estimate's grand total in the report's summary */
  estimate_total: boolean;
}
