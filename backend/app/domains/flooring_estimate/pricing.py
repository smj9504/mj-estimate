"""
Flooring estimate prices and the rules that aren't prices (waste, pattern
labor, box coverage).

Where the bathroom catalog already prices the same work, the same figure is
used so the two estimates agree:
  LVT/SPC material 5.00/SF, ceramic 4.45 and porcelain 8.25/SF, tile floor
  labor 11.00/SF, floor tile removal 3.25/SF, self-leveling 5.30/SF,
  subfloor repair 9.45/SF, toilet and vanity detach & reset, MDF base
  5.45/LF, floor protection 0.55/SF, 10-yard
  dumpster 420.
Added 2026-11-12 from Xactimate line items, marked up by XACTIMATE_MARKUP
(the owner's rule: never Xactimate's own figure; 10% over it). Each is
written as xact(<Xactimate price>) with the line's code beside it. Toilet,
vanity and toe kick detach & reset moved onto Xactimate the same way on
2026-11-13, in the bathroom catalog too.
A company can set its own prices on the unit prices screen.

History
First researched update: worked out 2026-11-12, taken in 2026-12-22 for the
flooring-only figures still at their placeholders then (the ones already on
an Xactimate line stay there). They were re-set to the research, up or down,
instead of raised 1-5%.
  Sources: no public Northern Virginia Xactimate list exists, so figures
  are anchored to published Xactimate estimates (Baltimore MDBA8X Jun/Sep
  2024, Camden NJ Sep 2021, Houston Aug 2026, Boise 2024-25), brought
  forward by Verisk labor growth (~4-5%/yr); Homewyse at ZIP 22030 (May
  2026); Floor & Decor and Home Depot listings and Fairfax County dumpster
  quotes (Nov 2026).
  Trend: materials ~+2%/yr (Verisk Q3 2026), with Section 301 duties on
  China/Vietnam LVP and EU tile since 2026-07-24; labor ~+4%/yr, and DC
  had the fastest reconstruction-cost rise of any state.
  Shared with bathroom: left as they are, still equal. The research put
  several elsewhere; look at them with the next bathroom update: LVP
  material ~4.00, porcelain ~5.35 with setting materials, tile removal
  ~4.00, self-leveling ~4.25, subfloor ~6.75, MDF base ~7.50,
  10-yard dumpster ~550 (Fairfax quotes $400-875).

Prices include material and labor unless the table says otherwise
(price_catalog.py says which side each one is). Material sales tax and
O&P are added by the calculator, never typed in here.
"""

# What we charge over an Xactimate line item's price: one markup for every
# estimate, set in unit_prices/xactimate.py
from app.domains.unit_prices.xactimate import XACTIMATE_MARKUP, xact  # noqa: F401

# ──────────────────────────────────────────────
# What can be installed, and what can be torn out
# ──────────────────────────────────────────────

# key: (label on the estimate, unit it is sold in)
MATERIALS = {
    "lvp": {"label": "Luxury vinyl plank (LVP)", "short": "LVP", "unit": "SF",
            "line": "Luxury vinyl plank (LVP) - floating"},
    "laminate": {"label": "Laminate", "short": "Laminate", "unit": "SF",
                 "line": "Laminate flooring - floating"},
    "engineered_hardwood": {"label": "Engineered hardwood", "short": "Engineered", "unit": "SF",
                            "line": "Engineered hardwood flooring"},
    "solid_hardwood": {"label": "Solid hardwood (prefinished)", "short": "Hardwood", "unit": "SF",
                       "line": "Solid hardwood flooring - prefinished, nail down"},
    "ceramic_tile": {"label": "Ceramic tile", "short": "Ceramic", "unit": "SF",
                     "line": "Ceramic tile flooring"},
    "porcelain_tile": {"label": "Porcelain tile", "short": "Porcelain", "unit": "SF",
                       "line": "Porcelain tile flooring"},
    "sheet_vinyl": {"label": "Sheet vinyl", "short": "Sheet vinyl", "unit": "SF",
                    "line": "Sheet vinyl flooring"},
    "carpet": {"label": "Carpet & pad", "short": "Carpet", "unit": "SY",
               "line": "Carpet - mid grade, installed"},
}

