/**
 * Make the project's invoice from the carrier's estimate
 * (rebuild/estimate_invoice.py): one line per room (a closet is part of its
 * bedroom; rooms with the same work share one) at what the estimate prices
 * it, the deductible, prior payments and ACV payment as already received,
 * dated the day the work was completed. It is a real invoice (Invoices) and
 * its PDF becomes the project's Invoice document. It can be made from the
 * amounts a supplement was approved at too (a carrier doesn't always send a
 * new PDF): a line per approved bid item, up to the final approved amount.
 */

import React, { useEffect, useState } from 'react';
import { Alert, DatePicker, Modal, Select, Skeleton, message } from 'antd';
import { SwapOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { humanize, useSheetModal } from '../common/ui';
import { rebuildService } from '../../services/rebuildService';
import { formatCurrency } from './rebuildUi';
import type { RebuildCompletionDoc, RebuildInvoicePreview, RebuildProject } from '../../types/rebuild';
import type { ClaimNegotiation } from '../../types/client';
import type { SupplementRequest } from '../../types/supplement';

type EstimateVersion = ClaimNegotiation & { file_download_id?: string | null };

interface Props {
  open: boolean;
  project: RebuildProject;
  versions: EstimateVersion[];
  latestEstimate: EstimateVersion | null;
  /** The claim's supplement with a final approved amount, if there is one */
  approvedSupplement: SupplementRequest | null;
  onClose: () => void;
  onSuccess: (doc: RebuildCompletionDoc) => void;
}

const revisionLabel = (v: EstimateVersion) =>
  [`Rev #${v.revision_number}`, humanize(v.revision_type || 'initial'), v.estimate_category && humanize(v.estimate_category)]
    .filter(Boolean)
    .join(' · ');

const APPROVED = 'approved-supplement';

const RebuildInvoiceFromEstimate: React.FC<Props> = ({
  open, project, versions, latestEstimate, approvedSupplement, onClose, onSuccess,
}) => {
  const { isPhone, sheetProps } = useSheetModal('tall');
  const withPdf = versions.filter(v => v.file_download_id);

  const finalAmount = approvedSupplement?.final_approved_amount || 0;
  // The approved amounts when the carrier's latest PDF doesn't come to them, or there is none
  const startAt = approvedSupplement && (!latestEstimate || Math.abs(latestEstimate.rcv_amount - finalAmount) >= 1)
    ? APPROVED : latestEstimate?.id;

  /** A revision's id, or APPROVED */
  const [sourceId, setSourceId] = useState<string | undefined>();
  const [completion, setCompletion] = useState<Dayjs | null>(null);
  const [preview, setPreview] = useState<RebuildInvoicePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Each time it opens: what the claim settled on, and the completion date the project has
  useEffect(() => {
    if (!open) return;
    setSourceId(startAt);
    setCompletion(project.actual_completion ? dayjs(project.actual_completion) : null);
    setPreview(null);
    setError(null);
  }, [open, startAt, project.actual_completion]);

  const supplementId = sourceId === APPROVED ? approvedSupplement?.id : undefined;

  useEffect(() => {
    if (!open || !sourceId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    rebuildService.previewInvoice(project.id, supplementId ? { supplement_id: supplementId } : { negotiation_id: sourceId })
      .then(p => { if (!cancelled) setPreview(p); })
      .catch((err: any) => {
        if (!cancelled) {
          setPreview(null);
          setError(err?.response?.data?.detail || supplementId ? 'Could not read the approved amounts' : 'Could not read the estimate PDF');
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, sourceId, supplementId, project.id]);

  const create = async () => {
    if (!completion) {
      message.warning('Pick the date the work was completed');
      return;
    }
    setCreating(true);
    try {
      const doc = await rebuildService.createInvoice(
        project.id, completion.format('YYYY-MM-DD'),
        supplementId ? { supplement_id: supplementId } : { negotiation_id: sourceId },
      );
      message.success(`${doc.title} made and added to the completion documents`);
      onSuccess(doc);
      onClose();
    } catch (err: any) {
      message.error(err?.response?.data?.detail || 'Could not make the invoice');
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      title={supplementId ? 'Invoice from the approved supplement' : 'Invoice from the insurance estimate'}
      open={open}
      width={720}
      onCancel={onClose}
      onOk={create}
      okText="Make invoice"
      okButtonProps={{ disabled: !preview || !completion || loading }}
      confirmLoading={creating}
      destroyOnClose
      {...sheetProps}
    >
      <div className="rb-inv">
        <div className="rb-inv-fields">
          <label className="rb-inv-field">
            <span className="rb-inv-label">Made from</span>
            <Select
              value={sourceId}
              onChange={setSourceId}
              options={[...(approvedSupplement ? [{
                value: APPROVED,
                label: `Approved supplement · ${formatCurrency(finalAmount)}`,
              }] : []), ...withPdf.map(v => ({
                value: v.id,
                label: `${revisionLabel(v)}${v.id === latestEstimate?.id ? ' (latest)' : ''}`,
              }))]}
              suffixIcon={<SwapOutlined />}
              popupMatchSelectWidth={false}
              size={isPhone ? 'large' : 'middle'}
              aria-label="Estimate to bill from"
            />
          </label>
          <label className="rb-inv-field">
            <span className="rb-inv-label">Work completed (invoice date)</span>
            <DatePicker
              value={completion}
              onChange={setCompletion}
              format="MMM D, YYYY"
              allowClear={false}
              placeholder="Pick the day"
              size={isPhone ? 'large' : 'middle'}
              status={completion ? undefined : 'warning'}
              aria-label="Work completed"
              inputReadOnly={isPhone}
            />
          </label>
        </div>

        {loading && <Skeleton active title={false} paragraph={{ rows: 5 }} />}
        {!loading && error && <Alert type="error" showIcon message={error} />}
        {!loading && preview && (
          <>
            {approvedSupplement && !supplementId && Math.abs(preview.total - finalAmount) >= 1 && (
              <Alert type="warning" showIcon
                message={`This estimate comes to ${formatCurrency(preview.total)}, but the supplement's final approved amount is ${formatCurrency(finalAmount)}.`} />
            )}
            {preview.warnings.map(w => <Alert key={w} type="warning" showIcon message={w} />)}
            <table className="rb-inv-table">
              <tbody>
                {preview.lines.map((line, i) => (
                  <tr key={`${line.name}-${i}`}>
                    <td>
                      <span className="rb-inv-room">{line.name}</span>
                      {line.description && <span className="rb-inv-scope">{line.description}</span>}
                    </td>
                    <td className="rb-num">{formatCurrency(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="rb-inv-total">
                  <td>{supplementId ? 'Total approved' : 'Total (RCV)'}</td>
                  <td className="rb-num">{formatCurrency(preview.total)}</td>
                </tr>
                {preview.payments.map(p => (
                  <tr key={p.label} className="rb-inv-paid">
                    <td>{p.label}</td>
                    <td className="rb-num">−{formatCurrency(p.amount)}</td>
                  </tr>
                ))}
                <tr className="rb-inv-balance">
                  <td>Balance due</td>
                  <td className="rb-num">{formatCurrency(preview.balance_due)}</td>
                </tr>
              </tfoot>
            </table>
            <p className="rb-inv-note">
              Made on the Invoices page under the claim's reconstruction company, dated{' '}
              {completion ? completion.format('MMM D, YYYY') : 'the day the work was completed'} and due{' '}
              {completion ? completion.add(14, 'day').format('MMM D, YYYY') : 'two weeks later'}; the completion
              date is saved on the project too. Edit it there, then print its PDF again from the document's menu.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
};

export default RebuildInvoiceFromEstimate;
