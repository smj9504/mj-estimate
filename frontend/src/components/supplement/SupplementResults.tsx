/**
 * What the carrier answered: the amount sent against the amount approved per
 * bid item (or per group answered in one figure), every answer as it came in,
 * and the final approved amount the job is built and invoiced on.
 */

import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, Checkbox, InputNumber, Modal, message } from 'antd';
import { DeleteOutlined, EditOutlined, FilePdfOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { Pill, useSheetModal } from '../common/ui';
import { useAuth } from '../../contexts/AuthContext';
import { fileService } from '../../services/fileService';
import { supplementService } from '../../services/supplementService';
import SupplementResultModal, { moneyInput } from './SupplementResultModal';
import {
  ReviewOutcomePill, bidItemName, formatCurrency, formatSignedCurrency, resultLineAnswer, reviewRowName,
} from './supplementUi';
import type { SupplementRequest, SupplementResult, SupplementReviewRow } from '../../types/supplement';
import type { ClaimNegotiation } from '../../types/client';

type EstimateVersion = ClaimNegotiation & { file_download_id?: string | null };

interface Props {
  supplement: SupplementRequest;
  versions: EstimateVersion[];
  /** Public adjusters see the answers but don't record them */
  readOnly: boolean;
  onChanged: () => void;
  onVersionsChanged: () => void;
}

const errorText = (err: any, fallback: string) => {
  const detail = err?.response?.data?.detail;
  return typeof detail === 'string' ? detail : fallback;
};

const Difference: React.FC<{ value: number }> = ({ value }) => (
  <span className={value > 0 ? 'sup-diff-up' : value < 0 ? 'sup-diff-down' : 'sup-money'}>
    {value === 0 ? formatCurrency(0) : formatSignedCurrency(value)}
  </span>
);

const SupplementResults: React.FC<Props> = ({ supplement, versions, readOnly, onChanged, onVersionsChanged }) => {
  const { canAccessPath } = useAuth();
  const { sheetProps } = useSheetModal();
  const [resultOpen, setResultOpen] = useState(false);
  const [editing, setEditing] = useState<SupplementResult | null>(null);
  const [startWith, setStartWith] = useState<string[]>([]);
  const [finalOpen, setFinalOpen] = useState(false);
  const [finalAmount, setFinalAmount] = useState<number | null>(null);
  const [updateRebuild, setUpdateRebuild] = useState(true);
  const [finalError, setFinalError] = useState<string | null>(null);
  const [savingFinal, setSavingFinal] = useState(false);

  const results = supplement.results || [];
  const review = supplement.review;
  const rows = review?.rows || [];
  const sent = !!supplement.submitted_date || !['identified', 'in_progress'].includes(supplement.status);
  const approvedTotal = review?.approved_total ?? null;
  const final = supplement.final_approved_amount ?? null;
  const project = supplement.rebuild_project;
  const latest = versions[0];

  useEffect(() => {
    if (!finalOpen) return;
    setFinalAmount(final ?? approvedTotal);
    setUpdateRebuild(true);
    setFinalError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finalOpen]);

  const openResult = (result: SupplementResult | null, itemIds: string[] = []) => {
    setEditing(result);
    setStartWith(itemIds);
    setResultOpen(true);
  };

  const removeResult = (result: SupplementResult) => Modal.confirm({
    title: 'Delete this result?',
    content: 'The comparison goes back to the answers before it. The PDF stays in the claim\'s files.',
    okText: 'Delete',
    okButtonProps: { danger: true },
    onOk: async () => {
      try {
        await supplementService.deleteResult(supplement.id, result.id);
        message.success('Result deleted');
        onChanged();
      } catch (err) {
        message.error(errorText(err, 'Could not delete the result'));
      }
    },
  });

  const saveFinal = async () => {
    if (finalAmount == null) {
      setFinalError('Enter the final approved amount.');
      return;
    }
    setSavingFinal(true);
    setFinalError(null);
    try {
      await supplementService.setFinalApproval(supplement.id, finalAmount, updateRebuild);
      message.success('Final approved amount saved');
      setFinalOpen(false);
      onChanged();
    } catch (err) {
      setFinalError(errorText(err, 'Could not save the amount.'));
    } finally {
      setSavingFinal(false);
    }
  };

  const outcome = (row: SupplementReviewRow) => (
    row.outcome === 'pending' && !sent ? <Pill tone="gray">Not sent</Pill> : <ReviewOutcomePill outcome={row.outcome} />
  );

  const documentOf = (result: SupplementResult) => {
    const revision = versions.find(v => v.id === result.negotiation_id);
    if (revision) {
      return { id: revision.file_download_id, name: `Rev #${revision.revision_number}`, title: revision.document_name };
    }
    return result.document_file_id
      ? { id: result.document_file_id, name: result.document_file_name || 'View PDF', title: result.document_file_name }
      : null;
  };

  const renderResult = (result: SupplementResult) => {
    const doc = documentOf(result);
    const together = result.bundled_amount != null;
    return (
      <li key={result.id} className="sup-result">
        <div className="sup-version-head">
          <div className="sup-version-title">
            <span className="sup-version-rev">{dayjs(result.result_date).format('MM/DD/YYYY')}</span>
            {result.received_from && <span>From {result.received_from}</span>}
            {result.approved_amount != null && (
              <span className="sup-money">{formatCurrency(result.approved_amount)} approved</span>
            )}
          </div>
          <div className="sup-version-actions">
            {doc?.id ? (
              <a className="sup-file-chip" href={`${fileService.getDownloadUrl(doc.id)}?inline=true`}
                target="_blank" rel="noopener noreferrer" title={doc.title || 'View PDF'}>
                <FilePdfOutlined className="sup-pdf-icon" aria-hidden="true" />
                <span>{doc.name}</span>
              </a>
            ) : doc && <span className="sup-muted">{doc.name}</span>}
            {!readOnly && (
              <>
                <Button type="text" size="small" className="ui-icon-btn" icon={<EditOutlined />}
                  onClick={() => openResult(result)} aria-label="Edit result" />
                <Button type="text" size="small" className="ui-icon-btn" icon={<DeleteOutlined />}
                  onClick={() => removeResult(result)} aria-label="Delete result" />
              </>
            )}
          </div>
        </div>
        <ul className="sup-result-answers">
          {result.lines.map(line => (
            <li key={line.bid_item_id || 'whole'}>
              <span>{bidItemName(line)}</span>
              <span className="sup-money-muted">{resultLineAnswer(line, together)}</span>
            </li>
          ))}
        </ul>
        {result.notes && <p className="sup-result-notes">{result.notes}</p>}
      </li>
    );
  };

  return (
    <section className="ui-section" aria-labelledby="sup-results-title">
      <div className="ui-section-head">
        <h2 className="ui-section-title" id="sup-results-title">
          Review Results
          {results.length > 0 && <span className="sup-section-count">{results.length}</span>}
        </h2>
        {!readOnly && (
          <Button size="small" icon={<PlusOutlined />} onClick={() => openResult(null)}>Add Result</Button>
        )}
      </div>

      {results.length === 0 ? (
        <p className="sup-empty">
          No answer recorded yet. {!readOnly && 'Add each result as it comes in, for one bid item or several, with or without a PDF.'}
        </p>
      ) : (
        <>
          <table className="sup-compare">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Sent</th>
                <th scope="col">Approved</th>
                <th scope="col">Difference</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const ids = row.items.map(i => i.bid_item_id || '');
                const open = row.outcome === 'pending' || row.outcome === 'revision_needed';
                return (
                  <tr key={ids.join('-')}>
                    <th scope="row">{reviewRowName(row)}</th>
                    <td data-label="Sent"><span className="sup-money">{formatCurrency(row.requested_amount)}</span></td>
                    <td data-label="Approved">
                      {row.approved_amount == null
                        ? <span className="sup-money-muted">—</span>
                        : <span className="sup-money sup-money-strong">{formatCurrency(row.approved_amount)}</span>}
                    </td>
                    <td data-label="Difference">
                      {row.approved_amount == null
                        ? <span className="sup-money-muted">—</span>
                        : <Difference value={row.approved_amount - row.requested_amount} />}
                    </td>
                    <td className="sup-compare-outcome">
                      {outcome(row)}
                      {open && !readOnly && (
                        <Button type="link" size="small" onClick={() => openResult(null, ids)}
                          aria-label={`Add result for ${reviewRowName(row)}`}>
                          Add
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {review && approvedTotal != null && (
              <tfoot>
                <tr>
                  <th scope="row">{review.open_count > 0 ? 'Answered so far' : 'Total'}</th>
                  <td data-label="Sent"><span className="sup-money">{formatCurrency(review.answered_total)}</span></td>
                  <td data-label="Approved"><span className="sup-money">{formatCurrency(approvedTotal)}</span></td>
                  <td data-label="Difference"><Difference value={approvedTotal - review.answered_total} /></td>
                  <td className="sup-compare-outcome">
                    {review.open_count > 0 && (
                      <span className="sup-muted">{review.open_count} still open of {formatCurrency(review.requested_total)}</span>
                    )}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>

          <ul className="sup-result-list" aria-label="Results received">{results.map(renderResult)}</ul>
        </>
      )}

      {(final != null || results.length > 0) && (
        <div className="sup-final">
          <div className="sup-final-text">
            <span className="sup-final-label">Final approved amount</span>
            {final != null ? (
              <>
                <span className="sup-final-value">{formatCurrency(final)}</span>
                <span className="sup-muted">
                  {review && review.requested_total > 0 && `${formatSignedCurrency(final - review.requested_total)} against the ${formatCurrency(review.requested_total)} sent. `}
                  {approvedTotal != null && Math.abs(approvedTotal - final) >= 0.01
                    && `The results add up to ${formatCurrency(approvedTotal)}. `}
                  {supplement.approved_finalized_at && `Set ${dayjs(supplement.approved_finalized_at).format('MM/DD/YYYY')}.`}
                </span>
              </>
            ) : (
              <span className="sup-muted">
                {review && review.open_count > 0
                  ? 'Set it once every item is answered. The Rebuild project and its invoice use it.'
                  : 'Every item is answered. Set the amount the Rebuild project and its invoice use.'}
              </span>
            )}
          </div>
          <div className="sup-final-actions">
            {final != null && project && canAccessPath('/rebuild-projects') && (
              <Link to={`/rebuild-projects/${project.id}`}>Open Rebuild</Link>
            )}
            {!readOnly && (
              <Button size="small" type={final == null && review?.open_count === 0 ? 'primary' : 'default'}
                onClick={() => setFinalOpen(true)}>
                {final == null ? 'Set Final Amount' : 'Change'}
              </Button>
            )}
          </div>
        </div>
      )}

      <SupplementResultModal
        open={resultOpen}
        supplement={supplement}
        versions={versions}
        editing={editing}
        startWith={startWith}
        onClose={() => setResultOpen(false)}
        onSaved={onChanged}
        onVersionsChanged={onVersionsChanged}
      />

      <Modal
        title="Final Approved Amount"
        open={finalOpen}
        width={480}
        className="sup-modal"
        onCancel={() => setFinalOpen(false)}
        onOk={saveFinal}
        okText="Save"
        confirmLoading={savingFinal}
        {...sheetProps}
      >
        <div className="sup-result-form">
          <label className="sup-result-field">
            <span className="sup-result-label">Amount approved for the job</span>
            <InputNumber {...moneyInput} value={finalAmount} onChange={v => setFinalAmount(v as number | null)}
              style={{ width: '100%' }} aria-label="Final approved amount" />
          </label>
          <dl className="sup-final-refs">
            {approvedTotal != null && <div><dt>Results add up to</dt><dd>{formatCurrency(approvedTotal)}</dd></div>}
            {latest && <div><dt>Latest carrier estimate, Rev #{latest.revision_number} RCV</dt><dd>{formatCurrency(latest.rcv_amount)}</dd></div>}
          </dl>
          {!!review?.open_count && (
            <Alert type="warning" showIcon
              message={`${review.open_count} ${review.open_count === 1 ? 'item has' : 'items have'} no final answer yet.`} />
          )}
          <Checkbox checked={updateRebuild} onChange={e => setUpdateRebuild(e.target.checked)}>
            {project
              ? `Use it as the Rebuild project's Insurance $ (now ${formatCurrency(project.insurance_estimate_amount)})`
              : 'Start a Rebuild project with it as Insurance $'}
          </Checkbox>
          {finalError && <Alert type="error" showIcon message={finalError} />}
        </div>
      </Modal>
    </section>
  );
};

export default SupplementResults;
