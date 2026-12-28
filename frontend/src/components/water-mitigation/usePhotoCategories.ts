import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import waterMitigationService from '../../services/waterMitigationService';
import { isOldDayCategory } from './reportSections';

export const WM_PHOTO_CATEGORIES = [
  'uncategorized',
  'property-overview',
  'wet-area',
  'personal-properties',
  'pre-mitigation-moving',
  'demolition',
  'containment',
  'protection',
  'drying-process',
  'reading-wet',
  'reading-drying',
  'reading-dry',
  // Meter photos filed before they went by reading
  'day-1',
  'day-2',
  'day-3',
  'documentation',
];

/**
 * The categories to offer for a job's photos: Day 1–3 only while the job still has photos
 * filed that way, since they mean the same as the Reading ones.
 */
export const usePhotoCategories = (jobId: string | undefined, categories: string[]): string[] => {
  const { data: hasOldDays, isError } = useQuery({
    // Under the gallery's own key, so what refreshes a job's photos refreshes this
    queryKey: ['files', 'water-mitigation', jobId, 'old-days'],
    queryFn: () => waterMitigationService.photos.hasOldDayPhotos(jobId!),
    enabled: !!jobId,
  });
  // Without an answer the photos must stay findable
  const showOldDays = !jobId || hasOldDays || isError;
  return useMemo(
    () => (showOldDays ? categories : categories.filter(category => !isOldDayCategory(category))),
    [categories, showOldDays],
  );
};
