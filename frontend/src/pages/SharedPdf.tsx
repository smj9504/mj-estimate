import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Form, Popconfirm, Result, Select, Space, Spin, Typography, message } from 'antd';
import { FilePdfOutlined, UndoOutlined } from '@ant-design/icons';
import { useAuth } from '../contexts/AuthContext';
import { claimService } from '../services/clientService';
import { emailIngestionService } from '../services/emailIngestionService';
import { phoneShareService } from '../services/phoneShareService';
import ClaimSearchSelect from '../components/common/ClaimSearchSelect';
import { PageHeader } from '../components/common/ui';
import AttachmentPreviewModal, {
  type AttachmentToPreview,
} from '../components/water-mitigation/AttachmentPreviewModal';
import type { EmailEstimateAttachment } from '../components/claim-followup';
import {
  CLAIM_DOCUMENT_TYPES, ESTIMATE_DOCUMENT_TYPE, getClaimDocumentType, guessClaimDocumentType,
} from '../constants/claimDocumentTypes';
import { NegotiationModal, useCreateNegotiation } from './ClientDetail';

const { Text } = Typography;

/** Reasons the upload refuses a PDF (backend phone_share ShareRefused) */
const FAILURES: Record<string, { title: string; detail: React.ReactNode }> = {
  key: {
    title: "This iPhone's key doesn't work any more",
    detail: <>Make a new one in <Link to="/profile">My Profile</Link> and put it in your shortcut.</>,
  },
  type: { title: "That wasn't a PDF", detail: 'Only PDF files can be shared this way.' },
  many: { title: 'Share one PDF at a time', detail: 'Nothing was saved. Share each PDF on its own.' },
  size: { title: 'That PDF is too large', detail: 'The limit is 25 MB.' },
  failed: { title: "The PDF couldn't be saved", detail: 'Go back and share it again.' },
};

const MATCHED_BY: Record<string, string> = {
  claim_number: 'claim number',
  policy_number: 'policy number',
  address: 'address',
};

/** The Add revision dialog for a shared estimate, on the claim picked for it */
const AddEstimate: React.FC<{
  clientId: string;
  claimId: string;
  attachment: EmailEstimateAttachment | null;
  onClose: () => void;
  onAdded: () => void;
}> = ({ clientId, claimId, attachment, onClose, onAdded }) => {
  const create = useCreateNegotiation(clientId, claimId, onAdded);
  return (
    <NegotiationModal
      open={!!attachment}
      clientId={clientId}
      claimId={claimId}
      onCancel={onClose}
      onSubmit={async (values) => { await create.mutateAsync(values); }}
      loading={create.isPending}
      emailAttachment={attachment}
    />
  );
};

/**
 * Where the iPhone shortcut lands after sending a PDF: the claim it looks
 * like it belongs to, and what to save it as. Nothing is on a claim until
 * it is saved here.
 */
