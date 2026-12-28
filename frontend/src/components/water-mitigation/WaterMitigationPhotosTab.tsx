/**
 * Water Mitigation Photos Tab
 * Uses FileGallery component with date-based grouping option
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Button, Space, message, Modal, Typography, Alert, Input, List, Tag, Spin, Tooltip, Progress, Grid, Table, Select, Row, Col, Dropdown } from 'antd';
import { SyncOutlined, CloudDownloadOutlined, LinkOutlined, SearchOutlined, CheckCircleOutlined, CloseCircleOutlined, CameraOutlined, ShareAltOutlined, CopyOutlined, RobotOutlined, ThunderboltOutlined, CloseOutlined, StarFilled, DownOutlined, ReloadOutlined, EnvironmentOutlined } from '@ant-design/icons';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import FileGallery from '../common/FileGallery/FileGallery';
import type { FileItem, PhotoSortBy } from '../common/FileGallery/types';
import { MAX_VIDEO_FILE_SIZE, MEDIA_ACCEPT, MEDIA_ALLOWED_TYPES } from '../common/FileGallery/videoFiles';
import { useCompanyCamImport } from './useCompanyCamImport';
import WMPhotoLocationModal from './WMPhotoLocationModal';
import WMBulkPhotoLocationModal from './WMBulkPhotoLocationModal';
import wmSketchService from '../../services/wmSketchService';
import api from '../../services/api';
import { useWakeLock } from '../../hooks';
import waterMitigationService, {
  AI_CATEGORY_LABELS,
  AI_CATEGORY_COLORS,
  type AIClassifyResult,
} from '../../services/waterMitigationService';
import type {
  MagicPlanProjectMatch,
  MagicPlanSyncResult,
} from '../../types/waterMitigation';
import { magicPlanService } from '../../services/waterMitigationService';
import { Pill } from '../common/ui';
import { getCategoryLabel } from '../common/FileGallery/categoryColors';
import { isOldDayCategory } from './reportSections';
import {
  addPendingUpload,
  getPendingUploads,
  removePendingUpload,
  pendingUploadToFile,
  type PendingUploadRecord,
} from '../../utils/pendingPhotoUploadQueue';

const { Text, Title } = Typography;

const PHOTO_SORT_STORAGE_KEY = 'wm-photo-sort';

// ─── Duplicate Detection Types ───
interface DuplicateGroup {
  bestPhotoId: string;  // highest quality (largest file)
  photoIds: string[];   // all photos in group
}

// ─── AI results: what will be applied ───
// Which photos an AI run looks at
type AiScope = 'uncategorized' | 'old-days' | 'all';

/** The category a result will set: the one picked by hand, else the AI's. '' = still to choose. */
const resultCategory = (r: AIClassifyResult, overrides: Record<string, string>): string =>
  overrides[r.photo_id] || (r.needs_review ? '' : r.category || 'uncategorized');

const toChoose = (r: AIClassifyResult, overrides: Record<string, string>): boolean =>
  !r.error && !!r.needs_review && !overrides[r.photo_id];

const isApplicable = (r: AIClassifyResult, overrides: Record<string, string>, photos: Record<string, any>): boolean => {
  const category = resultCategory(r, overrides);
  if (r.error || !category) return false;
  // Only a spare shot of a spot loses the category it has
  return category !== 'uncategorized' || (!!r.spare_reason && !!photos[r.photo_id]?.category);
};

const MOISTURE_COLORS = { wet: 'red', drying: 'gold', dry: 'green' } as const;

const takenAtLabel = (iso?: string | null): string => {
  const date = iso ? new Date(iso) : null;
  return date && !isNaN(date.getTime())
    ? date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '';
};

// ─── AI Results Grid (extracted to avoid IIFE in JSX) ───
const AI_PAGE_SIZE = 12;