# What the removal line says, by the floor being torn out
REMOVAL_LABELS = {
    "lvp": "Remove luxury vinyl plank - floating",
    "laminate": "Remove laminate flooring",
    "engineered_hardwood": "Remove engineered hardwood flooring",
    "solid_hardwood": "Remove solid hardwood flooring",
    "ceramic_tile": "Remove ceramic tile flooring",
    "porcelain_tile": "Remove porcelain tile flooring",
    "sheet_vinyl": "Remove sheet vinyl flooring",
    "carpet": "Remove carpet & pad",
}

HARD_SURFACES = frozenset({
    "lvp", "laminate", "engineered_hardwood", "solid_hardwood", "ceramic_tile", "porcelain_tile",
})
TILES = frozenset({"ceramic_tile", "porcelain_tile"})
# What happens to the baseboard (the owner's rule, 2026-11-12): under tile,
# LVP and laminate it stays on the wall and is painted, with new shoe
# molding; under a wood floor it is torn off and replaced
KEEPS_BASE_FLOORS = frozenset({"lvp", "laminate", "ceramic_tile", "porcelain_tile"})
WOOD_FLOORS = frozenset({"engineered_hardwood", "solid_hardwood"})
# Floating floors that are laid over a separate underlayment roll
UNDERLAYMENT_FLOORS = frozenset({"laminate", "engineered_hardwood"})

PATTERNS = {"straight": "straight lay", "diagonal": "diagonal lay", "herringbone": "herringbone"}
# Materials laid in a pattern; carpet and sheet vinyl are rolled out
PATTERNED = HARD_SURFACES

# ──────────────────────────────────────────────
# Not prices: waste, pattern labor, packaging
# ──────────────────────────────────────────────

# Percent of the floor area added for cuts, by material and pattern
WASTE_PCT = {
    "lvp": {"straight": 10, "diagonal": 15, "herringbone": 20},
    "laminate": {"straight": 10, "diagonal": 15, "herringbone": 20},
    "engineered_hardwood": {"straight": 10, "diagonal": 15, "herringbone": 20},
    "solid_hardwood": {"straight": 10, "diagonal": 15, "herringbone": 20},
    "ceramic_tile": {"straight": 10, "diagonal": 15, "herringbone": 20},
    "porcelain_tile": {"straight": 10, "diagonal": 15, "herringbone": 20},
    "sheet_vinyl": {"straight": 15},
    # Only when the room isn't cut from the roll in one piece (see calculator)
    "carpet": {"straight": 15},
}

# Tile and wood waste from the floor's shape instead of WASTE_PCT's straight
# lay (owner, 2026-11-13), worked out over the rooms laid together (the same
# floor through a doorway: the small ones are filled from the big one's
# offcuts). Breakage, then a strip cut off along every edge, LF of edge per SF
# of floor times per_edge (24: a 12' x 12' room comes to 10%, a large plain
# room under it, a hall or a small bath alone near 18%), more for each wall
# off square, up to max. Diagonal and herringbone add what they add in
# WASTE_PCT. LVP and laminate keep WASTE_PCT: their row-end offcuts start the
# next row. A waste typed on the room is used as typed.
SHAPE_WASTE_FLOORS = TILES | WOOD_FLOORS
SHAPE_WASTE = {"breakage_pct": 2.0, "per_edge": 24.0, "per_angled_wall_pct": 2.0, "max_pct": 20.0}

# Laying on a diagonal or in herringbone is slower: the install labor goes up
PATTERN_LABOR_MULTIPLIER = {"straight": 1.00, "diagonal": 1.15, "herringbone": 1.40}

# SF in one box, to say how many boxes to order
BOX_COVERAGE_SF = {
    "lvp": 20.0,
    "laminate": 22.0,
    "engineered_hardwood": 24.0,
    "solid_hardwood": 20.0,
    "ceramic_tile": 15.0,
    "porcelain_tile": 15.5,
}

