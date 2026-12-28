"""
AI Photo Classification Service for Water Mitigation

Uses Claude Vision (Anthropic) for photo classification with rule-based
post-processing. Gemini is only tried when Claude fails or ANTHROPIC_API_KEY
is not set.

Categories:
- wet-area: Meter in the yellow or red on a surface that isn't demolished
- pre-mitigation-moving: Furniture/items being moved
- demolition: Active demolition work
- containment: Plastic barriers, containment setup
- protection: Floor/content protection (paper, tape, plastic wrap)
- drying-process: Drying equipment operating or stacked (3+)
- reading-wet / reading-drying / reading-dry: What the meter shows on an opened-up
  surface (dry: on any surface). See moisture_reading.py for the limits.
- documentation: Paperwork, signatures
- uncategorized: Anything else, mold detected, needs manual review

A meter photo is filed by its reading, never by a visit day: which day a photo
belongs to is its capture date.

Cost optimization:
- Images resized to max 1280px before sending (70%+ token savings)
- Model and effort set by PHOTO_CLASSIFICATION_MODEL / PHOTO_CLASSIFICATION_EFFORT
- Cache layer avoids duplicate API calls
"""

import asyncio
import base64
import importlib
import io
import json
import logging
import re
from datetime import datetime
from typing import Optional

import httpx
from sqlalchemy.orm import Session

from app.core.config import settings

from .moisture_reading import (
    BAR_STATES,
    DEMOLISHED_CONFIDENCE,
    SCALES,
    disagrees,
    file_meter_photo,
    find_spots,
    meter_rotations,
    moisture_state,
    parse_reading,
    spare_shots,
    taken_at,
)

# Gemini REST API endpoint
GEMINI_API_URL = "https://generativelanguage.googleapis.com/v1beta/models"

# Thinking is always on for current Claude models and counts against
# max_tokens, so leave room beyond the ~300 tokens of JSON we expect.
CLAUDE_MAX_TOKENS = 4096

# Models that accept fallbacks="default" (server-side retry on another model
# if Claude declines). Other models reject the parameter.
CLAUDE_SERVER_FALLBACK_MODELS = {
    "claude-fable-5-1",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-sonnet-5-5",
}

logger = logging.getLogger(__name__)

# Raise when readings already cached can no longer be trusted. Version 1 (no version
# stored) misread meters held sideways or upside down and filed them under Day 1-3.
# Version 2 read CompanyCam photos from the 400 px copy in our storage.
RESULT_VERSION = 3

# What the model is asked to tell apart. A meter photo's final category comes from
# its reading (moisture_reading.file_meter_photo).
METER_CATEGORY = "moisture-reading"
MODEL_CATEGORIES = [
    "property-overview",
    "personal-properties",
    "pre-mitigation-moving",
    "demolition",
    "containment",
    "protection",
    "drying-process",
    METER_CATEGORY,
    "documentation",
    "uncategorized",
]

