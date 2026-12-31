"""
Packing & Moving Estimator Schemas

Pydantic models for the packing/moving estimation tool.
Integrated from packing_tool_export.
"""

from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Annotated, Literal, Optional, Dict, List, Any
from datetime import datetime
from enum import Enum


# ============================================
# ENUMS
# ============================================

# One unit of a content item
ItemSize = Literal["small", "medium", "large", "xlarge"]
ItemWeight = Literal["light", "medium", "heavy", "very_heavy"]
MaterialDisplay = Literal["itemized", "grouped"]


class RoomSize(str, Enum):
    SMALL = "small"
    LARGE = "large"
    XLARGE = "xlarge"


class Density(str, Enum):
    LIGHT = "light"
    NORMAL = "normal"
    DENSE = "dense"
    HEAVY = "heavy"
    EXTREME = "extreme"


class Floor(str, Enum):
    BASEMENT = "basement"
    FIRST = "1st"
    SECOND = "2nd"
    THIRD = "3rd"
    FOURTH_PLUS = "4th+"


class Region(str, Enum):
    MID_ATLANTIC = "mid_atlantic"
    NORTHEAST = "northeast"
    WEST = "west"
    MIDWEST = "midwest"
    SOUTHWEST = "southwest"
    SOUTHEAST = "southeast"


class ContaminationLevel(str, Enum):
    CLEAN = "clean"
    GRAY_WATER = "gray_water"
    BLACK_WATER = "black_water"


class StagingType(str, Enum):
    OFF_SITE = "off_site"
    ON_SITE = "on_site"


class ContentHint(str, Enum):
    CLOTHING_HANGING = "clothing_hanging"
    CLOTHING_FOLDED = "clothing_folded"
    BEDDING = "bedding"
    BOOKS = "books"
    DOCUMENTS = "documents"
    ELECTRONICS = "electronics"
    KITCHENWARE = "kitchenware"
    FRAGILE = "fragile"
    ARTWORK = "artwork"
    COLLECTIBLES = "collectibles"
    VALUABLES = "valuables"
    WINE_COLLECTION = "wine_collection"
    FURNITURE = "furniture"
    RUGS = "rugs"
    LAMPS_LIGHTING = "lamps_lighting"
    APPLIANCES_SMALL = "appliances_small"
    APPLIANCES_LARGE = "appliances_large"
    TOYS = "toys"
    SPORTS = "sports"
    BICYCLES = "bicycles"
    TOOLS = "tools"
    EQUIPMENT_HEAVY = "equipment_heavy"
    BOXES_STORED = "boxes_stored"
    HOLIDAY_DECOR = "holiday_decor"
    INSTRUMENTS = "instruments"
    BABY_ITEMS = "baby_items"
    OUTDOOR_FURNITURE = "outdoor_furniture"
    PLANTS = "plants"
    CHEMICALS = "chemicals"


# ============================================
# SPECIAL ITEM (defined early; referenced by RoomInput)
# ============================================

class CustomSpecialItem(BaseModel):
    name: str
    price: float = Field(ge=0)


# ============================================
# ROOM SCHEMAS
# ============================================

class RoomInput(BaseModel):
    preset: str = Field(..., description="Room preset key (e.g., 'bedroom_standard')")
    floor: Floor = Field(default=Floor.FIRST)
    density: Density = Field(default=Density.NORMAL)
    hints: List[str] = Field(default_factory=list)
    contamination: ContaminationLevel = Field(default=ContaminationLevel.CLEAN)
    hint_volume: Dict[str, int] = Field(
        default_factory=dict,
        description="Per-hint volume level index: 0=S, 1=M (default), 2=L, 3=XL"
    )
    hint_qty: Dict[str, int] = Field(
        default_factory=dict,
        description="Per-unit hint quantity (e.g. sofa=1, bed_small=2)"
    )
    special_items: List[str] = Field(
        default_factory=list,
        description="Per-room special item keys (e.g., 'piano', 'pool_table')"
    )
    custom_special_items: List[CustomSpecialItem] = Field(
        default_factory=list,
        description="Per-room custom special items with fixed cost"
    )


class RoomOutput(BaseModel):
    name: str
    size: RoomSize
    floor: Floor
    density: Density
    hints: List[str]
    item_count: int
    price: float


# ============================================
# ESTIMATE REQUEST/RESPONSE
# ============================================