const AiResultsGrid: React.FC<{
  results: AIClassifyResult[];
  filter: string;
  page: number;
  onPageChange: (p: number) => void;
  photoMap: Record<string, any>;
  overrides: Record<string, string>;
  onOverride: (photoId: string, val: string) => void;
  duplicateGroups?: DuplicateGroup[];
}> = ({ results, filter, page, onPageChange, photoMap, overrides, onOverride, duplicateGroups = [] }) => {
  // Build set of duplicate photo IDs and best photo IDs for quick lookup
  const dupPhotoIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const g of duplicateGroups) {
      for (const id of g.photoIds) ids.add(id);
    }
    return ids;
  }, [duplicateGroups]);

  const bestPhotoIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const g of duplicateGroups) ids.add(g.bestPhotoId);
    return ids;
  }, [duplicateGroups]);

  // For duplicates filter, include photos not in AI results (already-classified photos)
  const allDupResults = React.useMemo(() => {
    if (filter !== 'duplicates') return [];
    const resultIds = new Set(results.map(r => r.photo_id));
    const extraResults: AIClassifyResult[] = [];
    for (const g of duplicateGroups) {
      for (const id of g.photoIds) {
        if (!resultIds.has(id)) {
          const photo = photoMap[id];
          extraResults.push({
            photo_id: id,
            category: photo?.category || 'uncategorized',
            confidence: 1.0,
            metadata: { meter_visible: false, is_demolished: false, equipment_count: 0, equipment_status: null, mold_visible: false },
          });
        }
      }
    }
    return [...results, ...extraResults].filter(r => dupPhotoIds.has(r.photo_id));
  }, [filter, results, duplicateGroups, dupPhotoIds, photoMap]);

  const filtered = filter === 'all' ? results
    : filter === 'classified' ? results.filter(r => !r.error && !r.needs_review && r.category !== 'uncategorized')
    : filter === 'uncategorized' ? results.filter(r => r.category === 'uncategorized' && !r.needs_review && !r.error)
    // Shots of one spot side by side, so they can be compared
    : filter === 'review' ? results.filter(r => r.needs_review && !r.error)
      .sort((a, b) => (a.spot_group ?? Number.MAX_SAFE_INTEGER) - (b.spot_group ?? Number.MAX_SAFE_INTEGER))
    : filter === 'error' ? results.filter(r => !!r.error)
    : filter === 'duplicates' ? allDupResults
    : results;

  const paged = filtered.slice((page - 1) * AI_PAGE_SIZE, page * AI_PAGE_SIZE);
  const totalPages = Math.ceil(filtered.length / AI_PAGE_SIZE);

  const categoryOptions = Object.entries(AI_CATEGORY_LABELS).filter(([value]) => !isOldDayCategory(value)).map(([value, label]) => ({
    value,
    label: (
      <Space size={4}>
        <span style={{
          display: 'inline-block', width: 8, height: 8, borderRadius: '50%',
          background: AI_CATEGORY_COLORS[value] || '#a5a29a',
        }} />
        {label}
      </Space>
    ),
  }));

  // A meter photo's likely categories, without scrolling for them
  const isForMeter = (value: string) => value === 'wet-area' || value.startsWith('reading-');
  const meterOptions = [
    ...categoryOptions.filter(o => isForMeter(o.value)),
    ...categoryOptions.filter(o => !isForMeter(o.value)),
  ];

  return (
    <>
      <Row gutter={[12, 12]}>
        {paged.map((record) => {
          const photo = photoMap[record.photo_id];
          const thumbUrl = photo?._thumbUrl || '';
          const displayCat = resultCategory(record, overrides);
          const choose = toChoose(record, overrides);
          const takenAt = takenAtLabel(record.metadata?.taken_at);
          const pct = Math.round((record.confidence || 0) * 100);
          const meta = record.metadata || null;
          const isRemoved = displayCat === 'uncategorized' && (overrides[record.photo_id] === 'uncategorized');
          const isDup = dupPhotoIds.has(record.photo_id);
          const isBest = bestPhotoIds.has(record.photo_id);

          return (
            <Col key={record.photo_id} xs={12} sm={8} md={6}>
              <div style={{
                border: isRemoved ? '2px solid #d44c47' : isDup ? (isBest ? '2px solid #448361' : '2px solid #cb912f') : choose ? '2px solid #cb912f' : '1px solid #e9e9e7',
                borderRadius: 8, overflow: 'hidden', background: isRemoved ? '#fdebec' : '#fff',
                opacity: isRemoved ? 0.6 : 1,
                position: 'relative',
              }}>
                {/* Quick remove (X) button */}
                {!record.error && !isRemoved && (
                  <Button
                    type="text"
                    size="small"
                    icon={<CloseOutlined />}
                    onClick={() => onOverride(record.photo_id, 'uncategorized')}
                    style={{
                      position: 'absolute', top: 4, right: 4, zIndex: 10,
                      background: 'rgba(0,0,0,0.5)', color: '#fff',
                      width: 24, height: 24, minWidth: 24,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      borderRadius: '50%', border: 'none', padding: 0,
                    }}
                    title="Remove (set uncategorized)"
                  />
                )}
                {/* Undo button for removed photos */}
                {isRemoved && (
                  <Button
                    type="text"
                    size="small"
                    onClick={() => {
                      // Back to the AI's category, or to choosing one
                      onOverride(record.photo_id, record.needs_review ? '' : record.category || 'uncategorized');
                    }}
                    style={{
                      position: 'absolute', top: 4, right: 4, zIndex: 10,
                      background: 'rgba(0,0,0,0.5)', color: '#fff',
                      fontSize: 10, height: 24, minWidth: 24,
                      borderRadius: 12, border: 'none', padding: '0 8px',
                    }}
                  >
                    Undo
                  </Button>
                )}
                {/* Best duplicate badge */}
                {isDup && isBest && !isRemoved && (
                  <div style={{
                    position: 'absolute', top: 4, left: 4, zIndex: 10,
                    background: '#448361', color: '#fff', borderRadius: 4,
                    fontSize: 10, padding: '1px 6px', fontWeight: 600,
                    display: 'flex', alignItems: 'center', gap: 3,
                  }}>
                    <StarFilled style={{ fontSize: 10 }} /> Keep
                  </div>
                )}
                {/* Duplicate indicator */}
                {isDup && !isBest && !isRemoved && (
                  <div style={{
                    position: 'absolute', top: 4, left: 4, zIndex: 10,
                    background: '#cb912f', color: '#fff', borderRadius: 4,
                    fontSize: 10, padding: '1px 6px', fontWeight: 600,
                  }}>
                    Dup
                  </div>
                )}
                <div style={{ height: 130, background: '#f7f7f5', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                  {thumbUrl ? (
                    <img src={thumbUrl} alt="" loading="lazy" style={{ width: '100%', height: 130, objectFit: 'cover', display: 'block' }}
                      onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                  ) : (
                    <CameraOutlined style={{ fontSize: 32, color: '#dfdfdc' }} />
                  )}
                </div>
                <div style={{ padding: '8px 10px' }}>
                  {record.error ? (
                    <>
                      <Tag color="red">Error</Tag>
                      <Text type="danger" style={{ fontSize: 10, display: 'block', marginTop: 4 }}>{record.error}</Text>
                    </>
                  ) : (
                    <>
                      <Select size="small" value={displayCat || undefined}
                        placeholder="Choose a category" status={choose ? 'warning' : undefined}
                        onChange={(val) => onOverride(record.photo_id, val)}
                        style={{ width: '100%', marginBottom: 6 }}
                        options={meta?.meter_visible ? meterOptions : categoryOptions} />
                      {record.needs_review && (
                        <div style={{ fontSize: 11, lineHeight: 1.35, color: '#5f5e5b', marginBottom: 6 }}>
                          <Text strong style={{ fontSize: 11, color: '#a65208' }}>
                            {record.spot_group ? `Needs review · Spot ${record.spot_group}` : 'Needs review'}
                          </Text>
                          <div>{record.review_reason}</div>
                          {photo?.category && photo.category !== 'uncategorized' && (
                            <div>Now filed as {getCategoryLabel(photo.category)}</div>
                          )}
                        </div>
                      )}
                      {record.spare_reason && displayCat === 'uncategorized' && (
                        <div style={{ fontSize: 11, lineHeight: 1.35, color: '#5f5e5b', marginBottom: 6 }}>
                          {record.spare_reason}
                        </div>
                      )}
                      <Progress percent={pct} size="small"
                        strokeColor={pct >= 80 ? '#448361' : pct >= 60 ? '#cb912f' : '#d44c47'}
                        format={(p) => `${p}%`} style={{ marginBottom: 4 }} />
                      {meta && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                          {meta.meter_visible && (
                            <Tag style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }}
                              color={meta.moisture_state ? MOISTURE_COLORS[meta.moisture_state] : 'default'}>
                              {meta.meter_reading
                                ? `Meter ${meta.meter_reading}${/\d$/.test(meta.meter_reading) ? '%' : ''} ${meta.meter_mode || ''}`.trim()
                                : 'Meter ?'}
                            </Tag>
                          )}
                          {meta.is_demolished && <Tag style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }} color="volcano">Demo</Tag>}
                          {meta.equipment_count > 0 && <Tag style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }} color="blue">{meta.equipment_count} equip</Tag>}
                          {meta.mold_visible && <Tag style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }} color="red">Mold</Tag>}
                        </div>
                      )}
                      {takenAt && (
                        <Text type="secondary" style={{ fontSize: 10, display: 'block', marginTop: 4 }}>Taken {takenAt}</Text>
                      )}
                    </>
                  )}
                </div>
              </div>
            </Col>
          );
        })}
      </Row>
      {filtered.length > AI_PAGE_SIZE && (
        <div style={{ textAlign: 'center', marginTop: 12 }}>
          <Button size="small" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Prev</Button>
          <Text style={{ margin: '0 12px', fontSize: 12 }}>{page} / {totalPages}</Text>
          <Button size="small" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>Next</Button>
        </div>
      )}
    </>
  );
};

interface WaterMitigationPhotosTabProps {
  jobId: string;
  clientId?: string;  // Client ID for category management
  companycamProjectId?: string;
  onProjectIdUpdated?: (projectId: string) => void;
  isActive?: boolean;
  // AI Classify and its results; off for the Water Mitigation (View) grant
  aiTools?: boolean;
}

const { useBreakpoint } = Grid;