const SharedPdf: React.FC = () => {
  const { logId, reason } = useParams<{ logId?: string; reason?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canAccessPath } = useAuth();
  const [claimId, setClaimId] = useState<string | undefined>();
  const [documentType, setDocumentType] = useState<string | undefined>();
  const [previewing, setPreviewing] = useState<AttachmentToPreview | null>(null);
  const [estimate, setEstimate] = useState<EmailEstimateAttachment | null>(null);

  const queryKey = ['shared-pdf', logId];
  const { data: shared, isLoading, isError } = useQuery({
    queryKey,
    queryFn: () => phoneShareService.getShared(logId!),
    enabled: !!logId,
    retry: 1,
    // Coming back to the tab mustn't undo what was picked
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (!shared) return;
    setClaimId(shared.claim_id || undefined);
    setDocumentType(guessClaimDocumentType(shared.file_name, !!shared.is_insurance_estimate));
  }, [shared]);

  // The picked claim's client and type; ClaimSearchSelect reads the same entry
  const { data: claim } = useQuery({
    queryKey: ['claim-lookup', claimId],
    queryFn: () => claimService.lookup(claimId!),
    enabled: !!claimId,
    staleTime: Infinity,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey });
    queryClient.invalidateQueries({ queryKey: ['email-ingestion-logs'] });
    queryClient.invalidateQueries({ queryKey: ['email-ingestion-stats'] });
    queryClient.invalidateQueries({ queryKey: ['client-all-documents'] });
  };
  const failed = (fallback: string) => (err: any) =>
    message.error(err?.response?.data?.detail || fallback);

  const file = useMutation({
    mutationFn: () => emailIngestionService.assignLog(logId!, {
      client_id: claim!.client_id, claim_id: claim!.id, document_type: documentType,
    }),
    onSuccess: refresh,
    onError: failed('Saving failed'),
  });
  const undo = useMutation({
    mutationFn: () => emailIngestionService.unfileLog(logId!),
    onSuccess: () => {
      refresh();
      queryClient.invalidateQueries({ queryKey: ['negotiations'] });
      queryClient.invalidateQueries({ queryKey: ['claims'] });
      queryClient.invalidateQueries({ queryKey: ['client'] });
    },
    onError: failed('Undo failed'),
  });
  const dismiss = useMutation({
    mutationFn: () => emailIngestionService.skipLog(logId!, { reason: 'Shared by mistake' }),
    onSuccess: () => {
      refresh();
      message.success('PDF dismissed');
      navigate('/');
    },
    onError: failed('Dismissing failed'),
  });

  if (reason) {
    const failure = FAILURES[reason] ?? FAILURES.failed;
    return <Result status="warning" title={failure.title} subTitle={failure.detail} />;
  }
  if (isLoading) return <div style={{ textAlign: 'center', padding: 48 }}><Spin size="large" /></div>;
  if (isError || !shared) {
    return <Result status="warning" title="This PDF can't be opened" subTitle="It may belong to someone else's account." />;
  }

  const preview = () => setPreviewing({
    title: shared.file_name,
    filename: shared.file_name,
    load: () => emailIngestionService.getLogFileBlob(shared.log_id),
  });
  const pdfButton = (
    <Button
      icon={<FilePdfOutlined />}
      onClick={preview}
      style={{ maxWidth: '100%', height: 'auto', whiteSpace: 'normal', textAlign: 'left', overflowWrap: 'anywhere' }}
    >
      {shared.file_name}
    </Button>
  );
  const previewModal = <AttachmentPreviewModal attachment={previewing} onClose={() => setPreviewing(null)} />;

  if (shared.status !== 'pending') {
    const filed = shared.status === 'uploaded';
    const wasEstimate = shared.document_type === ESTIMATE_DOCUMENT_TYPE;
    const undoButton = (onClick?: () => void) => (
      <Button size="large" icon={<UndoOutlined />} loading={undo.isPending} onClick={onClick}>Undo</Button>
    );
    return (
      <div style={{ maxWidth: 560 }}>
        <PageHeader
          title={filed ? 'Saved to the claim' : 'This PDF was dismissed'}
          meta={filed ? [
            shared.client_name,
            shared.claim_number && `#${shared.claim_number}`,
            getClaimDocumentType(shared.document_type)?.label,
          ].filter(Boolean).join(' · ') : 'Share it again to save it.'}
        />
        <Space direction="vertical" size="large" style={{ width: '100%' }}>
          {pdfButton}
          {filed && (
            <Space wrap>
              {shared.client_id && canAccessPath('/clients') && (
                <Button
                  type="primary"
                  size="large"
                  onClick={() => navigate(`/clients/${shared.client_id}?claim=${shared.claim_id}`)}
                >
                  Open claim
                </Button>
              )}
              {wasEstimate ? (
                <Popconfirm
                  title="Take this estimate off the claim?"
                  description="Its revision is deleted with it."
                  okText="Undo"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => undo.mutate()}
                >
                  {undoButton()}
                </Popconfirm>
              ) : undoButton(() => undo.mutate())}
            </Space>
          )}
        </Space>
        {previewModal}
      </div>
    );
  }

  const isEstimate = documentType === ESTIMATE_DOCUMENT_TYPE;
  // A cash job has no carrier, so no carrier estimate
  const cashEstimate = isEstimate && claim?.claim_type === 'cash';
  const suggested = claimId && claimId === shared.claim_id && MATCHED_BY[shared.match_method || ''];
  const save = () => {
    if (isEstimate) {
      setEstimate({
        logId: shared.log_id,
        fileName: shared.file_name,
        receivedAt: shared.shared_at || undefined,
        fromPhone: true,
      });
    } else {
      file.mutate();
    }
  };

  return (
    <div style={{ maxWidth: 560 }}>
      <PageHeader title="Save shared PDF" />
      <Form layout="vertical" requiredMark={false}>
        <Form.Item label="File">{pdfButton}</Form.Item>
        <Form.Item
          label="Claim"
          htmlFor="shared-claim"
          extra={suggested ? `Found by the ${suggested} in the PDF. Check it's the right one.`
            : !claimId && shared.client_name ? `Looks like it's for ${shared.client_name}. Pick the claim.`
              : !claimId ? 'No claim matched this PDF. Search for it.' : undefined}
        >
          <ClaimSearchSelect
            id="shared-claim"
            size="large"
            value={claimId}
            onChange={(id) => setClaimId(id)}
            style={{ width: '100%' }}
          />
          {claim?.address && <Text type="secondary">{claim.address}</Text>}
        </Form.Item>
        <Form.Item label="Save as" htmlFor="shared-type">
          <Select
            id="shared-type"
            size="large"
            value={documentType}
            onChange={setDocumentType}
            placeholder="What is it?"
            options={CLAIM_DOCUMENT_TYPES.map(({ value, label }) => ({ value, label }))}
          />
        </Form.Item>
        {cashEstimate && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="A cash job has no insurance estimate. Save it as something else."
          />
        )}
        <Space wrap>
          <Button
            type="primary"
            size="large"
            disabled={!claim || !documentType || cashEstimate}
            loading={file.isPending}
            onClick={save}
          >
            {isEstimate ? 'Review amounts' : 'Save to claim'}
          </Button>
          <Popconfirm
            title="Dismiss this PDF?"
            description="It won't be saved to a claim."
            okText="Dismiss"
            okButtonProps={{ danger: true }}
            onConfirm={() => dismiss.mutate()}
          >
            <Button size="large" loading={dismiss.isPending}>Dismiss</Button>
          </Popconfirm>
        </Space>
      </Form>
      {claim && (
        <AddEstimate
          key={claim.id}
          clientId={claim.client_id}
          claimId={claim.id}
          attachment={estimate}
          onClose={() => setEstimate(null)}
          onAdded={() => { setEstimate(null); refresh(); }}
        />
      )}
      {previewModal}
    </div>
  );
};

export default SharedPdf;