class QuickEstimateRequest(BaseModel):
    # Client/Company linkage
    client_id: Optional[str] = None
    company_id: Optional[str] = None
    claim_id: Optional[str] = None
    calculation_name: Optional[str] = None
    project_address: Optional[str] = None
    # The estimate this calculation saves over. Without it, one on the claim
    # is saved over, so a claim keeps a single packing estimate.
    estimate_id: Optional[str] = None

    rooms: List[RoomInput]
    crew_size: int = Field(default=4, ge=2, le=6)
    storage_months: int = Field(default=1, ge=0, le=12)
    staging_type: StagingType = Field(default=StagingType.OFF_SITE)
    include_packback: bool = Field(default=True)
    include_op: bool = Field(default=False)
    op_rate: int = Field(default=20, ge=0, le=30)
    include_contingency: bool = Field(default=False)
    contingency_rate: int = Field(default=0, ge=0, le=20)
    supplement_overrides: Dict[str, bool] = Field(default_factory=dict)
    # The supplements the estimator adds: key -> amount (None for the usual one)
    supplement_choices: Dict[str, Optional[Annotated[float, Field(ge=0)]]] = Field(default_factory=dict)
    region: Region = Field(default=Region.MID_ATLANTIC)
    special_items: List[str] = Field(default_factory=list)
    custom_special_items: List[CustomSpecialItem] = Field(default_factory=list)
    # Materials on the estimate: a line per material, or a few grouped lumps
    material_display: MaterialDisplay = "itemized"


class MaterialItem(BaseModel):
    code: str
    name: str
    quantity: int
    unit: str
    unit_price: float
    total: float
    detail: str = ""
    # Its lump when materials are grouped (MATERIAL_GROUPS)
    group: Optional[str] = None


class SectionBreakdown(BaseModel):
    name: str
    items: List[Dict]
    subtotal: float


class RoomItemSummary(BaseModel):
    room_name: str
    # basement / 1st / 2nd / 3rd / 4th+; estimates saved before it was kept have none
    floor: Optional[str] = None
    notable_items: List[str] = Field(default_factory=list)
    categories_present: List[str] = Field(default_factory=list)
    high_value_items: List[str] = Field(default_factory=list)
    packing_notes: List[str] = Field(default_factory=list)
    item_count: int = 0


class SupplementItem(BaseModel):
    key: str
    name: str
    description: str = ""
    amount: float = 0
    triggered: bool = False  # the job shows what it's for
    enabled: bool = True
    # The estimator added it; older estimates added every triggered one themselves
    chosen: bool = False
    reason: str = ""  # what in this job it's for, printed under it


class EstimateResponse(BaseModel):
    id: Optional[str] = None
    created_at: Optional[datetime] = None

    # Summary
    total_rooms: int
    total_items: int
    total_hours: float
    crew_size: int

    # Breakdown
    sections: Dict[str, float]
    section_details: Optional[Dict[str, Any]] = None
    materials: Dict[str, int]
    material_details: Optional[List[MaterialItem]] = None
    materials_detail: Optional[Dict[str, str]] = None
    material_display: MaterialDisplay = "itemized"
    storage_sf: int = 0
    staging_type: StagingType = StagingType.OFF_SITE
    room_summaries: Optional[List[RoomItemSummary]] = None

    # Totals
    subtotal: float
    include_op: bool
    op_rate: int
    op_amount: float
    include_contingency: bool = False
    contingency_rate: int = 0
    contingency_amount: float = 0
    supplements: List["SupplementItem"] = Field(default_factory=list)
    supplements_total: float = 0
    grand_total: float
    # What the estimator should look at before sending it: lines that may be one
    # thing listed twice, places not counted as rooms. Not kept with the estimate.
    notices: List[str] = Field(default_factory=list)


# ============================================
# PHOTO ANALYSIS
# ============================================

class ExistingItem(BaseModel):
    name: str
    quantity: int = 1


class RoomPhotoAnalysisRequest(BaseModel):
    room_name: str = Field(..., description="Room name (preset or custom)")
    images: List[str] = Field(..., description="Base64 encoded images")
    existing_items: Optional[List[ExistingItem]] = Field(
        default=None,
        description="Previously inventoried items to cross-reference"
    )