CLASSIFICATION_PROMPT = """Analyze this water mitigation (flood/water damage restoration) photo.

CATEGORIES (pick exactly one):
1. property-overview — Exterior/interior overview of the property (front of house, street view, wide-angle room shots showing overall condition)
2. personal-properties — Homeowner belongings, furniture, personal items (before moving)
3. pre-mitigation-moving — Furniture/belongings being moved out, packing process
4. demolition — Active tear-out of drywall/flooring/baseboards (exposed studs, debris piles)
5. containment — Plastic sheeting barriers, poly walls, zipper doors
6. protection — Floor protection (ram board, paper, tape), content protection (plastic wrap on furniture/items)
7. drying-process — Air movers/dehumidifiers/fans on floor running, OR 3+ units stacked together
8. moisture-reading — A handheld moisture meter held against a wall, floor, stud or ceiling, whatever it reads and whatever is behind it
9. documentation — Paperwork, signatures, certificates, authorization forms
10. uncategorized — None of the above, unclear, or mold visible

MOISTURE METER:
When a meter is in the photo, give its box in pixels of this image: the whole head of the meter with its display, whichever way it is turned. Don't read the display; that is done separately from a close-up.

THE SURFACE THE METER TOUCHES:
Judge only the exact surface the meter pins or pad are against, not the background. The same room can have both demolished and intact areas, and air movers in the background don't make a surface demolished.

INTACT surface:
- Painted drywall (smooth, painted finish)
- Wallpapered wall
- Tile, vinyl, laminate flooring
- Baseboards/trim still attached at wall-floor junction
- Finished cabinet surfaces
- Any original building material with its finish intact

DEMOLISHED surface:
- Exposed wood studs/framing (bare 2x4s visible)
- Cut drywall edge with paper/gypsum layers visible
- Bare plywood or OSB subfloor (no flooring on top)
- Concrete slab where flooring has been removed
- Exposed insulation (fiberglass/foam)
- Areas where baseboards have been ripped off (nail holes, adhesive residue, gap at wall bottom)

OTHER VISUAL CUES:
- Air movers: small blue/red fan units on floor; dehumidifiers: larger boxy units
- Containment: translucent plastic sheets hung from ceiling to floor
- Floor protection: brown/white paper (ram board, kraft paper, rosin paper) laid on floor

Respond ONLY with valid JSON:
{"category":"<name>","confidence":0.85,"metadata":{"meter_visible":false,"meter_box":null,"is_demolished":false,"demolition_confidence":0.0,"surface_description":null,"equipment_count":0,"equipment_status":null,"mold_visible":false}}

metadata fields:
- meter_visible: boolean — is a moisture meter in the photo?
- meter_box: {"x0","y0","x1","y1"}|null — the meter head in pixels, origin top left
- is_demolished: boolean — is the surface THE METER TOUCHES demolished?
- demolition_confidence: float 0.0-1.0 — how confident about the is_demolished judgment? (0.9+ = clearly visible studs/bare subfloor, 0.5 = ambiguous/hard to tell)
- surface_description: string|null — brief description of the surface the meter is touching (e.g., "painted drywall", "bare plywood subfloor", "exposed stud")
- equipment_count: int — number of drying machines visible
- equipment_status: "operating"|"stacked"|null — operating=on floor running, stacked=stored/piled
- mold_visible: boolean — visible mold or mold-like growth?"""


def _nullable(schema: dict) -> dict:
    return {"anyOf": [schema, {"type": "null"}]}


# JSON schema Claude's response is constrained to (mirrors CLASSIFICATION_PROMPT)
CLASSIFICATION_SCHEMA = {
    "type": "object",
    "properties": {
        "category": {"type": "string", "enum": MODEL_CATEGORIES},
        "confidence": {"type": "number"},
        "metadata": {
            "type": "object",
            "properties": {
                "meter_visible": {"type": "boolean"},
                "meter_box": _nullable({
                    "type": "object",
                    "properties": {k: {"type": "integer"} for k in ("x0", "y0", "x1", "y1")},
                    "required": ["x0", "y0", "x1", "y1"],
                    "additionalProperties": False,
                }),
                "is_demolished": {"type": "boolean"},
                "demolition_confidence": {"type": "number"},
                "surface_description": _nullable({"type": "string"}),
                "equipment_count": {"type": "integer"},
                "equipment_status": _nullable(
                    {"type": "string", "enum": ["operating", "stacked"]}
                ),
                "mold_visible": {"type": "boolean"},
            },
            "required": [
                "meter_visible", "meter_box",
                "is_demolished", "demolition_confidence",
                "surface_description", "equipment_count",
                "equipment_status", "mold_visible",
            ],
            "additionalProperties": False,
        },
    },
    "required": ["category", "confidence", "metadata"],
    "additionalProperties": False,
}


def _resize_image(
    image_data: bytes, max_size: int = 1024
) -> tuple[bytes, str, Optional[tuple[int, int]]]:
    """
    Resize image to max_size px on longest side, turned the way the camera was held.
    Returns (resized_bytes, mime_type, (width, height)); the size is None when the
    image couldn't be opened and the original goes out as it is.
    Converts to JPEG for consistent, smaller payloads.
    """
    try:
        from PIL import Image, ImageOps

        img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_data)))

        # Convert RGBA/P to RGB for JPEG
        if img.mode in ("RGBA", "P", "LA"):
            img = img.convert("RGB")

        # Only resize if larger than max_size
        if max(img.size) > max_size:
            img.thumbnail((max_size, max_size), Image.LANCZOS)

        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=80, optimize=True)
        return buf.getvalue(), "image/jpeg", img.size

    except Exception as e:
        logger.warning(f"Image resize failed, using original: {e}")
        return image_data, "image/jpeg", None