CARPET_ROLL_WIDTH_FT = 12.0
CARPET_TRIM_FT = 0.25          # 3" over at each cut, trimmed off at the wall
# A room is cut from the roll in one piece when it is at least this much of
# the roll's width across; a narrower one (a hall, a closet) comes from the
# leftovers, so it is priced by waste instead of a whole roll width
CARPET_ROLL_MIN_USE = 0.5
PAD_WASTE_PCT = 5

# ──────────────────────────────────────────────
# Prices
# ──────────────────────────────────────────────


# Floor material, per SF (carpet per SY), before waste
FLOORING_MATERIAL = {
    "lvp": 5.00,                  # = bathroom TILE_MATERIAL_RATES.lvt_spc
    "laminate": 2.75,             # retail medians 2.39-2.99 (HD, F&D)
    "engineered_hardwood": 6.50,  # F&D median 5.99, upper quartile 6.99
    "solid_hardwood": 6.50,       # prefinished oak: F&D 5.74-6.49, HD median 5.99
    "ceramic_tile": 4.45,         # = bathroom ceramic
    "porcelain_tile": 8.25,       # = bathroom porcelain
    "sheet_vinyl": 2.25,
    "carpet": 29.70,              # per SY ($3.30/SF)
}

# Install labor, per SF (carpet per SY), straight lay
FLOORING_INSTALL_LABOR = {
    "lvp": 2.65,
    "laminate": 3.00,             # DMV 3.22-6.84 (Homewyse 22030), HomeGuide 3-8
    "engineered_hardwood": 4.15,
    "solid_hardwood": 5.25,
    "ceramic_tile": 11.00,        # = bathroom TILE_LABOR_RATES.floor_per_sf
    "porcelain_tile": 12.00,      # porcelain runs $1-3/SF over ceramic
    "sheet_vinyl": 1.50,          # Angi ~1-2
    "carpet": 9.00,               # per SY ($1.00/SF), pad laid in the same visit; HomeGuide 4.50-13.50
}

# Carpet pad, material per SY (laid with the carpet)
PAD_PRICES = {
    "rebond_7_16": 5.85,          # 8 lb; DMV 4.50-7.65 (Potomac Floors 2026)
}

# Tear-out and haul to the truck, labor per SF
REMOVAL_RATES = {
    "carpet": 1.00,               # carpet and pad, dry; Homewyse 0.86-1.87
    "lvp": 1.55,                  # Xactimate Baltimore 1.44 (2024), brought forward
    "laminate": 1.60,             # Xactimate Houston 1.61 (2026)
    "engineered_hardwood": 3.10,  # Xactimate Baltimore "remove wood floor" 2.88 (2024), brought forward
    "solid_hardwood": 3.10,
    "ceramic_tile": 3.25,         # = bathroom DEMO_RATES.floor_tile_per_sf
    "porcelain_tile": 3.25,
    "sheet_vinyl": 1.45,
}

# Getting the subfloor ready, per SF
PREP_RATES = {
    "floor_scrape_per_sf": 0.95,          # adhesive / residue scrape; Xactimate Houston 0.91 (2026)
    "self_leveling_per_sf": 5.30,         # = bathroom SUBSTRATE_RATES.self_leveling_per_sf
    "subfloor_repair_per_sf": 9.45,       # = bathroom SUBSTRATE_RATES.subfloor_repair_per_sf
    "underlayment_per_sf": 0.75,          # foam / cork roll under a floating floor
    "moisture_barrier_per_sf": 0.45,      # 6 mil poly over a slab
    "cement_board_per_sf": 4.50,          # 1/4" backer board under tile on a wood subfloor; 2.70-8.50 (Xactimate, One and Done 2026)
}