class DetectedContentItem(BaseModel):
    name: str = Field(..., description="Item name")
    category: str = Field(..., description="Category (e.g. 'Furniture', 'Electronics')")
    quantity: int = Field(default=1, ge=1)
    is_high_value: bool = Field(default=False)
    estimated_value: Optional[str] = Field(default=None)
    is_fragile: bool = Field(default=False)
    needs_disassembly: bool = Field(default=False)
    size: Optional[ItemSize] = Field(default=None, description="Size of one unit")
    weight: Optional[ItemWeight] = Field(default=None, description="Weight class of one unit")
    packing_method: Optional[str] = Field(default=None, description="Key in item_plan.METHODS")
    packing_locked: bool = Field(
        default=False,
        description="The estimator chose packing_method; otherwise it follows the item's attributes",
    )
    uncertain_fields: List[str] = Field(
        default_factory=list,
        description=(
            "What the analysis couldn't settle and the estimator should decide: "
            "presence, name, quantity, category, size, weight, fragile, disassembly. "
            "An item with presence here isn't priced until someone keeps it."
        ),
    )
    review_note: Optional[str] = Field(default=None, description="Why it couldn't be settled")
    required_materials: Optional[List[str]] = Field(default=None)
    base_labor_hours: Optional[float] = Field(
        default=None, ge=0,
        description="Fixed setup/teardown time in hours, independent of quantity",
    )
    per_unit_labor_hours: Optional[float] = Field(
        default=None, ge=0,
        description="Packing time of the first unit in hours; more of them add less",
    )
    quantity_exponent: Optional[float] = Field(
        default=None, gt=0, le=1,
        description=(
            "How a room's units packed the same way add up: they take "
            "(their count) ** quantity_exponent unit-times"
        ),
    )
    estimated_labor_hours: Optional[float] = Field(
        default=None, ge=0,
        description=(
            "Total labor hours: base + per_unit * quantity ** quantity_exponent on its own, "
            "less once the room has more units packed the same way"
        ),
    )
    special_instructions: Optional[str] = Field(default=None)
    estimator_flags: Optional[List[str]] = Field(default=None)
    match_confidence: Optional[float] = Field(default=None)

    @model_validator(mode="after")
    def compute_total_labor(self):
        if self.base_labor_hours is not None and self.per_unit_labor_hours is not None:
            units = self.quantity ** (self.quantity_exponent or 1)
            self.estimated_labor_hours = round(
                self.base_labor_hours + (self.per_unit_labor_hours * units), 4
            )
        return self


class RoomAnalysisResponse(BaseModel):
    room_name: str
    items: List[DetectedContentItem]
    density: str
    room_size: str
    confidence_score: float
    total_labor_hours: float = 0
    fragile_count: int = 0
    high_value_count: int = 0
    field_notes: List[str] = Field(default_factory=list)


_FLOOR_STARTS = {
    Floor.BASEMENT.value: ("basement", "lower", "b"),
    Floor.FIRST.value: ("1", "first", "main", "ground"),
    Floor.SECOND.value: ("2", "second"),
    Floor.THIRD.value: ("3", "third"),
    Floor.FOURTH_PLUS.value: ("4", "5", "6", "7", "8", "9", "fourth", "fifth"),
}


class RoomContentInput(BaseModel):
    room_name: str
    preset_id: Optional[str] = None
    items: List[DetectedContentItem]
    photo_ids: List[str] = Field(
        default_factory=list,
        description="The room's photos as files saved from the builder, kept with the estimate",
    )
    density: str = "normal"
    floor: str = "1st"
    contamination: str = "clean"
    special_items: List[str] = Field(
        default_factory=list,
        description="Per-room special item keys (e.g., 'piano', 'pool_table')"
    )
    custom_special_items: List[CustomSpecialItem] = Field(
        default_factory=list,
        description="Per-room custom special items with fixed cost"
    )

    @field_validator("floor", mode="before")
    @classmethod
    def _known_floor(cls, value):
        """"2nd Floor" or "Second" is the 2nd: prices go by the floor's key, and one
        that isn't known would be priced as the 1st without a word."""
        text = str(getattr(value, "value", value) or "1st").strip().lower()
        for key, starts in _FLOOR_STARTS.items():
            if text.startswith(starts):
                return key
        raise ValueError(f"Unknown floor: {value}")


class RoomsEstimateRequest(BaseModel):
    # Client/Company linkage
    client_id: Optional[str] = None
    company_id: Optional[str] = None
    claim_id: Optional[str] = None
    calculation_name: Optional[str] = None
    project_address: Optional[str] = None
    # The estimate this calculation saves over. Without it, one on the claim
    # is saved over, so a claim keeps a single packing estimate.
    estimate_id: Optional[str] = None

    rooms: List[RoomContentInput]
    crew_size: int = Field(default=4, ge=2, le=6)
    storage_months: int = Field(default=1, ge=0, le=12)
    staging_type: StagingType = Field(default=StagingType.OFF_SITE)
    include_packback: bool = Field(default=True)
    include_op: bool = Field(default=False)
    op_rate: int = Field(default=20, ge=0, le=30)
    include_contingency: bool = Field(default=False)
    contingency_rate: int = Field(default=0, ge=0, le=20)
    supplement_overrides: Dict[str, bool] = Field(default_factory=dict)
    # The supplements the estimator adds: key -> amount (None for the usual one)
    supplement_choices: Dict[str, Optional[Annotated[float, Field(ge=0)]]] = Field(default_factory=dict)
    region: Region = Field(default=Region.MID_ATLANTIC)
    special_items: List[str] = Field(default_factory=list)
    custom_special_items: List[CustomSpecialItem] = Field(default_factory=list)
    # Materials on the estimate: a line per material, or a few grouped lumps
    material_display: MaterialDisplay = "itemized"