def _parse_json_response(response_text: str) -> dict:
    """
    Parse JSON from an AI response with robust cleanup.
    Handles markdown code blocks, trailing commas, truncated output,
    and other common issues.
    """
    text = response_text.strip()

    # Remove markdown code blocks
    if text.startswith("```"):
        text = re.sub(r'^```(?:json)?\s*\n?', '', text)
        text = re.sub(r'\n?```\s*$', '', text)

    # Extract JSON object if there's extra text around it
    match = re.search(r'\{.*\}', text, re.DOTALL)
    if match:
        text = match.group(0)

    # Remove trailing commas before } or ]
    text = re.sub(r',\s*([}\]])', r'\1', text)

    # Remove literal newlines inside JSON string values
    # (unescaped newlines within "..." cause parse errors)
    text = re.sub(r'(?<=": ")(.*?)(?=")', lambda m: m.group(0).replace('\n', ' '), text)

    # Try parsing
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    # Fix truncated JSON (output cut off by max_output_tokens)
    # Count unmatched braces/brackets and close them
    truncated = text
    open_braces = truncated.count('{') - truncated.count('}')
    open_brackets = truncated.count('[') - truncated.count(']')

    if open_braces > 0 or open_brackets > 0:
        # Check if we're inside an unterminated string
        # Simple heuristic: odd number of unescaped quotes
        quote_count = len(re.findall(r'(?<!\\)"', truncated))
        if quote_count % 2 == 1:
            truncated += '"'
        # Remove any trailing partial key-value pair
        truncated = re.sub(r',\s*"[^"]*"?\s*:?\s*[^,}\]]*$', '', truncated)
        truncated += ']' * open_brackets + '}' * open_braces

    try:
        return json.loads(truncated)
    except json.JSONDecodeError:
        # Last resort: replace single quotes with double quotes
        fixed = text.replace("'", '"')
        return json.loads(fixed)


# Reads the display from a close-up. The four copies are A, B, C, D in the message.
METER_READING_PROMPT = """You are shown one photo of a handheld moisture meter in four copies, A, B, C and D, each turned a further quarter turn. In exactly one copy the small printed words (PIN, WOOD, RH, WET, DRY, HOLD, °F) are upright and readable. Find that copy first and read the meter only from it. In the other copies the digits mislead: upside down, 9.8 looks like 86 and LO looks like 07.

ON THE UPRIGHT DISPLAY:
- Top row, small: the temperature (°F or °C) and the air's relative humidity (RH). Neither is the reading.
- Below, large, next to a % sign: the moisture reading. This is the only value to report.
- Next to or below it, a highlighted label with the mode: WOOD or BUILDING.
- Beside it, a bar between the words WET and DRY that fills up from the DRY end.

THE READING:
- A number normally has one decimal place, such as 6.6, 9.8, 14.7 or 23.0. The decimal point is a small dot near the bottom of the digits. Include it.
- LO means below the meter's range. On the segments it is an L and a 0-shaped O, with no decimal point. One stroke keeps moving around in the digit place before the L: a dash or a short vertical bar, so it can look like 1.0, 7.0, 10, 11.0 or 17. If the bar is empty and the last two characters are L and 0, it is LO.
- HI means above the meter's range.
- If blur, glare or the angle keeps you from being sure of a character, give null for the reading rather than a guess.

THE BAR:
Give the color of the lit segment closest to WET: "green", "yellow" or "red". Give "empty" if only the bar's outline shows, with no segment lit. Give null if the bar can't be seen.

Respond ONLY with valid JSON:
{"display_found":true,"upright_copy":"A","reading":"9.8","bar":"green","mode":"wood"}

- display_found: boolean — is a whole meter display in the picture? false if there is none, or if part of the digits is cut off
- upright_copy: "A"|"B"|"C"|"D"|null
- reading: string|null — exactly as displayed, without the % sign
- bar: "empty"|"green"|"yellow"|"red"|null
- mode: "wood"|"building"|null"""

METER_READING_SCHEMA = {
    "type": "object",
    "properties": {
        "display_found": {"type": "boolean"},
        "upright_copy": _nullable({"type": "string", "enum": ["A", "B", "C", "D"]}),
        "reading": _nullable({"type": "string"}),
        "bar": _nullable({"type": "string", "enum": list(BAR_STATES)}),
        "mode": _nullable({"type": "string", "enum": list(SCALES)}),
    },
    "required": ["display_found", "upright_copy", "reading", "bar", "mode"],
    "additionalProperties": False,
}

