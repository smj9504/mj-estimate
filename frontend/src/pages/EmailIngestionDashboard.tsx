import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Card,
  Table,
  Button,
  Space,
  Tag,
  Modal,
  Form,
  Input,
  Select,
  Switch,
  message,
  Typography,
  Row,
  Col,
  Statistic,
  Tabs,
  Tooltip,
  Popconfirm,
  Drawer,
} from 'antd';
import {
  MailOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  UserOutlined,
  LinkOutlined,
  StopOutlined,
  SettingOutlined,
  PaperClipOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { emailIngestionService } from '../services/emailIngestionService';
import { fileService } from '../services/fileService';
import { clientService, claimService } from '../services/clientService';
import ReceivedInbox from '../components/claim-followup/ReceivedInbox';
import {
  CLAIM_DOCUMENT_TYPES,
  ESTIMATE_DOCUMENT_TYPE,
  getClaimDocumentType,
  guessClaimDocumentType,
} from '../constants/claimDocumentTypes';
import type { IngestionLog, IngestionStats, EmailAccount } from '../types/emailIngestion';
import type { ClientListItem, Claim } from '../types/client';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';

/** One received email, with every attachment logged against it. */
interface EmailRow {
  /** message_id, or a per-row fallback when the header was missing. */
  key: string;
  /** The attachment whose row carries the claim/client match, if any. */
  head: IngestionLog;
  attachments: IngestionLog[];
  statusCounts: Record<string, number>;
}

const { Title, Text } = Typography;

const STATUS_COLORS: Record<string, string> = {
  pending: 'orange',
  uploaded: 'green',
  skipped: 'default',
  failed: 'red',
  duplicate: 'purple',
};

// same_email: unmatched on its own, suggested from another attachment on the
// email or from the claim the email itself was filed on
const matchLabel = (method: string) => (method === 'same_email' ? 'same email' : method);

/** The filed document type as a tag, or nothing while it is pending. */
const documentTypeTag = (log: IngestionLog) => {
  const type = getClaimDocumentType(log.document_type);
  return type ? <Tag>{type.label}</Tag> : null;
};

const EmailIngestionDashboard: React.FC = () => {
  const navigate = useNavigate();
  const { canAccessPath } = useAuth();
  const queryClient = useQueryClient();
  // Default to pending: this screen exists to work the manual-assign queue,
  // and skipped rows (classified as not-an-estimate, no file stored) are a
  // large share of the log - 52 of 129 at the time of writing - which buried
  // the rows that actually need action. Clearing the filter still shows all.
  const [statusFilter, setStatusFilter] = useState<string | undefined>('pending');
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState('inbox');
  // Multi-attachment emails expand to list every file. Controlled so the
  // Files tag and a row click can open it, not only the small "+" icon.
  const [expandedKeys, setExpandedKeys] = useState<React.Key[]>([]);
  const toggleExpanded = (key: string) =>
    setExpandedKeys((keys) =>
      keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]);
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [selectedLog, setSelectedLog] = useState<IngestionLog | null>(null);
  const [skipModalOpen, setSkipModalOpen] = useState(false);
  const [assignForm] = Form.useForm();
  const [skipForm] = Form.useForm();

  // Queries
  const { data: stats, isLoading: statsLoading } = useQuery({
    queryKey: ['email-ingestion-stats'],
    queryFn: () => emailIngestionService.getStats(),
  });

  const { data: logs = [], isLoading: logsLoading, refetch: refetchLogs } = useQuery({
    queryKey: ['email-ingestion-logs', statusFilter, search],
    queryFn: () => emailIngestionService.listLogs({
      status: statusFilter,
      search: search || undefined,
      limit: 100,
    }),
  });

  const { data: accounts = [] } = useQuery({
    queryKey: ['email-accounts'],
    queryFn: () => emailIngestionService.listAccounts(),
  });

  // Client search for manual assign
  const [clientSearch, setClientSearch] = useState('');
  const { data: clientResults } = useQuery({
    queryKey: ['client-search', clientSearch],
    queryFn: () => clientService.search(clientSearch, 20),
    enabled: clientSearch.length >= 2,
  });
  // The suggested client, kept as an option of its own: a name search can
  // return other clients first, and the Select then showed a bare uuid.
  const [presetClient, setPresetClient] = useState<{ id: string; label: string } | null>(null);
  const clientOptions = React.useMemo(() => {
    const found: ClientListItem[] = (clientResults as any)?.clients ?? [];
    const options = found.map((c) => ({
      value: c.id,
      label: `${c.display_name}${c.address ? ` - ${c.address}` : ''}`,
    }));
    if (presetClient && !options.some((o) => o.value === presetClient.id)) {
      options.unshift({ value: presetClient.id, label: presetClient.label });
    }
    return options;
  }, [clientResults, presetClient]);
  const documentType: string | undefined = Form.useWatch('document_type', assignForm);
  const isEstimate = documentType === ESTIMATE_DOCUMENT_TYPE;

  // Existing-claim lookup, once a client is chosen and "select existing claim" is toggled on
  const [assignClientId, setAssignClientId] = useState<string | undefined>(undefined);
  const { data: clientClaims } = useQuery({
    queryKey: ['client-claims', assignClientId],
    queryFn: () => claimService.listByClient(assignClientId!),
    enabled: !!assignClientId,
  });

  // Open the confirm dialog seeded with whatever the matcher already worked
  // out. Polling only ever suggests a client/claim now, so without this the
  // reviewer would have to re-find a client the backend had already located.
  // An attachment that matched nothing on its own arrives carrying its
  // email's match (backend _suggest_from_siblings). Still a suggestion:
  // every field stays editable.
  const openAssignModal = (log: IngestionLog) => {
    setSelectedLog(log);
    setAssignClientId(log.matched_client_id || undefined);
    if (log.matched_client_id && log.client_name) {
      // Seed the search too, so the other results are this client's namesakes
      setClientSearch(log.client_name);
      setPresetClient({
        id: log.matched_client_id,
        label: `${log.client_name}${log.client_address ? ` - ${log.client_address}` : ''}`,
      });
    } else {
      setPresetClient(null);
    }
    assignForm.setFieldsValue({
      client_id: log.matched_client_id || undefined,
      create_claim: !log.matched_claim_id,
      claim_id: log.matched_claim_id || undefined,
      claim_number: undefined,
      document_type: guessClaimDocumentType(log.attachment_name, log.is_insurance_estimate),
    });
    setAssignModalOpen(true);
  };

  const closeAssignModal = () => {
    setAssignModalOpen(false);
    assignForm.resetFields();
    setAssignClientId(undefined);
    setPresetClient(null);
  };

  // Mutations
  const pollAllMutation = useMutation({
    mutationFn: () => emailIngestionService.pollAll(),
    onSuccess: (result) => {
      const queued = result.total_pending ?? 0;
      const saved = result.total_saved ?? 0;
      message.success(
        `${saved} new email(s), ${queued} attachment(s) queued for review from ${result.accounts_polled} accounts`
      );
      queryClient.invalidateQueries({ queryKey: ['received-emails'] });
      queryClient.invalidateQueries({ queryKey: ['email-ingestion-logs'] });
      queryClient.invalidateQueries({ queryKey: ['email-ingestion-stats'] });
    },
    onError: (err: any) => message.error(err?.response?.data?.detail || 'Polling failed'),
  });

  const assignMutation = useMutation({
    mutationFn: ({ logId, payload }: { logId: string; payload: any }) =>
      emailIngestionService.assignLog(logId, payload),
    onSuccess: (log) => {
      message.success(
        log.document_type === ESTIMATE_DOCUMENT_TYPE
          ? 'Added to the claim as a new estimate revision'
          : `Filed on the claim as ${getClaimDocumentType(log.document_type)?.label ?? 'a document'}`
      );
      closeAssignModal();
      queryClient.invalidateQueries({ queryKey: ['email-ingestion-logs'] });
      queryClient.invalidateQueries({ queryKey: ['email-ingestion-stats'] });
    },
    onError: (err: any) => message.error(err?.response?.data?.detail || 'Assignment failed'),
  });

  const skipMutation = useMutation({
    mutationFn: ({ logId, payload }: { logId: string; payload: any }) =>
      emailIngestionService.skipLog(logId, payload),
    onSuccess: () => {
      message.success('Log skipped');
      setSkipModalOpen(false);
      skipForm.resetFields();
      queryClient.invalidateQueries({ queryKey: ['email-ingestion-logs'] });
      queryClient.invalidateQueries({ queryKey: ['email-ingestion-stats'] });
    },
  });

  // One log row per attachment means a 6-PDF email filled six rows and the
  // reviewer could not see it was one message. Collapse to one row per email
  // (message_id) and hang the attachments off an expandable child table.
  const emailRows: EmailRow[] = React.useMemo(() => {
    const byMessage = new Map<string, IngestionLog[]>();
    logs.forEach((log) => {
      // message_id should always be set; fall back to the row id so a blank
      // one becomes its own group rather than collapsing unrelated rows.
      const key = log.message_id || `__no_msgid__${log.id}`;
      const list = byMessage.get(key);
      if (list) list.push(log);
      else byMessage.set(key, [log]);
    });

    return Array.from(byMessage.entries()).map(([key, items]) => {
      // Prefer a child that carries claim/client info for the summary row:
      // only the attachment that won the match has them.
      const matched = items.find((i) => i.matched_claim_id || i.matched_client_id);
      const head = matched || items[0];
      return {
        key,
        head,
        attachments: items,
        statusCounts: items.reduce<Record<string, number>>((acc, i) => {
          acc[i.status] = (acc[i.status] || 0) + 1;
          return acc;
        }, {}),
      };
    });
  }, [logs]);

  const attachmentColumns: ColumnsType<IngestionLog> = [
    {
      title: 'Attachment',
      dataIndex: 'attachment_name',
      key: 'attachment_name',
      ellipsis: true,
      render: (v: string, r: IngestionLog) => v ? (
        <Tooltip title={v}>
          {r.file_id ? (
            <a href={fileService.getInlineUrl(r.file_id)} target="_blank" rel="noopener noreferrer">
              <FileTextOutlined style={{ marginRight: 6 }} />{v}
            </a>
          ) : (
            <span><FileTextOutlined style={{ marginRight: 6 }} />{v}</span>
          )}
        </Tooltip>
      ) : '-',
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (status: string) => (
        <Tag color={STATUS_COLORS[status] || 'default'}>{status.toUpperCase()}</Tag>
      ),
    },
    {
      title: 'Filed as',
      key: 'document_type',
      width: 170,
      render: (_: any, r: IngestionLog) => documentTypeTag(r) ?? <Text type="secondary">-</Text>,
    },
    {
      title: 'Why',
      key: 'reason',
      ellipsis: true,
      render: (_: any, r: IngestionLog) => {
        const text = r.skip_reason || r.classification_reason;
        return text ? (
          <Tooltip title={text}>
            <Text type="secondary" style={{ fontSize: 12 }}>{text}</Text>
          </Tooltip>
        ) : null;
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 150,
      render: (_: any, record: IngestionLog) => (
        <Space size="small">
          {record.file_id && (
            <Tooltip title="Preview PDF">
              <Button
                size="small"
                icon={<FileTextOutlined />}
                onClick={() => window.open(fileService.getInlineUrl(record.file_id!), '_blank')}
              />
            </Tooltip>
          )}
          {record.status === 'pending' && (
            <>
              <Tooltip title="Confirm & file to claim">
                <Button
                  size="small"
                  type="primary"
                  icon={<LinkOutlined />}
                  onClick={() => openAssignModal(record)}
                />
              </Tooltip>
              <Tooltip title="Skip">
                <Button
                  size="small"
                  icon={<StopOutlined />}
                  onClick={() => {
                    setSelectedLog(record);
                    setSkipModalOpen(true);
                  }}
                />
              </Tooltip>
            </>
          )}
        </Space>
      ),
    },
  ];

  const columns: ColumnsType<EmailRow> = [
    {
      title: 'Date',
      key: 'received_at',
      width: 130,
      render: (_: any, r: EmailRow) =>
        r.head.received_at ? dayjs(r.head.received_at).format('MM/DD HH:mm') : '-',
      sorter: (a, b) =>
        (a.head.received_at || '').localeCompare(b.head.received_at || ''),
      defaultSortOrder: 'descend',
    },
    {
      title: 'Account',
      key: 'account_email',
      width: 150,
      ellipsis: true,
      render: (_: any, r: EmailRow) =>
        r.head.account_email || (r.head.shared_by_staff_id ? 'Shared from phone' : '-'),
    },
    {
      // Subject was the only column without a width, so it absorbed whatever
      // scroll.x had left over after the fixed columns - about 60px - and was
      // unreadable. It carries the most information on the row, so it gets an
      // explicit width and scroll.x is sized to fit the total.
      title: 'Subject',
      key: 'subject',
      width: 340,
      ellipsis: true,
      render: (_: any, r: EmailRow) => r.head.subject ? (
        <Tooltip title={r.head.subject}>
          <span>{r.head.subject}</span>
        </Tooltip>
      ) : '-',
    },
    {
      title: 'Files',
      key: 'attachment_count',
      width: 90,
      align: 'center',
      render: (_: any, r: EmailRow) => {
        const multi = r.attachments.length > 1;
        return (
          <Tooltip
            title={
              <div>
                {r.attachments.map((a) => (
                  <div key={a.id}>{a.attachment_name || '(unnamed)'}</div>
                ))}
              </div>
            }
          >
            <Tag
              icon={<PaperClipOutlined />}
              color={multi ? 'blue' : undefined}
              style={multi ? { cursor: 'pointer' } : undefined}
              onClick={multi ? (e) => { e.stopPropagation(); toggleExpanded(r.key); } : undefined}
            >
              {r.attachments.length}
            </Tag>
          </Tooltip>
        );
      },
      sorter: (a, b) => a.attachments.length - b.attachments.length,
    },
    {
      // An email's attachments can land on different statuses - the estimate
      // uploaded, the scope pending, a W9 skipped - so summarise rather than
      // pick one.
      title: 'Status',
      key: 'status',
      width: 190,
      render: (_: any, r: EmailRow) => (
        <Space size={4} wrap>
          {Object.entries(r.statusCounts).map(([status, n]) => (
            <Tag key={status} color={STATUS_COLORS[status] || 'default'}>
              {status.toUpperCase()}{n > 1 ? ` ×${n}` : ''}
            </Tag>
          ))}
          {/* Multi-file emails show this per file once expanded */}
          {r.attachments.length === 1 && documentTypeTag(r.attachments[0])}
        </Space>
      ),
    },
    {
      title: 'Client',
      key: 'client_name',
      width: 150,
      // The address shows on hover so a search by address can be checked
      // against the client it matched.
      render: (_: any, r: EmailRow) => r.head.client_name ? (
        <Tooltip title={r.head.client_address}>
          {canAccessPath('/clients') ? (
            <a onClick={() => r.head.matched_client_id && navigate(`/clients/${r.head.matched_client_id}`)}>
              <UserOutlined style={{ marginRight: 4 }} />{r.head.client_name}
            </a>
          ) : (
            <span><UserOutlined style={{ marginRight: 4 }} />{r.head.client_name}</span>
          )}
        </Tooltip>
      ) : <Text type="secondary">-</Text>,
    },
    {
      title: 'Claim',
      key: 'claim_number',
      width: 130,
      render: (_: any, r: EmailRow) => r.head.claim_number || '-',
    },
    {
      title: 'Match',
      key: 'match_method',
      width: 100,
      render: (_: any, r: EmailRow) => r.head.match_method ? (
        <Tooltip title={`Confidence: ${r.head.match_confidence}%`}>
          <Tag>{matchLabel(r.head.match_method)}</Tag>
        </Tooltip>
      ) : null,
    },
    {
      // Every matched attachment now waits here for confirmation, and most
      // emails carry a single PDF - whose child table is not expandable - so
      // the confirm action has to live on the summary row too, not only in
      // the per-attachment table. Acts on the email's first pending
      // attachment; multi-PDF emails are handled one by one when expanded.
      title: 'Actions',
      key: 'row_actions',
      width: 150,
      fixed: 'right',
      render: (_: any, r: EmailRow) => {
        const pending = r.attachments.find((a) => a.status === 'pending');
        if (!pending) return null;
        return (
          // Keep button clicks from also toggling the row's expansion.
          <Space size="small" onClick={(e) => e.stopPropagation()}>
            {pending.file_id && (
              <Tooltip title="Preview PDF">
                <Button
                  size="small"
                  icon={<FileTextOutlined />}
                  onClick={() => window.open(fileService.getInlineUrl(pending.file_id!), '_blank')}
                />
              </Tooltip>
            )}
            <Tooltip title="Confirm & file to claim">
              <Button
                size="small"
                type="primary"
                icon={<LinkOutlined />}
                onClick={() => openAssignModal(pending)}
              />
            </Tooltip>
            <Tooltip title="Skip">
              <Button
                size="small"
                icon={<StopOutlined />}
                onClick={() => {
                  setSelectedLog(pending);
                  setSkipModalOpen(true);
                }}
              />
            </Tooltip>
          </Space>
        );
      },
    },
  ];

  return (
    <div style={{ padding: '24px' }}>
      <Row justify="space-between" align="middle" style={{ marginBottom: 24 }}>
        <Col>
          <Title level={3} style={{ margin: 0 }}>
            <MailOutlined style={{ marginRight: 8 }} />
            Email Ingestion
          </Title>
        </Col>
        <Col>
          <Space>
            <Button
              icon={<SettingOutlined />}
              onClick={() => navigate('/email-ingestion/accounts')}
            >
              Account Settings
            </Button>
            <Button
              type="primary"
              icon={<ReloadOutlined />}
              loading={pollAllMutation.isPending}
              onClick={() => pollAllMutation.mutate()}
            >
              Check Emails Now
            </Button>
          </Space>
        </Col>
      </Row>

      {/* Stats Cards */}
      <Row gutter={16} style={{ marginBottom: 24 }}>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Total" value={stats?.total || 0} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic
              title="Uploaded"
              value={stats?.uploaded || 0}
              valueStyle={{ color: '#52c41a' }}
              prefix={<CheckCircleOutlined />}
            />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic
              title="Pending"
              value={stats?.pending || 0}
              valueStyle={{ color: '#faad14' }}
              prefix={<ExclamationCircleOutlined />}
            />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Skipped" value={stats?.skipped || 0} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic
              title="Failed"
              value={stats?.failed || 0}
              valueStyle={{ color: '#ff4d4f' }}
              prefix={<CloseCircleOutlined />}
            />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Duplicates" value={stats?.duplicates || 0} />
          </Card>
        </Col>
      </Row>

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'inbox',
            label: 'All Emails',
            children: (
              <Card>
                <ReceivedInbox />
              </Card>
            ),
          },
          {
            key: 'attachments',
            label: 'Attachment Review',
            children: (
              <>
                {/* Filters */}
                <Card size="small" style={{ marginBottom: 16 }}>
                  <Space wrap>
                    <Input.Search
                      allowClear
                      placeholder="Search address, claim #, policy #, client, subject"
                      style={{ width: 340 }}
                      onSearch={(v) => setSearch(v.trim())}
                    />
                    <Text strong>Filter:</Text>
                    <Select
                      placeholder="All statuses"
                      allowClear
                      style={{ width: 160 }}
                      value={statusFilter}
                      onChange={setStatusFilter}
                    >
                      <Select.Option value="pending">Pending</Select.Option>
                      <Select.Option value="uploaded">Uploaded</Select.Option>
                      <Select.Option value="skipped">Skipped</Select.Option>
                      <Select.Option value="failed">Failed</Select.Option>
                      <Select.Option value="duplicate">Duplicate</Select.Option>
                    </Select>
                    <Button icon={<ReloadOutlined />} onClick={() => refetchLogs()}>
                      Refresh
                    </Button>
                  </Space>
                </Card>

                {/* Logs Table */}
                <Card>
                  <Table<EmailRow>
                    columns={columns}
                    dataSource={emailRows}
                    rowKey="key"
                    loading={logsLoading}
                    size="small"
                    pagination={{
                      pageSize: 20,
                      showSizeChanger: true,
                      showTotal: (t) => `Total: ${t} emails`,
                    }}
                    scroll={{ x: 1280 }}
                    // The status filter defaults to pending, so a search for an
                    // email that was already uploaded comes back empty - say so.
                    locale={search && statusFilter ? {
                      emptyText: `No ${statusFilter} emails match "${search}" - clear the status filter to search all.`,
                    } : undefined}
                    onRow={(r) => ({
                      onClick: () => { if (r.attachments.length > 1) toggleExpanded(r.key); },
                      style: r.attachments.length > 1 ? { cursor: 'pointer' } : undefined,
                    })}
                    expandable={{
                      // Only multi-attachment emails are worth expanding; a single file
                      // is already fully described by its parent row.
                      rowExpandable: (r) => r.attachments.length > 1,
                      expandedRowKeys: expandedKeys,
                      onExpand: (_, r) => toggleExpanded(r.key),
                      expandedRowRender: (r) => (
                        <Table<IngestionLog>
                          columns={attachmentColumns}
                          dataSource={r.attachments}
                          rowKey="id"
                          size="small"
                          pagination={false}
                        />
                      ),
                    }}
                  />
                </Card>
              </>
            ),
          },
        ]}
      />

      {/* Manual Assign Modal */}
      <Modal
        title="Assign to Client / Claim"
        open={assignModalOpen}
        onCancel={closeAssignModal}
        onOk={() => assignForm.submit()}
        okText={isEstimate ? 'Create revision' : 'File to claim'}
        confirmLoading={assignMutation.isPending}
      >
        <Form
          form={assignForm}
          layout="vertical"
          onFinish={(values) => {
            if (selectedLog) {
              assignMutation.mutate({ logId: selectedLog.id, payload: values });
            }
          }}
        >
          {selectedLog && (
            <div style={{ marginBottom: 16, padding: 12, background: '#f5f5f5', borderRadius: 6 }}>
              <Text strong>Email: </Text>{selectedLog.subject}<br />
              <Text strong>File: </Text>{selectedLog.attachment_name}
              {selectedLog.file_id && (
                <>
                  {' '}
                  <a
                    href={fileService.getInlineUrl(selectedLog.file_id)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    (Preview PDF)
                  </a>
                </>
              )}
              {selectedLog.match_method && (
                <>
                  <br />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    Suggested match: {selectedLog.client_name || 'unknown client'}
                    {selectedLog.claim_number ? ` / ${selectedLog.claim_number}` : ''}
                    {selectedLog.match_method === 'same_email'
                      ? ' (from the email it came with)'
                      : ` (${selectedLog.match_method}, ${selectedLog.match_confidence}%)`}
                    {' — check the PDF before confirming.'}
                  </Text>
                </>
              )}
            </div>
          )}
          <Form.Item
            name="document_type"
            label="Document type"
            rules={[{ required: true, message: 'Choose what this document is' }]}
            extra={documentType && (isEstimate
              ? 'Adds a new estimate revision to the claim.'
              : 'Filed on the claim; no estimate revision is created.')}
          >
            <Select
              placeholder="What is this document?"
              options={CLAIM_DOCUMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
            />
          </Form.Item>
          <Form.Item name="client_id" label="Client" rules={[{ required: true }]}>
            <Select
              showSearch
              placeholder="Search client..."
              filterOption={false}
              onSearch={setClientSearch}
              onChange={(value) => {
                setAssignClientId(value);
                // A claim picked for the previous client is not this one's
                assignForm.setFieldValue('claim_id', undefined);
              }}
              notFoundContent={clientSearch.length < 2 ? 'Type to search...' : 'No clients found'}
              options={clientOptions}
            />
          </Form.Item>
          <Form.Item name="create_claim" label="Claim Action" valuePropName="checked" initialValue={true}>
            <Switch checkedChildren="Create new claim" unCheckedChildren="Select existing claim" />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.create_claim !== cur.create_claim}>
            {({ getFieldValue }) => getFieldValue('create_claim') ? (
              <Form.Item name="claim_number" label="Claim Number (for new claim)">
                <Input placeholder="e.g. CLM-2026-001" />
              </Form.Item>
            ) : (
              <Form.Item name="claim_id" label="Existing Claim" rules={[{ required: true, message: 'Please select a claim' }]}>
                <Select
                  showSearch
                  placeholder={assignClientId ? 'Select claim...' : 'Select a client first'}
                  disabled={!assignClientId}
                  filterOption={(input, option) =>
                    (option?.label as string)?.toLowerCase().includes(input.toLowerCase())
                  }
                  notFoundContent={assignClientId ? 'No claims for this client' : 'Select a client first'}
                >
                  {clientClaims?.claims?.map((claim: Claim) => (
                    <Select.Option key={claim.id} value={claim.id} label={`${claim.claim_number} (${claim.status})`}>
                      {claim.claim_number} ({claim.status})
                    </Select.Option>
                  ))}
                </Select>
              </Form.Item>
            )}
          </Form.Item>
        </Form>
      </Modal>

      {/* Skip Modal */}
      <Modal
        title="Skip This Entry"
        open={skipModalOpen}
        onCancel={() => { setSkipModalOpen(false); skipForm.resetFields(); }}
        onOk={() => skipForm.submit()}
        confirmLoading={skipMutation.isPending}
      >
        <Form
          form={skipForm}
          layout="vertical"
          onFinish={(values) => {
            if (selectedLog) {
              skipMutation.mutate({ logId: selectedLog.id, payload: values });
            }
          }}
        >
          <Form.Item name="reason" label="Reason" rules={[{ required: true, message: 'Please enter a reason' }]}>
            <Input.TextArea rows={3} placeholder="Why skip this email?" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default EmailIngestionDashboard;