# Base trim, per LF
TRIM_RATES = {
    "baseboard_detach_reset_per_lf": 4.00,  # Xactimate Houston D&R 5 1/4" MDF 4.22 (2026)
    "baseboard_remove_per_lf": 0.80,
    "baseboard_mdf_per_lf": 5.45,         # = bathroom BASEBOARD_PRICES.mdf
    "baseboard_paint_per_lf": xact(2.13),     # PNT B2: left on the wall, two coats
    # Xactimate's & lines for base shoe and quarter round (FNC SHOE / QR / QRH)
    # each take 0.24/LF to remove; the rest is the new piece put in
    "shoe_molding_remove_per_lf": xact(0.24),  # FNC QR: its removal (2.36 less M 1.02 and I 1.10)
    "shoe_molding_per_lf": 3.40,          # install and paint; Xactimate Baltimore 1.96 + paint 1.21 (2024), brought forward
    # Paint grade, painted with the baseboard (owner's pick, 2026-11-13)
    # (= bathroom QUARTER_ROUND_PRICES.mdf + PAINT_RATES.quarter_round_per_lf)
    "quarter_round_per_lf": xact(1.02 + 1.10 + 1.17),          # FNC QR M + I, PNT SHOE seal & paint
    # Hardwood, stained and finished to match a sanded floor
    "quarter_round_stained_per_lf": xact(1.94 + 1.18 + 1.86),  # FNC QRH M + I, PNT SHOES stain & finish
    "tack_strip_per_lf": 0.75,            # Xactimate 0.55 (2021) to 0.82 (2023)
    "toe_kick_reskin_per_lf": xact(12.14),    # CAB PLYTK: new 1/4" prefinished skin over the old toe kick
}

# Moving what is in the way and putting it back, labor
DETACH_RESET_RATES = {
    "toilet": xact(395.96),               # PLM TLTRS (= bathroom DETACH_RESET_COSTS.toilet)
    # CAB VANTRS 2.5 LF + PLM SNKRS: a 30" vanity with its top, and its sink
    # (= bathroom DETACH_RESET_COSTS.vanity 30")
    "vanity": xact(90.96 * 2.5 + 244.52),
    "pedestal_sink": xact(462.02),        # PLM PSNKRS: disconnect, lift, reset and reconnect
    "utility_sink": xact(483.02),         # PLM LTUBRS: laundry tub / mop sink, supply, drain and faucet
    "toe_kick_per_lf": xact(9.54),        # CAB TKRS
    "appliance": 65,                      # one the sketch has no kind for: pulled out and reset
    "refrigerator": xact(61.53),          # APP RFRS
    "range": xact(46.17),                 # APP RGRS: electric, pull out, unplug, reset
    "range_gas": xact(261.16),            # APP RGGRS: gas, shut off, disconnect, reconnect, leak check
    "dishwasher": xact(380.98),           # APP DWRS: out from under the counter, water, drain, power
    "washer": xact(59.87),                # APP WSHRS
    "dryer": xact(46.17),                 # APP DRYRS: electric
    "dryer_gas": xact(224.48),            # APP DRYGRS
    "door": 32,                           # slab only: Xactimate 19-24 (2021), brought forward
    "door_undercut": 50,                  # cut down the slab: Xactimate NJ 41.60 (2021), brought forward
}

# Floor registers (heat / AC) set in the floor
HVAC_RATES = {
    "floor_register_detach_reset": xact(8.16),  # HVC REGFRS: lifted for the new floor, set back
    "floor_register_replace": xact(25.11),      # HVC REGF: the old one rusted, bent or the wrong size
}

# Cabinets the new floor goes under, labor
CABINET_RATES = {
    "base_detach_reset_per_lf": xact(83.51),    # CAB LOWRS: lower (base) units
    "island_detach_reset_per_lf": xact(83.51),  # CAB LOWRS: an island is base units too
    "panel_detach_reset_per_sf": xact(19.72),   # CAB APNLRS: an island's back and end panels
}