# Second look at the surface, only when the first one was unsure
SURFACE_PROMPT = """This photo contains a moisture meter. Look only at the exact surface the meter pins or pad are pressed against, and ignore equipment and everything else in the background.

INTACT (original finish, NOT demolished):
- Painted/finished drywall
- Wallpaper
- Tile, vinyl, laminate flooring
- Baseboards/trim still attached
- Cabinet surface

DEMOLISHED (material removed):
- Bare wood studs or framing
- Cut drywall edge (gypsum layers visible)
- Bare plywood/OSB subfloor
- Concrete slab (flooring removed)
- Exposed insulation
- Wall bottom with no baseboard (nail holes, gap)

Respond ONLY with valid JSON:
{"surface_type":"intact","surface_description":"painted drywall","confidence":0.85}

- surface_type: "intact"|"demolished" — the contact surface
- surface_description: string — what the meter is touching
- confidence: float 0.0-1.0 — confidence in surface_type
"""

SURFACE_SCHEMA = {
    "type": "object",
    "properties": {
        "surface_type": {"type": "string", "enum": ["intact", "demolished"]},
        "surface_description": {"type": "string"},
        "confidence": {"type": "number"},
    },
    "required": ["surface_type", "surface_description", "confidence"],
    "additionalProperties": False,
}


async def companycam_original(external_id: Optional[str]) -> Optional[bytes]:
    """
    A CompanyCam photo at the size it was taken.

    The sync keeps a copy of 400 px, in which the digits of a meter are a few pixels wide.
    None if CompanyCam doesn't give it out; the stored copy is still there to go by.
    """
    if not (external_id and settings.ENABLE_INTEGRATIONS and settings.COMPANYCAM_API_KEY):
        return None
    from ..integrations.companycam.client import CompanyCamClient

    try:
        client = CompanyCamClient(api_key=settings.COMPANYCAM_API_KEY)
        # Uses a sync httpx.Client
        url = await asyncio.to_thread(client.get_photo_url, external_id)
        return await client.download_photo(url) if url else None
    except Exception as e:
        logger.warning(f"No original from CompanyCam for photo {external_id}: {e}")
        return None


def is_outdated(ai_result: Optional[dict]) -> bool:
    """A cached result whose meter reading or Day category came from an older version."""
    if not ai_result or ai_result.get("version", 1) >= RESULT_VERSION:
        return False
    metadata = ai_result.get("metadata") or {}
    category = str(ai_result.get("category") or "")
    return bool(metadata.get("meter_visible")) or category.startswith("day-")


def validate_and_correct(ai_result: dict) -> dict:
    """
    Rule-based checks on the first look at a photo: mold and drying equipment.

    A meter photo's category is settled afterwards from its reading, by
    AIClassificationService.classify_photo_two_phase.
    """
    category = ai_result.get("category", "uncategorized")
    metadata = ai_result.get("metadata", {})
    original_category = category
    correction = None

    if metadata.get("mold_visible"):
        correction = ("mold_detected", "곰팡이 감지 → 수동 분류 필요")
    elif category == "drying-process":
        status = metadata.get("equipment_status")
        count = metadata.get("equipment_count", 0)
        if status == "stacked" and count < 3:
            correction = (
                "drying_stacked_insufficient",
                f"적재된 장비 {count}대 (3대 미만) → uncategorized",
            )
        elif status != "stacked" and count < 1:
            correction = ("drying_no_equipment", "장비 미감지 → uncategorized")

    result = {
        "category": category,
        "confidence": ai_result.get("confidence", 0.5),
        "metadata": metadata,
        "analyzed_at": datetime.utcnow().isoformat() + "Z",
        "version": RESULT_VERSION,
    }
    if correction and category != "uncategorized":
        rule, reason = correction
        result.update({
            "category": "uncategorized",
            "original_category": original_category,
            "rule_applied": rule,
            "corrections": [{
                "rule": rule, "reason": reason, "from": category, "to": "uncategorized",
            }],
        })
    return result