# ============================================
# ITEM CORRECTIONS
# ============================================

class ItemCorrectionInput(BaseModel):
    original_name: str
    corrected_name: Optional[str] = None
    original_category: Optional[str] = None
    corrected_category: Optional[str] = None
    original_qty: Optional[int] = None
    corrected_qty: Optional[int] = None
    action: str = "edit"
    match_confidence: Optional[float] = None


class SubmitCorrectionsRequest(BaseModel):
    session_id: Optional[str] = None
    room_name: str
    corrections: List[ItemCorrectionInput]


class SubmitCorrectionsResponse(BaseModel):
    saved: int


# ============================================
# MASTER CONTENT LIST
# ============================================

class MasterContentItem(BaseModel):
    name: str
    category: str
    total_quantity: int
    rooms: List[str]
    is_high_value: bool
    is_fragile: bool
    estimator_flags: List[str]
    total_labor_hours: float


class MasterContentRoom(BaseModel):
    room_name: str
    items: List[dict]


class MasterContentRequest(BaseModel):
    rooms: List[MasterContentRoom]


class MasterContentResponse(BaseModel):
    items: List[MasterContentItem]
    total_items: int
    total_labor_hours: float
    high_value_count: int
    fragile_count: int
    flag_summary: Dict[str, int]


# ============================================
# EXPORT SCHEMAS
# ============================================

class CompanyInfoOverride(BaseModel):
    name: Optional[str] = None
    address: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    license: Optional[str] = None


class ExportRequest(BaseModel):
    session_id: str
    company_override: Optional[CompanyInfoOverride] = None
    tax_rate: float = Field(default=0.0, ge=0, le=100)


class PackingReportRequest(BaseModel):
    """What a saved estimate's report shows: its contents list, its room
    photos, or both"""
    contents_list: bool = Field(default=True, description="Each room's items")
    photos: bool = Field(default=True, description="The claim's packing photos of each room")
    estimate_total: bool = Field(default=False, description="The estimate's grand total in the summary")


# ============================================
# BATCH PHOTO ANALYSIS (SSE)
# ============================================

class BatchRoomInput(BaseModel):
    """A single room within a batch analysis request."""
    room_name: str = Field(
        ..., description="Room name (preset or custom)"
    )
    images: List[str] = Field(
        ..., min_length=1,
        description="Base64 encoded images",
    )
    existing_items: Optional[List[ExistingItem]] = None


class BatchRoomAnalysisRequest(BaseModel):
    """Request body for POST /analyze-batch."""
    rooms: List[BatchRoomInput] = Field(
        ...,
        min_length=1,
        max_length=15,
        description="Rooms to analyze in order",
    )
    batch_id: Optional[str] = Field(
        default=None,
        description="Client-generated UUID for tracking",
    )


class RoomAnalysisStatus(str, Enum):
    SUCCESS = "success"
    ERROR = "error"


class BatchRoomEvent(BaseModel):
    """One SSE data payload emitted per room."""
    event: str = "room_result"
    batch_id: Optional[str] = None
    room_index: int
    total_rooms: int
    status: RoomAnalysisStatus
    room_name: str
    result: Optional[RoomAnalysisResponse] = None
    error_code: Optional[str] = None
    error_message: Optional[str] = None


class BatchCompleteEvent(BaseModel):
    """Final SSE event after all rooms processed."""
    event: str = "batch_complete"
    batch_id: Optional[str] = None
    total_rooms: int
    succeeded: int
    failed: int
    failed_rooms: List[str] = Field(default_factory=list)


# ============================================
# CLAIM PACKING PHOTOS
# ============================================

class PackingPhotoSource(str, Enum):
    WM = "wm"         # a water mitigation job photo (wm_photos.id)
    CLAIM = "claim"   # a claim photo (files.id)


class PackingPhotoRef(BaseModel):
    source: PackingPhotoSource
    photo_id: str
    room_name: Optional[str] = Field(
        default=None,
        description="This photo's room; falls back to the request's room_name",
    )


class AddPackingPhotosRequest(BaseModel):
    room_name: Optional[str] = None
    photos: List[PackingPhotoRef] = Field(..., min_length=1)


class MovePackingPhotosRequest(BaseModel):
    ids: List[str] = Field(..., min_length=1)
    room_name: str


class RemovePackingPhotosRequest(BaseModel):
    ids: List[str] = Field(..., min_length=1)
