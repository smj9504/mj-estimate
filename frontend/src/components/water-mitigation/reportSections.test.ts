import { describe, expect, it } from 'vitest';
import { bestSectionIndex, defaultSectionDate, isOldDayCategory, newReadingSection } from './reportSections';

const best = (titles: string[], category: string) => titles[bestSectionIndex(titles, category)];

describe('bestSectionIndex', () => {
  it('matches day and area sections as before', () => {
    const titles = ['Property Overview', 'Day 1 - Drying', 'Day 2 - Drying'];
    expect(best(titles, 'day-2')).toBe('Day 2 - Drying');
    expect(best(titles, 'property-overview')).toBe('Property Overview');
    expect(bestSectionIndex(titles, 'documentation')).toBe(-1);
  });

  // Same cases as test_report_photo_relocation.py in the backend
  it.each([
    ['reading-wet', 'Moisture Readings - Wet'],
    ['reading-drying', 'Moisture Readings - Drying'],
    ['reading-dry', 'Moisture Readings - Dry'],
    ['drying-process', 'Drying Process'],
    ['wet-area', 'Wet Area'],
  ])('puts %s in "%s"', (category, title) => {
    const titles = ['Wet Area', 'Drying Process', 'Moisture Readings - Wet', 'Moisture Readings - Drying', 'Moisture Readings - Dry'];
    expect(best(titles, category)).toBe(title);
    expect(best([...titles].reverse(), category)).toBe(title);
  });

  it('keeps readings in reading sections, and other photos out of them', () => {
    const others = ['Drying Process', 'Wet Area', 'Monitoring - Day 3'];
    expect(bestSectionIndex(others, 'reading-dry')).toBe(-1);
    expect(bestSectionIndex(others, 'reading-wet')).toBe(-1);
    expect(best([...others, 'Moisture Readings'], 'reading-dry')).toBe('Moisture Readings');
    expect(bestSectionIndex(['Moisture Readings - Drying'], 'drying-process')).toBe(-1);
  });
});

describe('newReadingSection', () => {
  it('makes a section without a date for readings only', () => {
    expect(newReadingSection('reading-dry', 4, 'two')).toMatchObject({
      title: 'Moisture Readings - Dry', photos: [], layout: 'two', display_order: 4, section_date: '',
    });
    expect(newReadingSection('documentation', 4)).toBeUndefined();
  });
});

describe('defaultSectionDate', () => {
  it('leaves moisture readings without a date', () => {
    expect(defaultSectionDate('Moisture Readings - Dry', '2026-12-12', '2026-12-14')).toBeUndefined();
    expect(defaultSectionDate('Moisture Readings', '2026-12-12', '2026-12-14')).toBeUndefined();
  });

  it('keeps the dates of other sections', () => {
    expect(defaultSectionDate('Demolition', '2026-12-12T00:00:00', '2026-12-14')).toBe('2026-12-12');
    expect(defaultSectionDate('Monitoring - Day 2', '2026-12-31', '2027-01-02')).toBe('2027-01-01');
    expect(defaultSectionDate('Monitoring - Day 3', '2026-12-31', '2027-01-02')).toBe('2027-01-02');
    expect(defaultSectionDate('Demolition')).toBeUndefined();
  });
});

it('recognises the old Day categories only', () => {
  expect(['day-1', 'Day 2', 'day_3', 'DAY3'].every(isOldDayCategory)).toBe(true);
  expect(['day-4', 'reading-dry', 'holiday-1', '', null, undefined].some(isOldDayCategory)).toBe(false);
});