class AIClassificationService:
    """AI Photo Classification Service: Claude Vision first, Gemini fallback."""

    def __init__(self):
        self.enabled = settings.ENABLE_AI_PHOTO_CLASSIFICATION

    @property
    def has_provider(self) -> bool:
        """True when at least one AI provider key is configured."""
        return bool(settings.ANTHROPIC_API_KEY or settings.GEMINI_API_KEY)

    async def _call_vision(
        self,
        prompt: str,
        schema: dict,
        images: list[bytes],
        note: str = "",
        max_output_tokens: int = 1024,
    ) -> str:
        """
        Call Claude first, then Gemini if Claude fails or has no key.

        images are JPEGs, lettered A, B, C... for the model when there are several.
        note is said about this photo in particular, after the images.

        Raises ValueError listing each provider's failure if none succeed.
        """
        failures = []

        if settings.ANTHROPIC_API_KEY:
            try:
                return await self._call_anthropic(
                    prompt, schema, images, note
                )
            except Exception as e:
                logger.warning(f"Claude photo classification failed: {e}")
                failures.append(f"Anthropic: {e}")

        if settings.GEMINI_API_KEY:
            try:
                return await self._call_gemini(
                    prompt, images, note, max_output_tokens
                )
            except Exception as e:
                logger.warning(f"Gemini photo classification failed: {e}")
                failures.append(f"Gemini: {e}")

        if not failures:
            raise ValueError(
                "No AI provider configured (set ANTHROPIC_API_KEY or GEMINI_API_KEY)"
            )
        raise ValueError(" | ".join(failures))

    async def _call_anthropic(
        self,
        prompt: str,
        schema: dict,
        images: list[bytes],
        note: str = "",
    ) -> str:
        """Call Claude Vision with the response constrained to `schema`."""
        model = settings.PHOTO_CLASSIFICATION_MODEL

        output_config = {"format": {"type": "json_schema", "schema": schema}}
        if settings.PHOTO_CLASSIFICATION_EFFORT:
            output_config["effort"] = settings.PHOTO_CLASSIFICATION_EFFORT

        fallback_kwargs = {}
        if model in CLAUDE_SERVER_FALLBACK_MODELS:
            fallback_kwargs = {
                "betas": ["server-side-fallback-2026-07-01"],
                "fallbacks": "default",
            }

        content = []
        for index, image in enumerate(images):
            if len(images) > 1:
                content.append({"type": "text", "text": f"Copy {chr(ord('A') + index)}:"})
            content.append({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/jpeg",
                    "data": base64.standard_b64encode(image).decode("utf-8"),
                },
            })
        content.append({
            "type": "text",
            "text": f"{note} Analyze this photo and respond with the JSON.".strip(),
        })

        # 30MB+ once loaded and only a Claude call needs it. Loading takes many seconds
        # on the server's half a CPU, so it stays off the event loop.
        anthropic = await asyncio.to_thread(importlib.import_module, "anthropic")

        async with anthropic.AsyncAnthropic(
            api_key=settings.ANTHROPIC_API_KEY, timeout=60.0, max_retries=1
        ) as client:
            response = await client.beta.messages.create(
                model=model,
                max_tokens=CLAUDE_MAX_TOKENS,
                output_config=output_config,
                # The prompt is identical for every photo - cache it so only
                # the image is billed at the full input rate after the first call.
                system=[{
                    "type": "text",
                    "text": prompt,
                    "cache_control": {"type": "ephemeral"},
                }],
                messages=[{"role": "user", "content": content}],
                **fallback_kwargs,
            )

        usage = response.usage
        logger.info(
            f"Claude photo classification: model={response.model}, "
            f"input_tokens={usage.input_tokens}, "
            f"cache_read={usage.cache_read_input_tokens}, "
            f"cache_write={usage.cache_creation_input_tokens}, "
            f"output_tokens={usage.output_tokens}"
        )

        if response.stop_reason == "refusal":
            category = response.stop_details.category if response.stop_details else None
            raise ValueError(f"Claude declined to classify (category={category})")
        if response.stop_reason == "max_tokens":
            raise ValueError("Claude response was cut off at max_tokens")

        for block in response.content:
            if block.type == "text":
                return block.text.strip()

        raise ValueError(
            f"No text in Claude response (stop_reason={response.stop_reason})"
        )

    async def _call_gemini(
        self,
        prompt: str,
        images: list[bytes],
        note: str = "",
        max_output_tokens: int = 1024,
    ) -> str:
        """Call Gemini REST API directly with httpx (no SDK needed)."""
        if not settings.GEMINI_API_KEY:
            raise ValueError("GEMINI_API_KEY is not configured")

        # Key goes in a header, not the URL - httpx puts the URL in its error
        # messages, which are returned to the client.
        url = f"{GEMINI_API_URL}/{settings.GEMINI_MODEL}:generateContent"

        content = [{"text": prompt}]
        for index, image in enumerate(images):
            if len(images) > 1:
                content.append({"text": f"Copy {chr(ord('A') + index)}:"})
            content.append({
                "inlineData": {
                    "mimeType": "image/jpeg",
                    "data": base64.b64encode(image).decode("utf-8"),
                }
            })
        if note:
            content.append({"text": note})

        payload = {
            "contents": [{"parts": content}],
            "generationConfig": {
                "temperature": 0.1,
                "maxOutputTokens": max_output_tokens,
                "responseMimeType": "application/json",
                "thinkingConfig": {"thinkingBudget": 0},
            },
        }

        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(
                url,
                json=payload,
                headers={"x-goog-api-key": settings.GEMINI_API_KEY},
            )
            resp.raise_for_status()

        data = resp.json()

        # Extract text from response
        candidates = data.get("candidates", [])
        if not candidates:
            raise ValueError(f"No candidates in Gemini response: {data}")

        parts = candidates[0].get("content", {}).get("parts", [])
        for part in parts:
            if "text" in part:
                return part["text"].strip()

        raise ValueError(f"No text in Gemini response parts: {parts}")

    async def classify_photo(
        self,
        image_data: bytes,
        mime_type: str = "image/jpeg"
    ) -> dict:
        """
        Classify a single photo (Claude first, Gemini fallback).

        Images are resized to 1280px max before sending to reduce costs.
        """
        if not self.enabled:
            return {
                "category": "uncategorized",
                "confidence": 0.0,
                "metadata": {},
                "error": "AI classification is disabled"
            }

        try:
            # Resize image (1280px, large enough to place the meter)
            # PIL resize is blocking CPU work - run it on a worker thread
            resized_data, _, size = await asyncio.to_thread(
                _resize_image, image_data, max_size=1280
            )

            response_text = await self._call_vision(
                prompt=CLASSIFICATION_PROMPT,
                schema=CLASSIFICATION_SCHEMA,
                images=[resized_data],
                note=f"The image is {size[0]} x {size[1]} pixels." if size else "",
                max_output_tokens=1024,
            )

            ai_result = _parse_json_response(response_text)

            # Validate category
            if ai_result.get("category") not in MODEL_CATEGORIES:
                ai_result["category"] = "uncategorized"

            # Ensure metadata exists
            if "metadata" not in ai_result:
                ai_result["metadata"] = {}
            # The box is in pixels of the image the model saw
            ai_result["metadata"]["image_size"] = list(size) if size else None

            # Apply rule-based corrections
            corrected_result = validate_and_correct(ai_result)

            return corrected_result

        except json.JSONDecodeError as e:
            logger.error(f"Failed to parse AI response: {e}, raw: {response_text[:200] if 'response_text' in dir() else 'N/A'}")
            return {
                "category": "uncategorized",
                "confidence": 0.0,
                "metadata": {},
                "error": f"JSON parse error: {str(e)}"
            }
        except Exception as e:
            logger.error(f"AI classification failed: {e}")
            return {
                "category": "uncategorized",
                "confidence": 0.0,
                "metadata": {},
                "error": str(e)
            }

    async def classify_photo_from_url(self, photo_url: str) -> dict:
        """Classify a photo from URL (Phase 1 only)."""
        import httpx

        try:
            async with httpx.AsyncClient() as client:
                response = await client.get(
                    photo_url, timeout=30.0
                )
                response.raise_for_status()

                content_type = response.headers.get(
                    "content-type", "image/jpeg"
                )
                mime_type = content_type.split(";")[0].strip()

                return await self.classify_photo(
                    response.content, mime_type
                )

        except httpx.HTTPError as e:
            logger.error(
                f"Failed to fetch image from URL: {e}"
            )
            return {
                "category": "uncategorized",
                "confidence": 0.0,
                "metadata": {},
                "error": f"Failed to fetch image: {str(e)}"
            }

    async def _read_meter(
        self,
        image_data: bytes,
        box: Optional[dict],
        image_size: Optional[tuple[int, int]],
    ) -> Optional[dict]:
        """
        Read the display from a close-up of the meter, shown every way up.

        Falls back to the whole photo when the close-up turns out to miss the
        display. Returns None if the vision calls failed.
        """
        for area in ([box, None] if box else [None]):
            try:
                copies = await asyncio.to_thread(
                    meter_rotations, image_data, area, image_size
                )
                reading = _parse_json_response(await self._call_vision(
                    prompt=METER_READING_PROMPT,
                    schema=METER_READING_SCHEMA,
                    images=copies,
                    max_output_tokens=512,
                ))
            except Exception as e:
                logger.warning(f"Meter reading failed: {e}")
                return None
            if reading.get("display_found"):
                return reading
        return reading

    async def _verify_meter_surface(
        self,
        image_data: bytes,
    ) -> dict | None:
        """
        Second look at the surface under the meter, at a higher resolution (1536px).

        Returns verification result or None on failure.
        """
        try:
            resized_data, _, _ = await asyncio.to_thread(
                _resize_image, image_data, max_size=1536
            )

            response_text = await self._call_vision(
                prompt=SURFACE_PROMPT,
                schema=SURFACE_SCHEMA,
                images=[resized_data],
                max_output_tokens=512,
            )

            return _parse_json_response(response_text)

        except Exception as e:
            logger.warning(
                f"Phase 2 meter verification failed: {e}"
            )
            return None

    async def classify_photo_two_phase(
        self,
        image_data: bytes,
        mime_type: str = "image/jpeg"
    ) -> dict:
        """
        Classify a photo, reading the meter up close when there is one.

        1. The whole photo: category, where the meter is, what it touches
        2. Meter photos: the display, from a close-up in all four orientations
        3. Only when the reading isn't dry: a second look at an unsure surface

        A meter photo is filed by the state its reading shows. needs_review and
        review_reason are set when a person has to look at it first.
        """
        result = await self.classify_photo(
            image_data, mime_type
        )
        metadata = result.get("metadata", {})
        if (
            "error" in result
            or not metadata.get("meter_visible")
            or metadata.get("mold_visible")
        ):
            if result["category"] == METER_CATEGORY:
                result["category"] = "uncategorized"
            return result

        display = await self._read_meter(
            image_data, metadata.get("meter_box"), metadata.get("image_size")
        ) or {}
        state = moisture_state(
            parse_reading(display.get("reading")), display.get("mode"), display.get("bar")
        )

        # A meter lying in the background of some other photo
        if state is None and result["category"] not in (METER_CATEGORY, "uncategorized"):
            return result

        demo_conf = metadata.get("demolition_confidence", 0.5)
        if state in ("wet", "drying") and 0.5 <= demo_conf < 0.8:
            surface = await self._verify_meter_surface(image_data)
            if surface:
                sure = surface.get("confidence", 0.5)
                if surface.get("surface_type") == "intact" and sure >= 0.6:
                    metadata["is_demolished"], metadata["demolition_confidence"] = False, sure
                elif surface.get("surface_type") == "demolished" and sure >= DEMOLISHED_CONFIDENCE:
                    metadata["is_demolished"], metadata["demolition_confidence"] = True, sure
                if surface.get("surface_description"):
                    metadata["surface_description"] = surface["surface_description"]

        filed = file_meter_photo(
            display.get("reading"),
            display.get("bar"),
            display.get("mode"),
            bool(metadata.get("is_demolished")),
            metadata.get("demolition_confidence", 0.5),
        )
        metadata["meter_reading"] = filed["reading"]
        metadata["meter_bar"] = display.get("bar")
        metadata["meter_mode"] = display.get("mode")
        metadata["moisture_state"] = filed["state"]
        shot_at = await asyncio.to_thread(taken_at, image_data)
        metadata["taken_at"] = shot_at.isoformat() if shot_at else None
        if result["category"] != METER_CATEGORY and result["category"] != filed["category"]:
            result["original_category"] = result["category"]
        result["category"] = filed["category"]
        if filed["review_reason"]:
            result["needs_review"] = True
            result["review_reason"] = filed["review_reason"]
        logger.info(
            f"Meter photo: reading={filed['reading']}, mode={display.get('mode')}, bar={display.get('bar')}, "
            f"upright={display.get('upright_copy')}, category={result['category']}, "
            f"review={filed['review_reason']}"
        )
        return result

    async def classify_photo_from_url_two_phase(
        self, photo_url: str
    ) -> dict:
        """Classify a photo from URL with 2-phase logic."""
        import httpx

        try:
            async with httpx.AsyncClient() as client:
                response = await client.get(
                    photo_url, timeout=30.0
                )
                response.raise_for_status()

                content_type = response.headers.get(
                    "content-type", "image/jpeg"
                )
                mime_type = content_type.split(";")[0].strip()

                return await self.classify_photo_two_phase(
                    response.content, mime_type
                )

        except httpx.HTTPError as e:
            logger.error(
                f"Failed to fetch image from URL: {e}"
            )
            return {
                "category": "uncategorized",
                "confidence": 0.0,
                "metadata": {},
                "error": f"Failed to fetch image: {str(e)}"
            }

    def get_job_results(self, session: Session, job_id) -> list[dict]:
        """
        Cached results for a job's photos, as a person should see them now.

        Adds what can't be known from one photo: shots of one spot whose readings
        disagree get a spot_group and needs_review, and those another shot of the spot
        makes unnecessary become uncategorized, with a spare_reason. Results an older
        version filed under Day 1-3 are marked outdated, with nothing in them to apply.
        """
        from app.domains.water_mitigation.models import PhotoAnalysisCache, WMPhoto

        rows = session.query(
            WMPhoto.id, WMPhoto.visual_signature, WMPhoto.captured_date,
            PhotoAnalysisCache.ai_result, PhotoAnalysisCache.updated_at,
        ).join(
            PhotoAnalysisCache, PhotoAnalysisCache.photo_id == WMPhoto.id,
        ).filter(
            WMPhoto.job_id == job_id,
            WMPhoto.is_trashed.is_(False),
        ).order_by(WMPhoto.captured_date, WMPhoto.id).all()

        results, shots = {}, []
        for row in rows:
            if not row.ai_result:
                continue
            photo_id = str(row.id)
            result = {
                "photo_id": photo_id,
                "cached": True,
                "analyzed_at": row.updated_at.isoformat() if row.updated_at else None,
                **row.ai_result,
            }
            results[photo_id] = result
            if is_outdated(row.ai_result):
                result.update({
                    "category": "uncategorized",
                    "outdated": True,
                    "needs_review": True,
                    "review_reason": "Read before meters were filed by reading. Run AI Classify again",
                })
                continue
            metadata = row.ai_result.get("metadata") or {}
            shot_at = metadata.get("taken_at")
            shots.append({
                "photo_id": photo_id,
                "state": metadata.get("moisture_state"),
                "reading": metadata.get("meter_reading"),
                "doubtful": bool(row.ai_result.get("needs_review")),
                "visual_signature": row.visual_signature,
                "taken_at": datetime.fromisoformat(shot_at) if shot_at else None,
                "captured_date": row.captured_date.replace(tzinfo=None) if row.captured_date else None,
            })

        spots = find_spots(shots)
        for number, spot in enumerate((s for s in spots if disagrees(s)), start=1):
            readings = ", ".join(str(s["reading"]) for s in spot)
            for shot in spot:
                results[shot["photo_id"]].update({
                    "spot_group": number,
                    "needs_review": True,
                    "review_reason": f"Same spot, same visit, but it reads {readings}",
                })
        for spot in spots:
            for photo_id, kept in spare_shots(spot).items():
                # Whatever a person decides about the spot, this one isn't needed for it
                results[photo_id].update({
                    "category": "uncategorized",
                    "needs_review": False,
                    "spare_reason": f"Same spot as the photo that reads {kept['reading']}, which is kept",
                })
        return list(results.values())

    def get_cached_result(
        self,
        session: Session,
        photo_id: str
    ) -> Optional[dict]:
        """Cached result for a photo, unless an older version misread its meter."""
        from app.domains.water_mitigation.models import PhotoAnalysisCache

        cache = session.query(PhotoAnalysisCache).filter(
            PhotoAnalysisCache.photo_id == photo_id
        ).first()

        if cache and not is_outdated(cache.ai_result):
            return cache.ai_result

        return None

    def save_result(
        self,
        session: Session,
        photo_id: str,
        ai_result: dict
    ) -> None:
        """Save classification result to cache."""
        from app.domains.water_mitigation.models import PhotoAnalysisCache

        existing = session.query(PhotoAnalysisCache).filter(
            PhotoAnalysisCache.photo_id == photo_id
        ).first()

        if existing:
            existing.ai_result = ai_result
            existing.user_corrected = False
        else:
            cache = PhotoAnalysisCache(
                photo_id=photo_id,
                ai_result=ai_result,
                user_corrected=False
            )
            session.add(cache)

        session.commit()

    def mark_user_corrected(
        self,
        session: Session,
        photo_id: str,
        corrected_category: str
    ) -> None:
        """Mark a classification as user-corrected (for analytics)."""
        from app.domains.water_mitigation.models import PhotoAnalysisCache

        cache = session.query(PhotoAnalysisCache).filter(
            PhotoAnalysisCache.photo_id == photo_id
        ).first()

        if cache:
            ai_result = cache.ai_result or {}
            ai_result["user_correction"] = {
                "original_ai_category": ai_result.get("category"),
                "corrected_to": corrected_category,
                "corrected_at": datetime.utcnow().isoformat() + "Z"
            }
            ai_result["category"] = corrected_category

            cache.ai_result = ai_result
            cache.user_corrected = True
            session.commit()


# Singleton instance
ai_classification_service = AIClassificationService()
