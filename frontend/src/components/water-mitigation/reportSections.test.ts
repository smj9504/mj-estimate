import { describe, expect, it } from 'vitest';
import { bestSectionIndex, defaultSectionDate, isOldDayCategory, newMeterSection, withMeterSections } from './reportSections';

const best = (titles: string[], category: string) => titles[bestSectionIndex(titles, category)];

describe('bestSectionIndex', () => {
  it('matches day and area sections as before', () => {
    const titles = ['Property Overview', 'Day 1 - Drying', 'Day 2 - Drying'];
    expect(best(titles, 'day-2')).toBe('Day 2 - Drying');
    expect(best(titles, 'property-overview')).toBe('Property Overview');
    expect(bestSectionIndex(titles, 'documentation')).toBe(-1);
    // There is no Day 3 section, and another day's is not a place for it
    expect(bestSectionIndex(titles, 'day-3')).toBe(-1);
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

describe('withMeterSections', () => {
  const section = (title: string) => ({ ...newMeterSection('reading-dry', 0)!, id: title, title });
  const titles = (sections: string[], categories: string[]) =>
    withMeterSections(sections.map(section), categories).map(s => s.title);

  it('adds what is missing, wettest first, whatever order the photos are in', () => {
    expect(titles(['Demolition'], ['reading-dry', 'demolition', 'reading-wet', 'reading-dry', 'reading-drying'])).toEqual([
      'Demolition', 'Moisture Readings - Wet', 'Moisture Readings - Drying', 'Moisture Readings - Dry',
    ]);
  });

  it('keeps a place for the photos of older jobs in a report without Day sections', () => {
    const template = ['Demolition', 'Moisture Readings - Wet', 'Moisture Readings - Drying', 'Moisture Readings - Dry'];
    expect(titles(template, ['Day 3', 'day-1'])).toEqual([...template, 'Monitoring - Day 1', 'Monitoring - Day 3']);
    expect(titles(template, ['reading-wet', 'documentation'])).toEqual(template);
    expect(titles(['Monitoring - Day 1'], ['day-1'])).toEqual(['Monitoring - Day 1']);
  });
});

describe('newMeterSection', () => {
  it('makes a section without a date for meter photos only', () => {
    expect(newMeterSection('reading-dry', 4, 'two')).toMatchObject({
      title: 'Moisture Readings - Dry', photos: [], layout: 'two', display_order: 4, section_date: '',
    });
    expect(newMeterSection('documentation', 4)).toBeUndefined();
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