# More labor to tear out a floor than the floor's own removal, per SF
REMOVAL_EXTRA_RATES = {
    "mortar_bed_per_sf": xact(1.66),            # FCT MORTAR (its remove side): tile set thick in a mortar bed
    "tile_on_slab_per_sf": xact(2.13),          # FCT CNCRM: tile bonded to a concrete slab
    "glue_down_concrete_per_sf": xact(1.83),    # FCV PLKGDC / FCW GADDC: glued-down plank or wood over concrete
    "glue_down_wood_per_sf": xact(3.67),        # FCV PLKGDW / FCW GADDW: glued down over a wood subfloor
    "vinyl_extra_layer_per_sf": xact(0.38),     # FCV AVALR: another layer of vinyl under the top one
}

# Cutting a new tile or wood floor to fit a fixture that needs a hole in it
# (geometry.floor_fit_of: a toilet's flange, a floor register's duct), per
# fixture. Folded into the room's new floor
# line, not a line of its own (owner, 2026-11-13). Half an hour of the
# installer's Xactimate hourly rate: an allowance, not an Xactimate line,
# that the owner agreed to (2026-11-13).
# The same for the shape of the floor (owner, 2026-11-13): a quarter hour for
# each corner the floor is notched around, three minutes a foot along a wall
# that isn't square, each counted on the sketch (geometry.outline_shape).
CUT_TO_FIT_RATES = {
    "tile_per_fixture": xact(128.61 * 0.5),   # FCT LAB: ceramic tile flooring installer, per hour
    "wood_per_fixture": xact(71.24 * 0.5),    # FCW LAB: wood floor covering installer, per hour
    "tile_per_inside_corner": xact(128.61 * 0.25),
    "wood_per_inside_corner": xact(71.24 * 0.25),
    "tile_per_angled_lf": xact(128.61 * 0.05),
    "wood_per_angled_lf": xact(71.24 * 0.05),
}

# Labor by the hour, for work no line item covers: tile cut around a
# column's base, a floor scribed to an odd hearth (owner, 2026-11-13). A
# custom line on the room or the job priced from here, its hours in quarter
# hours (LABOR_STEP_HR). Each trade's Xactimate hourly line, marked up.
LABOR_RATES = {
    "tile_installer": xact(128.61),     # FCT LAB: ceramic tile flooring installer
    "wood_installer": xact(71.24),      # FCW LAB: wood floor covering installer (hardwood, laminate)
    "vinyl_installer": xact(91.68),     # FCV LAB: vinyl floor covering installer (LVP, sheet vinyl)
    "carpet_installer": xact(91.68),    # FCC LAB: carpet installer
    "finish_carpenter": xact(92.32),    # FNC LAB: finish carpenter (base, shoe, trim)
    "painter": xact(101.41),            # PNT LAB: painter
    "general_laborer": xact(57.36),     # FCT LABL: flooring general laborer
}
LABOR_STEP_HR = 0.25
LABOR_PREFIX = "LABOR_RATES."
# Whose hours a room's labor line starts on, by its new floor (a sanded
# floor: the wood installer's); the estimator can pick another trade
LABOR_TRADE_BY_FLOOR = {
    "ceramic_tile": "tile_installer", "porcelain_tile": "tile_installer",
    "solid_hardwood": "wood_installer", "engineered_hardwood": "wood_installer",
    "laminate": "wood_installer",       # Xactimate files snaplock laminate under FCW
    "lvp": "vinyl_installer", "sheet_vinyl": "vinyl_installer",
    "carpet": "carpet_installer",
}


def is_labor_key(path) -> bool:
    return bool(path) and str(path).startswith(LABOR_PREFIX)


# ──────────────────────────────────────────────
# Sanding: an existing hardwood floor refinished in place of a new one
# (owner, 2026-11-13). Every line from Xactimate (FCW), marked up.
# ──────────────────────────────────────────────

