/**
 * Which report section a photo belongs in, and which date a section starts with.
 *
 * The matching mirrors _section_match_score in the backend's water mitigation
 * service.py: keep the two in sync, so a photo that is moved when its category
 * changes lands where Auto-Assign would put it.
 */
import type { ReportSection } from '../../types/waterMitigation';

// The sections made for meter photos when the report has none for them, in this order.
// Day 1-3 is how the photos of older jobs are still filed.
const METER_SECTION_TITLES: Record<string, string> = {
  'day-1': 'Monitoring - Day 1',
  'day-2': 'Monitoring - Day 2',
  'day-3': 'Monitoring - Day 3',
  'reading-wet': 'Moisture Readings - Wet',
  'reading-drying': 'Moisture Readings - Drying',
  'reading-dry': 'Moisture Readings - Dry',
};

const READING_CATEGORY = /^reading[\s\-_]+(wet|drying|dry)$/i;
const READING_SECTION = /\breadings?\b(?:.*\b(wet|drying|dry)\b)?/i;

const DAY_NUMBER = /\bday[\s\-_]*(\d+)/i;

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
  const day = lower.match(DAY_NUMBER);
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

  // "Day 1" and "day-3" share a word, not a day
  const sectionDay = sectionTitle.match(DAY_NUMBER)?.[1];
  const categoryDay = photoCategory.match(DAY_NUMBER)?.[1];
  if (sectionDay && categoryDay && sectionDay !== categoryDay) return 0;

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

  if (sectionDay && categoryDay) score += 200;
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

const meterCategory = (category: string): string => (
  isOldDayCategory(category) ? `day-${category.trim().slice(-1)}` : category
);

/** An empty section for a meter photo's category; undefined for other categories. */
export const newMeterSection = (
  category: string,
  displayOrder: number,
  layout: ReportSection['layout'] = 'four',
): ReportSection | undefined => {
  const key = meterCategory(category);
  const title = METER_SECTION_TITLES[key];
  return title ? {
    id: `${Date.now()}-${key}`,
    title,
    summary: '',
    photos: [],
    layout,
    display_order: displayOrder,
    section_date: '',
  } : undefined;
};

/** The sections, plus one for each kind of meter photo they have no place for, wettest first. */
export const withMeterSections = (sections: ReportSection[], categories: string[]): ReportSection[] => {
  const present = new Set(categories.map(meterCategory));
  return Object.keys(METER_SECTION_TITLES).reduce((all, category) => {
    const missing = present.has(category) && bestSectionIndex(all.map(s => s.title), category) < 0;
    return missing ? [...all, newMeterSection(category, all.length)!] : all;
  }, sections);
};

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
