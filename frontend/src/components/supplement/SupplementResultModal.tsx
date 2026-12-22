/**
 * Record what the carrier answered on a supplement. One answer covers one bid
 * item or several, with an amount each or one amount for them together; its
 * document is a revision of the carrier's estimate, a PDF of its own, or none.
 */

import React, { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, DatePicker, Input, InputNumber, Modal, Segmented, Select, Upload, message } from 'antd';
import { FilePdfOutlined, LoadingOutlined, UploadOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { humanize, useSheetModal } from '../common/ui';
import { fileService } from '../../services/fileService';
import { supplementService } from '../../services/supplementService';
import { bidItemName, formatCurrency } from './supplementUi';
import type { ResultOutcome, SupplementRequest, SupplementResult } from '../../types/supplement';
import type { ClaimNegotiation } from '../../types/client';

type EstimateVersion = ClaimNegotiation & { file_download_id?: string | null };

interface Props {
  open: boolean;
  supplement: SupplementRequest;
  versions: EstimateVersion[];
  /** The result being edited; none for a new one */
  editing: SupplementResult | null;
  /** Bid items a new result starts with */
  startWith?: string[];
  onClose: () => void;
  onSaved: () => void;
  onVersionsChanged: () => void;
}

interface Line {
  /** '' for a supplement without bid items, answered as a whole */
  id: string;
  name: string;
  requested: number;
  covered: boolean;
  outcome: ResultOutcome;
  amount: number | null;
}

/** A PDF uploaded here, and the totals when it reads as a carrier's estimate */
interface UploadedPdf {
  fileId: string;
  name: string;
  estimate: { totals: Record<string, number>; sections?: any[] } | null;
}

const OUTCOMES: { value: ResultOutcome; label: string }[] = [
  { value: 'approved', label: 'Approved' },
  { value: 'denied', label: 'Denied' },
  { value: 'revision_needed', label: 'Revision needed' },
];

export const moneyInput = {
  min: 0,
  step: 0.01,
  precision: 2,
  prefix: '$',
  formatter: (v?: number | string) => `${v ?? ''}`.replace(/\B(?<!\.\d*)(?=(\d{3})+(?!\d))/g, ','),
  parser: (v?: string) => (v?.replace(/[,$]/g, '') ?? '') as unknown as number,
};

const startingLines = (supplement: SupplementRequest, editing: SupplementResult | null, startWith: string[]): Line[] => {
  const answered = new Map((editing?.lines || []).map(l => [l.bid_item_id || '', l]));
  // The Xactimate total has the "In Xact" items in it; they count as their own
  const inside = supplement.bid_items
    .filter(i => i.included_in_xactimate && i.estimate_type !== 'xactimate')
    .reduce((sum, i) => sum + (i.custom_amount || 0), 0);
  const targets = supplement.bid_items.length > 0
    ? supplement.bid_items.map(i => ({
      id: i.id,
      name: bidItemName(i),
      amount: i.estimate_type === 'xactimate' ? Math.max((i.custom_amount || 0) - inside, 0) : i.custom_amount || 0,
    }))
    : [{
      id: '', name: 'Whole supplement',
      amount: supplement.request_type === 'estimate_request' ? supplement.our_estimate_amount : supplement.supplement_amount,
    }];
  return targets.map(t => {
    const line = answered.get(t.id);
    return {
      id: t.id,
      name: t.name,
      requested: line?.requested_amount ?? t.amount,
      covered: !!line || targets.length === 1 || (!editing && startWith.includes(t.id)),
      outcome: line?.outcome || 'approved',
      amount: line?.outcome === 'approved' ? line.approved_amount ?? null : null,
    };
  });
};

const SupplementResultModal: React.FC<Props> = ({
  open, supplement, versions, editing, startWith, onClose, onSaved, onVersionsChanged,
}) => {
  const { isPhone, sheetProps } = useSheetModal('tall');
  const size = isPhone ? 'large' : 'middle';

  const [lines, setLines] = useState<Line[]>([]);
  const [together, setTogether] = useState(false);
  const [bundled, setBundled] = useState<number | null>(null);
  const [day, setDay] = useState<Dayjs>(dayjs());
  const [from, setFrom] = useState('');
  const [notes, setNotes] = useState('');
  const [revisionId, setRevisionId] = useState<string | undefined>();
  const [pdf, setPdf] = useState<UploadedPdf | null>(null);
  const [saveRevision, setSaveRevision] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Each time it opens, not when the supplement is read again behind it
  useEffect(() => {
    if (!open) return;
    setLines(startingLines(supplement, editing, startWith || []));
    setTogether(editing?.bundled_amount != null);
    setBundled(editing?.bundled_amount ?? null);
    setDay(editing ? dayjs(editing.result_date) : dayjs());
    setFrom(editing?.received_from ?? '');
    setNotes(editing?.notes ?? '');
    setRevisionId(editing?.negotiation_id ?? undefined);
    setPdf(editing?.document_file_id
      ? { fileId: editing.document_file_id, name: editing.document_file_name || 'PDF', estimate: null }
      : null);
    setSaveRevision(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const covered = lines.filter(l => l.covered);
  const approvedLines = covered.filter(l => l.outcome === 'approved');
  const canBundle = approvedLines.length > 1;
  const oneAmount = canBundle && together;
  const setLine = (id: string, change: Partial<Line>) =>
    setLines(ls => ls.map(l => (l.id === id ? { ...l, ...change } : l)));

  const cover = (id: string, on: boolean) => {
    const item = supplement.bid_items.find(i => i.id === id);
    if (!on || item?.estimate_type !== 'xactimate') {
      setLine(id, { covered: on });
      return;
    }
    // The "In Xact" items are inside its total, so they are answered with it unless they already were
    const waiting = new Set((supplement.review?.rows || [])
      .filter(r => r.outcome === 'pending').flatMap(r => r.items.map(i => i.bid_item_id)));
    const inside = supplement.bid_items
      .filter(i => i.included_in_xactimate && i.estimate_type !== 'xactimate' && waiting.has(i.id)).map(i => i.id);
    setLines(ls => ls.map(l => (l.id === id || inside.includes(l.id) ? { ...l, covered: true } : l)));
    if (inside.length > 0) setTogether(true);
  };

  const revision = versions.find(v => v.id === revisionId);
  const documentRcv = revision?.rcv_amount || pdf?.estimate?.totals.rcv_amount || 0;
  const useRcv = () => {
    if (oneAmount) setBundled(documentRcv);
    else if (approvedLines.length === 1) setLine(approvedLines[0].id, { amount: documentRcv });
  };

  const uploadPdf = async (file: File) => {
    if (file.type !== 'application/pdf') {
      message.error('PDF only');
      return;
    }
    setUploading(true);
    try {
      const [stored] = await fileService.uploadFiles([file], 'supplement', supplement.id, 'review_result');
      let estimate: UploadedPdf['estimate'] = null;
      try {
        const read = await supplementService.extractInsuranceEstimatePdf(stored.id);
        if (read.success && read.totals) estimate = { totals: read.totals, sections: read.sections };
      } catch {
        // A letter or an email has no estimate summary; the amounts are typed in
      }
      setPdf({ fileId: stored.id, name: file.name, estimate });
      setSaveRevision(!!estimate);
      setRevisionId(undefined);
    } catch {
      message.error('Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (covered.length === 0) {
      setError('Pick the bid items this result covers.');
      return;
    }
    const missing = oneAmount ? null : approvedLines.find(l => !l.amount);
    if (missing || (oneAmount && !bundled)) {
      setError(missing
        ? `Enter the approved amount for ${missing.name}, or mark it denied.`
        : 'Enter the approved amount.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      let negotiationId = revisionId;
      if (!negotiationId && pdf?.estimate && saveRevision) {
        const { totals, sections } = pdf.estimate;
        const made = await supplementService.uploadInsuranceEstimate(supplement.claim_id, {
          revision_type: 'supplement',
          rcv_amount: totals.rcv_amount || 0,
          acv_amount: totals.acv_amount || 0,
          depreciation_amount: totals.depreciation_amount || 0,
          deductible: totals.deductible || 0,
          date_received: day.format('YYYY-MM-DD'),
          received_from: from.trim() || undefined,
          file_id: pdf.fileId,
          sections_data: sections?.length ? sections : undefined,
        });
        negotiationId = made.id;
        // Saving again after an error must not add the revision twice
        setRevisionId(made.id);
        onVersionsChanged();
      }
      await supplementService.saveResult(supplement.id, {
        result_date: day.format('YYYY-MM-DD'),
        received_from: from,
        notes,
        bundled_amount: oneAmount ? bundled : null,
        lines: covered.map(l => ({
          bid_item_id: l.id || null,
          outcome: l.outcome,
          approved_amount: l.outcome === 'approved' && !oneAmount ? l.amount : null,
        })),
        negotiation_id: negotiationId || null,
        document_file_id: negotiationId ? null : pdf?.fileId || null,
        document_file_name: negotiationId ? null : pdf?.name || null,
      }, editing?.id);
      message.success('Result saved');
      onSaved();
      onClose();
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      setError(typeof detail === 'string' ? detail : 'Could not save the result.');
    } finally {
      setSaving(false);
    }
  };

  const several = lines.length > 1;
  const allCovered = covered.length === lines.length;

  return (
    <Modal
      title={editing ? 'Edit Result' : 'Add Result'}
      open={open}
      width={680}
      className="sup-modal"
      onCancel={onClose}
      onOk={save}
      okText="Save Result"
      okButtonProps={{ disabled: uploading }}
      confirmLoading={saving}
      {...sheetProps}
    >
      <div className="sup-result-form">
        <div>
          <div className="sup-result-lines-head">
            <span className="sup-result-label">{several ? 'What was answered' : 'Answer'}</span>
            {several && (
              <Checkbox
                checked={allCovered}
                indeterminate={covered.length > 0 && !allCovered}
                onChange={e => setLines(ls => ls.map(l => ({ ...l, covered: e.target.checked })))}
              >
                All items
              </Checkbox>
            )}
          </div>
          {lines.map(line => (
            <div key={line.id} className={`sup-result-line${line.covered ? ' is-covered' : ''}`}>
              <div className="sup-result-line-name">
                {several ? (
                  <Checkbox checked={line.covered} onChange={e => cover(line.id, e.target.checked)}>{line.name}</Checkbox>
                ) : <span>{line.name}</span>}
                <span className="sup-muted sup-money">Sent {formatCurrency(line.requested)}</span>
              </div>
              {line.covered && (
                <div className="sup-result-line-answer">
                  <Select
                    size={size}
                    value={line.outcome}
                    onChange={outcome => setLine(line.id, { outcome })}
                    options={OUTCOMES}
                    aria-label={`Answer for ${line.name}`}
                  />
                  {line.outcome === 'approved' && !oneAmount && (
                    <InputNumber
                      {...moneyInput}
                      size={size}
                      value={line.amount}
                      onChange={amount => setLine(line.id, { amount: amount as number | null })}
                      placeholder="Approved"
                      aria-label={`Approved amount for ${line.name}`}
                    />
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {canBundle && (
          <div className="sup-result-bundle">
            <Segmented
              value={together ? 'one' : 'each'}
              onChange={v => setTogether(v === 'one')}
              options={[
                { value: 'each', label: 'Amount per item' },
                { value: 'one', label: 'One amount for all' },
              ]}
            />
            {together && (
              <InputNumber
                {...moneyInput}
                size={size}
                value={bundled}
                onChange={v => setBundled(v as number | null)}
                placeholder="Approved"
                aria-label={`Approved amount for the ${approvedLines.length} items together`}
              />
            )}
          </div>
        )}
        <p className="sup-result-hint">
          Enter the total approved for the item, not only what was added since an earlier answer.
        </p>

        <div className="sup-result-pair">
          <label className="sup-result-field">
            <span className="sup-result-label">Date received</span>
            <DatePicker value={day} onChange={d => d && setDay(d)} format="MM/DD/YYYY" allowClear={false}
              size={size} inputReadOnly={isPhone} />
          </label>
          <label className="sup-result-field">
            <span className="sup-result-label">Received from</span>
            <Input value={from} onChange={e => setFrom(e.target.value)} placeholder="Adjuster or PA name" size={size} />
          </label>
        </div>

        <div className="sup-result-field">
          <span className="sup-result-label">Document (optional)</span>
          {pdf && !revisionId ? (
            <div className="sup-result-file">
              <FilePdfOutlined className="sup-pdf-icon" aria-hidden="true" />
              <span className="sup-result-file-name">{pdf.name}</span>
              <Button type="text" size="small" onClick={() => { setPdf(null); setSaveRevision(false); }}>Remove</Button>
            </div>
          ) : (
            <div className="sup-result-document">
              <Select
                size={size}
                allowClear
                value={revisionId}
                onChange={v => { setRevisionId(v); setPdf(null); }}
                placeholder={versions.length > 0 ? 'Pick an insurance estimate on this claim' : 'No insurance estimates on this claim'}
                disabled={versions.length === 0}
                aria-label="Insurance estimate the answer came with"
                options={versions.map(v => ({
                  value: v.id,
                  label: `Rev #${v.revision_number} ${humanize(v.revision_type || 'initial')} · RCV ${formatCurrency(v.rcv_amount)}`,
                }))}
              />
              <Upload accept=".pdf" maxCount={1} showUploadList={false} disabled={uploading}
                beforeUpload={file => { uploadPdf(file as unknown as File); return false; }}>
                <Button size={size} icon={uploading ? <LoadingOutlined /> : <UploadOutlined />} disabled={uploading}>
                  {uploading ? 'Reading...' : 'Upload PDF'}
                </Button>
              </Upload>
            </div>
          )}
          {pdf?.estimate && !revisionId && (
            <Checkbox checked={saveRevision} onChange={e => setSaveRevision(e.target.checked)}>
              Also add it to Insurance Company Estimates as a new revision
            </Checkbox>
          )}
          {documentRcv > 0 && approvedLines.length > 0 && (oneAmount || approvedLines.length === 1) && (
            <Button type="link" size="small" className="sup-result-rcv" onClick={useRcv}>
              Use its RCV as the approved amount: {formatCurrency(documentRcv)}
            </Button>
          )}
        </div>

        <label className="sup-result-field">
          <span className="sup-result-label">Notes</span>
          <Input.TextArea rows={2} value={notes} onChange={e => setNotes(e.target.value)}
            placeholder="What was cut or asked for" />
        </label>

        {error && <Alert type="error" showIcon message={error} />}
      </div>
    </Modal>
  );
};

export default SupplementResultModal;
