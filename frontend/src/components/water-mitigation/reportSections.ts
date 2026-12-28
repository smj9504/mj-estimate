/**
 * Which report section a photo belongs in, and which date a section starts with.
 *
 * The matching mirrors _section_match_score in the backend's water mitigation
 * service.py: keep the two in sync, so a photo that is moved when its category
 * changes lands where Auto-Assign would put it.
 */
import type { ReportSection } from '../../types/waterMitigation';

// The section made for a moisture reading when the report has none for it
const READING_SECTION_TITLES: Record<string, string> = {
  'reading-wet': 'Moisture Readings - Wet',
  'reading-drying': 'Moisture Readings - Drying',
  'reading-dry': 'Moisture Readings - Dry',
};

const READING_CATEGORY = /^reading[\s\-_]+(wet|drying|dry)$/i;
const READING_SECTION = /\breadings?\b(?:.*\b(wet|drying|dry)\b)?/i;

// Meter photos filed before they went by reading
export const isOldDayCategory = (category?: string | null): boolean =>
  /^day[\s\-_]*[1-3]$/i.test((category || '').trim());

/** Token variants of a section title or photo category, with and without separators. */
const normalizeForMatching = (text: string): string[] => {
  if (!text) return [];
  const lower = text.toLowerCase().trim();
  const tokens = [
    lower,
    ...lower.split(/[\s\-_:,]+/).filter(p => p.length > 0),
    lower.replace(/[\s\-_:,]+/g, ''),
    lower.replace(/[-_:,]+/g, ' ').replace(/\s+/g, ' ').trim(),
  ];
  const day = lower.match(/day\s*(\d+)/i);
  if (day) tokens.push(`day ${day[1]}`, `day${day[1]}`);
  return Array.from(new Set(tokens));
};

/** How well a section title fits a photo category; 0 is no match. */
export const calculateMatchScore = (sectionTitle: string, photoCategory: string): number => {
  if (!sectionTitle || !photoCategory) return 0;

  // "dry" is also part of "Drying Process", so readings only match reading sections
  const reading = photoCategory.trim().match(READING_CATEGORY);
  const readingSection = sectionTitle.match(READING_SECTION);
  const sectionState = readingSection?.[1]?.toLowerCase();
  if (reading) {
    if (!readingSection) return 0;
    if (!sectionState) return 100;
    return sectionState === reading[1].toLowerCase() ? 300 : 0;
  }
  if (sectionState) return 0;

  let score = 0;
  for (const sToken of normalizeForMatching(sectionTitle)) {
    for (const cToken of normalizeForMatching(photoCategory)) {
      if (sToken === cToken) {
        score += 100;
      } else if (sToken.length >= 3 && cToken.length >= 3
        && (sToken.includes(cToken) || cToken.includes(sToken))) {
        score += 50;
      }
    }
  }

  const sectionDay = sectionTitle.match(/day\s*(\d+)/i);
  const categoryDay = photoCategory.match(/day\s*(\d+)/i);
  if (sectionDay && categoryDay && sectionDay[1] === categoryDay[1]) score += 200;
  return score;
};

/** Index of the section a photo of this category goes in, or -1. */
export const bestSectionIndex = (titles: string[], category: string): number => {
  let best = -1;
  let bestScore = 0;
  titles.forEach((title, index) => {
    const score = calculateMatchScore(title, category);
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  return best;
};

/** An empty section for a moisture reading category; undefined for other categories. */
export const newReadingSection = (
  category: string,
  displayOrder: number,
  layout: ReportSection['layout'] = 'four',
): ReportSection | undefined => READING_SECTION_TITLES[category] ? {
  id: `${Date.now()}-${category}`,
  title: READING_SECTION_TITLES[category],
  summary: '',
  photos: [],
  layout,
  display_order: displayOrder,
  section_date: '',
} : undefined;

/**
 * A section's date until someone picks one (YYYY-MM-DD): start + 1 day for "Day 2",
 * the end date for "Day 3", otherwise the start date. Moisture readings get none:
 * they are grouped by how dry they are, and each photo shows when it was taken.
 */
export const defaultSectionDate = (
  title: string,
  mitigationStartDate?: string | null,
  mitigationEndDate?: string | null,
): string | undefined => {
  if (READING_SECTION.test(title || '')) return undefined;
  const normalized = (title || '').toLowerCase().replace(/[\s\-_]/g, '');

  if (/day3/.test(normalized)) {
    return mitigationEndDate ? mitigationEndDate.split('T')[0] : undefined;
  }

  if (!mitigationStartDate) return undefined;
  const startOnly = mitigationStartDate.split('T')[0];

  if (/day2/.test(normalized)) {
    // Parse as UTC-noon so the +1 day shift can't slip a day across timezones
    const start = new Date(`${startOnly}T12:00:00Z`);
    start.setUTCDate(start.getUTCDate() + 1);
    return start.toISOString().split('T')[0];
  }

  return startOnly;
};