# The finishes the room's sand & refinish line can take: key -> (line, what it includes)
REFINISH_FINISHES = {
    "natural": ("Sand & finish wood floor (natural finish)",
                "Edge, drum and screen sanding, wood filler, 2 coats of finish"),
    "stain": ("Sand, stain, and finish wood floor",
              "Edge, drum and screen sanding, wood filler, 1 coat of stain, 2 coats of finish"),
    "water_natural": ("Sand & finish wood floor (natural finish) - water-based",
                      "Edge, drum and screen sanding, wood filler, 2 coats of water-based finish"),
    "water_stain": ("Sand, stain, & finish wood floor - water-based",
                    "Edge, drum and screen sanding, wood filler, 1 coat of stain, 2 coats of water-based finish"),
    "seal": ("Sand and seal wood floor",
             "Edge, drum and screen sanding, wood filler, 1 coat of finish"),
}
REFINISH_DEFAULT_FINISH = "natural"

REFINISH_RATES = {
    "natural": xact(4.18),                # FCW FIN, per SF
    "stain": xact(5.03),                  # FCW FIN+
    "water_natural": xact(4.41),          # FCW FINW
    "water_stain": xact(4.69),            # FCW FINW+
    "seal": xact(3.65),                   # FCW FIN-
    "extra_coat_per_sf": xact(1.15),      # FCW FINADD: light screen and one more coat
    "pre_stain_per_sf": xact(0.74),       # FCW FINP: conditioner before the stain
    "dustless_per_sf": xact(1.00),        # FCW FINDS: dust containment sanding rig
    "register_per_ea": xact(4.25),        # FCW FINREG: a flush wood register sanded and finished
    "mask_per_lf": xact(0.63),            # FCW MASKLF: paper and tape along the baseboard and cabinets
    "cover_per_sf": xact(0.45),           # FCW MASKSF: plastic over cabinets and fixtures, dust control
    "board_replace_per_sf": xact(12.41),  # FCW AV: oak #1 common, unfinished, finished with the floor
    "lace_in_per_lf": xact(39.99),        # FCW LACE: new boards woven into the old
    "trim_detach_reset_per_lf": xact(1.33),  # FCW TRIMRS: reducers / T-moldings lifted and put back
    "minimum_charge": xact(447.58),       # FCW FINMN: a spot repair blended over about 10' x 12'
    "steps_per_lf": xact(14.14),          # FCW FINSTP: treads and risers, natural finish
    "steps_stain_per_lf": xact(18.21),    # FCW FINSTP+: stained
}

# Where one floor meets another
TRANSITION_RATES = {
    "transition_strip": 32.00,            # T-mold / reducer / carpet edge, one doorway; Xactimate T-mold 3 LF 23.73 (2021), brought forward
    "exterior_threshold": 85.00,          # Xactimate 65-69 (2021), brought forward
}

# Stairs, per step
STAIR_RATES = {
    "carpet_per_step": 45.00,             # Xactimate built up 28-35 (2021); DMV retail 35-50 with markup
    "tread_riser_per_step": 160.00,       # hard-surface tread, riser and nose; Xactimate oak R&R 136 (2021)
}

CONTENTS_RATES = {
    "average_room": 85.00,                # move out then reset; Xactimate 70 (NJ 2021) to 75 (Boise 2025)
}

# The whole job
GENERAL_RATES = {
    "haul_debris_load": 210.00,           # pickup truck load, dump fee included; Xactimate 152-267; Fairfax tipping fees up in FY2027
    "dumpster_10yard": 420.00,            # = bathroom DEMO_RATES.dumpster_10yard
    "floor_protection_per_sf": 0.55,      # = bathroom HIDDEN_COSTS.floor_protection_per_sf
    "final_clean_per_sf": 0.34,           # Xactimate 0.24-0.33 (2021-2025)
}


# ──────────────────────────────────────────────
# Company prices
# ──────────────────────────────────────────────
# The tables listed in price_catalog.py are wrapped in place, so a company's
# own prices and an estimate's pinned price book answer for them while it is
# calculated (app/domains/unit_prices). Outside a calculation they read as
# the defaults above.
from app.domains.unit_prices.catalog import install as _install_price_tables  # noqa: E402

from .price_catalog import PRICE_TABLES as _PRICE_TABLES  # noqa: E402

_install_price_tables("flooring", "Flooring", globals(), _PRICE_TABLES)