const WaterMitigationPhotosTab: React.FC<WaterMitigationPhotosTabProps> = ({
  jobId,
  clientId,
  companycamProjectId,
  onProjectIdUpdated,
  isActive,
  aiTools = true,
}) => {
  const screens = useBreakpoint();
  const isMobile = !screens.md;
  const queryClient = useQueryClient();
  const [currentProjectId, setCurrentProjectId] = useState(companycamProjectId);
  const importer = useCompanyCamImport({
    context: 'water-mitigation',
    contextId: jobId,
    basePath: `/api/water-mitigation/jobs/${jobId}`,
    projectId: currentProjectId,
    onProjectLinked: (projectId) => {
      setCurrentProjectId(projectId);
      onProjectIdUpdated?.(projectId);
    },
  });

  // ─── Photo location tagging (Level + Room) ───
  const [locationModalFile, setLocationModalFile] = useState<FileItem | null>(null);
  const [bulkLocationPhotos, setBulkLocationPhotos] = useState<FileItem[] | null>(null);
  // FileGallery owns the selection state; it hands us a clearSelection callback
  // when the bulk action is rendered, which we fire only on a successful save.
  const bulkLocationClearRef = useRef<(() => void) | null>(null);
  const [levelOptions, setLevelOptions] = useState<string[]>([]);
  const [roomSuggestions, setRoomSuggestions] = useState<string[]>([]);

  useEffect(() => {
    if (!jobId) return;
    wmSketchService.getFloorSketches(jobId)
      .then((floors) => {
        const sorted = [...floors].sort((a, b) => a.floor_order - b.floor_order);
        setLevelOptions(sorted.map((f) => f.floor_label));
      })
      .catch(() => {
        // Non-fatal: the location modal falls back to free-text entry
        // with no suggestions if the job has no floor sketches yet.
      });
    waterMitigationService.photos.getLocationSuggestions(jobId)
      .then((res) => setRoomSuggestions(res.rooms))
      .catch(() => {});
  }, [jobId]);

  const handleLocationSaved = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['files-infinite', 'water-mitigation', jobId] });
    // Refresh room suggestions in case a new room name was typed
    waterMitigationService.photos.getLocationSuggestions(jobId)
      .then((res) => setRoomSuggestions(res.rooms))
      .catch(() => {});
  }, [jobId, queryClient]);

  // Background refresh when tab becomes active
  const prevActiveRef = useRef(isActive);
  useEffect(() => {
    if (isActive && !prevActiveRef.current) {
      queryClient.invalidateQueries({ queryKey: ['files-infinite', 'water-mitigation', jobId] });
    }
    prevActiveRef.current = isActive;
  }, [isActive, jobId, queryClient]);

  // MagicPlan sync state
  const [mpModalVisible, setMpModalVisible] = useState(false);
  const [mpSearching, setMpSearching] = useState(false);
  const [mpCandidates, setMpCandidates] = useState<MagicPlanProjectMatch[]>([]);
  const [mpAutoMatch, setMpAutoMatch] = useState<MagicPlanProjectMatch | null>(null);
  const [mpSelectedProject, setMpSelectedProject] = useState<MagicPlanProjectMatch | null>(null);
  const [mpSyncing, setMpSyncing] = useState(false);
  const [mpSyncResult, setMpSyncResult] = useState<MagicPlanSyncResult | null>(null);
  const [mpProgress, setMpProgress] = useState<MagicPlanSyncResult | null>(null);
  const [mpCancelling, setMpCancelling] = useState(false);
  const mpPollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Photo source filter state
  const [sourceFilter, setSourceFilter] = useState<string | undefined>(undefined);

  // Photo order: newest first, or look-alike photos together within each
  // category (helps spot duplicates). Remembered per browser.
  const [photoSort, setPhotoSort] = useState<PhotoSortBy>(() => {
    try {
      return localStorage.getItem(PHOTO_SORT_STORAGE_KEY) === 'similarity' ? 'similarity' : 'captured_date';
    } catch {
      return 'captured_date';
    }
  });
  // Progress while fingerprinting photos for the Similar sort
  const [similarPrep, setSimilarPrep] = useState<{ done: number; total: number } | null>(null);

  const changePhotoSort = (sort: PhotoSortBy) => {
    setPhotoSort(sort);
    try {
      localStorage.setItem(PHOTO_SORT_STORAGE_KEY, sort);
    } catch {
      // Storage unavailable (private mode) - the choice just isn't remembered
    }
  };

  // Similar sort needs every photo fingerprinted; do any missing ones in
  // batches, then reload the gallery so they take their place.
  useEffect(() => {
    if (photoSort !== 'similarity' || !jobId) return;
    let cancelled = false;

    (async () => {
      let done = 0;
      try {
        for (;;) {
          const result = await waterMitigationService.photos.computeVisualSignatures(jobId);
          if (cancelled) return;
          const processed = result.computed + result.failed;
          done += processed;
          if (result.remaining === 0 || processed === 0) break;
          setSimilarPrep({ done, total: done + result.remaining });
        }
        if (done > 0) {
          queryClient.invalidateQueries({ queryKey: ['files-infinite', 'water-mitigation', jobId] });
        }
      } catch (err: any) {
        if (!cancelled) {
          message.error(`Could not prepare similar sort: ${err?.response?.data?.detail || err.message}`);
        }
      } finally {
        if (!cancelled) setSimilarPrep(null);
      }
    })();

    return () => {
      cancelled = true;
      setSimilarPrep(null);
    };
  }, [photoSort, jobId, queryClient]);

  // Crew Upload Link state
  const [uploadLinkModalVisible, setUploadLinkModalVisible] = useState(false);
  const [uploadLinks, setUploadLinks] = useState<any[]>([]);
  const [creatingLink, setCreatingLink] = useState(false);
  const [linkCrewName, setLinkCrewName] = useState('');
  const [linkLabel, setLinkLabel] = useState('');

  // AI Classification state
  const [aiModalVisible, setAiModalVisible] = useState(false);
  const [aiResults, setAiResults] = useState<AIClassifyResult[]>([]);
  const [aiClassifying, setAiClassifying] = useState(false);
  const [aiApplying, setAiApplying] = useState(false);
  const [aiProgress, setAiProgress] = useState({ current: 0, total: 0 });
  const [aiPage, setAiPage] = useState(1);
  const [aiFilter, setAiFilter] = useState<'all' | 'classified' | 'review' | 'uncategorized' | 'error' | 'duplicates'>('all');
  // Track per-result overrides: photo_id -> user-selected category
  const [aiOverrides, setAiOverrides] = useState<Record<string, string>>({});
  const aiAbortRef = useRef(false);
  // What the current run looks at, so Resume goes on with the same photos
  const aiScopeRef = useRef<AiScope>('uncategorized');
  const aiAbortControllerRef = useRef<AbortController | null>(null);
  // Map photo_id -> photo data for thumbnail display in AI modal
  const aiPhotoMapRef = useRef<Record<string, any>>({});
  // Duplicate detection state (from backend perceptual hash API)
  const [aiDuplicateGroups, setAiDuplicateGroups] = useState<DuplicateGroup[]>([]);
  const [aiDetectingDuplicates, setAiDetectingDuplicates] = useState(false);

  // Update current project ID when prop changes
  useEffect(() => {
    setCurrentProjectId(companycamProjectId);
  }, [companycamProjectId]);

  // Files that exhausted their in-flight retries in uploadMultiple and were
  // saved to IndexedDB so they aren't lost on reload/navigation.
  const [pendingUploads, setPendingUploads] = useState<PendingUploadRecord[]>([]);
  const [retryingPending, setRetryingPending] = useState(false);

  const refreshPendingUploads = useCallback(async () => {
    try {
      setPendingUploads(await getPendingUploads(jobId));
    } catch (err) {
      console.error('Failed to read pending upload queue:', err);
    }
  }, [jobId]);

  useEffect(() => {
    refreshPendingUploads();
  }, [refreshPendingUploads]);

  const { requestWakeLock, releaseWakeLock } = useWakeLock();

  // Custom upload handler for Water Mitigation photos
  const handleUpload = useCallback(async (files: File[], category?: string): Promise<void> => {
    const msgKey = 'photo-upload-progress';
    message.loading({ content: `Uploading 0/${files.length}...`, key: msgKey, duration: 0 });

    // Mobile browsers throttle/suspend JS once the screen turns off, which
    // stalls the upload loop mid-batch even though the server is fine.
    // Holding a screen wake lock for the duration keeps it running.
    await requestWakeLock();

    try {
      const { results, failed } = await waterMitigationService.photos.uploadMultiple(
        jobId,
        files,
        category,
        (completed, total, failedCount, currentPercent) => {
          // A video can take minutes by itself, so it reports its own progress
          const progress = currentPercent ?? Math.round((completed / total) * 100);
          message.loading({
            content: `Uploading ${completed}/${total} (${progress}%)${failedCount > 0 ? ` — ${failedCount} failed` : ''}`,
            key: msgKey,
            duration: 0,
          });
        },
      );

      if (failed.length > 0) {
        // Retries were already exhausted inside uploadMultiple - save these
        // to the local queue so a dropped connection doesn't lose the photo.
        await Promise.all(
          failed.map(f => addPendingUpload(jobId, f.file, category).catch(err =>
            console.error('Failed to save pending upload:', err)
          ))
        );
        await refreshPendingUploads();
      }

      if (failed.length === 0) {
        message.success({ content: `Successfully uploaded ${results.length} file(s)`, key: msgKey, duration: 3 });
      } else if (results.length > 0) {
        message.warning({
          content: `Uploaded ${results.length}/${files.length} photos. ${failed.length} failed and were saved to retry later.`,
          key: msgKey,
          duration: 5,
        });
      } else {
        message.error({
          content: `All ${files.length} uploads failed and were saved to retry later. ${failed[0]?.error || 'Unknown error'}`,
          key: msgKey,
          duration: 5,
        });
      }
      // Refresh photos after upload
      queryClient.invalidateQueries({ queryKey: ['files', 'water-mitigation', jobId] });
      queryClient.invalidateQueries({ queryKey: ['files-infinite', 'water-mitigation', jobId] });
    } catch (error: any) {
      console.error('Upload failed:', error);
      message.error({ content: `Upload failed: ${error.message || 'Unknown error'}`, key: msgKey, duration: 5 });
      throw error;
    } finally {
      releaseWakeLock();
    }
  }, [jobId, queryClient, refreshPendingUploads, requestWakeLock, releaseWakeLock]);

  // Resend everything sitting in the local pending-upload queue (grouped by
  // category, since uploadMultiple takes one category per call).
  const handleRetryPendingUploads = useCallback(async () => {
    if (pendingUploads.length === 0) return;
    setRetryingPending(true);
    const msgKey = 'pending-upload-retry';
    message.loading({ content: `Retrying ${pendingUploads.length} pending photo(s)...`, key: msgKey, duration: 0 });

    try {
      const groups = new Map<string, PendingUploadRecord[]>();
      pendingUploads.forEach(rec => {
        const key = rec.category || '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(rec);
      });

      const succeededIds: string[] = [];
      const stillFailedIds: string[] = [];

      for (const [category, records] of groups) {
        const files = records.map(pendingUploadToFile);
        const { failed } = await waterMitigationService.photos.uploadMultiple(
          jobId,
          files,
          category || undefined,
        );
        const failedNames = new Set(failed.map(f => f.name));
        records.forEach(rec => {
          if (failedNames.has(rec.fileName)) {
            stillFailedIds.push(rec.id);
          } else {
            succeededIds.push(rec.id);
          }
        });
      }

      await Promise.all(succeededIds.map(id => removePendingUpload(id)));
      await refreshPendingUploads();

      const stillFailedCount = stillFailedIds.length;
      if (stillFailedCount === 0) {
        message.success({ content: `Successfully uploaded ${succeededIds.length} pending photo(s)`, key: msgKey, duration: 3 });
      } else {
        message.warning({
          content: `${succeededIds.length} uploaded, ${stillFailedCount} still failing. They remain saved for retry.`,
          key: msgKey,
          duration: 5,
        });
      }

      if (succeededIds.length > 0) {
        queryClient.invalidateQueries({ queryKey: ['files', 'water-mitigation', jobId] });
        queryClient.invalidateQueries({ queryKey: ['files-infinite', 'water-mitigation', jobId] });
      }
    } catch (error: any) {
      console.error('Retry of pending uploads failed:', error);
      message.error({ content: `Retry failed: ${error.message || 'Unknown error'}`, key: msgKey, duration: 5 });
    } finally {
      setRetryingPending(false);
    }
  }, [pendingUploads, jobId, queryClient, refreshPendingUploads]);

  const handleDiscardPendingUploads = useCallback(async () => {
    await Promise.all(pendingUploads.map(rec => removePendingUpload(rec.id)));
    await refreshPendingUploads();
    message.info('Pending uploads discarded.');
  }, [pendingUploads, refreshPendingUploads]);

  // Auto-retry once the browser reports connectivity is back, so a worker
  // doesn't have to remember to come tap "retry" after they get signal again.
  useEffect(() => {
    if (pendingUploads.length === 0) return;
    const handleOnline = () => { handleRetryPendingUploads(); };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [pendingUploads.length, handleRetryPendingUploads]);

  // Handle category creation
  const handleCategoryCreate = useCallback(async (categoryName: string): Promise<void> => {
    if (!clientId) {
      message.warning('Cannot create category: Client ID not available.');
      console.warn('Category creation attempted without client_id');
      return;
    }

    try {
      await api.post('/api/water-mitigation/categories', {
        category_name: categoryName,
        category_type: 'custom',
        color_code: '#1f74c9'
      }, {
        params: { client_id: clientId }
      });

      message.success(`Category "${categoryName}" created successfully!`);

      // Note: Category list will auto-refresh on next component mount or
      // you can add category refresh logic here if needed
    } catch (error: any) {
      console.error('Failed to create category:', error);
      const errorMsg = error.response?.data?.detail || error.message || 'Failed to create category';
      message.error(errorMsg);
    }
  }, [clientId]);

  // ─── AI Classification handlers ───
  const handleAiClassify = useCallback(async (scopeToRun: AiScope, resume = false) => {
    const scope = resume ? aiScopeRef.current : scopeToRun;
    aiScopeRef.current = scope;
    aiAbortRef.current = false;
    setAiClassifying(true);
    setAiModalVisible(true);

    // Fresh start: clear previous results
    if (!resume) {
      setAiResults([]);
      setAiOverrides({});
      setAiDuplicateGroups([]);
      setAiProgress({ current: 0, total: 0 });
      setAiPage(1);
      setAiFilter('all');
      aiPhotoMapRef.current = {};
    }

    try {
      // Fetch all photos for this job to get IDs (paginated)
      let allItems: any[] = [];
      let page = 1;
      let totalPages = 1;
      do {
        // Classifying means looking at a picture
        const params = new URLSearchParams({ page_size: '100', page: String(page), photos_only: 'true' });
        const response = await api.get(`/api/water-mitigation/jobs/${jobId}/photos?${params}`);
        const pageItems = response.data.items || response.data.photos || [];
        allItems.push(...pageItems);
        totalPages = response.data.total_pages || 1;
        page++;
      } while (page <= totalPages);
      const items = allItems;

      const targetPhotos = items.filter((p: any) => (
        scope === 'all'
        || (scope === 'old-days' ? isOldDayCategory(p.category) : !p.category || p.category === 'uncategorized')
      ));

      if (targetPhotos.length === 0) {
        message.info(
          scope === 'all' ? 'No photos found.'
            : scope === 'old-days' ? 'No photos are filed as Day 1–3.'
              : 'All photos already have categories assigned.'
        );
        setAiClassifying(false);
        return;
      }

      // Build photo map for thumbnail display in AI modal
      const baseURL = api.defaults.baseURL || '';
      for (const p of targetPhotos) {
        const thumbUrl = p.thumbnail_url
          ? (p.thumbnail_url.startsWith('http') ? p.thumbnail_url : `${baseURL}${p.thumbnail_url}`)
          : `${baseURL}/api/water-mitigation/photos/${p.id}/preview?size=web`;
        aiPhotoMapRef.current[p.id] = { ...p, _thumbUrl: thumbUrl };
      }

      let photoIds = targetPhotos.map((p: any) => p.id);

      // Resume: skip already-classified photo IDs
      if (resume && aiResults.length > 0) {
        const doneIds = new Set(aiResults.map(r => r.photo_id));
        photoIds = photoIds.filter((id: string) => !doneIds.has(id));

        if (photoIds.length === 0) {
          message.info('All of these photos are already classified.');
          setAiClassifying(false);
          return;
        }
      }

      // Classify in small batches so a slow photo (2-phase AI verification)
      // doesn't blow the whole batch past the request timeout.
      const batchSize = 4;
      const allResults: AIClassifyResult[] = resume ? [...aiResults] : [];
      const totalPhotos = (resume ? aiResults.length : 0) + photoIds.length;
      setAiProgress({ current: allResults.length, total: totalPhotos });

      for (let i = 0; i < photoIds.length; i += batchSize) {
        if (aiAbortRef.current) {
          message.info(`Stopped. ${allResults.length} photos classified.`);
          break;
        }

        const batch = photoIds.slice(i, i + batchSize);
        const controller = new AbortController();
        aiAbortControllerRef.current = controller;

        try {
          const result = await waterMitigationService.photos.aiClassify(batch, scope === 'all', controller.signal);
          allResults.push(...result.results);
          setAiResults([...allResults]);
          setAiProgress({ current: allResults.length, total: totalPhotos });
        } catch (err: any) {
          if (err.name === 'AbortError' || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
            message.info(`Stopped. ${allResults.length} photos classified.`);
            break;
          }
          const detail = err?.response?.data?.detail || err.message || 'Unknown error';
          console.error('AI batch classification failed:', detail, err);
          message.error(`AI classification error: ${detail}`);
          break;
        }
      }

      // Only the whole job shows whether shots of one spot disagree
      if (allResults.length > 0) {
        try {
          const inJob = new Map(
            (await waterMitigationService.photos.aiResults(jobId)).results.map(r => [r.photo_id, r])
          );
          setAiResults(prev => prev.map(r => (r.error ? r : inJob.get(r.photo_id) || r)));
        } catch (err) {
          console.error('Comparing shots of the same spot failed:', err);
          message.warning("Shots of the same spot couldn't be compared. Open View AI Results before applying.", 8);
        }
      }

      if (allResults.length === 0 && !aiAbortRef.current) {
        message.warning('AI classification returned no results. Check ANTHROPIC_API_KEY configuration.');
      }
    } catch (error: any) {
      console.error('AI classification failed:', error);
      message.error(`AI classification failed: ${error?.response?.data?.detail || error.message || 'Unknown error'}`);
    } finally {
      setAiClassifying(false);
    }
  }, [jobId, aiResults]);

  // Load previously cached AI results
  const handleAiLoadPrevious = useCallback(async () => {
    try {
      setAiClassifying(true);
      setAiModalVisible(true);
      setAiResults([]);
      setAiOverrides({});
      setAiPage(1);
      setAiFilter('all');

      // Fetch photo data for thumbnails (paginated)
      const baseURL = api.defaults.baseURL || '';
      let allPhotos: any[] = [];
      let pgNum = 1;
      let pgTotal = 1;
      do {
        const params = new URLSearchParams({ page_size: '100', page: String(pgNum) });
        const photoResp = await api.get(`/api/water-mitigation/jobs/${jobId}/photos?${params}`);
        const pgItems = photoResp.data.items || photoResp.data.photos || [];
        allPhotos.push(...pgItems);
        pgTotal = photoResp.data.total_pages || 1;
        pgNum++;
      } while (pgNum <= pgTotal);
      const photos = allPhotos;
      aiPhotoMapRef.current = {};
      for (const p of photos) {
        const thumbUrl = p.thumbnail_url
          ? (p.thumbnail_url.startsWith('http') ? p.thumbnail_url : `${baseURL}${p.thumbnail_url}`)
          : `${baseURL}/api/water-mitigation/photos/${p.id}/preview?size=web`;
        aiPhotoMapRef.current[p.id] = { ...p, _thumbUrl: thumbUrl };
      }

      // Fetch cached results
      const data = await waterMitigationService.photos.aiResults(jobId);
      if (data.results.length === 0) {
        message.info('No previous AI classification results found.');
      }
      setAiResults(data.results);
      setAiProgress({ current: data.results.length, total: data.results.length });
    } catch (error: any) {
      message.error(`Failed to load results: ${error.message}`);
    } finally {
      setAiClassifying(false);
    }
  }, [jobId]);

  const handleAiStop = useCallback(() => {
    aiAbortRef.current = true;
    aiAbortControllerRef.current?.abort();
  }, []);

  const handleAiCancel = useCallback(() => {
    aiAbortRef.current = true;
    aiAbortControllerRef.current?.abort();
    setAiResults([]);
    setAiOverrides({});
    setAiDuplicateGroups([]);
    setAiModalVisible(false);
  }, []);

  const handleAiApplyAll = useCallback(async () => {
    setAiApplying(true);
    try {
      // Build updates: each photo gets its own category
      const updates = aiResults
        .filter(r => isApplicable(r, aiOverrides, aiPhotoMapRef.current))
        .map(r => ({
          photo_id: r.photo_id,
          category: resultCategory(r, aiOverrides),
        }));

      if (updates.length === 0) {
        message.info('No categories to apply.');
        setAiApplying(false);
        return;
      }

      // Single bulk API call instead of N individual calls
      const result = await waterMitigationService.photos.bulkSetCategories(updates);

      message.success(`Applied categories to ${result.applied} photos${result.failed > 0 ? ` (${result.failed} failed)` : ''}`);
      setAiModalVisible(false);

      // Refresh gallery
      queryClient.invalidateQueries({ queryKey: ['files', 'water-mitigation', jobId] });
      queryClient.invalidateQueries({ queryKey: ['files-infinite', 'water-mitigation', jobId] });
    } catch (error: any) {
      message.error(`Failed to apply: ${error.message}`);
    } finally {
      setAiApplying(false);
    }
  }, [aiResults, aiOverrides, jobId, queryClient]);

  // ─── Crew Upload Link handlers ───
  const fetchUploadLinks = useCallback(async () => {
    try {
      const res = await api.get(`/api/crew-upload/admin/links/water-mitigation/${jobId}`);
      setUploadLinks(res.data.items || []);
    } catch {
      // Endpoint may not exist yet
    }
  }, [jobId]);

  const handleCreateUploadLink = async () => {
    setCreatingLink(true);
    try {
      const res = await api.post('/api/crew-upload/admin/links', {
        context: 'water-mitigation',
        context_id: jobId,
        crew_name: linkCrewName || undefined,
        label: linkLabel || undefined,
        expires_in_days: 7,
      });
      const link = res.data;
      const url = `${window.location.origin}/upload/${link.token}`;
      setUploadLinks(prev => [{ ...link, upload_url: url }, ...prev]);
      setLinkCrewName('');
      setLinkLabel('');
      message.success('Upload link created');

      // Auto-copy to clipboard
      try {
        await navigator.clipboard.writeText(url);
        message.info('Link copied to clipboard');
      } catch {
        // Clipboard not available
      }
    } catch (err: any) {
      message.error(err?.response?.data?.detail || 'Failed to create link');
    } finally {
      setCreatingLink(false);
    }
  };

  const handleDeactivateLink = async (linkId: string) => {
    try {
      await api.put(`/api/crew-upload/admin/links/${linkId}/deactivate`);
      setUploadLinks(prev => prev.map(l => l.id === linkId ? { ...l, is_active: false } : l));
      message.success('Link deactivated');
    } catch {
      message.error('Failed to deactivate link');
    }
  };

  const handleCopyLink = async (token: string) => {
    const url = `${window.location.origin}/upload/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      message.success('Link copied!');
    } catch {
      // Fallback
      const input = document.createElement('input');
      input.value = url;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      message.success('Link copied!');
    }
  };

  // ── MagicPlan handlers ──────────────────────────────────
  const handleMagicPlanClick = async () => {
    setMpModalVisible(true);
    setMpSearching(true);
    setMpSyncResult(null);
    setMpSelectedProject(null);
    try {
      const result = await magicPlanService.searchProjects(jobId);
      setMpAutoMatch(result.auto_match || null);
      setMpCandidates(result.candidates || []);
      if (result.auto_match) {
        setMpSelectedProject(result.auto_match);
      }
    } catch (err: any) {
      message.error('Failed to search MagicPlan projects');
    } finally {
      setMpSearching(false);
    }
  };

  // The server does the work in the background, since a project's videos alone can
  // take many minutes, so the page can be left and come back to.
  const followMagicPlanSync = useCallback(() => {
    if (mpPollRef.current) clearTimeout(mpPollRef.current);
    const poll = async () => {
      try {
        const status = await magicPlanService.getSyncStatus(jobId);
        if (status.status === 'running') {
          setMpSyncing(true);
          setMpProgress(status.result ?? null);
          mpPollRef.current = setTimeout(poll, 2000);
          return;
        }
        setMpSyncing(false);
        setMpCancelling(false);
        setMpProgress(null);
        if (status.status === 'idle') return;

        const result = status.result ?? null;
        setMpSyncResult(result);
        setMpModalVisible(true);
        // Including a gallery that isn't showing: they don't refetch on mount
        queryClient.invalidateQueries({ queryKey: ['files-infinite', 'water-mitigation', jobId], refetchType: 'all' });
        if (status.status === 'failed') {
          message.error(status.message || 'MagicPlan sync failed');
        } else if (status.status === 'cancelled') {
          message.info('MagicPlan sync stopped');
        } else {
          message.success(
            `Synced ${result?.photos_synced ?? 0} photos and ${result?.videos_synced ?? 0} videos from MagicPlan`,
          );
        }
      } catch {
        mpPollRef.current = setTimeout(poll, 3000);
      }
    };
    poll();
  }, [jobId, queryClient]);

  // A sync may already be running: started earlier, or by someone else
  useEffect(() => {
    let stale = false;
    setMpSyncing(false);
    setMpProgress(null);
    magicPlanService.getSyncStatus(jobId)
      .then((status) => {
        if (!stale && status.status === 'running') followMagicPlanSync();
      })
      .catch(() => {
        // Nothing to show either way
      });
    return () => {
      stale = true;
      if (mpPollRef.current) clearTimeout(mpPollRef.current);
    };
  }, [jobId, followMagicPlanSync]);

  const handleMagicPlanSync = async () => {
    if (!mpSelectedProject) {
      message.error('Please select a MagicPlan project');
      return;
    }
    setMpSyncing(true);
    setMpProgress(null);
    try {
      await magicPlanService.syncPhotos(
        jobId,
        mpSelectedProject.project_id,
        mpSelectedProject.project_name
      );
      followMagicPlanSync();
    } catch (err: any) {
      setMpSyncing(false);
      message.error(err?.response?.data?.detail || 'MagicPlan sync failed');
    }
  };

  const handleMagicPlanCancel = async () => {
    setMpCancelling(true);
    try {
      await magicPlanService.cancelSync(jobId);
    } catch (err: any) {
      setMpCancelling(false);
      message.error(err?.response?.data?.detail || 'Failed to stop the sync');
    }
  };

  // Each file ends up as one of these, so together they're how far along it is
  const mpDone = mpProgress
    ? mpProgress.photos_synced + mpProgress.videos_synced + mpProgress.photos_skipped
      + mpProgress.photos_on_other_jobs + mpProgress.errors.length
    : 0;
  const mpTotal = mpProgress?.total_files ?? 0;

  return (
    <div className="wm-photos-tab" style={{
      height: isMobile ? 'auto' : 'calc(100vh - 180px)',
      minHeight: isMobile ? 'calc(100vh - 250px)' : undefined,
      display: 'flex',
      flexDirection: 'column',
      background: '#fff',
      overflow: 'hidden'
    }}>
      {/* Toolbar */}
      <div style={{
        padding: '0 0 10px',
        background: '#fff',
        borderBottom: '1px solid #e9e9e7',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
      }}>
        {/* Source filter — left side */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', flex: '1 1 auto' }}>
          {[
            { key: undefined, label: 'All' },
            { key: 'companycam', label: 'CompanyCam' },
            { key: 'magicplan', label: 'MagicPlan' },
            { key: 'manual_upload', label: 'Upload' },
          ].map(tab => (
            <Button
              key={tab.key || 'all'}
              type="text"
              size="small"
              aria-pressed={sourceFilter === tab.key}
              className={`ui-view-tab${sourceFilter === tab.key ? ' is-selected' : ''}`}
              onClick={() => setSourceFilter(tab.key)}
            >
              {tab.label}
            </Button>
          ))}
          <span aria-hidden="true" style={{ width: 1, alignSelf: 'stretch', margin: '4px 4px', background: '#e9e9e7' }} />
          {[
            { key: 'captured_date' as const, label: 'Newest', tip: 'Newest photos first, grouped by date' },
            { key: 'similarity' as const, label: 'Similar', tip: 'Look-alike photos side by side within each category, to spot duplicates' },
          ].map(tab => (
            <Tooltip key={tab.key} title={tab.tip}>
              <Button
                type="text"
                size="small"
                aria-pressed={photoSort === tab.key}
                className={`ui-view-tab${photoSort === tab.key ? ' is-selected' : ''}`}
                onClick={() => changePhotoSort(tab.key)}
              >
                {tab.label}
              </Button>
            </Tooltip>
          ))}
          {similarPrep && (
            <span style={{ alignSelf: 'center', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#73726e' }}>
              <Spin size="small" />
              Finding similar photos {similarPrep.done}/{similarPrep.total}
            </span>
          )}
          {currentProjectId && (
            <Tooltip title={`CompanyCam ID: ${currentProjectId}`}>
              <Pill tone="green" icon={<CheckCircleOutlined />} style={{ alignSelf: 'center' }}>Linked</Pill>
            </Tooltip>
          )}
        </div>

        {/* Actions — right side */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {/* Sync progress inline */}
          {importer.progress}
          {mpSyncing && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 12px', background: '#f6f3f9', borderRadius: 6, border: '1px solid #e2d9ec' }}>
              <SyncOutlined spin style={{ color: '#9065b0' }} />
              <Text style={{ fontSize: 12 }}>
                MagicPlan {mpTotal > 0 ? `${mpDone}/${mpTotal}` : '…'}
              </Text>
              <Button type="text" danger size="small" aria-label="Stop MagicPlan sync" icon={<CloseCircleOutlined />} onClick={handleMagicPlanCancel} loading={mpCancelling} style={{ padding: '0 4px' }} />
            </div>
          )}

          {/* Import dropdown — CompanyCam, MagicPlan, Upload Link */}
          <Dropdown
            menu={{
              items: [
                {
                  key: 'companycam',
                  icon: currentProjectId ? <SyncOutlined /> : <LinkOutlined />,
                  label: currentProjectId ? 'Sync CompanyCam' : 'Link CompanyCam',
                  onClick: () => importer.start(),
                  disabled: importer.isSyncing,
                },
                {
                  key: 'magicplan',
                  icon: <CloudDownloadOutlined />,
                  label: 'Sync MagicPlan',
                  onClick: handleMagicPlanClick,
                  disabled: mpSyncing,
                },
                { type: 'divider' as const },
                {
                  key: 'upload-link',
                  icon: <ShareAltOutlined />,
                  label: 'Crew Upload Link',
                  onClick: () => { setUploadLinkModalVisible(true); fetchUploadLinks(); },
                },
              ],
            }}
            trigger={['click']}
          >
            <Button size={isMobile ? 'small' : 'middle'} icon={<CloudDownloadOutlined />}>
              Import {!isMobile && <DownOutlined style={{ fontSize: 10 }} />}
            </Button>
          </Dropdown>

          {/* Tools dropdown — AI */}
          {aiTools && (
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'ai-uncategorized',
                    icon: <RobotOutlined />,
                    label: 'AI Classify (uncategorized)',
                    onClick: () => handleAiClassify('uncategorized'),
                    disabled: aiClassifying,
                  },
                  {
                    key: 'ai-old-days',
                    icon: <RobotOutlined />,
                    label: 'AI Classify (old Day 1–3 photos)',
                    onClick: () => handleAiClassify('old-days'),
                    disabled: aiClassifying,
                  },
                  {
                    key: 'ai-all',
                    icon: <ReloadOutlined />,
                    label: 'AI Classify (all photos)',
                    onClick: () => handleAiClassify('all'),
                    disabled: aiClassifying,
                  },
                  {
                    key: 'ai-results',
                    icon: <SearchOutlined />,
                    label: 'View AI Results',
                    onClick: handleAiLoadPrevious,
                  },
                ],
              }}
              trigger={['click']}
            >
              <Button size={isMobile ? 'small' : 'middle'} icon={<RobotOutlined />}>
                Tools {!isMobile && <DownOutlined style={{ fontSize: 10 }} />}
              </Button>
            </Dropdown>
          )}
        </div>
      </div>

      {/* Sync Status Bar - shows when sync was recently completed */}
      {importer.syncStatus.status === 'completed' && importer.syncStatus.synced_count !== undefined && (
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleOutlined />}
          message={
            <span>
              Sync completed! <strong>{importer.syncStatus.synced_count}</strong> new photos added
              {(importer.syncStatus.skipped_existing || 0) > 0 && (
                <span style={{ color: '#73726e', marginLeft: 8 }}>
                  ({importer.syncStatus.skipped_existing} skipped)
                </span>
              )}
            </span>
          }
          closable
          style={{ borderRadius: 0, border: 'none', borderBottom: '1px solid #d3e5d0' }}
        />
      )}

      {/* Pending Upload Queue - photos that failed to upload (network drop, etc.)
          and were saved locally so they aren't lost */}
      {pendingUploads.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={
            <span>
              <strong>{pendingUploads.length}</strong> photo(s) failed to upload and are saved on this device for retry.
            </span>
          }
          action={
            <Space>
              <Button size="small" onClick={handleDiscardPendingUploads} disabled={retryingPending}>
                Discard
              </Button>
              <Button type="primary" size="small" onClick={handleRetryPendingUploads} loading={retryingPending}>
                Retry Now
              </Button>
            </Space>
          }
          style={{ borderRadius: 0, borderLeft: 'none', borderRight: 'none', borderTop: 'none' }}
        />
      )}

      {/* Main Content Area */}
      <div style={{
        flex: 1,
        padding: '8px 0 0',
        overflow: 'hidden',
        background: '#fff'
      }}>
        <FileGallery
          context="water-mitigation"
          mode="upload"
          contextId={jobId}

          // Image-specific settings
          allowedTypes={MEDIA_ALLOWED_TYPES}
          fileCategory="image"

          // Full screen utilization
          height="100%"
          allowUpload={true}
          allowCategoryCreate={true}

          // Custom upload handler for Water Mitigation photos
          onUpload={handleUpload}
          onCategoryCreate={handleCategoryCreate}

          // Multi-select support
          allowMultiSelect={true}

          // Water mitigation specific categories
          categories={[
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
          ]}
          defaultViewMode="grid"
          allowViewModeChange={true}

          // Image-specific functionality
          showImagePreview={true}
          enableImageZoom={true}
          showImageInfo={true}
          allowBulkUpload={true}

          // Large image handling
          maxFileSize={20 * 1024 * 1024} // 20MB
          maxVideoFileSize={MAX_VIDEO_FILE_SIZE}
          maxFiles={500} // Water mitigation jobs can have many photos

          // UI customization for images
          gridColumns={{ xs: 2, sm: 3, md: 4, lg: 5, xl: 6 }}
          showThumbnails={true}
          enableLazyLoading={true}

          // Performance optimization: Enable infinite scroll
          enableInfiniteScroll={true}
          pageSize={20}  // Smaller initial load (20) for faster perceived performance, subsequent pages load 30

          // Upload configuration
          uploadConfig={{
            multiple: true,
            showUploadList: false,
            listType: 'picture-card',
            accept: MEDIA_ACCEPT
          }}

          // Date headers only make sense in date order; the Similar sort
          // keeps look-alike photos together across dates
          enableDateGrouping={photoSort === 'captured_date'}

          // Source filter (companycam, magicplan, manual_upload)
          sourceFilter={sourceFilter}

          sortBy={photoSort}

          // Enhanced styling
          className="wm-photo-gallery"

          // Bulk location tagging for the current selection - opens
          // WMBulkPhotoLocationModal (set many at once, or fix them one by one)
          renderBulkExtraAction={(selected, { compact, clearSelection }) => (
            <Button
              size={compact ? 'middle' : 'small'}
              icon={<EnvironmentOutlined />}
              onClick={() => {
                setBulkLocationPhotos(selected);
                bulkLocationClearRef.current = clearSelection;
              }}
              disabled={selected.length === 0}
              style={{ borderRadius: '6px', borderColor: '#667eea', color: '#667eea' }}
            >
              {compact ? 'Location' : 'Set Location'}
            </Button>
          )}

          // Per-photo location tag (Level + Room) - opens WMPhotoLocationModal
          renderCardExtraAction={(file) => (
            <Tooltip title={
              file.locationLevel || file.locationRoom
                ? `Location: ${[file.locationLevel, file.locationRoom].filter(Boolean).join(' - ')}`
                : 'Set Location'
            }>
              <EnvironmentOutlined onClick={() => setLocationModalFile(file)} />
            </Tooltip>
          )}
        />
      </div>

      <WMBulkPhotoLocationModal
        open={!!bulkLocationPhotos}
        photos={bulkLocationPhotos ?? []}
        levelOptions={levelOptions}
        roomSuggestions={roomSuggestions}
        onClose={() => setBulkLocationPhotos(null)}
        onSaved={() => {
          handleLocationSaved();
          bulkLocationClearRef.current?.();
        }}
      />

      <WMPhotoLocationModal
        open={!!locationModalFile}
        photoId={locationModalFile?.id ?? null}
        initialLevel={locationModalFile?.locationLevel}
        initialRoom={locationModalFile?.locationRoom}
        levelOptions={levelOptions}
        roomSuggestions={roomSuggestions}
        onClose={() => setLocationModalFile(null)}
        onSaved={handleLocationSaved}
      />

      {importer.modals}

      {/* Crew Upload Link Modal */}
      <Modal
        title="Crew Upload Links"
        open={uploadLinkModalVisible}
        onCancel={() => setUploadLinkModalVisible(false)}
        footer={null}
        width={520}
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          {/* Create new link */}
          <div style={{
            background: '#f7f7f5',
            borderRadius: 8,
            padding: 16,
            border: '1px solid #e9e9e7',
          }}>
            <Text strong style={{ display: 'block', marginBottom: 8 }}>New Upload Link</Text>
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              <Input
                placeholder="Crew name (optional)"
                value={linkCrewName}
                onChange={e => setLinkCrewName(e.target.value)}
                size="small"
              />
              <Input
                placeholder="Label - e.g. Kitchen photos (optional)"
                value={linkLabel}
                onChange={e => setLinkLabel(e.target.value)}
                size="small"
              />
              <Button
                type="primary"
                icon={<ShareAltOutlined />}
                onClick={handleCreateUploadLink}
                loading={creatingLink}
                block
              >
                Create Link (7 days)
              </Button>
            </Space>
          </div>

          {/* Existing links */}
          {uploadLinks.length > 0 && (
            <div>
              <Text strong style={{ display: 'block', marginBottom: 8 }}>Existing Links</Text>
              <List
                size="small"
                dataSource={uploadLinks}
                renderItem={(link: any) => {
                  const isExpired = new Date(link.expires_at) < new Date();
                  const isActive = link.is_active && !isExpired;
                  return (
                    <List.Item
                      style={{ padding: '8px 0' }}
                      actions={isActive ? [
                        <Tooltip title="Copy link" key="copy">
                          <Button
                            type="text"
                            size="small"
                            icon={<CopyOutlined />}
                            onClick={() => handleCopyLink(link.token)}
                          />
                        </Tooltip>,
                        <Button
                          type="text"
                          size="small"
                          danger
                          key="deactivate"
                          onClick={() => handleDeactivateLink(link.id)}
                        >
                          Deactivate
                        </Button>,
                      ] : undefined}
                    >
                      <List.Item.Meta
                        title={
                          <Space size={4}>
                            <span>{link.crew_name || link.label || 'Upload Link'}</span>
                            {isActive ? (
                              <Tag color="green" style={{ fontSize: 11 }}>Active</Tag>
                            ) : (
                              <Tag color="default" style={{ fontSize: 11 }}>
                                {isExpired ? 'Expired' : 'Inactive'}
                              </Tag>
                            )}
                          </Space>
                        }
                        description={
                          <span style={{ fontSize: 12 }}>
                            {link.upload_count || 0} files uploaded
                            {link.expires_at && ` · Expires ${new Date(link.expires_at).toLocaleDateString()}`}
                          </span>
                        }
                      />
                    </List.Item>
                  );
                }}
              />
            </div>
          )}
        </Space>
      </Modal>
      {/* AI Classification Results Modal */}
      <Modal
        title={
          <Space>
            <RobotOutlined style={{ color: '#9065b0' }} />
            <span>AI Photo Classification</span>
          </Space>
        }
        open={aiModalVisible}
        onCancel={() => {
          if (aiClassifying) {
            handleAiCancel();
          } else {
            setAiModalVisible(false);
          }
        }}
        width={960}
        footer={
          <Space>
            {aiClassifying ? (
              <>
                <Button onClick={handleAiStop}>
                  Stop
                </Button>
                <Button danger onClick={handleAiCancel}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <Button onClick={() => setAiModalVisible(false)} disabled={aiApplying}>
                  Close
                </Button>
                {aiResults.length > 0 && aiProgress.current < aiProgress.total && (
                  <Button
                    icon={<RobotOutlined />}
                    onClick={() => { handleAiClassify(aiScopeRef.current, true); }}
                  >
                    Resume ({aiProgress.total - aiProgress.current} remaining)
                  </Button>
                )}
                <Button
                  type="primary"
                  icon={<ThunderboltOutlined />}
                  onClick={handleAiApplyAll}
                  loading={aiApplying}
                  disabled={!aiResults.some(r => isApplicable(r, aiOverrides, aiPhotoMapRef.current))}
                >
                  Apply All ({aiResults.filter(r => isApplicable(r, aiOverrides, aiPhotoMapRef.current)).length} photos)
                </Button>
              </>
            )}
          </Space>
        }
      >
        {aiClassifying && (
          <div style={{ textAlign: 'center', padding: '20px 0' }}>
            <Spin size="large" />
            <div style={{ marginTop: 12 }}>
              <Text>Analyzing photos with AI...</Text>
              <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
                {aiProgress.current} / {aiProgress.total} photos
              </Text>
            </div>
          </div>
        )}

        {aiResults.length > 0 && (() => {
          const dupCount = aiDuplicateGroups.reduce((sum, g) => sum + g.photoIds.length, 0);
          const reviewCount = aiResults.filter(r => r.needs_review && !r.error).length;
          const leftToChoose = aiResults.filter(r => toChoose(r, aiOverrides)).length;
          const dupExtraCount = aiDuplicateGroups.reduce((sum, g) => sum + g.photoIds.length - 1, 0);

          return (
          <>
            <div style={{ marginBottom: 12, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {[
                { key: 'all' as const, label: `All (${aiResults.length})`, color: 'default' },
                { key: 'classified' as const, label: `Classified (${aiResults.filter(r => !r.error && !r.needs_review && r.category !== 'uncategorized').length})`, color: 'green' },
                ...(reviewCount > 0 ? [{ key: 'review' as const, label: `Needs review (${reviewCount})`, color: 'gold' }] : []),
                { key: 'uncategorized' as const, label: `Uncategorized (${aiResults.filter(r => r.category === 'uncategorized' && !r.needs_review && !r.error).length})`, color: 'orange' },
                ...(dupCount > 0 ? [{ key: 'duplicates' as const, label: `Duplicates (${dupCount})`, color: 'gold' }] : []),
                ...(aiResults.some(r => r.error) ? [{ key: 'error' as const, label: `Failed (${aiResults.filter(r => r.error).length})`, color: 'red' }] : []),
              ].map(f => (
                <Tag
                  key={f.key}
                  color={f.color}
                  style={{
                    cursor: 'pointer',
                    border: aiFilter === f.key ? '2px solid #1f74c9' : undefined,
                    fontWeight: aiFilter === f.key ? 600 : undefined,
                  }}
                  onClick={() => { setAiFilter(f.key); setAiPage(1); }}
                >
                  {f.label}
                </Tag>
              ))}
              {/* Detect Duplicates button */}
              {aiDuplicateGroups.length === 0 && !aiDetectingDuplicates && (
                <Button
                  size="small"
                  icon={<SearchOutlined />}
                  style={{ marginLeft: 'auto' }}
                  onClick={async () => {
                    setAiDetectingDuplicates(true);
                    try {
                      const result = await waterMitigationService.photos.detectDuplicates(jobId);
                      if (result.groups.length === 0) {
                        message.info('No duplicate photos detected.');
                      } else {
                        const groups: DuplicateGroup[] = result.groups.map(g => ({
                          bestPhotoId: g.best_photo_id,
                          photoIds: g.photos.map(p => p.photo_id),
                        }));
                        setAiDuplicateGroups(groups);
                        // Also build photoMap entries for duplicates not already in results
                        const baseURL = api.defaults.baseURL || '';
                        for (const g of result.groups) {
                          for (const p of g.photos) {
                            if (!aiPhotoMapRef.current[p.photo_id]) {
                              aiPhotoMapRef.current[p.photo_id] = {
                                id: p.photo_id,
                                file_name: p.file_name,
                                category: p.category,
                                _thumbUrl: `${baseURL}/api/water-mitigation/photos/${p.photo_id}/preview?size=web`,
                              };
                            }
                          }
                        }
                        message.success(`Found ${result.total_duplicates} duplicate photos in ${result.groups.length} groups.`);
                        setAiFilter('duplicates');
                        setAiPage(1);
                      }
                    } catch (err: any) {
                      message.error(`Duplicate detection failed: ${err?.response?.data?.detail || err.message}`);
                    } finally {
                      setAiDetectingDuplicates(false);
                    }
                  }}
                >
                  Detect Duplicates
                </Button>
              )}
              {aiDetectingDuplicates && (
                <span style={{ marginLeft: 'auto', fontSize: 12, color: '#73726e' }}>
                  <Spin size="small" /> Analyzing images...
                </span>
              )}
              {dupExtraCount > 0 && aiFilter === 'duplicates' && (
                <Button
                  size="small"
                  type="primary"
                  style={{ background: '#cb912f', borderColor: '#cb912f', marginLeft: aiDuplicateGroups.length > 0 ? 'auto' : undefined }}
                  onClick={() => {
                    const newOverrides = { ...aiOverrides };
                    for (const g of aiDuplicateGroups) {
                      for (const id of g.photoIds) {
                        if (id !== g.bestPhotoId) {
                          newOverrides[id] = 'uncategorized';
                        }
                      }
                    }
                    setAiOverrides(newOverrides);
                    message.success(`Marked ${dupExtraCount} duplicate photos as uncategorized. Review and click "Apply All" to confirm.`);
                  }}
                >
                  Auto-remove {dupExtraCount} duplicates (keep best)
                </Button>
              )}
            </div>

            {!aiClassifying && leftToChoose > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message={`${leftToChoose} meter ${leftToChoose === 1 ? 'photo needs' : 'photos need'} you to choose the category`}
                description="The display couldn't be read for certain, or shots of the same spot show different readings. Apply All leaves these as they are until you choose."
                action={aiFilter !== 'review' && (
                  <Button size="small" onClick={() => { setAiFilter('review'); setAiPage(1); }}>Show them</Button>
                )}
              />
            )}

            <AiResultsGrid
              results={aiResults}
              filter={aiFilter}
              page={aiPage}
              onPageChange={setAiPage}
              photoMap={aiPhotoMapRef.current}
              overrides={aiOverrides}
              onOverride={(photoId, val) => setAiOverrides(prev => ({ ...prev, [photoId]: val }))}
              duplicateGroups={aiDuplicateGroups}
            />
          </>
          );
        })()}

        {!aiClassifying && aiResults.length === 0 && (
          <Alert
            type="info"
            message="No photos to classify"
          />
        )}
      </Modal>

      {/* MagicPlan Sync Modal */}
      <Modal
        title={
          <Space>
            <CloudDownloadOutlined style={{ color: '#9065b0' }} />
            <span>Sync from MagicPlan</span>
          </Space>
        }
        open={mpModalVisible}
        onCancel={() => { setMpModalVisible(false); setMpSyncResult(null); }}
        footer={mpSyncResult ? [
          <Button key="close" onClick={() => { setMpModalVisible(false); setMpSyncResult(null); }}>
            Close
          </Button>
        ] : mpSyncing ? [
          <Button key="stop" danger loading={mpCancelling} onClick={handleMagicPlanCancel}>
            Stop
          </Button>,
          <Button key="background" type="primary" onClick={() => setMpModalVisible(false)}>
            Keep going in the background
          </Button>
        ] : [
          <Button key="cancel" onClick={() => setMpModalVisible(false)}>
            Cancel
          </Button>,
          <Button
            key="sync"
            type="primary"
            loading={mpSyncing}
            disabled={!mpSelectedProject}
            onClick={handleMagicPlanSync}
            style={{ background: '#9065b0', borderColor: '#9065b0' }}
          >
            Sync Photos and Videos
          </Button>
        ]}
        width={600}
      >
        {mpSyncResult ? (
          <Alert
            type={mpSyncResult.success ? 'success' : 'error'}
            message={mpSyncResult.cancelled ? 'Sync Stopped' : mpSyncResult.success ? 'Sync Complete' : 'Sync Failed'}
            description={
              <div>
                <div>Photos synced: <strong>{mpSyncResult.photos_synced}</strong></div>
                <div>Videos synced: <strong>{mpSyncResult.videos_synced}</strong></div>
                <div>Skipped (already here): <strong>{mpSyncResult.photos_skipped}</strong></div>
                {mpSyncResult.photos_on_other_jobs > 0 && (
                  <div>Skipped (already on another job): <strong>{mpSyncResult.photos_on_other_jobs}</strong></div>
                )}
                {mpSyncResult.errors.length > 0 && (
                  <div style={{ marginTop: 8, color: '#d44c47' }}>
                    Errors: {mpSyncResult.errors.slice(0, 3).join(', ')}
                  </div>
                )}
              </div>
            }
          />
        ) : mpSyncing ? (
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            <Text>
              {mpTotal > 0
                ? `Importing from MagicPlan: ${mpDone} of ${mpTotal} photos and videos`
                : 'Reading the MagicPlan project...'}
            </Text>
            <Progress percent={mpTotal > 0 ? Math.round((mpDone / mpTotal) * 100) : 0} status="active" />
            <Text type="secondary" style={{ fontSize: 12 }}>
              Videos take a while. You can leave this running and keep working.
            </Text>
          </Space>
        ) : mpSearching ? (
          <div style={{ textAlign: 'center', padding: '40px 0' }}>
            <Spin size="large" />
            <div style={{ marginTop: 12 }}>
              <Text>Searching MagicPlan projects...</Text>
            </div>
          </div>
        ) : (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            {mpAutoMatch && (
              <Alert
                type="success"
                message="Auto-matched project found"
                description={
                  <div>
                    <strong>{mpAutoMatch.project_name}</strong>
                    {mpAutoMatch.address && <div style={{ color: '#666' }}>{mpAutoMatch.address}</div>}
                    <Tag color="green" style={{ marginTop: 4 }}>
                      {Math.round(mpAutoMatch.match_score * 100)}% match
                    </Tag>
                  </div>
                }
                style={{ cursor: 'pointer', border: mpSelectedProject?.project_id === mpAutoMatch.project_id ? '2px solid #448361' : undefined }}
                onClick={() => setMpSelectedProject(mpAutoMatch)}
              />
            )}

            {mpCandidates.length > 0 && (
              <div>
                <Text strong style={{ marginBottom: 8, display: 'block' }}>
                  {mpAutoMatch ? 'Other candidates:' : 'Select a MagicPlan project:'}
                </Text>
                <List
                  size="small"
                  dataSource={mpCandidates.filter(c => c.project_id !== mpAutoMatch?.project_id).slice(0, 10)}
                  renderItem={(item) => (
                    <List.Item
                      style={{
                        cursor: 'pointer',
                        background: mpSelectedProject?.project_id === item.project_id ? '#eef5fa' : undefined,
                        borderLeft: mpSelectedProject?.project_id === item.project_id ? '3px solid #1f74c9' : '3px solid transparent',
                        paddingLeft: 12,
                      }}
                      onClick={() => setMpSelectedProject(item)}
                    >
                      <List.Item.Meta
                        title={item.project_name}
                        description={
                          <Space size={4}>
                            {item.address && <Text type="secondary" style={{ fontSize: 12 }}>{item.address}</Text>}
                            <Tag color="blue" style={{ fontSize: 10 }}>
                              {Math.round(item.match_score * 100)}%
                            </Tag>
                          </Space>
                        }
                      />
                    </List.Item>
                  )}
                />
              </div>
            )}

            {mpCandidates.length === 0 && !mpAutoMatch && (
              <Alert
                type="warning"
                message="No matching projects found"
                description="No MagicPlan projects match this job's address. Make sure you have projects in MagicPlan."
              />
            )}
          </Space>
        )}
      </Modal>
    </div>
  );
};

export default WaterMitigationPhotosTab;
