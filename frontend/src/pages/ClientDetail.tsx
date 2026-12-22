import React, { useState } from 'react';
import { useLocation, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Card,
  Button,
  Space,
  Tag,
  Tabs,
  Table,
  Modal,
  Form,
  Input,
  Select,
  InputNumber,
  DatePicker,
  message,
  Popconfirm,
  Typography,
  Row,
  Col,
  Divider,
  Spin,
  Alert,
  Tooltip,
  Collapse,
  Checkbox,
  Upload,
  Drawer,
  Dropdown,
  Grid,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  EditOutlined,
  EnvironmentOutlined,
  PushpinOutlined,
  PlusOutlined,
  DeleteOutlined,
  FileTextOutlined,
  MinusCircleOutlined,
  DollarOutlined,
  SafetyOutlined,
  HomeOutlined,
  PhoneOutlined,
  UploadOutlined,
  FilePdfOutlined,
  CheckCircleOutlined,
  WarningOutlined,
  MailOutlined,
  SendOutlined,
  LoadingOutlined,
  FormOutlined,
  CameraOutlined,
  DownOutlined,
  FileAddOutlined,
  ScheduleOutlined,
  FileDoneOutlined,
  CloseCircleOutlined,
  SwapOutlined,
  InboxOutlined,
  CloudDownloadOutlined,
  FullscreenOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import AddressAutocomplete from '../components/common/AddressAutocomplete';
import { Pill, PropertyList, humanize, toneFromKey, useSheetModal, type TagTone } from '../components/common/ui';
import '../components/client/clientRecord.css';
import { tagTones } from '../styles/tokens';
import ClaimSection from '../components/client/ClaimSection';
import ClaimStagePill from '../components/client/ClaimStagePill';
import { ClaimCloseoutModal, ClaimReopenModal } from '../components/client/ClaimCloseout';
import { ClientNickname, NicknameFormItem } from '../components/client/ClientNickname';
import { WMStatusPill } from '../components/water-mitigation/wmStatus';
import { WorkOrderStatusPill } from '../components/work-order/workOrderUi';
import { useBreadcrumbTitle } from '../contexts/BreadcrumbContext';
import { clientService, claimService, negotiationService, claimActivityService } from '../services/clientService';
import { fileService } from '../services/fileService';
import { companyService } from '../services/companyService';
import { useAuth } from '../contexts/AuthContext';
import CompanyMultiSelect from '../components/company/CompanyMultiSelect';
import ClaimContractDashboard from '../components/contract/ClaimContractDashboard';
import UnassignedContracts from '../components/contract/UnassignedContracts';
import { ClientSignatureFact } from '../components/client/ClientSignatureOnFile';
import ClientDocumentHub from '../components/client/ClientDocumentHub';
import ClaimNotes from '../components/client/ClaimNotes';
import ClaimPhotosSection from '../components/client/ClaimPhotosSection';
import ClientFieldVisits, { useClientFieldVisits } from '../components/field-visit/ClientFieldVisits';
import ClaimWMPhotos, { wmPhotoSetLabel } from '../components/client/ClaimWMPhotos';
import ClaimPhotoViewer from '../components/client/photo-viewer/ClaimPhotoViewer';
import { useCompanyCamImport } from '../components/water-mitigation/useCompanyCamImport';
import ClaimPackingSection from '../components/client/ClaimPackingSection';
import { packingCompanyId, rebuildCompanyId } from '../components/client/claimCompany';
import { PROJECT_TYPE_HINTS, PROJECT_TYPE_LABELS } from '../components/cabinet-estimate/KitchenGroupBar';
import { cabinetEstimateService } from '../services/cabinetEstimateService';
import type { KitchenProjectType } from '../types/cabinetEstimate';
import { returnHere } from '../utils/returnTo';
import AddToPackingModal from '../components/client/AddToPackingModal';
import type { FileItem } from '../components/common/FileGallery';
import { isVideoFile } from '../components/common/FileGallery/videoFiles';
import type { PackingPhotoSource } from '../types/packing-estimate';
import ClaimTodos from '../components/client/ClaimTodos';
import AccuLynxArchiveTab from '../components/client/AccuLynxArchiveTab';
import { acculynxArchiveService } from '../services/acculynxArchiveService';
import {  } from '@ant-design/icons';
import { PaymentTracker, ProfitabilityTracker, EmailComposer, EmailHistory, ReceivedEmails, useClaimInboxCheck } from '../components/claim-followup';
import type { EmailEstimateAttachment } from '../components/claim-followup';
import { emailIngestionService } from '../services/emailIngestionService';
import type { ClaimContact } from '../components/claim-followup/EmailComposer';
import type {
  AdjusterContact,
  Client,
  ClientCreate,
  OwnerInfo,
  Claim,
  ClaimCreate,
  ClaimStatus,
  ClaimType,
  ClaimNegotiation,
  ClaimNegotiationCreate,
  NegotiationSection,
  PdfExtractionResult,
  CabinetEstimateSummary,
  PlumberReportSummary,
  CloseoutChoice,
  CloseoutItem,
  CloseoutItemKey,
  ReopenItem,
} from '../types/client';
import {
  DONE_CLAIM_STATUSES,
  CLAIM_STATUS_CONFIG,
  CLAIM_STAGE_CONFIG,
  OVERRIDE_STAGES,
  ESTIMATE_ORIGIN_CONFIG,
  ESTIMATE_CATEGORY_CONFIG,
  CONTRACTOR_ESTIMATE_STAGE_ORDER,
  CONTRACTOR_ESTIMATE_STAGE_LABELS,
  WM_COST_STATUS_LABELS,
  allAdjusterEmails,
  isRebuildEstimate,
} from '../types/client';
import RebuildEstimateCompanySelect from '../components/claim-followup/RebuildEstimateCompanySelect';
import AdditionalAdjustersFields from '../components/common/AdditionalAdjustersFields';
import type { ColumnsType } from 'antd/es/table';

dayjs.extend(relativeTime);

const { Text } = Typography;
const { Option } = Select;

// ─────────────────────────────────────────────
// Constants & Helpers
// ─────────────────────────────────────────────

const US_STATES = [
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA',
  'KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ',
  'NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT',
  'VA','WA','WV','WI','WY',
];

const REVISION_TYPE_CONFIG: Record<
  ClaimNegotiation['revision_type'],
  { tone: TagTone; label: string }
> = {
  initial:       { tone: 'blue',   label: 'Initial' },
  supplement:    { tone: 'orange', label: 'Supplement' },
  re_inspection: { tone: 'purple', label: 'Re-Inspection' },
  // Same tone as the claim's Appraisal status
  appraisal:     { tone: 'pink',   label: 'Appraisal' },
  final:         { tone: 'green',  label: 'Final' },
};

const CONTRACTOR_STAGE_TONES: Record<string, TagTone> = {
  requested: 'gray',
  estimate_sent: 'blue',
  awaiting_approval: 'orange',
  approved_initial_received: 'green',
};

const formatCurrency = (amount?: number) =>
  amount != null
    ? `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '—';

const formatDate = (dateStr?: string) =>
  dateStr ? dayjs(dateStr).format('MM/DD/YYYY') : '—';

// Activity type → drawn icon for the timeline
const ACTIVITY_ICONS: Record<string, React.ReactNode> = {
  wm_sent_to_adjuster: <SendOutlined />,
  followup_created: <ScheduleOutlined />,
  estimate_received: <FileDoneOutlined />,
  estimate_denied: <CloseCircleOutlined />,
  rebuild_created: <HomeOutlined />,
  supplement_created: <FileAddOutlined />,
  payment_received: <DollarOutlined />,
  status_changed: <SwapOutlined />,
  // A document signed with the client's signature on file, by the office
  signed_on_file: <EditOutlined />,
  note: <FormOutlined />,
};

const ClaimActivityTimeline: React.FC<{ clientId: string; claimId: string }> = ({ clientId, claimId }) => {
  const { data: activities = [], isLoading } = useQuery({
    queryKey: ['claim-activities', claimId],
    queryFn: () => claimActivityService.getActivities(clientId, claimId),
  });

  return (
    <ClaimSection title="Activity" count={activities.length || undefined}>
      {isLoading ? (
        <Spin size="small" />
      ) : activities.length === 0 ? (
        <div className="cl-empty">No activity recorded yet.</div>
      ) : (
        <ul className="cl-activity">
          {activities.map((activity: any) => (
            <li key={activity.id} className="cl-activity-item">
              <span className="cl-activity-icon" aria-hidden="true">
                {ACTIVITY_ICONS[activity.activity_type] || ACTIVITY_ICONS.note}
              </span>
              <div className="cl-activity-body">
                <div className="cl-activity-title">{activity.title}</div>
                {activity.description && <div className="cl-meta">{activity.description}</div>}
              </div>
              {activity.created_at && (
                <Tooltip title={dayjs(activity.created_at).format('MM/DD/YYYY h:mm A')}>
                  <span className="cl-activity-time">{dayjs(activity.created_at).fromNow()}</span>
                </Tooltip>
              )}
            </li>
          ))}
        </ul>
      )}
    </ClaimSection>
  );
};

const primaryOwner = (owners: OwnerInfo[]) =>
  owners.find((o) => o.is_primary) ?? owners[0];

// ─────────────────────────────────────────────
// Record header: who the client is and how to reach them, then the facts
// staff look for first, the way a CRM record opens
// ─────────────────────────────────────────────

const OPEN_CLAIM_STATUSES: ClaimStatus[] = ['open', 'negotiating', 'appraisal'];

/** Up to two initials for the avatar: the first and last words that start with a letter */
const initialsOf = (name: string) => {
  const words = name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w));
  if (words.length === 0) return name.trim().slice(0, 1).toUpperCase() || '?';
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
};

const telHref = (phone: string) => `tel:${phone.split(/ext/i)[0].replace(/[^\d+]/g, '')}`;
const mapsHref = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

interface RecordContact {
  name?: string;
  primary?: boolean;
  phone?: string;
  email?: string;
}

/** The people to reach: each owner, then the client's own phone or email when no owner has it */
const recordContacts = (client: Client): RecordContact[] => {
  const owners: RecordContact[] = client.owners.map((o) => ({
    name: o.name,
    primary: o.is_primary && client.owners.length > 1,
    phone: o.phone,
    email: o.email,
  }));
  const phone = client.phone && !owners.some((o) => o.phone === client.phone) ? client.phone : undefined;
  const email = client.email && !owners.some((o) => o.email === client.email) ? client.email : undefined;
  return phone || email ? [...owners, { phone, email }] : owners;
};

const ClientRecordHeader: React.FC<{ client: Client; claims: Claim[]; actions: React.ReactNode }> = ({
  client,
  claims,
  actions,
}) => {
  const address = [client.address, client.city, client.state, client.zipcode].filter(Boolean).join(', ');
  const tone = tagTones[toneFromKey(client.id)];
  const contacts = recordContacts(client);
  const insurance = claims.filter((c) => !isCashJob(c));
  const open = insurance.filter((c) => OPEN_CLAIM_STATUSES.includes(c.status)).length;
  const rcv = insurance.reduce((sum, c) => sum + (c.current_rcv || 0), 0);
  const paid = insurance.reduce((sum, c) => sum + (c.total_insurance_paid || 0), 0);
  const facts: { label: string; value?: string | null }[] = [
    { label: 'Insurance', value: client.insurance_company },
    { label: 'Policy #', value: client.insurance_policy_number },
    { label: 'Open claims', value: insurance.length ? `${open} of ${insurance.length}` : 'None' },
    { label: 'RCV', value: formatCurrency(rcv) },
    { label: 'Insurance paid', value: formatCurrency(paid) },
    { label: 'Added', value: client.created_at ? dayjs(client.created_at).format('MMM D, YYYY') : null },
  ];

  return (
    <header className="clr">
      <div className="clr-top">
        <span className="clr-avatar" aria-hidden="true" style={{ background: tone.bg, color: tone.text }}>
          {initialsOf(client.display_name)}
        </span>
        <div className="clr-titles">
          <div className="clr-title-row">
            <h1 className="ui-page-title">{client.display_name}</h1>
            <ClientNickname nickname={client.nickname} size="title" />
            <Pill tone={client.is_active ? 'green' : 'gray'}>{client.is_active ? 'Active' : 'Inactive'}</Pill>
          </div>
          {address && (
            <a className="clr-link clr-address" href={mapsHref(address)} target="_blank" rel="noopener noreferrer">
              <EnvironmentOutlined className="clr-link-icon" aria-hidden="true" />
              <span>{address}</span>
            </a>
          )}
        </div>
        <div className="ui-page-actions clr-actions">{actions}</div>
      </div>

      {contacts.length > 0 && (
        <ul className="clr-contacts" aria-label="Contacts">
          {contacts.map((c, i) => (
            <li key={i} className="clr-contact">
              <span className="clr-contact-name">
                {c.name}
                {c.primary && <span className="clr-contact-role">Primary</span>}
              </span>
              {c.phone ? (
                <a className="clr-link" href={telHref(c.phone)}>
                  <PhoneOutlined className="clr-link-icon" aria-hidden="true" />
                  <span>{c.phone}</span>
                </a>
              ) : <span />}
              {c.email ? (
                <a className="clr-link" href={`mailto:${c.email}`}>
                  <MailOutlined className="clr-link-icon" aria-hidden="true" />
                  <span>{c.email}</span>
                </a>
              ) : <span />}
            </li>
          ))}
        </ul>
      )}

      <dl className="clr-facts">
        {facts.map((f) => (
          <div key={f.label} className="clr-fact">
            <dt>{f.label}</dt>
            <dd className={f.value ? undefined : 'is-empty'}>{f.value || 'Empty'}</dd>
          </div>
        ))}
        <ClientSignatureFact clientId={client.id} clientName={client.display_name} />
      </dl>

      {client.notes && (
        <div className="clr-note">
          <PushpinOutlined className="clr-note-icon" aria-hidden="true" />
          <p>{client.notes}</p>
        </div>
      )}
    </header>
  );
};

// ─────────────────────────────────────────────
// Edit Client Modal
// ─────────────────────────────────────────────

interface EditClientModalProps {
  open: boolean;
  client: Client;
  onCancel: () => void;
  onSubmit: (values: Partial<ClientCreate>) => Promise<void>;
  loading: boolean;
}

const EditClientModal: React.FC<EditClientModalProps> = ({
  open,
  client,
  onCancel,
  onSubmit,
  loading,
}) => {
  const [form] = Form.useForm<ClientCreate>();
  const { sheetProps } = useSheetModal('tall');

  React.useEffect(() => {
    if (open) {
      form.setFieldsValue({
        display_name: client.display_name,
        nickname: client.nickname ?? undefined,
        owners: client.owners.length > 0 ? client.owners : [{ name: '', is_primary: true }],
        address: client.address,
        city: client.city,
        state: client.state,
        zipcode: client.zipcode,
        phone: client.phone,
        email: client.email,
        insurance_company: client.insurance_company,
        insurance_policy_number: client.insurance_policy_number,
        notes: client.notes,
      });
    }
  }, [open, client, form]);

  const handleFinish = async (values: ClientCreate) => {
    const owners = values.owners ?? [];
    const hasPrimary = owners.some((o) => o.is_primary);
    if (!hasPrimary && owners.length > 0) owners[0].is_primary = true;
    await onSubmit({ ...values, owners });
  };

  return (
    <Modal
      title={
        <Space>
          <EditOutlined />
          Edit Client
        </Space>
      }
      open={open}
      onCancel={onCancel}
      footer={null}
      width={760}
      {...sheetProps}
      destroyOnHidden
      maskClosable={false}
    >
      <Divider style={{ margin: '16px 0 24px' }} />
      <Form form={form} layout="vertical" className="cl-form" onFinish={handleFinish} scrollToFirstError>
        <Form.Item
          name="display_name"
          label="Display Name"
          rules={[{ required: true, message: 'Display name is required' }]}
        >
          <Input />
        </Form.Item>

        <NicknameFormItem />

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Owners</Divider>
        <Form.List
          name="owners"
          rules={[
            {
              validator: async (_, owners) => {
                if (!owners || owners.length < 1)
                  return Promise.reject(new Error('At least one owner is required'));
              },
            },
          ]}
        >
          {(fields, { add, remove }, { errors }) => (
            <>
              {fields.map(({ key, name, ...restField }) => (
                <Card key={key} size="small" style={{ marginBottom: 12, background: '#fafafa' }}
                  extra={
                    fields.length > 1 ? (
                      <MinusCircleOutlined
                        style={{ color: '#ff4d4f', cursor: 'pointer' }}
                        onClick={() => remove(name)}
                      />
                    ) : null
                  }
                >
                  <Row gutter={12}>
                    <Col xs={24} sm={10}>
                      <Form.Item {...restField} name={[name, 'name']} label="Name"
                        rules={[{ required: true, message: 'Required' }]} style={{ marginBottom: 8 }}>
                        <Input />
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={7}>
                      <Form.Item {...restField} name={[name, 'phone']} label="Phone" style={{ marginBottom: 8 }}>
                        <Input />
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={7}>
                      <Form.Item {...restField} name={[name, 'email']} label="Email"
                        rules={[{ type: 'email', message: 'Invalid email' }]} style={{ marginBottom: 8 }}>
                        <Input />
                      </Form.Item>
                    </Col>
                    <Col xs={24}>
                      <Form.Item {...restField} name={[name, 'is_primary']} valuePropName="checked" style={{ marginBottom: 0 }}>
                        <Checkbox>Primary contact</Checkbox>
                      </Form.Item>
                    </Col>
                  </Row>
                </Card>
              ))}
              <Form.Item>
                <Button type="dashed" onClick={() => add({ name: '', is_primary: false })} icon={<PlusOutlined />} block>
                  Add Owner
                </Button>
                <Form.ErrorList errors={errors} />
              </Form.Item>
            </>
          )}
        </Form.List>

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Address</Divider>
        <Form.Item name="address" label="Street Address">
          <AddressAutocomplete
            onSelect={(addr) => form.setFieldsValue({
              city: addr.city,
              state: addr.state,
              zipcode: addr.zip,
            })}
          />
        </Form.Item>
        <Row gutter={12}>
          <Col xs={24} sm={10}><Form.Item name="city" label="City"><Input /></Form.Item></Col>
          <Col xs={24} sm={7}>
            <Form.Item name="state" label="State">
              <Select showSearch allowClear>
                {US_STATES.map((s) => <Option key={s} value={s}>{s}</Option>)}
              </Select>
            </Form.Item>
          </Col>
          <Col xs={24} sm={7}><Form.Item name="zipcode" label="Zipcode"><Input /></Form.Item></Col>
        </Row>

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Contact</Divider>
        <Row gutter={12}>
          <Col xs={24} sm={12}><Form.Item name="phone" label="Phone"><Input /></Form.Item></Col>
          <Col xs={24} sm={12}>
            <Form.Item name="email" label="Email" rules={[{ type: 'email', message: 'Invalid email' }]}>
              <Input />
            </Form.Item>
          </Col>
        </Row>

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Insurance</Divider>
        <Row gutter={12}>
          <Col xs={24} sm={12}><Form.Item name="insurance_company" label="Insurance Company"><Input /></Form.Item></Col>
          <Col xs={24} sm={12}><Form.Item name="insurance_policy_number" label="Policy Number"><Input /></Form.Item></Col>
        </Row>

        <Form.Item name="notes" label="Notes">
          <Input.TextArea rows={3} />
        </Form.Item>

        <Form.Item className="ui-form-actions" style={{ marginBottom: 0, textAlign: 'right' }}>
          <Space>
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="primary" htmlType="submit" loading={loading}>Save Changes</Button>
          </Space>
        </Form.Item>
      </Form>
    </Modal>
  );
};

// ─────────────────────────────────────────────
// Add / Edit Claim Modal
// ─────────────────────────────────────────────

interface ClaimModalProps {
  open: boolean;
  clientId: string;
  editingClaim?: Claim | null;
  /** What a new one is; an existing one keeps its own */
  claimType?: ClaimType;
  onCancel: () => void;
  onSubmit: (values: ClaimCreate) => Promise<void>;
  loading: boolean;
}

// A cash job has no carrier, so it only opens and closes
const CASH_JOB_STATUSES: ClaimStatus[] = ['open', 'closed'];

const ClaimModal: React.FC<ClaimModalProps> = ({
  open,
  clientId,
  editingClaim,
  claimType = 'insurance',
  onCancel,
  onSubmit,
  loading,
}) => {
  const [form] = Form.useForm<ClaimCreate>();
  const { sheetProps } = useSheetModal('tall');
  const { sheetProps: paSheetProps } = useSheetModal();
  const { user } = useAuth();
  const isCash = (editingClaim ? editingClaim.claim_type : claimType) === 'cash';
  const noun = isCash ? 'Cash Job' : 'Claim';

  // PA contacts for the claim's Public Adjuster link. Loaded once the modal
  // opens rather than on page load, since most visits never edit a claim.
  const { data: paContacts = [], isLoading: paContactsLoading } = useQuery({
    queryKey: ['pa-contacts'],
    queryFn: () => companyService.listAllContacts('public_adjuster'),
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });

  const paContactOptions = React.useMemo(
    () => paContacts.map((c: any) => ({
      value: String(c.id),
      label: [c.name, c.company_name, c.email].filter(Boolean).join(' · '),
    })),
    [paContacts],
  );

  // "Add new PA" — so a PA that isn't in the directory yet can be created
  // here instead of sending the user off to the Company screen.
  const queryClient = useQueryClient();
  const [paModalOpen, setPaModalOpen] = useState(false);
  const [paSaving, setPaSaving] = useState(false);
  const [paForm] = Form.useForm();

  const { data: paCompanies = [] } = useQuery({
    queryKey: ['pa-companies'],
    queryFn: () => companyService.listCompaniesByType('public_adjuster'),
    enabled: paModalOpen,
    staleTime: 5 * 60 * 1000,
  });

  const handleCreatePaContact = async () => {
    const values = await paForm.validateFields();
    setPaSaving(true);
    try {
      // Either attach to an existing PA firm or create the firm first.
      let companyId: string = values.company_id;
      if (!companyId) {
        const company = await companyService.createCompany({
          name: values.new_company_name,
          company_type: 'public_adjuster',
        } as any);
        companyId = String((company as any).id);
      }

      const contact = await companyService.createContact(companyId, {
        name: values.name,
        email: values.email || undefined,
        phone: values.phone || undefined,
        title: values.title || undefined,
        is_primary: false,
        is_active: true,
      } as any);

      // Refresh the picker and select the contact we just made.
      await queryClient.invalidateQueries({ queryKey: ['pa-contacts'] });
      await queryClient.invalidateQueries({ queryKey: ['pa-companies'] });
      form.setFieldsValue({ pa_contact_id: String((contact as any).id) } as any);

      message.success('Public adjuster added');
      setPaModalOpen(false);
      paForm.resetFields();
    } catch (e: any) {
      message.error(e?.response?.data?.detail || 'Failed to add public adjuster');
    } finally {
      setPaSaving(false);
    }
  };

  React.useEffect(() => {
    if (open) {
      if (editingClaim) {
        form.setFieldsValue({
          pa_contact_id: editingClaim.pa_contact_id || undefined,
          company_ids: (editingClaim.companies ?? []).map(c => c.id),
          claim_number: editingClaim.claim_number,
          insurance_company: editingClaim.insurance_company,
          insurance_policy_number: editingClaim.insurance_policy_number,
          insurance_deductible: editingClaim.insurance_deductible,
          deductible_discount: editingClaim.deductible_discount,
          adjuster_name: editingClaim.adjuster_name,
          adjuster_phone: editingClaim.adjuster_phone,
          adjuster_email: editingClaim.adjuster_email,
          additional_adjusters: editingClaim.additional_adjusters ?? [],
          date_of_loss: editingClaim.date_of_loss ? dayjs(editingClaim.date_of_loss) as any : undefined,
          loss_description: editingClaim.loss_description,
          status: editingClaim.status,
          appraisal_date: editingClaim.appraisal_date ? dayjs(editingClaim.appraisal_date) as any : undefined,
          estimate_origin: editingClaim.estimate_origin,
          contractor_estimate_stage: editingClaim.contractor_estimate_stage,
          rebuild_estimate_company_id: editingClaim.rebuild_estimate_company_id || undefined,
          stage_override: editingClaim.stage_override || undefined,
          construction_started_at: editingClaim.construction_started_at ? dayjs(editingClaim.construction_started_at) as any : undefined,
          construction_completed_at: editingClaim.construction_completed_at ? dayjs(editingClaim.construction_completed_at) as any : undefined,
          notes: editingClaim.notes,
          initial_acv: editingClaim.current_acv,
          initial_rcv: editingClaim.current_rcv,
        });
      } else {
        form.resetFields();
        // The people creating it keep seeing it
        form.setFieldsValue({ company_ids: user?.company_ids ?? [] });
      }
    }
  }, [open, editingClaim, form, user?.company_ids]);

  const handleFinish = async (values: any) => {
    const payload: ClaimCreate = {
      ...values,
      ...(editingClaim ? {} : { claim_type: isCash ? 'cash' : 'insurance' }),
      client_id: clientId,
      date_of_loss: values.date_of_loss ? dayjs(values.date_of_loss).format('YYYY-MM-DD') : undefined,
      // null clears it; the field only renders for appraisal claims
      appraisal_date: values.appraisal_date ? dayjs(values.appraisal_date).format('YYYY-MM-DD') : null,
      // null hands the stage back to the claim's records
      stage_override: values.stage_override || null,
      construction_started_at: values.construction_started_at
        ? dayjs(values.construction_started_at).format('YYYY-MM-DD') : null,
      construction_completed_at: values.construction_completed_at
        ? dayjs(values.construction_completed_at).format('YYYY-MM-DD') : null,
      // '' clears it on an existing claim; a new claim just leaves it out
      rebuild_estimate_company_id: values.estimate_origin === 'contractor_prepared'
        ? (values.rebuild_estimate_company_id || (editingClaim ? '' : undefined))
        : undefined,
    };
    if (!values.claim_number && !isCash) {
      Modal.confirm({
        title: 'Claim Number is empty',
        content: 'Claim number is not entered. You can add it later when you receive it from the insurance company. Continue without claim number?',
        okText: 'Continue',
        cancelText: 'Go Back',
        onOk: async () => {
          await onSubmit(payload);
        },
      });
      return;
    }
    await onSubmit(payload);
  };

  return (
    <Modal
      title={
        <Space>
          <SafetyOutlined />
          {editingClaim ? `Edit ${noun}` : `Add New ${noun}`}
        </Space>
      }
      open={open}
      onCancel={onCancel}
      footer={null}
      width={700}
      {...sheetProps}
      destroyOnHidden
      maskClosable={false}
    >
      <Divider style={{ margin: '16px 0 24px' }} />
      <Form form={form} layout="vertical" className="cl-form" onFinish={handleFinish} scrollToFirstError>
        <Row gutter={12}>
          <Col xs={24} sm={12}>
            {isCash ? (
              <Form.Item name="claim_number" label="Job Number"
                tooltip="Your own reference for the job (optional)">
                <Input placeholder="e.g. 2026-014" />
              </Form.Item>
            ) : (
              <Form.Item name="claim_number" label="Claim Number"
                tooltip="Insurance claim number (can be added later)">
                <Input placeholder="e.g. CLM-2024-001" />
              </Form.Item>
            )}
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="status" label="Status" initialValue="open"
              tooltip={isCash ? undefined : 'Closed and Denied finish the claim; Appraisal puts it on the appraisal path. The Stage below follows from the claim\'s records.'}>
              <Select
                onChange={(v) => {
                  if (v === 'appraisal' && !form.getFieldValue('appraisal_date' as any)) {
                    form.setFieldsValue({ appraisal_date: dayjs() as any });
                  }
                }}
              >
                {Object.entries(CLAIM_STATUS_CONFIG)
                  .filter(([val]) => !isCash || CASH_JOB_STATUSES.includes(val as ClaimStatus))
                  .map(([val, cfg]) => (
                    <Option key={val} value={val}>{cfg.label}</Option>
                  ))}
              </Select>
            </Form.Item>
          </Col>
        </Row>

        <Form.Item
          name="company_ids"
          label="Companies"
          tooltip={`The companies working this ${noun.toLowerCase()}. Their people see it and its documents; nobody else does, except admins.`}
          rules={[{ required: true, type: 'array', min: 1, message: 'Pick at least one company' }]}
        >
          <CompanyMultiSelect placeholder="Pick the companies working it" />
        </Form.Item>

        {!isCash && (<>
        {/* Shown while in appraisal, and afterwards so a settled claim keeps the date */}
        <Form.Item
          noStyle
          shouldUpdate={(prev, cur) =>
            prev.status !== cur.status || (prev as any).appraisal_date !== (cur as any).appraisal_date}
        >
          {({ getFieldValue }) =>
            getFieldValue('status') === 'appraisal' || getFieldValue('appraisal_date' as any) ? (
              <Row gutter={12}>
                <Col xs={24} sm={12}>
                  <Form.Item
                    name="appraisal_date"
                    label="Moved to Appraisal"
                    tooltip="Appraisal is handled outside the supplement process, so no supplement estimate goes out after this date"
                  >
                    <DatePicker style={{ width: '100%' }} format="MM/DD/YYYY" />
                  </Form.Item>
                </Col>
              </Row>
            ) : null
          }
        </Form.Item>

        <Row gutter={12}>
          <Col xs={24}>
            <Form.Item
              name="stage_override"
              label="Stage"
              tooltip="Worked out from the WM job, follow-ups, supplements and depreciation. Pick a stage only when those records are behind; once they reach a later stage on their own, the claim follows them again."
            >
              <Select
                allowClear
                placeholder={editingClaim?.auto_stage && CLAIM_STAGE_CONFIG[editingClaim.auto_stage]
                  ? `Automatic (${CLAIM_STAGE_CONFIG[editingClaim.auto_stage].label})`
                  : 'Automatic'}
              >
                {OVERRIDE_STAGES.map((val) => (
                  <Option key={val} value={val}>{CLAIM_STAGE_CONFIG[val].label}</Option>
                ))}
              </Select>
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="construction_started_at" label="Construction Started"
              tooltip="Construction runs alongside the paperwork, usually from the first carrier estimate">
              <DatePicker style={{ width: '100%' }} format="MM/DD/YYYY" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="construction_completed_at" label="Construction Completed"
              tooltip="Once construction is finished and the supplement or appraisal is settled, the claim moves on to depreciation recovery">
              <DatePicker style={{ width: '100%' }} format="MM/DD/YYYY" />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={12}>
          <Col xs={24} sm={12}>
            <Form.Item name="estimate_origin" label="Rebuild Estimate From"
              tooltip="Usually the insurance company writes it. Some ask us to submit one for approval instead; then a company other than the WM one writes it">
              <Select allowClear placeholder="Not determined yet">
                {Object.entries(ESTIMATE_ORIGIN_CONFIG).map(([val, cfg]) => (
                  <Option key={val} value={val}>{cfg.label}</Option>
                ))}
              </Select>
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item noStyle shouldUpdate={(prev, cur) => prev.estimate_origin !== cur.estimate_origin}>
              {({ getFieldValue }) =>
                getFieldValue('estimate_origin') === 'contractor_prepared' ? (
                  <Form.Item name="contractor_estimate_stage" label="Contractor Estimate Stage">
                    <Select allowClear placeholder="Select stage">
                      {CONTRACTOR_ESTIMATE_STAGE_ORDER.map((val) => (
                        <Option key={val} value={val}>
                          {CONTRACTOR_ESTIMATE_STAGE_LABELS[val]}
                        </Option>
                      ))}
                    </Select>
                  </Form.Item>
                ) : null
              }
            </Form.Item>
          </Col>
        </Row>

        {/* The carrier asked us for the rebuild estimate: a company other than
            the WM one writes and sends it */}
        <Form.Item noStyle shouldUpdate={(prev, cur) => prev.estimate_origin !== cur.estimate_origin}>
          {({ getFieldValue }) =>
            getFieldValue('estimate_origin') === 'contractor_prepared' ? (
              <Row gutter={12}>
                <Col xs={24} sm={12}>
                  <Form.Item
                    name="rebuild_estimate_company_id"
                    label="Rebuild Estimate Written By"
                    tooltip="Must be a company other than the one that did the water mitigation"
                  >
                    <RebuildEstimateCompanySelect wmCompanyIds={editingClaim?.wm_company_ids} />
                  </Form.Item>
                </Col>
              </Row>
            ) : null
          }
        </Form.Item>

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Insurance Details</Divider>
        <Row gutter={12}>
          <Col xs={24} sm={12}>
            <Form.Item name="insurance_company" label="Insurance Company">
              <Input placeholder="e.g. Allstate" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="insurance_policy_number" label="Policy Number">
              <Input />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="insurance_deductible" label="Deductible">
              <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="deductible_discount" label="Deductible Discount"
              tooltip="Part of the deductible we waived for the homeowner. Comes out of company income.">
              <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="date_of_loss" label="Date of Loss">
              <DatePicker style={{ width: '100%' }} format="MM/DD/YYYY" />
            </Form.Item>
          </Col>
        </Row>

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Adjuster</Divider>
        <Row gutter={12}>
          <Col xs={24} sm={8}>
            <Form.Item name="adjuster_name" label="Adjuster Name">
              <Input />
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="adjuster_phone" label="Adjuster Phone">
              <Input />
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="adjuster_email" label="Adjuster Email"
              rules={[{ type: 'email', message: 'Invalid email' }]}>
              <Input />
            </Form.Item>
          </Col>
        </Row>
        <AdditionalAdjustersFields />

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Public Adjuster</Divider>
        <Row gutter={12}>
          <Col xs={24}>
            <Form.Item
              name="pa_contact_id"
              label="Public Adjuster"
              extra="Links the claim to a PA contact. Water mitigation sheet sync sets this automatically, but any claim can be linked here — including rebuild-only claims."
            >
              <Select
                allowClear
                showSearch
                loading={paContactsLoading}
                placeholder="No public adjuster"
                optionFilterProp="label"
                options={paContactOptions}
                popupRender={(menu) => (
                  <>
                    {menu}
                    <Divider style={{ margin: '4px 0' }} />
                    <Button
                      type="link"
                      icon={<PlusOutlined />}
                      style={{ width: '100%', textAlign: 'left' }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setPaModalOpen(true)}
                    >
                      Add new public adjuster
                    </Button>
                  </>
                )}
              />
            </Form.Item>
          </Col>
        </Row>

        <Divider orientation="left" plain style={{ marginBottom: 8 }}>Initial Amounts</Divider>
        <Row gutter={12}>
          <Col xs={24} sm={12}>
            <Form.Item name="initial_acv" label="Initial ACV">
              <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="initial_rcv" label="Initial RCV">
              <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
            </Form.Item>
          </Col>
        </Row>
        </>)}

        {isCash ? (
          <Form.Item name="loss_description" label="Job Description">
            <Input.TextArea rows={2} placeholder="What the job is, e.g. kitchen remodel, fence repair..." />
          </Form.Item>
        ) : (
          <Form.Item name="loss_description" label="Loss Description">
            <Input.TextArea rows={2} placeholder="Brief description of the loss event..." />
          </Form.Item>
        )}
        <Form.Item name="notes" label="Notes">
          <Input.TextArea rows={2} />
        </Form.Item>

        <Form.Item className="ui-form-actions" style={{ marginBottom: 0, textAlign: 'right' }}>
          <Space>
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="primary" htmlType="submit" loading={loading}>
              {editingClaim ? 'Save Changes' : `Create ${noun}`}
            </Button>
          </Space>
        </Form.Item>
      </Form>

      <Modal
        title="Add Public Adjuster"
        open={paModalOpen}
        onOk={handleCreatePaContact}
        onCancel={() => { setPaModalOpen(false); paForm.resetFields(); }}
        confirmLoading={paSaving}
        okText="Add"
        destroyOnClose
        {...paSheetProps}
      >
        <Form form={paForm} layout="vertical" className="cl-form" preserve={false}>
          <Form.Item
            name="company_id"
            label="PA Company"
            extra="Leave empty to create a new company."
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Select existing company"
              options={paCompanies.map((c) => ({ value: c.id, label: c.name }))}
            />
          </Form.Item>
          <Form.Item
            noStyle
            shouldUpdate={(prev, cur) => prev.company_id !== cur.company_id}
          >
            {({ getFieldValue }) => !getFieldValue('company_id') && (
              <Form.Item
                name="new_company_name"
                label="New Company Name"
                rules={[{ required: true, message: 'Enter the PA company name' }]}
              >
                <Input placeholder="e.g. Fair Claims Advocates" />
              </Form.Item>
            )}
          </Form.Item>
          <Form.Item
            name="name"
            label="Contact Name"
            rules={[{ required: true, message: 'Enter the contact name' }]}
          >
            <Input placeholder="e.g. Angel Seo" />
          </Form.Item>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="email"
                label="Email"
                rules={[{ type: 'email', message: 'Invalid email' }]}
              >
                <Input placeholder="pa@example.com" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="phone" label="Phone">
                <Input />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="title" label="Title">
            <Input placeholder="e.g. Senior Public Adjuster" />
          </Form.Item>
        </Form>
      </Modal>
    </Modal>
  );
};

// ─────────────────────────────────────────────
// Add Negotiation Modal
// ─────────────────────────────────────────────

// Editable amounts per extracted section, and the revision total each sums into
const SECTION_AMOUNT_FIELDS = [
  { key: 'rcv', label: 'RCV', width: 130, total: 'rcv_amount' },
  { key: 'depreciation', label: 'Depreciation', width: 130, total: 'depreciation_amount' },
  { key: 'deductible', label: 'Deductible', width: 120, total: 'deductible' },
  { key: 'net_acv', label: 'Net ACV', width: 130, total: 'acv_amount' },
] as const;

type SectionTotals = Record<(typeof SECTION_AMOUNT_FIELDS)[number]['total'], number>;

const sumSectionTotals = (sections: NegotiationSection[]): SectionTotals => ({
  rcv_amount: sections.reduce((s, sec) => s + (sec.rcv || 0), 0),
  acv_amount: sections.reduce((s, sec) => s + (sec.net_acv || 0), 0),
  depreciation_amount: sections.reduce((s, sec) => s + (sec.depreciation || 0), 0),
  deductible: sections.reduce((s, sec) => s + (sec.deductible || 0), 0),
});

interface SectionAmountsEditorProps {
  sections: NegotiationSection[];
  onChange: (sections: NegotiationSection[]) => void;
  isPhone: boolean;
}

/** Each section's amounts as inputs, with the revision total they sum to.
    Used when adding a revision from a PDF and when editing a saved one. */
const SectionAmountsEditor: React.FC<SectionAmountsEditorProps> = ({ sections, onChange, isPhone }) => {
  const totals = sumSectionTotals(sections);

  const handleSectionEdit = (idx: number, field: keyof NegotiationSection, value: number | null) => {
    const updated = [...sections];
    updated[idx] = { ...updated[idx], [field]: value ?? 0 };
    onChange(updated);
  };

  const sectionColumns: ColumnsType<NegotiationSection & { _idx: number }> = [
    {
      title: 'Section',
      dataIndex: 'section_name',
      key: 'section_name',
      width: 200,
      ellipsis: true,
    },
    ...SECTION_AMOUNT_FIELDS.map((f) => ({
      title: f.label,
      dataIndex: f.key,
      key: f.key,
      width: f.width,
      render: (val: number, record: NegotiationSection & { _idx: number }) => (
        <InputNumber
          size="small"
          prefix="$"
          value={val}
          onChange={(v) => handleSectionEdit(record._idx, f.key, v)}
          style={{ width: '100%' }}
          min={0}
          step={100}
        />
      ),
    })),
  ];

  // Phones: each section's amounts as a labelled two-by-two grid, total below
  return isPhone ? (
    <div className="cl-sec-edit">
      {sections.map((sec, idx) => (
        <div key={`${sec.section_name}-${idx}`} className="cl-sec-edit-item">
          <div className="cl-sec-edit-name">{sec.section_name}</div>
          <div className="cl-sec-edit-grid">
            {SECTION_AMOUNT_FIELDS.map((f) => (
              <label key={f.key} className="cl-sec-edit-field">
                <span>{f.label}</span>
                <InputNumber
                  prefix="$"
                  value={sec[f.key]}
                  onChange={(v) => handleSectionEdit(idx, f.key, v)}
                  style={{ width: '100%' }}
                  min={0}
                  step={100}
                  inputMode="decimal"
                />
              </label>
            ))}
          </div>
        </div>
      ))}
      <div className="cl-sec-edit-totals">
        <div className="cl-sec-edit-name">Total</div>
        <div className="cl-rev-section-grid">
          {SECTION_AMOUNT_FIELDS.map((f) => (
            <React.Fragment key={f.key}>
              <span>{f.label}</span>
              <span><strong>{formatCurrency(totals[f.total])}</strong></span>
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  ) : (
    <Table
      size="small"
      rowKey={(r) => `${r.section_name}-${r._idx}`}
      columns={sectionColumns}
      dataSource={sections.map((s, i) => ({ ...s, _idx: i }))}
      pagination={false}
      scroll={{ x: 600 }}
      style={{ marginBottom: 12 }}
      summary={() => (
        <Table.Summary fixed>
          <Table.Summary.Row>
            <Table.Summary.Cell index={0}>
              <Text strong>Total</Text>
            </Table.Summary.Cell>
            {SECTION_AMOUNT_FIELDS.map((f, i) => (
              <Table.Summary.Cell key={f.key} index={i + 1}>
                <Text strong>{formatCurrency(totals[f.total])}</Text>
              </Table.Summary.Cell>
            ))}
          </Table.Summary.Row>
        </Table.Summary>
      )}
    />
  );
};

interface NegotiationModalProps {
  open: boolean;
  clientId: string;
  claimId: string;
  onCancel: () => void;
  onSubmit: (values: Omit<ClaimNegotiationCreate, 'claim_id'>) => Promise<void>;
  loading: boolean;
  /** Preselected revision type (an appraisal claim's next estimate is usually the award) */
  defaultRevisionType?: ClaimNegotiation['revision_type'];
  /** Start from a PDF that came by email (the claim's received mail) instead of an upload */
  emailAttachment?: EmailEstimateAttachment | null;
}

// Also opened from a PDF shared from a phone (SharedPdf page)
export const NegotiationModal: React.FC<NegotiationModalProps> = ({
  open,
  clientId,
  claimId,
  onCancel,
  onSubmit,
  loading,
  defaultRevisionType,
  emailAttachment,
}) => {
  const [form] = Form.useForm();
  const { isPhone, sheetProps } = useSheetModal('tall');
  const [activeTab, setActiveTab] = useState<'pdf' | 'manual'>('pdf');
  const [extracting, setExtracting] = useState(false);
  const [extraction, setExtraction] = useState<PdfExtractionResult | null>(null);
  const [editedSections, setEditedSections] = useState<NegotiationSection[]>([]);
  // The emailed PDF the revision is made from, until another one is uploaded
  const [fromEmail, setFromEmail] = useState<EmailEstimateAttachment | null>(null);
  const [emailReadError, setEmailReadError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return undefined;
    form.resetFields();
    if (defaultRevisionType) form.setFieldsValue({ revision_type: defaultRevisionType });
    setActiveTab('pdf');
    setExtraction(null);
    setEditedSections([]);
    setExtracting(false);
    setEmailReadError(null);
    setFromEmail(emailAttachment ?? null);
    if (!emailAttachment) return undefined;

    // "Pat Lee <pat@carrier.com>" is Pat Lee; a bare address stays as it is
    const senderName = (emailAttachment.sender || '')
      .replace(/\s*<[^>]*>\s*$/, '').replace(/^"(.*)"$/, '$1').trim();
    form.setFieldsValue({
      date_received: emailAttachment.receivedAt ? dayjs(emailAttachment.receivedAt) : undefined,
      received_from: senderName || emailAttachment.sender || undefined,
    });
    let closed = false;
    setExtracting(true);
    emailIngestionService.extractLogEstimate(emailAttachment.logId)
      .then((result) => {
        if (closed) return;
        setExtraction(result);
        setEditedSections(result.sections || []);
      })
      .catch((err: any) => {
        if (closed) return;
        setEmailReadError(err?.response?.data?.detail || "Couldn't read the amounts from this PDF");
      })
      .finally(() => { if (!closed) setExtracting(false); });
    return () => { closed = true; };
  }, [open, form, defaultRevisionType, emailAttachment]);

  const handlePdfUpload = async (file: File) => {
    setExtracting(true);
    try {
      const result = await negotiationService.extractPdf(clientId, claimId, file);
      // An uploaded PDF replaces the emailed one
      setFromEmail(null);
      setEmailReadError(null);
      setExtraction(result);
      setEditedSections(result.sections || []);
      message.success(`Extracted ${result.sections.length} section(s) from PDF`);
    } catch (err: any) {
      message.error(err?.response?.data?.detail || 'Failed to extract PDF');
    } finally {
      setExtracting(false);
    }
    return false; // prevent antd auto upload
  };

  const computedTotals = React.useMemo(
    () => (editedSections.length ? sumSectionTotals(editedSections) : null),
    [editedSections],
  );

  const handleFinish = async (values: any) => {
    const payload: any = {
      ...values,
      date_received: values.date_received
        ? dayjs(values.date_received).format('YYYY-MM-DD')
        : undefined,
    };

    if (activeTab === 'pdf' && extraction && editedSections.length > 0) {
      payload.sections_data = editedSections;
      payload.file_id = extraction.file_id;
      if (computedTotals) {
        payload.acv_amount = computedTotals.acv_amount;
        payload.rcv_amount = computedTotals.rcv_amount;
        payload.depreciation_amount = computedTotals.depreciation_amount;
        payload.deductible = computedTotals.deductible;
      }
    }
    // The emailed PDF stays the revision's document with amounts typed by hand too
    if (fromEmail) payload.email_log_id = fromEmail.logId;

    await onSubmit(payload);
  };

  const pickAnotherPdf = () => {
    setExtraction(null);
    setEditedSections([]);
    setFromEmail(null);
    setEmailReadError(null);
  };

  return (
    <Modal
      title={
        <Space>
          <DollarOutlined />
          Add Negotiation Revision
        </Space>
      }
      open={open}
      onCancel={onCancel}
      footer={null}
      width={800}
      {...sheetProps}
      destroyOnHidden
      maskClosable={false}
    >
      <Divider style={{ margin: '16px 0 16px' }} />

      <Tabs
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as 'pdf' | 'manual')}
        items={[
          {
            key: 'pdf',
            label: (
              <span><FilePdfOutlined /> Upload Insurance Estimate</span>
            ),
            children: (
              <div>
                {fromEmail && emailReadError && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    message={`Couldn't read the amounts from ${fromEmail.fileName}`}
                    description={(
                      <>
                        {emailReadError}. Enter them under Manual Entry; the {fromEmail.fromPhone ? 'shared' : 'emailed'} PDF is
                        still saved with the revision. Or drop another PDF below.
                      </>
                    )}
                  />
                )}
                {!extraction && (
                  <Upload.Dragger
                    accept=".pdf"
                    showUploadList={false}
                    beforeUpload={handlePdfUpload}
                    disabled={extracting}
                    style={{ marginBottom: 16 }}
                  >
                    {extracting ? (
                      <div style={{ padding: '20px 0' }}>
                        <Spin size="large" />
                        <p style={{ marginTop: 12, color: '#666' }}>
                          Analyzing insurance estimate PDF...
                        </p>
                      </div>
                    ) : (
                      <div style={{ padding: '20px 0' }}>
                        <p className="ant-upload-drag-icon">
                          <UploadOutlined style={{ fontSize: 32, color: '#1890ff' }} />
                        </p>
                        <p className="ant-upload-text">
                          Drag & drop insurance estimate PDF here
                        </p>
                        <p className="ant-upload-hint">
                          AI will extract summary sections and amounts automatically
                        </p>
                      </div>
                    )}
                  </Upload.Dragger>
                )}

                {extraction && (
                  <div>
                    {/* A long file name wraps on its own line; tag and Re-upload follow */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <Text strong style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <FilePdfOutlined style={{ color: '#ff4d4f', marginRight: 8 }} />
                        {extraction.file_name}
                      </Text>
                      <Tag color="blue" style={{ margin: 0 }}>{editedSections.length} section(s)</Tag>
                      {fromEmail && <Tag style={{ margin: 0 }}>{fromEmail.fromPhone ? 'Shared from phone' : 'From email'}</Tag>}
                      <Button
                        size="small"
                        style={{ marginLeft: 'auto' }}
                        onClick={pickAnotherPdf}
                      >
                        {fromEmail ? 'Use another PDF' : 'Re-upload'}
                      </Button>
                    </div>

                    {extraction.validation.is_valid ? (
                      <Alert
                        type="success"
                        message="All amounts verified"
                        icon={<CheckCircleOutlined />}
                        showIcon
                        style={{ marginBottom: 12 }}
                      />
                    ) : (
                      <Alert
                        type="warning"
                        message="Verification warnings"
                        description={
                          <ul style={{ margin: 0, paddingLeft: 20 }}>
                            {extraction.validation.warnings.map((w, i) => (
                              <li key={i} style={{ fontSize: 12 }}>{w}</li>
                            ))}
                          </ul>
                        }
                        icon={<WarningOutlined />}
                        showIcon
                        style={{ marginBottom: 12 }}
                      />
                    )}

                    <SectionAmountsEditor sections={editedSections} onChange={setEditedSections} isPhone={isPhone} />
                  </div>
                )}
              </div>
            ),
          },
          {
            key: 'manual',
            label: (
              <span><EditOutlined /> Manual Entry</span>
            ),
            children: null, // Manual fields are shared below
          },
        ]}
      />

      <Form form={form} layout="vertical" className="cl-form" onFinish={handleFinish} scrollToFirstError>
        <Row gutter={12}>
          <Col xs={24} sm={8}>
            <Form.Item name="revision_type" label="Revision Type"
              rules={[{ required: true, message: 'Revision type is required' }]}>
              <Select placeholder="Select type">
                {Object.entries(REVISION_TYPE_CONFIG).map(([val, cfg]) => (
                  <Option key={val} value={val}>{cfg.label}</Option>
                ))}
              </Select>
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="estimate_category" label="Category"
              tooltip="Revision numbers are tracked separately per category">
              <Select allowClear placeholder="Select category">
                {Object.entries(ESTIMATE_CATEGORY_CONFIG).map(([val, cfg]) => (
                  <Option key={val} value={val}>{cfg.label}</Option>
                ))}
              </Select>
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="date_received" label="Date Received">
              <DatePicker style={{ width: '100%' }} format="MM/DD/YYYY" />
            </Form.Item>
          </Col>
        </Row>

        {activeTab === 'manual' && (
          <>
            <Row gutter={12}>
              <Col xs={24} sm={8}>
                <Form.Item name="acv_amount" label="ACV Amount">
                  <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={8}>
                <Form.Item name="rcv_amount" label="RCV Amount">
                  <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={8}>
                <Form.Item name="depreciation_amount" label="Depreciation">
                  <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col xs={24} sm={12}>
                <Form.Item name="deductible" label="Deductible">
                  <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12}>
                <Form.Item name="received_from" label="Received From">
                  <Input placeholder="e.g. Adjuster name" />
                </Form.Item>
              </Col>
            </Row>
          </>
        )}

        {activeTab === 'pdf' && (
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="received_from" label="Received From">
                <Input placeholder="e.g. Adjuster name" />
              </Form.Item>
            </Col>
          </Row>
        )}

        <Form.Item name="notes" label="Notes">
          <Input.TextArea rows={2} />
        </Form.Item>

        <Form.Item className="ui-form-actions" style={{ marginBottom: 0, textAlign: 'right' }}>
          <Space>
            <Button onClick={onCancel}>Cancel</Button>
            <Button
              type="primary"
              htmlType="submit"
              loading={loading}
              disabled={activeTab === 'pdf' && !extraction}
            >
              Add Revision
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </Modal>
  );
};

// ─────────────────────────────────────────────
// Edit Negotiation Modal
// ─────────────────────────────────────────────

interface EditNegotiationModalProps {
  open: boolean;
  negotiation: ClaimNegotiation | null;
  onCancel: () => void;
  onSubmit: (values: Partial<ClaimNegotiationCreate>) => Promise<void>;
  loading: boolean;
}

/** Correct a saved revision by hand: an amount the PDF read wrong, or a typo
    in a manual entry. Revisions read from a PDF are corrected section by
    section and their totals follow; the rest edit the totals directly. */
const EditNegotiationModal: React.FC<EditNegotiationModalProps> = ({
  open,
  negotiation,
  onCancel,
  onSubmit,
  loading,
}) => {
  const { isPhone, sheetProps } = useSheetModal('tall');
  return (
    <Modal
      title={
        <Space>
          <EditOutlined />
          Edit Revision{negotiation ? ` #${negotiation.revision_number}` : ''}
        </Space>
      }
      open={open}
      onCancel={onCancel}
      footer={null}
      width={800}
      {...sheetProps}
      destroyOnHidden
      maskClosable={false}
    >
      {negotiation && (
        <EditNegotiationForm
          key={negotiation.id}
          negotiation={negotiation}
          isPhone={isPhone}
          onCancel={onCancel}
          onSubmit={onSubmit}
          loading={loading}
        />
      )}
    </Modal>
  );
};

// Mounted fresh for each revision, so the form and sections start from it
const EditNegotiationForm: React.FC<{
  negotiation: ClaimNegotiation;
  isPhone: boolean;
  onCancel: () => void;
  onSubmit: (values: Partial<ClaimNegotiationCreate>) => Promise<void>;
  loading: boolean;
}> = ({ negotiation, isPhone, onCancel, onSubmit, loading }) => {
  const [form] = Form.useForm();
  const [sections, setSections] = useState<NegotiationSection[]>(negotiation.sections_data ?? []);
  const hasSections = sections.length > 0;
  const fileId = negotiation.file_download_id;

  const handleFinish = async (values: any) => {
    // null clears a field the user emptied
    const payload: any = {
      revision_type: values.revision_type,
      estimate_category: values.estimate_category ?? null,
      date_received: values.date_received ? dayjs(values.date_received).format('YYYY-MM-DD') : null,
      received_from: values.received_from || null,
      notes: values.notes || null,
    };
    if (hasSections) {
      // The server sums the sections into the revision's totals
      payload.sections_data = sections;
    } else {
      payload.acv_amount = values.acv_amount ?? 0;
      payload.rcv_amount = values.rcv_amount ?? 0;
      payload.depreciation_amount = values.depreciation_amount ?? 0;
      payload.deductible = values.deductible ?? 0;
    }
    await onSubmit(payload);
  };

  return (
    <>
      <Divider style={{ margin: '16px 0 16px' }} />
      <Form
        form={form}
        layout="vertical"
        className="cl-form"
        onFinish={handleFinish}
        scrollToFirstError
        initialValues={{
          revision_type: negotiation.revision_type,
          estimate_category: negotiation.estimate_category ?? undefined,
          date_received: negotiation.date_received ? dayjs(negotiation.date_received) : undefined,
          received_from: negotiation.received_from,
          notes: negotiation.notes,
          acv_amount: negotiation.acv_amount,
          rcv_amount: negotiation.rcv_amount,
          depreciation_amount: negotiation.depreciation_amount,
          deductible: negotiation.deductible,
        }}
      >
        {fileId && (
          <div style={{ marginBottom: 12 }}>
            <a
              href={`${fileService.getDownloadUrl(fileId)}?inline=true`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ overflowWrap: 'anywhere' }}
            >
              <FilePdfOutlined style={{ color: '#ff4d4f', marginRight: 6 }} />
              {negotiation.document_name || 'View PDF'}
            </a>
          </div>
        )}

        <Row gutter={12}>
          <Col xs={24} sm={8}>
            <Form.Item name="revision_type" label="Revision Type"
              rules={[{ required: true, message: 'Revision type is required' }]}>
              <Select placeholder="Select type">
                {Object.entries(REVISION_TYPE_CONFIG).map(([val, cfg]) => (
                  <Option key={val} value={val}>{cfg.label}</Option>
                ))}
              </Select>
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="estimate_category" label="Category">
              <Select allowClear placeholder="Select category">
                {Object.entries(ESTIMATE_CATEGORY_CONFIG).map(([val, cfg]) => (
                  <Option key={val} value={val}>{cfg.label}</Option>
                ))}
              </Select>
            </Form.Item>
          </Col>
          <Col xs={24} sm={8}>
            <Form.Item name="date_received" label="Date Received">
              <DatePicker style={{ width: '100%' }} format="MM/DD/YYYY" />
            </Form.Item>
          </Col>
        </Row>

        {hasSections ? (
          <>
            <Text type="secondary" style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>
              Amounts by section, as read from the PDF. The revision's totals are the sum of these.
            </Text>
            <SectionAmountsEditor sections={sections} onChange={setSections} isPhone={isPhone} />
          </>
        ) : (
          <Row gutter={12}>
            <Col xs={24} sm={8}>
              <Form.Item name="acv_amount" label="ACV Amount">
                <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} inputMode="decimal" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="rcv_amount" label="RCV Amount">
                <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} inputMode="decimal" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="depreciation_amount" label="Depreciation">
                <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} inputMode="decimal" />
              </Form.Item>
            </Col>
          </Row>
        )}

        <Row gutter={12}>
          {!hasSections && (
            <Col xs={24} sm={12}>
              <Form.Item name="deductible" label="Deductible">
                <InputNumber prefix="$" style={{ width: '100%' }} min={0} step={100} inputMode="decimal" />
              </Form.Item>
            </Col>
          )}
          <Col xs={24} sm={12}>
            <Form.Item name="received_from" label="Received From">
              <Input placeholder="e.g. Adjuster name" />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item name="notes" label="Notes">
          <Input.TextArea rows={2} />
        </Form.Item>

        <Form.Item className="ui-form-actions" style={{ marginBottom: 0, textAlign: 'right' }}>
          <Space>
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="primary" htmlType="submit" loading={loading}>
              Save Changes
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </>
  );
};

// ─────────────────────────────────────────────
// Negotiation History Table (inside Collapse)
// ─────────────────────────────────────────────

interface NegotiationHistoryProps {
  clientId: string;
  claim: Claim;
}

// Adds a revision from the Add revision dialog, wherever it is opened from
export const useCreateNegotiation = (clientId: string, claimId: string, onDone: () => void) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: Omit<ClaimNegotiationCreate, 'claim_id'>) =>
      negotiationService.create(clientId, claimId, { ...payload, claim_id: claimId }),
    onSuccess: (_result, payload) => {
      message.success('Negotiation revision added.');
      queryClient.invalidateQueries({ queryKey: ['negotiations', clientId, claimId] });
      queryClient.invalidateQueries({ queryKey: ['claims', clientId] });
      queryClient.invalidateQueries({ queryKey: ['client', clientId] });
      if (payload.email_log_id) {
        // The emailed PDF is filed now
        queryClient.invalidateQueries({ queryKey: ['received-attachments'] });
        queryClient.invalidateQueries({ queryKey: ['ingested-emails-claim', claimId] });
        queryClient.invalidateQueries({ queryKey: ['email-ingestion-logs'] });
        queryClient.invalidateQueries({ queryKey: ['email-ingestion-stats'] });
        queryClient.invalidateQueries({ queryKey: ['client-all-documents'] });
      }
      onDone();
    },
    onError: (err: any) => {
      message.error(err?.response?.data?.detail || 'Failed to add revision.');
    },
  });
};

const NegotiationHistory: React.FC<NegotiationHistoryProps> = ({ clientId, claim }) => {
  const [negModalOpen, setNegModalOpen] = useState(false);
  // Kept after the dialog closes so it doesn't empty while animating out
  const [editingNeg, setEditingNeg] = useState<ClaimNegotiation | null>(null);
  const [editNegOpen, setEditNegOpen] = useState(false);
  const [appraisalModalOpen, setAppraisalModalOpen] = useState(false);
  const [appraisalDate, setAppraisalDate] = useState<dayjs.Dayjs | null>(null);
  const [uploadingNegId, setUploadingNegId] = useState<string | null>(null);
  const [openSectionsId, setOpenSectionsId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const screens = Grid.useBreakpoint();
  const isPhone = !screens.md;
  const { sheetProps: appraisalSheetProps } = useSheetModal();

  const { data, isLoading } = useQuery({
    queryKey: ['negotiations', clientId, claim.id],
    queryFn: () => negotiationService.listByClaim(clientId, claim.id),
    refetchOnMount: 'always',
  });

  const negotiations = data?.negotiations ?? [];

  const createNegMutation = useCreateNegotiation(clientId, claim.id, () => setNegModalOpen(false));

  const deleteNegMutation = useMutation({
    mutationFn: (negotiationId: string) =>
      negotiationService.delete(clientId, claim.id, negotiationId),
    onSuccess: () => {
      message.success('Insurance estimate deleted.');
      queryClient.invalidateQueries({ queryKey: ['negotiations', clientId, claim.id] });
      queryClient.invalidateQueries({ queryKey: ['claims', clientId] });
      queryClient.invalidateQueries({ queryKey: ['client', clientId] });
      // An emailed PDF it was made from waits to be filed again
      queryClient.invalidateQueries({ queryKey: ['received-attachments'] });
      queryClient.invalidateQueries({ queryKey: ['ingested-emails-claim', claim.id] });
    },
    onError: () => message.error('Failed to delete.'),
  });

  // Hand edit of a saved revision; the claim's current amounts follow on the server
  const updateNegMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Partial<ClaimNegotiationCreate> }) =>
      negotiationService.update(clientId, claim.id, id, payload),
    onSuccess: () => {
      message.success('Revision updated.');
      queryClient.invalidateQueries({ queryKey: ['negotiations', clientId, claim.id] });
      queryClient.invalidateQueries({ queryKey: ['claims', clientId] });
      queryClient.invalidateQueries({ queryKey: ['client', clientId] });
      setEditNegOpen(false);
    },
    onError: (err: any) => {
      message.error(err?.response?.data?.detail || 'Failed to update revision.');
    },
  });

  const openEditNeg = (record: ClaimNegotiation) => {
    setEditingNeg(record);
    setEditNegOpen(true);
  };

  // Appraisal: the claim leaves negotiation and is settled outside the
  // supplement process. The date stays once the claim settles.
  const inAppraisal = claim.status === 'appraisal';
  const wentToAppraisal = inAppraisal || !!claim.appraisal_date;

  const appraisalMutation = useMutation({
    mutationFn: (payload: Partial<ClaimCreate>) => claimService.update(clientId, claim.id, payload),
    onSuccess: (_data, payload) => {
      message.success(
        payload.status !== 'appraisal' ? 'Claim moved back to negotiation.'
          : inAppraisal ? 'Appraisal date updated.' : 'Claim moved to appraisal.',
      );
      queryClient.invalidateQueries({ queryKey: ['claims', clientId] });
      queryClient.invalidateQueries({ queryKey: ['client', clientId] });
      setAppraisalModalOpen(false);
    },
    onError: (err: any) => {
      message.error(err?.response?.data?.detail || 'Failed to update claim.');
    },
  });

  const openAppraisalModal = () => {
    setAppraisalDate(claim.appraisal_date ? dayjs(claim.appraisal_date) : dayjs());
    setAppraisalModalOpen(true);
  };

  // Sort by category then revision number. Delta compares against the previous
  // revision *within the same category* — comparing a WM revision against a
  // reconstruction one produces a meaningless difference.
  const sorted = [...negotiations].sort((a, b) => {
    const catA = a.estimate_category || '';
    const catB = b.estimate_category || '';
    if (catA !== catB) return catA.localeCompare(catB);
    return a.revision_number - b.revision_number;
  });

  const prevInCategory = (record: ClaimNegotiation): ClaimNegotiation | null => {
    const sameCat = sorted.filter(
      (n) => (n.estimate_category || '') === (record.estimate_category || ''),
    );
    const idx = sameCat.findIndex((n) => n.id === record.id);
    return idx > 0 ? sameCat[idx - 1] : null;
  };

  // The last estimate on file when the claim moved to appraisal: received
  // (or, without a received date, added) on or before the appraisal date.
  const revisionDate = (n: ClaimNegotiation) => dayjs(n.date_received || n.created_at);
  const isLater = (a: ClaimNegotiation, b: ClaimNegotiation) => {
    const da = revisionDate(a);
    const db = revisionDate(b);
    if (!da.isSame(db)) return da.isAfter(db);
    return dayjs(a.created_at).isAfter(dayjs(b.created_at));
  };
  const lastBeforeAppraisal = wentToAppraisal
    ? negotiations
        .filter((n) => !claim.appraisal_date
          || !revisionDate(n).isAfter(dayjs(claim.appraisal_date), 'day'))
        .reduce<ClaimNegotiation | null>((latest, n) => (!latest || isLater(n, latest) ? n : latest), null)
    : null;
  const appraisalAfter = !lastBeforeAppraisal
    ? 'before any carrier estimate'
    : `${lastBeforeAppraisal.revision_type === 'initial'
        ? 'after the initial estimate'
        : `after ${REVISION_TYPE_CONFIG[lastBeforeAppraisal.revision_type]?.label ?? 'revision'} #${lastBeforeAppraisal.revision_number}`
      } (RCV ${formatCurrency(lastBeforeAppraisal.rcv_amount)})`;

  // View / replace / delete the revision's PDF (table cell and phone row)
  const renderFileActions = (record: ClaimNegotiation) => {
    const fileId = record.file_download_id;
    return (
      <Space size={2} className="cl-row-actions">
        {fileId ? (
          <Tooltip title={record.document_name || 'View PDF'}>
            <a
              className="cl-file-link sup-pdf-link"
              href={`${fileService.getDownloadUrl(fileId)}?inline=true`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`View PDF${record.document_name ? `: ${record.document_name}` : ''}`}
            >
              <FilePdfOutlined />
            </a>
          </Tooltip>
        ) : record.document_url ? (
          <Tooltip title="PDF file not found">
            <span className="cl-file-missing" aria-label="PDF file not found"><FilePdfOutlined /></span>
          </Tooltip>
        ) : null}
        <Upload
          accept=".pdf"
          maxCount={1}
          showUploadList={false}
          disabled={uploadingNegId === record.id}
          beforeUpload={async (file) => {
            if (file.type !== 'application/pdf') { message.error('PDF only'); return Upload.LIST_IGNORE; }
            setUploadingNegId(record.id);
            try {
              const uploaded = await fileService.uploadFiles([file], 'negotiation', claim.id, 'insurance_estimate');
              if (uploaded.length > 0) {
                await negotiationService.update(clientId, claim.id, record.id, {
                  file_id: uploaded[0].id,
                } as any);
                message.success('PDF replaced');
                queryClient.invalidateQueries({ queryKey: ['negotiations', clientId, claim.id] });
              }
            } catch { message.error('Failed to replace PDF'); }
            finally { setUploadingNegId(null); }
            return false;
          }}
        >
          <Tooltip title={fileId ? 'Replace PDF' : 'Upload PDF'}>
            <Button type="text" size="small"
              className="cl-touch-icon ui-icon-btn"
              aria-label={fileId ? 'Replace PDF' : 'Upload PDF'}
              icon={uploadingNegId === record.id ? <LoadingOutlined /> : <UploadOutlined />}
              disabled={uploadingNegId === record.id} />
          </Tooltip>
        </Upload>
        <Tooltip title="Edit amounts and details">
          <Button type="text" size="small"
            className="cl-touch-icon ui-icon-btn"
            aria-label="Edit revision"
            icon={<EditOutlined />}
            onClick={() => openEditNeg(record)} />
        </Tooltip>
        <Popconfirm
          title="Delete this insurance estimate?"
          description={`v${record.revision_number} (RCV ${formatCurrency(record.rcv_amount)}) will be permanently deleted.`}
          onConfirm={() => deleteNegMutation.mutate(record.id)}
          okText="Delete"
          okButtonProps={{ danger: true }}
          cancelText="Cancel"
        >
          <Tooltip title="Delete estimate">
            <Button type="text" size="small"
              className="cl-touch-icon ui-icon-btn ui-icon-btn--danger"
              aria-label="Delete estimate"
              icon={<DeleteOutlined />} />
          </Tooltip>
        </Popconfirm>
      </Space>
    );
  };

  // Phone: one block per revision with the same facts as the table row
  const renderPhoneRevision = (record: ClaimNegotiation) => {
    const typeCfg = REVISION_TYPE_CONFIG[record.revision_type];
    const catCfg = record.estimate_category ? ESTIMATE_CATEGORY_CONFIG[record.estimate_category] : null;
    const prev = prevInCategory(record);
    const delta = prev ? record.rcv_amount - prev.rcv_amount : null;
    const sections = record.sections_data ?? [];
    const sectionsOpen = openSectionsId === record.id;
    return (
      <div key={record.id} className="cl-rev">
        <div className="cl-rev-head">
          <Pill tone={typeCfg.tone}>{typeCfg.label}</Pill>
          {catCfg && <span className="cl-meta">{catCfg.label}</span>}
          <span className="cl-rev-num">#{record.revision_number}</span>
        </div>
        <div className="cl-rev-figures">
          <span>RCV <strong className="cl-money">{formatCurrency(record.rcv_amount)}</strong></span>
          <span>ACV <strong className="cl-money">{formatCurrency(record.acv_amount)}</strong></span>
          <span>Dep. <span className="cl-money">{formatCurrency(record.depreciation_amount)}</span></span>
        </div>
        {(delta !== null || record.date_received) && (
          <div className="cl-rev-figures">
            {delta !== null && (
              <Text type={delta > 0 ? 'success' : delta < 0 ? 'danger' : 'secondary'} style={{ fontSize: 13 }}>
                {delta > 0 ? '+' : ''}{formatCurrency(delta)} vs #{prev!.revision_number}
              </Text>
            )}
            {record.date_received && <span>Received {formatDate(record.date_received)}</span>}
          </div>
        )}
        <div className="cl-rev-foot">
          {sections.length > 0 ? (
            <Button
              type="link"
              size="small"
              style={{ padding: 0 }}
              aria-expanded={sectionsOpen}
              onClick={() => setOpenSectionsId(sectionsOpen ? null : record.id)}
            >
              {sectionsOpen ? 'Hide sections' : `Show ${sections.length} section${sections.length > 1 ? 's' : ''}`}
            </Button>
          ) : <span />}
          {renderFileActions(record)}
        </div>
        {sectionsOpen && (
          <div className="cl-rev-sections">
            {sections.map((sec) => (
              <div key={sec.section_name} className="cl-rev-section">
                <div className="cl-rev-section-head">{sec.section_name}</div>
                <div className="cl-rev-section-grid">
                  <span>Line items</span><span>{formatCurrency(sec.line_item_total)}</span>
                  <span>Tax</span><span>{formatCurrency(sec.material_sales_tax)}</span>
                  <span>O&amp;P</span><span>{formatCurrency((sec.overhead_amount || 0) + (sec.profit_amount || 0))}</span>
                  <span>RCV</span><span>{formatCurrency(sec.rcv)}</span>
                  <span>Depreciation</span><span>{formatCurrency(sec.depreciation)}</span>
                  <span>Deductible</span><span>{formatCurrency(sec.deductible)}</span>
                  <span>Net ACV</span><span><strong>{formatCurrency(sec.net_acv)}</strong></span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const columns: ColumnsType<ClaimNegotiation> = [
    {
      title: '#',
      dataIndex: 'revision_number',
      key: 'revision_number',
      width: 40,
      align: 'center',
    },
    {
      title: 'Type',
      dataIndex: 'revision_type',
      key: 'revision_type',
      width: 90,
      render: (type: ClaimNegotiation['revision_type']) => {
        const cfg = REVISION_TYPE_CONFIG[type];
        return <Pill tone={cfg.tone}>{cfg.label}</Pill>;
      },
    },
    {
      title: 'Category',
      dataIndex: 'estimate_category',
      key: 'estimate_category',
      width: 140,
      className: 'cl-nowrap-cell',
      responsive: ['md'] as any,
      render: (cat: ClaimNegotiation['estimate_category']) => {
        if (!cat) return <Text type="secondary">—</Text>;
        return ESTIMATE_CATEGORY_CONFIG[cat]?.label || humanize(cat);
      },
    },
    {
      title: 'RCV',
      dataIndex: 'rcv_amount',
      key: 'rcv_amount',
      align: 'right',
      width: 110,
      render: (v: number) => <span className="cl-money cl-money--strong">{formatCurrency(v)}</span>,
    },
    {
      title: 'ACV',
      dataIndex: 'acv_amount',
      key: 'acv_amount',
      align: 'right',
      width: 110,
      responsive: ['sm'] as any,
      render: (v: number) => <span className="cl-money">{formatCurrency(v)}</span>,
    },
    {
      title: 'Dep.',
      dataIndex: 'depreciation_amount',
      key: 'depreciation_amount',
      align: 'right',
      width: 100,
      render: (v: number) => <span className="cl-money">{formatCurrency(v)}</span>,
      responsive: ['lg'] as any,
    },
    {
      title: 'Delta',
      key: 'delta',
      align: 'right',
      width: 90,
      responsive: ['sm'] as any,
      render: (_: any, record) => {
        const prev = prevInCategory(record);
        if (!prev) return <Text type="secondary">—</Text>;
        const delta = record.rcv_amount - prev.rcv_amount;
        if (delta === 0) return <Text type="secondary">$0</Text>;
        return (
          <span className={delta > 0 ? 'sup-diff-up' : 'sup-diff-down'}>
            {delta > 0 ? '+' : ''}{formatCurrency(delta)}
          </span>
        );
      },
    },
    {
      title: 'Date',
      dataIndex: 'date_received',
      key: 'date_received',
      width: 110,
      render: formatDate,
      responsive: ['md'] as any,
    },
    {
      title: '',
      key: 'pdf',
      width: 120,
      align: 'right',
      render: (_: any, record) => renderFileActions(record),
    },
  ];

  // Expandable row renderer for sections
  const expandedRowRender = (record: ClaimNegotiation) => {
    if (!record.sections_data || record.sections_data.length === 0) return null;
    const secCols: ColumnsType<NegotiationSection> = [
      { title: 'Section', dataIndex: 'section_name', key: 'section_name', ellipsis: true },
      { title: 'Line Items', dataIndex: 'line_item_total', key: 'line_item_total', align: 'right', render: formatCurrency },
      { title: 'Tax', dataIndex: 'material_sales_tax', key: 'material_sales_tax', align: 'right', render: formatCurrency },
      { title: 'O&P', key: 'op', align: 'right', render: (_: any, sec) => formatCurrency((sec.overhead_amount || 0) + (sec.profit_amount || 0)) },
      { title: 'RCV', dataIndex: 'rcv', key: 'rcv', align: 'right', render: formatCurrency },
      { title: 'Depreciation', dataIndex: 'depreciation', key: 'depreciation', align: 'right', render: formatCurrency },
      { title: 'Deductible', dataIndex: 'deductible', key: 'deductible', align: 'right', render: formatCurrency },
      { title: 'Net ACV', dataIndex: 'net_acv', key: 'net_acv', align: 'right', render: (v: number) => <Text strong>{formatCurrency(v)}</Text> },
    ];
    return (
      <Table<NegotiationSection>
        rowKey="section_name"
        columns={secCols}
        dataSource={record.sections_data}
        pagination={false}
        size="small"
        className="cl-sections-table"
      />
    );
  };

  const origin = claim.estimate_origin ? ESTIMATE_ORIGIN_CONFIG[claim.estimate_origin] : null;

  return (
    <ClaimSection
      title="Negotiation history"
      count={negotiations.length || undefined}
      meta={
        <>
          {origin && (
            <Tooltip title={origin.description}>
              <span className="cl-meta">{origin.label}</span>
            </Tooltip>
          )}
          {claim.estimate_origin === 'contractor_prepared' && claim.contractor_estimate_stage && (
            <Pill tone={CONTRACTOR_STAGE_TONES[claim.contractor_estimate_stage] || 'gray'}>
              {CONTRACTOR_ESTIMATE_STAGE_LABELS[claim.contractor_estimate_stage]
                || humanize(claim.contractor_estimate_stage)}
            </Pill>
          )}
          {claim.estimate_origin === 'contractor_prepared' && claim.rebuild_estimate_company_name && (
            <span className="cl-meta">By {claim.rebuild_estimate_company_name}</span>
          )}
          {claim.wm_cost_status === 'paid_per_invoice' && (
            <Tooltip title="The insurance company pays our WM invoice as billed, so no WM estimate is expected">
              <span><Pill tone="green">{WM_COST_STATUS_LABELS.paid_per_invoice}</Pill></span>
            </Tooltip>
          )}
        </>
      }
      actions={
        <>
          {!wentToAppraisal && (claim.status === 'open' || claim.status === 'negotiating') && (
            <Tooltip title="The claim went to appraisal instead of more supplements">
              <Button size="small" type="text" onClick={openAppraisalModal}>
                Move to appraisal
              </Button>
            </Tooltip>
          )}
          <Button size="small" type="text" icon={<PlusOutlined />} onClick={() => setNegModalOpen(true)}>
            Add revision
          </Button>
        </>
      }
    >
      {wentToAppraisal && (
        <div className="cl-appraisal" role="note">
          <div style={{ minWidth: 0 }}>
            <div className="cl-appraisal-title">
              {inAppraisal ? 'In appraisal' : 'Went to appraisal'}
            </div>
            <div>
              {claim.appraisal_date
                ? `${inAppraisal ? 'Since' : 'On'} ${formatDate(claim.appraisal_date)}, ${appraisalAfter}`
                : appraisalAfter.charAt(0).toUpperCase() + appraisalAfter.slice(1)}
            </div>
            {inAppraisal && (
              <div className="cl-appraisal-note">
                Handled outside the supplement process: no supplement estimate goes out, and
                estimates added now don't open a supplement review. Add the award as an Appraisal revision.
              </div>
            )}
          </div>
          {inAppraisal && (
            <Space size={4} className="cl-appraisal-actions">
              <Button size="small" type="link" onClick={openAppraisalModal}>
                Change date
              </Button>
              <Popconfirm
                title="Move this claim back to negotiation?"
                description="For a claim marked by mistake. The appraisal date is cleared."
                okText="Move back"
                cancelText="Cancel"
                onConfirm={() => appraisalMutation.mutate({
                  status: negotiations.some(isRebuildEstimate) ? 'negotiating' : 'open',
                  appraisal_date: null,
                })}
              >
                <Button size="small" type="link">Undo</Button>
              </Popconfirm>
            </Space>
          )}
        </div>
      )}

      {claim.estimate_origin === 'contractor_prepared'
        && claim.contractor_estimate_stage !== 'approved_initial_received' && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="Carrier asked us to prepare the rebuild estimate"
          description={
            (claim.rebuild_estimate_company_name
              ? `Written and sent by ${claim.rebuild_estimate_company_name}. `
              : 'Pick the company that writes it on the claim: it can\'t be the company that did the water mitigation. ')
            + (claim.contractor_estimate_stage
              ? `Current stage: ${CONTRACTOR_ESTIMATE_STAGE_LABELS[claim.contractor_estimate_stage]}. `
                + 'The approved initial estimate from the carrier is not on file yet.'
              : 'No stage recorded yet. Set the stage on the claim to track progress.')
          }
        />
      )}

      {isPhone ? (
        isLoading ? (
          <div style={{ textAlign: 'center', padding: 16 }}><Spin /></div>
        ) : sorted.length === 0 ? (
          <div className="cl-empty">No insurance estimates yet.</div>
        ) : (
          <div className="cl-rev-list">{sorted.map(renderPhoneRevision)}</div>
        )
      ) : (
      <Table<ClaimNegotiation>
        rowKey="id"
        columns={columns}
        dataSource={sorted}
        loading={isLoading}
        size="small"
        pagination={false}
        scroll={{ x: 640 }}
        className="cl-table"
        locale={{ emptyText: <div className="cl-empty">No insurance estimates yet.</div> }}
        expandable={{
          expandedRowRender,
          rowExpandable: (record) => !!record.sections_data && record.sections_data.length > 0,
        }}
      />
      )}

      <NegotiationModal
        open={negModalOpen}
        clientId={clientId}
        claimId={claim.id}
        onCancel={() => setNegModalOpen(false)}
        onSubmit={async (vals) => { await createNegMutation.mutateAsync(vals); }}
        loading={createNegMutation.isPending}
        defaultRevisionType={inAppraisal ? 'appraisal' : undefined}
      />

      <EditNegotiationModal
        open={editNegOpen}
        negotiation={editingNeg}
        onCancel={() => setEditNegOpen(false)}
        onSubmit={async (payload) => {
          if (editingNeg) await updateNegMutation.mutateAsync({ id: editingNeg.id, payload });
        }}
        loading={updateNegMutation.isPending}
      />

      <Modal
        title={inAppraisal ? 'Change appraisal date' : 'Move claim to appraisal'}
        open={appraisalModalOpen}
        onCancel={() => setAppraisalModalOpen(false)}
        onOk={() => appraisalMutation.mutate({
          status: 'appraisal',
          appraisal_date: appraisalDate ? appraisalDate.format('YYYY-MM-DD') : null,
        })}
        okText={inAppraisal ? 'Save' : 'Move to Appraisal'}
        okButtonProps={{ disabled: !appraisalDate }}
        confirmLoading={appraisalMutation.isPending}
        {...appraisalSheetProps}
        destroyOnHidden
      >
        {!inAppraisal && (
          <p style={{ marginTop: 0 }}>
            Appraisal is handled outside the supplement process. No supplement estimate goes out for
            this claim after this, and estimates added from now on won't open a supplement review.
          </p>
        )}
        <label style={{ display: 'block' }}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 4, fontSize: 13 }}>
            Date it moved to appraisal
          </Text>
          <DatePicker
            value={appraisalDate}
            onChange={setAppraisalDate}
            format="MM/DD/YYYY"
            style={{ width: '100%' }}
          />
        </label>
      </Modal>
    </ClaimSection>
  );
};

// ─────────────────────────────────────────────
// Claim row (Claims and Financials tabs)
// ─────────────────────────────────────────────

const isCashJob = (claim?: Pick<Claim, 'claim_type'> | null) => claim?.claim_type === 'cash';

/**
 * Claims list as columns, the way a CRM lists related records: the claim,
 * its stage, carrier, date of loss and money, lined up under one header
 * row (ClaimColumnsHead). Phones stack it: the claim and its stage, then
 * the rest as a grey line, each figure named.
 */
type ClaimAmounts = 'rcv' | 'both';

const CLAIM_COLUMNS: Record<ClaimAmounts, string[]> = {
  rcv: ['Claim', 'Stage', 'Carrier', 'Date of loss', 'RCV', 'Paid'],
  both: ['Claim', 'Stage', 'Carrier', 'Date of loss', 'ACV', 'RCV', 'Paid'],
};

const claimGridClass = (amounts: ClaimAmounts) => `clr-claim-grid${amounts === 'both' ? ' clr-claim-grid--acv' : ''}`;

const ClaimColumnsHead: React.FC<{ amounts?: ClaimAmounts }> = ({ amounts = 'rcv' }) => (
  <div className={`${claimGridClass(amounts)} clr-claim-cols`}>
    {CLAIM_COLUMNS[amounts].map((name, i) => (
      <span key={name} className={i >= 4 ? 'is-money' : undefined}>{name}</span>
    ))}
  </div>
);

const ClaimRowHead: React.FC<{ claim: Claim; showAmounts?: ClaimAmounts; action?: React.ReactNode }> = ({
  claim,
  showAmounts = 'rcv',
  action,
}) => {
  const cash = isCashJob(claim);
  // A cash job without a number goes by what the job is
  const title = cash ? (claim.claim_number || claim.loss_description || 'Cash job') : (claim.claim_number || 'No claim #');
  const money = (label: string, amount: number) => (
    <span className={`clr-cell clr-cell--money${amount > 0 ? '' : ' is-empty'}`} data-label={label}>
      {amount > 0 ? formatCurrency(amount) : '—'}
    </span>
  );
  return (
    <div className={claimGridClass(showAmounts)}>
      <span className="clr-cell clr-cell--claim">
        <span className={`cl-claim-num${claim.claim_number || cash ? '' : ' is-missing'}`}>{title}</span>
        {cash && <Pill tone="purple">Cash Job</Pill>}
        {cash && claim.claim_number && claim.loss_description && (
          <span className="clr-claim-desc">{claim.loss_description}</span>
        )}
      </span>
      <span className="clr-cell clr-cell--stage">
        <ClaimStagePill
          stage={claim.stage}
          detail={claim.stage_detail}
          source={claim.stage_source}
          construction={claim.construction}
        />
      </span>
      {action && <span className="clr-cell clr-cell--act">{action}</span>}
      <span className="clr-cell-break" aria-hidden="true" />
      <span
        className={`clr-cell clr-cell--text${!cash && claim.insurance_company ? '' : ' is-empty'}`}
        title={!cash ? claim.insurance_company : undefined}
      >
        {!cash && claim.insurance_company ? claim.insurance_company : '—'}
      </span>
      <span className={`clr-cell clr-cell--date${claim.date_of_loss ? '' : ' is-empty'}`} data-label="Loss">
        {formatDate(claim.date_of_loss)}
      </span>
      {showAmounts === 'both' && money('ACV', claim.current_acv)}
      {money('RCV', claim.current_rcv)}
      {money('Paid', claim.total_insurance_paid)}
    </div>
  );
};

const CompanyMark: React.FC<{ id?: string; name?: string }> = ({ id, name }) => {
  if (!name) return <span className="cl-meta">Unassigned</span>;
  const tone = tagTones[toneFromKey(id || name)];
  const code = name.split(/\s+/).filter(w => /^[A-Za-z]/.test(w)).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  return (
    <span className="cl-company">
      <span className="ui-monogram" aria-hidden="true" style={{ background: tone.bg, color: tone.text }}>
        {code || name.slice(0, 2)}
      </span>
      <span>{name}</span>
    </span>
  );
};

// In-app link that still opens in a new tab on ctrl/cmd-click; the page it
// opens goes Back to this tab and claim
const useInAppLink = () => {
  const navigate = useNavigate();
  const location = useLocation();
  return (to: string) => ({
    href: to,
    onClick: (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      navigate(to, { state: returnHere(location) });
    },
  });
};

/**
 * Where the client page was left (its tab, the claim open in Claims), kept in
 * its address so coming Back from a page opened here lands there again.
 * Changing it replaces the address instead of adding a step to Back.
 */
const useClientPageParam = (name: string) => {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const set = (value: string | null) => setSearchParams((prev) => {
    const next = new URLSearchParams(prev);
    if (value === null) next.delete(name);
    else next.set(name, value);
    return next;
  }, { replace: true, state: location.state });
  return [searchParams.get(name), set] as const;
};

// The companies working a claim; their people are the ones who see it
const ClaimCompanies: React.FC<{ claim: Claim }> = ({ claim }) => {
  const companies = claim.companies ?? [];
  if (companies.length === 0) {
    return (
      <Tooltip title="Only admins see it until a company is added">
        <span className="cl-meta">None</span>
      </Tooltip>
    );
  }
  return (
    <span className="cl-company-list">
      {companies.map(c => <CompanyMark key={c.id} id={c.id} name={c.name} />)}
    </span>
  );
};

// The claim's facts: adjuster, deductible, estimate, loss description
// The stage, what it is waiting on, and what the records say when it was set by hand
const ClaimStageFact: React.FC<{ claim: Claim }> = ({ claim }) => {
  if (!claim.stage) return null;
  const auto = claim.auto_stage ? CLAIM_STAGE_CONFIG[claim.auto_stage] : undefined;
  const note = claim.stage_source === 'manual'
    ? `Set by hand · records say ${auto?.label ?? 'earlier'}`
    : claim.stage_detail;
  return (
    <div>
      <ClaimStagePill stage={claim.stage} source={claim.stage_source} />
      {note && <div className="cl-meta">{note}</div>}
    </div>
  );
};

// Construction runs alongside the paperwork; its dates, or what the
// depreciation follow-up says when no dates were entered
const constructionText = (claim: Claim): string => {
  const started = claim.construction_started_at ? formatDate(claim.construction_started_at) : null;
  const done = claim.construction_completed_at ? formatDate(claim.construction_completed_at) : null;
  if (done) return started ? `${started} – ${done}` : `Done ${done}`;
  if (claim.construction === 'done') return 'Done';
  if (started) return `In progress since ${started}`;
  if (claim.construction === 'in_progress') return 'In progress';
  return 'Not started';
};

// One adjuster's name, firm, phone and email
const AdjusterContactLines: React.FC<{ adjuster: AdjusterContact; onEmail: () => void }> = ({ adjuster, onEmail }) => (
  <div className="cl-contact">
    {(adjuster.name || adjuster.company) && (
      <div>
        {adjuster.name}
        {adjuster.company && (
          <span className="cl-contact-firm">{adjuster.name ? ' · ' : ''}{adjuster.company}</span>
        )}
      </div>
    )}
    {adjuster.phone && (
      <a className="cl-contact-line" href={`tel:${adjuster.phone.split(/ext/i)[0].replace(/[^\d+]/g, '')}`}>
        {adjuster.phone}
      </a>
    )}
    {adjuster.email && (
      <Tooltip title="Send email">
        <button type="button" className="cl-contact-line cl-link-btn" onClick={onEmail}>
          {adjuster.email}
        </button>
      </Tooltip>
    )}
  </div>
);

// The claim's adjusters: up to three when the carrier handed it to a third-party firm
const adjusterFact = (claim: Claim, onEmail: () => void) => {
  const adjusters: AdjusterContact[] = [
    { name: claim.adjuster_name, phone: claim.adjuster_phone, email: claim.adjuster_email },
    ...(claim.additional_adjusters ?? []),
  ].filter(a => a.company || a.name || a.phone || a.email);
  return {
    key: 'adj',
    label: adjusters.length > 1 ? 'Adjusters' : 'Adjuster',
    value: adjusters.length > 0 ? (
      <div className="cl-contacts">
        {adjusters.map((adjuster, i) => (
          <AdjusterContactLines key={i} adjuster={adjuster} onEmail={onEmail} />
        ))}
      </div>
    ) : null,
  };
};

const ClaimFacts: React.FC<{ claim: Claim; onEdit: () => void; onEmail: () => void }> = ({ claim, onEdit, onEmail }) => isCashJob(claim) ? (
  <ClaimSection
    title="Cash job"
    actions={(
      <Button size="small" type="text" icon={<EditOutlined />} onClick={onEdit}>
        Edit
      </Button>
    )}
  >
    <PropertyList
      labelWidth={104}
      items={[
        { key: 'num', label: 'Job #', value: claim.claim_number || null },
        { key: 'companies', label: 'Companies', value: <ClaimCompanies claim={claim} /> },
        { key: 'started', label: 'Started', value: claim.created_at ? formatDate(claim.created_at) : null },
        { key: 'desc', label: 'Job', hideEmpty: true, value: claim.loss_description || null },
      ]}
    />
  </ClaimSection>
) : (
  <ClaimSection
    title="Claim"
    actions={(
      <Button size="small" type="text" icon={<EditOutlined />} onClick={onEdit}>
        Edit
      </Button>
    )}
  >
    <PropertyList
      labelWidth={104}
      items={[
        { key: 'num', label: 'Claim #', value: claim.claim_number },
        { key: 'stage', label: 'Stage', value: <ClaimStageFact claim={claim} /> },
        { key: 'construction', label: 'Construction', value: constructionText(claim) },
        { key: 'companies', label: 'Companies', value: <ClaimCompanies claim={claim} /> },
        { key: 'dol', label: 'Date of loss', value: claim.date_of_loss ? formatDate(claim.date_of_loss) : null },
        {
          key: 'ded',
          label: 'Deductible',
          value: claim.insurance_deductible != null ? (
            <>
              <span className="cl-money">{formatCurrency(claim.insurance_deductible)}</span>
              {(claim.deductible_discount || 0) > 0 && (
                <span className="cl-meta"> · −{formatCurrency(claim.deductible_discount)} discount</span>
              )}
            </>
          ) : null,
        },
        {
          key: 'est',
          label: 'Estimate',
          // A revision in the negotiation history is a carrier estimate, unless WM only
          value: (claim.insurance_estimate_received || (claim.negotiations ?? []).some(isRebuildEstimate))
            ? <Pill tone="green" icon={<CheckCircleOutlined />}>Received</Pill>
            : <Pill tone="orange">Not received</Pill>,
        },
        {
          key: 'amounts',
          label: 'ACV / RCV',
          hideEmpty: true,
          value: (claim.current_acv > 0 || claim.current_rcv > 0) ? (
            <span className="cl-money">{formatCurrency(claim.current_acv)} / {formatCurrency(claim.current_rcv)}</span>
          ) : null,
        },
        adjusterFact(claim, onEmail),
        { key: 'loss', label: 'Loss', hideEmpty: true, value: claim.loss_description || null },
      ]}
    />
  </ClaimSection>
);

// Jobs and documents on the claim
const ClaimLinks: React.FC<{ claim: Claim }> = ({ claim }) => {
  const linkTo = useInAppLink();
  const { canAccessPath } = useAuth();
  const counts = [
    { label: 'Invoices', n: claim.invoice_count },
    { label: 'Estimates', n: claim.estimate_count },
    { label: 'WM jobs', n: claim.wm_job_count },
    { label: 'Work orders', n: claim.work_order_count },
    { label: 'Cabinet estimates', n: claim.cabinet_estimate_count },
  ];
  const jobs = [
    ...(claim.wm_jobs ?? []).map(job => ({
      key: `wm-${job.id}`,
      to: `/water-mitigation/${job.id}`,
      title: job.property_address || job.claim_number || 'WM Job',
      kind: 'Water mitigation',
      status: <WMStatusPill status={job.status} />,
      companyId: job.company_id,
      company: job.company_name,
    })),
    ...(claim.rebuild_jobs ?? []).map(wo => ({
      key: `wo-${wo.id}`,
      to: `/work-order/${wo.id}`,
      title: wo.property_address || wo.work_order_number || 'Work Order',
      kind: wo.work_order_number ? `Rebuild · ${wo.work_order_number}` : 'Rebuild work order',
      status: wo.status ? <WorkOrderStatusPill status={wo.status} /> : null,
      companyId: wo.company_id,
      company: wo.company_name,
    })),
  ];

  return (
    <ClaimSection title="Jobs & documents">
      {jobs.length > 0 && (
        <ul className="cl-jobs">
          {jobs.map(job => {
            const body = (
              <>
                <span className="cl-job-top">
                  {job.status}
                  <span className="cl-job-title">{job.title}</span>
                </span>
                <span className="cl-meta cl-job-meta">
                  <span>{job.kind}</span>
                  <CompanyMark id={job.companyId} name={job.company} />
                </span>
              </>
            );
            return (
              <li key={job.key}>
                {canAccessPath(job.to)
                  ? <a className="cl-job" {...linkTo(job.to)}>{body}</a>
                  : <div className="cl-job is-static">{body}</div>}
              </li>
            );
          })}
        </ul>
      )}
      <dl className="cl-counts">
        {counts.map(c => (
          <div key={c.label} className={(c.n ?? 0) > 0 ? '' : 'is-zero'}>
            <dt>{c.label}</dt>
            <dd>{c.n ?? 0}</dd>
          </div>
        ))}
      </dl>
      {claim.plumber_report_id && canAccessPath('/plumber-reports') && (
        <a className="cl-link-line" {...linkTo(`/plumber-reports/${claim.plumber_report_id}`)}>
          <FileTextOutlined aria-hidden="true" /> Plumber report
        </a>
      )}
    </ClaimSection>
  );
};

const INBOX_CHECK_STALE_MS = 24 * 60 * 60 * 1000;

// A dot asking for "Check inbox": red when this claim's inbox was never
// checked, yellow when the last check is more than a day old. The morning
// poll doesn't count - only someone pressing Check inbox.
const inboxCheckDue = (checkedAt?: string | null): 'never' | 'stale' | null => {
  if (!checkedAt) return 'never';
  const at = new Date(checkedAt).getTime();
  if (Number.isNaN(at)) return 'never';
  return Date.now() - at > INBOX_CHECK_STALE_MS ? 'stale' : null;
};

const InboxDueDot: React.FC<{ due: 'never' | 'stale' }> = ({ due }) => (
  <span className={`cl-inbox-dot is-${due}`} aria-hidden="true" />
);

// Sent and received mail for the claim, one view at a time. A PDF that came
// by email can be added to the claim's insurance estimates from here.
const ClaimEmailSection: React.FC<{
  claim: Claim;
  clientId: string;
  onSend: () => void;
}> = ({ claim, clientId, onSend }) => {
  const claimId = claim.id;
  const inboxCheckedAt = claim.inbox_checked_at;
  const [view, setView] = useState<'sent' | 'received'>('sent');
  // Kept after the dialog closes so it doesn't empty while animating out
  const [estimateFromEmail, setEstimateFromEmail] = useState<EmailEstimateAttachment | null>(null);
  const [estimateModalOpen, setEstimateModalOpen] = useState(false);
  const createNegMutation = useCreateNegotiation(clientId, claimId, () => setEstimateModalOpen(false));
  const addEstimate = (attachment: EmailEstimateAttachment) => {
    setEstimateFromEmail(attachment);
    setEstimateModalOpen(true);
  };
  // A check made here, until the claim reloads with it
  const [checkedNow, setCheckedNow] = useState<{ claimId: string; at: string } | null>(null);
  const inboxCheck = useClaimInboxCheck(claimId);
  const due = inboxCheckDue(checkedNow?.claimId === claimId ? checkedNow.at : inboxCheckedAt);
  const dueText = due === 'never'
    ? "This claim's inbox was never checked"
    : due === 'stale' ? "This claim's inbox wasn't checked in the last 24 hours" : '';
  const checkInbox = () => inboxCheck.mutate(undefined, {
    onSuccess: (result) => {
      if (result.inbox_checked_at) setCheckedNow({ claimId, at: result.inbox_checked_at });
    },
  });
  return (
    <ClaimSection
      title="Email"
      meta={(
        <div className="cl-view-tabs" role="tablist" aria-label="Email view">
          {(['sent', 'received'] as const).map(v => (
            <Button
              key={v}
              type="text"
              size="small"
              role="tab"
              aria-selected={view === v}
              className={`ui-view-tab${view === v ? ' is-selected' : ''}`}
              onClick={() => setView(v)}
            >
              {v === 'sent' ? 'Sent' : 'Received'}
              {v === 'received' && due && view !== 'received' && (
                <Tooltip title={`${dueText} - open Received to check it`}>
                  <span className="cl-inbox-dot-hit">
                    <InboxDueDot due={due} />
                    <span className="cl-sr-only">{dueText}</span>
                  </span>
                </Tooltip>
              )}
            </Button>
          ))}
        </div>
      )}
      actions={(
        <>
          {view === 'received' && (
            <Tooltip title={due
              ? `${dueText}. Mail is read from the inboxes each morning; this looks for this claim's mail now.`
              : "Mail is read from the inboxes each morning. This looks for this claim's mail now."}
            >
              <Button
                size="small"
                type="text"
                icon={<ReloadOutlined />}
                loading={inboxCheck.isPending}
                onClick={checkInbox}
                className={due ? 'cl-inbox-check is-due' : 'cl-inbox-check'}
              >
                {inboxCheck.isPending ? 'Checking inbox…' : 'Check inbox'}
                {due && !inboxCheck.isPending && <InboxDueDot due={due} />}
              </Button>
            </Tooltip>
          )}
          <Button size="small" type="text" icon={<SendOutlined />} onClick={onSend}>
            Send Email
          </Button>
        </>
      )}
    >
      {/* Received: inbound mail matched to this claim, attachment or not -
          received_emails, with the files kept from it. */}
      {view === 'sent' ? <EmailHistory claimId={claimId} /> : (
        <ReceivedEmails
          claimId={claimId}
          clientId={clientId}
          // A cash job has no carrier estimate
          onAddEstimate={isCashJob(claim) ? undefined : addEstimate}
        />
      )}
      <NegotiationModal
        open={estimateModalOpen}
        clientId={clientId}
        claimId={claimId}
        onCancel={() => setEstimateModalOpen(false)}
        onSubmit={async (vals) => { await createNegMutation.mutateAsync(vals); }}
        loading={createNegMutation.isPending}
        defaultRevisionType={claim.status === 'appraisal' ? 'appraisal' : undefined}
        emailAttachment={estimateFromEmail}
      />
    </ClaimSection>
  );
};

const COMPLETION_PHOTOS = 'completion';

// The claim's photos, one set at a time: each water mitigation job's (the
// same photos as the job's Photos tab) and the claim's completion photos.
// Selected photos can go to the packing estimate (Use for packing), CompanyCam
// photos can come into any of the sets, and View all opens them all over the
// whole window.
const ClaimPhotos: React.FC<{
  claim: Claim;
  clientId: string;
  onViewAll: () => void;
}> = ({ claim, clientId, onViewAll }) => {
  const queryClient = useQueryClient();
  const wmJobs = claim.wm_jobs ?? [];
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(wmJobs[0]?.id ?? COMPLETION_PHOTOS);
  const [importView, setImportView] = useState(wmJobs[0]?.id ?? COMPLETION_PHOTOS);
  const [packing, setPacking] = useState<{
    source: PackingPhotoSource;
    photos: FileItem[];
    clearSelection: () => void;
  } | null>(null);
  const views = [
    ...wmJobs.map((job, i) => ({
      key: job.id,
      label: wmPhotoSetLabel(job, i, wmJobs.length),
      importTarget: {
        context: 'water-mitigation' as const,
        contextId: job.id,
        basePath: `/api/water-mitigation/jobs/${job.id}`,
        projectId: job.companycam_project_id,
        onProjectLinked: () => queryClient.invalidateQueries({ queryKey: ['claims', clientId] }),
      },
    })),
    {
      key: COMPLETION_PHOTOS,
      label: 'Completion',
      // A claim keeps no project, so each import finds it by the client's address
      importTarget: {
        context: 'claim' as const,
        contextId: claim.id,
        basePath: `/api/clients/${clientId}/claims/${claim.id}`,
      },
    },
  ];
  // A job unlinked from the claim since the view was picked
  const current = views.some(v => v.key === view) ? view : views[0].key;

  const importer = useCompanyCamImport(
    (views.find(v => v.key === importView) ?? views[0]).importTarget,
  );
  const startImport = (target: (typeof views)[number]) => {
    setImportView(target.key);
    // The photos show up where they can be seen arriving
    setView(target.key);
    setOpen(true);
    importer.start(target.importTarget);
  };
  const importButton = (
    <Button
      size="small"
      type="text"
      icon={<CloudDownloadOutlined />}
      aria-label="Import from CompanyCam"
      disabled={importer.isSyncing}
      onClick={views.length === 1 ? () => startImport(views[0]) : undefined}
    >
      <span>Import<span className="cl-import-source"> from CompanyCam</span></span>
      {views.length > 1 && <DownOutlined style={{ fontSize: 10 }} />}
    </Button>
  );

  const packingAction = (source: PackingPhotoSource) => (
    selected: FileItem[],
    { compact, clearSelection }: { compact: boolean; clearSelection: () => void },
  ) => (
    <Button
      size={compact ? 'middle' : 'small'}
      icon={<InboxOutlined />}
      aria-label="Use for packing"
      disabled={selected.filter(file => !isVideoFile(file)).length === 0}
      onClick={() => setPacking({ source, photos: selected.filter(file => !isVideoFile(file)), clearSelection })}
    >
      {compact ? 'Packing' : 'Use for packing'}
    </Button>
  );

  return (
    <ClaimSection
      title="Photos"
      meta={open && views.length > 1 ? (
        <div className="cl-view-tabs" role="tablist" aria-label="Photo set">
          {views.map(v => (
            <Button
              key={v.key}
              type="text"
              size="small"
              role="tab"
              aria-selected={current === v.key}
              className={`ui-view-tab${current === v.key ? ' is-selected' : ''}`}
              onClick={() => setView(v.key)}
            >
              {v.label}
            </Button>
          ))}
        </div>
      ) : undefined}
      actions={(
        <>
          {importer.progress}
          {views.length > 1 ? (
            <Dropdown
              trigger={['click']}
              disabled={importer.isSyncing}
              menu={{
                items: views.map(v => ({
                  key: v.key,
                  label: `CompanyCam into ${v.label}`,
                  onClick: () => startImport(v),
                })),
              }}
            >
              {importButton}
            </Dropdown>
          ) : importButton}
          <Button size="small" type="text" icon={<FullscreenOutlined />} onClick={onViewAll}>
            View all
          </Button>
          <Button size="small" type="text" icon={<CameraOutlined />} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide photos' : 'Show photos'}
          </Button>
        </>
      )}
    >
      {importer.modals}
      {open && (current === COMPLETION_PHOTOS
        ? <ClaimPhotosSection claimId={claim.id} renderBulkExtraAction={packingAction('claim')} />
        : <ClaimWMPhotos key={current} jobId={current} renderBulkExtraAction={packingAction('wm')} />)}
      <AddToPackingModal
        open={!!packing}
        claimId={claim.id}
        source={packing?.source ?? 'wm'}
        photos={packing?.photos ?? []}
        onClose={() => setPacking(null)}
        onAdded={() => packing?.clearSelection()}
      />
    </ClaimSection>
  );
};

// One open claim: the work in the wide column, the claim's facts and
// activity beside it (one column below 1200px, facts first)
const ClaimPanel: React.FC<{
  claim: Claim;
  client: Client;
  onEdit: () => void;
  onEmail: () => void;
  onViewPhotos: () => void;
}> = ({ claim, client, onEdit, onEmail, onViewPhotos }) => (
  <div className="cl-claim">
    <div className="cl-claim-aside cl-claim-aside--top">
      <ClaimFacts claim={claim} onEdit={onEdit} onEmail={onEmail} />
      <ClaimLinks claim={claim} />
    </div>
    <div className="cl-claim-main">
      {/* Carrier estimate revisions; a cash job has no carrier */}
      {!isCashJob(claim) && <NegotiationHistory clientId={client.id} claim={claim} />}
      <ClaimContractDashboard
        claimId={claim.id}
        clientId={client.id}
        clientEmail={client.email || undefined}
      />
      <ClaimEmailSection claim={claim} clientId={client.id} onSend={onEmail} />
      <div className="cl-claim-pair">
        <ClaimTodos clientId={client.id} claimId={claim.id} />
        <ClaimNotes clientId={client.id} claimId={claim.id} />
      </div>
      <ClaimPackingSection claim={claim} client={client} />
      <ClaimPhotos claim={claim} clientId={client.id} onViewAll={onViewPhotos} />
    </div>
    <div className="cl-claim-aside cl-claim-aside--bottom">
      <ClaimActivityTimeline clientId={client.id} claimId={claim.id} />
    </div>
  </div>
);

// ─────────────────────────────────────────────
// Claims Tab
// ─────────────────────────────────────────────

interface ClaimsTabProps {
  client: Client;
}

// Build claim-related contacts for email composer
function buildClaimContacts(claim: Claim, client: Client): ClaimContact[] {
  const contacts: ClaimContact[] = [];
  if (claim.adjuster_email) {
    contacts.push({
      name: claim.adjuster_name || 'Adjuster',
      email: claim.adjuster_email,
      role: 'adjuster',
      label: 'Adjuster',
    });
  }
  (claim.additional_adjusters ?? []).forEach(a => {
    if (a.email) {
      contacts.push({
        name: a.name || a.company || 'Adjuster',
        email: a.email,
        role: 'adjuster',
        label: a.company ? `Adjuster · ${a.company}` : 'Adjuster',
      });
    }
  });
  if (claim.pa_email) {
    contacts.push({
      name: claim.pa_name || claim.pa_company || 'Public Adjuster',
      email: claim.pa_email,
      role: 'pa',
      label: 'PA',
    });
  }
  // Client owners
  client.owners.forEach(o => {
    if (o.email) {
      contacts.push({
        name: o.name,
        email: o.email,
        role: 'owner',
        label: o.is_primary ? 'Owner (Primary)' : 'Owner',
      });
    }
  });
  // Client-level email
  if (client.email) {
    const ownerEmails = client.owners.map(o => o.email?.toLowerCase()).filter(Boolean);
    if (!ownerEmails.includes(client.email.toLowerCase())) {
      contacts.push({
        name: client.display_name,
        email: client.email,
        role: 'client',
        label: 'Client',
      });
    }
  }
  return contacts;
}

const ClaimsTab: React.FC<ClaimsTabProps> = ({ client }) => {
  const [claimModalOpen, setClaimModalOpen] = useState(false);
  const [editingClaim, setEditingClaim] = useState<Claim | null>(null);
  const [newClaimType, setNewClaimType] = useState<ClaimType>('insurance');
  const [emailDrawerClaim, setEmailDrawerClaim] = useState<Claim | null>(null);
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['claims', client.id],
    queryFn: () => claimService.listByClient(client.id),
    refetchOnMount: 'always',
  });

  const claims = data?.claims ?? [];
  const cashJobCount = claims.filter(isCashJob).length;
  const insuranceCount = claims.length - cashJobCount;

  // In the URL so a phone's Back closes the photos instead of leaving the page
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const photosClaim = claims.find(c => c.id === searchParams.get('photos'));
  const openPhotos = (claimId: string) => setSearchParams((prev) => {
    const next = new URLSearchParams(prev);
    next.set('photos', claimId);
    return next;
  }, { state: { photosPushed: true } });
  const closePhotos = () => {
    if ((location.state as { photosPushed?: boolean } | null)?.photosPushed) navigate(-1);
    else setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('photos');
      return next;
    }, { replace: true });
  };

  // The open claim: the one in the address, else a lone claim. An empty
  // value is a lone claim closed by hand.
  const [claimParam, setClaimParam] = useClientPageParam('claim');
  const openClaimId = claimParam === null
    ? (claims.length === 1 ? claims[0].id : undefined)
    : claims.find(c => c.id === claimParam)?.id;
  const changeOpenClaim = (keys: string | string[]) => {
    const key = Array.isArray(keys) ? keys[0] : keys;
    setClaimParam(key || (claims.length === 1 ? '' : null));
  };

  const openNew = (type: ClaimType) => {
    setEditingClaim(null);
    setNewClaimType(type);
    setClaimModalOpen(true);
  };

  const createClaimMutation = useMutation({
    mutationFn: (payload: ClaimCreate) => claimService.create(client.id, payload),
    onSuccess: (_, payload) => {
      message.success(payload.claim_type === 'cash' ? 'Cash job created.' : 'Claim created.');
      queryClient.invalidateQueries({ queryKey: ['claims', client.id] });
      queryClient.invalidateQueries({ queryKey: ['client', client.id] });
      setClaimModalOpen(false);
    },
    onError: (err: any) => {
      message.error(err?.response?.data?.detail || 'Failed to create claim.');
    },
  });

  const updateClaimMutation = useMutation({
    mutationFn: ({ claimId, payload }: { claimId: string; payload: Partial<ClaimCreate> }) =>
      claimService.update(client.id, claimId, payload),
    onSuccess: () => {
      message.success(isCashJob(editingClaim) ? 'Cash job updated.' : 'Claim updated.');
      queryClient.invalidateQueries({ queryKey: ['claims', client.id] });
      setClaimModalOpen(false);
      setEditingClaim(null);
    },
    onError: (err: any) => {
      message.error(err?.response?.data?.detail || 'Failed to update claim.');
    },
  });

  // Closed/Denied wraps up the claim's linked work as picked in a second
  // step; leaving Closed/Denied offers to put it back
  const [closeout, setCloseout] = useState<{
    claimId: string; payload: ClaimCreate; toStatus: 'closed' | 'denied'; items: CloseoutItem[];
  } | null>(null);
  const [reopen, setReopen] = useState<{
    claimId: string; payload: ClaimCreate; closedAs: 'closed' | 'denied' | null; items: ReopenItem[];
  } | null>(null);

  const saveWithLinkedWork = async (claimId: string, payload: ClaimCreate) => {
    await updateClaimMutation.mutateAsync({ claimId, payload });
    setCloseout(null);
    setReopen(null);
    // Rebuild, supplement, follow-up and WM lists all moved
    queryClient.invalidateQueries();
  };

  const handleClaimSubmit = async (values: ClaimCreate) => {
    if (!editingClaim) {
      await createClaimMutation.mutateAsync(values);
      return;
    }
    const was = editingClaim.status;
    const next = values.status;
    if (next && next !== was) {
      try {
        if (DONE_CLAIM_STATUSES.includes(next)) {
          const to = next as 'closed' | 'denied';
          const preview = await claimService.closeoutPreview(client.id, editingClaim.id, to);
          if (preview.items.some(i => !i.done)) {
            setCloseout({ claimId: editingClaim.id, payload: values, toStatus: to, items: preview.items });
            return;
          }
        } else if (was && DONE_CLAIM_STATUSES.includes(was)) {
          const preview = await claimService.reopenPreview(client.id, editingClaim.id);
          if (preview.items.length > 0) {
            setReopen({ claimId: editingClaim.id, payload: values, closedAs: preview.to_status, items: preview.items });
            return;
          }
        }
      } catch (err: any) {
        message.error(err?.response?.data?.detail || "Couldn't load the claim's linked work.");
        return;
      }
    }
    await updateClaimMutation.mutateAsync({ claimId: editingClaim.id, payload: values });
  };

  return (
    <div>
      <div className="cl-tab-toolbar">
        <span className="cl-meta">
          {isLoading ? '' : [
            `${insuranceCount} claim${insuranceCount === 1 ? '' : 's'}`,
            cashJobCount > 0 && `${cashJobCount} cash job${cashJobCount === 1 ? '' : 's'}`,
          ].filter(Boolean).join(' · ')}
        </span>
        <Space wrap>
          <Button icon={<PlusOutlined />} onClick={() => openNew('insurance')}>
            Add Claim
          </Button>
          <Tooltip title="Work the homeowner pays for directly, with no insurance claim">
            <Button icon={<PlusOutlined />} onClick={() => openNew('cash')}>
              Add Cash Job
            </Button>
          </Tooltip>
        </Space>
      </div>

      {claims.length === 0 && !isLoading ? (
        <>
          <div className="cl-empty cl-empty--tab">
            No claims or cash jobs yet. Add a claim for insurance work, or a cash job for work the homeowner pays for.
          </div>
          {/* Todos tied to the client show here until it has a claim, then on each claim */}
          <div className="cl-client-todos">
            <ClaimTodos clientId={client.id} />
          </div>
        </>
      ) : (
        <>
        <ClaimColumnsHead />
        <Collapse
          ghost
          className="ui-collapse-rows cl-claims"
          accordion
          activeKey={openClaimId ? [openClaimId] : []}
          onChange={changeOpenClaim}
          items={claims.map((claim) => ({
            key: claim.id,
            label: (
              <ClaimRowHead
                claim={claim}
                action={
                  <Tooltip title="Send Email">
                    <Button
                      type="text"
                      size="small"
                      className="cl-touch-icon ui-icon-btn"
                      aria-label="Send email"
                      icon={<MailOutlined />}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEmailDrawerClaim(claim);
                      }}
                    />
                  </Tooltip>
                }
              />
            ),
            children: (
              <ClaimPanel
                claim={claim}
                client={client}
                onEdit={() => {
                  setEditingClaim(claim);
                  setClaimModalOpen(true);
                }}
                onEmail={() => setEmailDrawerClaim(claim)}
                onViewPhotos={() => openPhotos(claim.id)}
              />
            ),
          }))}
        />
        </>
      )}

      <ClaimPhotoViewer
        open={!!photosClaim}
        onClose={closePhotos}
        claimId={photosClaim?.id ?? ''}
        wmJobs={photosClaim?.wm_jobs ?? []}
        subtitle={[client.display_name, photosClaim?.claim_number].filter(Boolean).join(' · ')}
      />


      {isLoading && (
        <div style={{ textAlign: 'center', padding: 32 }}>
          <Spin />
        </div>
      )}

      <ClaimModal
        open={claimModalOpen}
        clientId={client.id}
        editingClaim={editingClaim}
        claimType={newClaimType}
        onCancel={() => {
          setClaimModalOpen(false);
          setEditingClaim(null);
        }}
        onSubmit={handleClaimSubmit}
        loading={createClaimMutation.isPending || updateClaimMutation.isPending}
      />

      <ClaimCloseoutModal
        open={!!closeout}
        toStatus={closeout?.toStatus ?? 'closed'}
        noun={isCashJob(editingClaim) ? 'Cash job' : 'Claim'}
        items={closeout?.items ?? []}
        saving={updateClaimMutation.isPending}
        onCancel={() => setCloseout(null)}
        onConfirm={(choices: CloseoutChoice[]) => {
          if (closeout) {
            saveWithLinkedWork(closeout.claimId, { ...closeout.payload, closeout_items: choices }).catch(() => {});
          }
        }}
      />

      <ClaimReopenModal
        open={!!reopen}
        noun={isCashJob(editingClaim) ? 'Cash job' : 'Claim'}
        closedAs={reopen?.closedAs ?? null}
        items={reopen?.items ?? []}
        saving={updateClaimMutation.isPending}
        onCancel={() => setReopen(null)}
        onConfirm={(keys: CloseoutItemKey[]) => {
          if (reopen) {
            saveWithLinkedWork(reopen.claimId, { ...reopen.payload, reopen_items: keys }).catch(() => {});
          }
        }}
      />

      {/* Email Composer Drawer */}
      <Drawer
        title={
          <Space>
            <SendOutlined />
            <span>
              Send Email - {isCashJob(emailDrawerClaim)
                ? `Cash Job${emailDrawerClaim?.claim_number ? ` #${emailDrawerClaim.claim_number}` : ''}`
                : `Claim #${emailDrawerClaim?.claim_number}`}
            </span>
          </Space>
        }
        placement="right"
        width={720}
        open={!!emailDrawerClaim}
        onClose={() => setEmailDrawerClaim(null)}
        destroyOnHidden
      >
        {emailDrawerClaim && (
          <EmailComposer
            claimId={emailDrawerClaim.id}
            clientId={client.id}
            contacts={buildClaimContacts(emailDrawerClaim, client)}
            templateValues={{
              claim_number: emailDrawerClaim.claim_number,
              property_address: client.address,
              homeowner_name: client.display_name,
              adjuster_name: emailDrawerClaim.adjuster_name,
              pa_name: emailDrawerClaim.pa_name,
              insurance_company: emailDrawerClaim.insurance_company,
            }}
            defaultTo={allAdjusterEmails(emailDrawerClaim.adjuster_email, emailDrawerClaim.additional_adjusters)}
            defaultSubject={isCashJob(emailDrawerClaim)
              ? `${client.display_name} - ${client.address || 'Job'}`
              : `Claim #${emailDrawerClaim.claim_number} - ${emailDrawerClaim.insurance_company || ''}`}
            onSent={() => {
              setEmailDrawerClaim(null);
              queryClient.invalidateQueries({ queryKey: ['sent-emails-claim', emailDrawerClaim.id] });
            }}
            onCancel={() => setEmailDrawerClaim(null)}
          />
        )}
      </Drawer>
    </div>
  );
};

// ─────────────────────────────────────────────
// All Documents Tab
// ─────────────────────────────────────────────

interface AllDocumentsTabProps {
  client: Client;
}

const DOC_STATUS_TONES: Record<string, TagTone> = {
  draft: 'gray',
  calculated: 'blue',
  completed: 'blue',
  approved: 'green',
  exported: 'purple',
  final: 'green',
  sent: 'blue',
};

const DocStatusPill: React.FC<{ status?: string }> = ({ status }) => {
  const value = status || 'draft';
  return <Pill tone={DOC_STATUS_TONES[value] || 'gray'}>{humanize(value)}</Pill>;
};

/** A claim in a pick-the-claim menu: its number and insurer, or what the cash job is */
const claimMenuLabel = (claim: Claim) => {
  const cash = isCashJob(claim);
  const name = claim.claim_number || (cash ? 'Cash job' : 'No claim #');
  return [name, cash ? claim.loss_description : claim.insurance_company].filter(Boolean).join(' · ');
};

const clientAddress = (client: Client) =>
  [client.address, client.city, client.state, client.zipcode].filter(Boolean).join(', ');

const AllDocumentsTab: React.FC<AllDocumentsTabProps> = ({ client }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { canAccessPath } = useAuth();
  const canOpenCabinet = canAccessPath('/cabinet-estimates');
  const canOpenPlumber = canAccessPath('/plumber-reports');
  const canCreatePlumber = canAccessPath('/create/plumber-report');
  const [creatingCabinet, setCreatingCabinet] = useState(false);

  const cabinetEstimates = client.cabinet_estimates ?? [];
  const plumberReports = client.plumber_reports ?? [];
  const claims = client.claims ?? [];

  // Helper: find claim_number by claim_id
  const claimNumberMap = new Map(claims.map((c) => [c.id, c.claim_number]));

  // A kitchen job for this client: at its address, on its claim (the one it
  // has, or the one picked), under the company writing that claim's rebuild
  const createCabinetEstimate = async (projectType: KitchenProjectType, claim?: Claim) => {
    setCreatingCabinet(true);
    try {
      const result = await cabinetEstimateService.create({
        boxes: [],
        project_type: projectType,
        claim_id: claim?.id ?? null,
        company_id: (claim && rebuildCompanyId(claim)) || client.company_id || null,
        property_address: clientAddress(client) || undefined,
        zip_code: client.zipcode || undefined,
      });
      queryClient.invalidateQueries({ queryKey: ['client', client.id] });
      navigate(`/cabinet-estimates/${result.id}`, { state: returnHere(location) });
    } catch (err: any) {
      message.error(err?.response?.data?.detail || 'Failed to create the estimate');
    } finally {
      setCreatingCabinet(false);
    }
  };

  // With more than one claim, each kind of job asks which claim it's for
  const cabinetMenu: MenuProps = {
    items: (['insurance', 'remodel'] as const).map((type) => ({
      key: type,
      label: (
        <div>
          <div>{PROJECT_TYPE_LABELS[type]}</div>
          <Text type="secondary" style={{ fontSize: 12 }}>{PROJECT_TYPE_HINTS[type]}</Text>
        </div>
      ),
      ...(claims.length > 1 ? {
        children: claims.map((c) => ({ key: `${type}:${c.id}`, label: claimMenuLabel(c) })),
      } : {}),
    })),
    onClick: ({ key }) => {
      const [type, claimId] = key.split(':');
      const claim = claimId ? claims.find((c) => c.id === claimId) : claims[0];
      createCabinetEstimate(type as KitchenProjectType, claim);
    },
  };

  const cabColumns: ColumnsType<CabinetEstimateSummary> = [
    {
      title: 'Address',
      dataIndex: 'property_address',
      key: 'property_address',
      render: (val?: string) => val || '—',
    },
    {
      title: 'Tier',
      dataIndex: 'tier',
      key: 'tier',
      width: 120,
      render: (val?: string) => val || '—',
      responsive: ['sm'] as any,
    },
    {
      title: 'Total',
      dataIndex: 'total',
      key: 'total',
      width: 120,
      align: 'right',
      render: (v?: number) => <span className="cl-money">{formatCurrency(v)}</span>,
    },
    {
      title: 'Claim',
      dataIndex: 'claim_id',
      key: 'claim_id',
      width: 140,
      render: (claimId?: string) =>
        claimId ? (
          <Text type="secondary">{claimNumberMap.get(claimId) || '—'}</Text>
        ) : '—',
      responsive: ['md'] as any,
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (status: string) => <DocStatusPill status={status} />,
    },
    {
      title: 'Created',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 110,
      render: formatDate,
      responsive: ['lg'] as any,
    },
  ];

  const plumberColumns: ColumnsType<PlumberReportSummary> = [
    {
      title: 'Report #',
      dataIndex: 'report_number',
      key: 'report_number',
      render: (val?: string) => <span className={canOpenPlumber ? 'ui-ink-link' : undefined}>{val || '—'}</span>,
    },
    {
      title: 'Technician',
      dataIndex: 'technician_name',
      key: 'technician_name',
      render: (val?: string) => val || '—',
      responsive: ['md'] as any,
    },
    {
      title: 'Total',
      dataIndex: 'total_amount',
      key: 'total_amount',
      width: 120,
      align: 'right',
      render: (v?: number) => <span className="cl-money">{formatCurrency(v)}</span>,
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status?: string) => <DocStatusPill status={status} />,
    },
    {
      title: 'Service Date',
      dataIndex: 'service_date',
      key: 'service_date',
      width: 120,
      render: formatDate,
      responsive: ['sm'] as any,
    },
  ];

  return (
    <div>
      <ClaimSection
        title="Cabinet estimates"
        count={cabinetEstimates.length}
        size="page"
        actions={canOpenCabinet && (
          <Dropdown menu={cabinetMenu} trigger={['click']} placement="bottomRight" disabled={creatingCabinet}>
            <Button size="small" type="text" icon={<PlusOutlined />} loading={creatingCabinet}>
              New estimate <DownOutlined />
            </Button>
          </Dropdown>
        )}
      >
        {cabinetEstimates.length === 0 ? (
          <div className="cl-empty">No cabinet estimates linked to this client.</div>
        ) : (
          <Table<CabinetEstimateSummary>
            rowKey="id"
            columns={cabColumns}
            dataSource={cabinetEstimates}
            pagination={false}
            size="small"
            className="cl-table"
            onRow={(record) => (canOpenCabinet ? {
              onClick: () => navigate(`/cabinet-estimates/${record.id}`, { state: returnHere(location) }),
              style: { cursor: 'pointer' },
            } : {})}
          />
        )}
      </ClaimSection>

      <ClaimSection
        title="Plumber reports"
        count={plumberReports.length}
        size="page"
        actions={canCreatePlumber && (
          <Button
            size="small"
            type="text"
            icon={<PlusOutlined />}
            onClick={() => navigate('/create/plumber-report', { state: { presetClient: client, ...returnHere(location) } })}
          >
            New report
          </Button>
        )}
      >
        {plumberReports.length === 0 ? (
          <div className="cl-empty">No plumber reports linked to this client.</div>
        ) : (
          <Table<PlumberReportSummary>
            rowKey="id"
            columns={plumberColumns}
            dataSource={plumberReports}
            pagination={false}
            size="small"
            className="cl-table"
            onRow={(record) => (canOpenPlumber ? {
              onClick: () => navigate(`/plumber-reports/${record.id}`, { state: returnHere(location) }),
              style: { cursor: 'pointer' },
            } : {})}
          />
        )}
      </ClaimSection>

      {/* Packing Estimates */}
      <PackingEstimatesCard client={client} />
    </div>
  );
};

// ─────────────────────────────────────────────
// Packing Estimates Card (inside AllDocumentsTab)
// ─────────────────────────────────────────────

const PackingEstimatesCard: React.FC<{ client: Client }> = ({ client }) => {
  const clientId = client.id;
  const navigate = useNavigate();
  const location = useLocation();
  const { canAccessPath } = useAuth();
  const canOpenPacking = canAccessPath('/reconstruction-estimate/pack-calculator-new');

  // The builder with this client filled in; a client with one claim starts on
  // it, with more the builder's Claim picker lists them
  const startEstimate = () => {
    const onlyClaim = client.claims?.length === 1 ? client.claims[0] : undefined;
    navigate('/reconstruction-estimate/pack-calculator-new', {
      state: {
        mode: 'photo_ai',
        clientId,
        claimId: onlyClaim?.id,
        companyId: (onlyClaim && packingCompanyId(onlyClaim)) || client.company_id,
        projectAddress: clientAddress(client),
        ...returnHere(location),
      },
    });
  };
  const { data: packData } = useQuery({
    queryKey: ['packing-estimates', clientId],
    queryFn: async () => {
      const { listEstimates } = await import('../services/packingEstimateService');
      return listEstimates({ client_id: clientId });
    },
    enabled: !!clientId,
  });

  const estimates = packData?.items ?? [];

  const packColumns = [
    {
      title: 'Address',
      key: 'address',
      render: (_: unknown, record: any) => (
        <span className={canOpenPacking ? 'ui-ink-link' : undefined}>{record.project_address || record.calculation_name || 'Packing Estimate'}</span>
      ),
    },
    {
      title: 'Rooms',
      dataIndex: 'total_rooms',
      key: 'total_rooms',
      width: 80,
      align: 'center' as const,
    },
    {
      title: 'Total',
      dataIndex: 'grand_total',
      key: 'grand_total',
      width: 120,
      align: 'right' as const,
      render: (val?: number) => val
        ? <span className="cl-money">${val.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
        : '—',
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status?: string) => <DocStatusPill status={status} />,
    },
    {
      title: 'Created',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 110,
      render: formatDate,
      responsive: ['lg'] as any,
    },
  ];

  return (
    <ClaimSection
      title="Packing estimates"
      count={estimates.length}
      size="page"
      actions={canOpenPacking && (
        <Button size="small" type="text" icon={<PlusOutlined />} onClick={startEstimate}>
          New estimate
        </Button>
      )}
    >
      {estimates.length === 0 ? (
        <div className="cl-empty">No packing estimates linked to this client.</div>
      ) : (
        <Table
          rowKey="id"
          columns={packColumns}
          dataSource={estimates}
          pagination={false}
          size="small"
          className="cl-table"
          onRow={(record: any) => (canOpenPacking ? {
            onClick: () => navigate(`/reconstruction-estimate/pack-calculator-new/${record.id}`, { state: returnHere(location) }),
            style: { cursor: 'pointer' },
          } : {})}
        />
      )}
    </ClaimSection>
  );
};

// ─────────────────────────────────────────────
// Financials Tab (Payment Tracking + Profitability per Claim)
// ─────────────────────────────────────────────

interface FinancialsTabProps {
  client: Client;
}

const FinancialsTab: React.FC<FinancialsTabProps> = ({ client }) => {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['claims', client.id],
    queryFn: () => claimService.listByClient(client.id),
    refetchOnMount: 'always',
  });

  const claims = data?.claims ?? [];

  if (isLoading) {
    return <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>;
  }

  if (claims.length === 0) {
    return (
      <div className="cl-empty cl-empty--tab">
        No claims yet. Add a claim first to track payments and profitability.
      </div>
    );
  }

  return (
    <>
    <ClaimColumnsHead amounts="both" />
    <Collapse
      ghost
      className="ui-collapse-rows cl-claims"
      defaultActiveKey={claims.map(c => c.id)}
      items={claims.map((claim) => ({
        key: claim.id,
        label: <ClaimRowHead claim={claim} showAmounts="both" />,
        children: (
          <div className="cl-fin">
            <ClaimSection title="Payment tracking">
              <PaymentTracker
                clientId={client.id}
                claimId={claim.id}
                claimNumber={claim.claim_number}
                insuranceCompany={claim.insurance_company}
                onClaimUpdate={() => {
                  queryClient.invalidateQueries({ queryKey: ['claims', client.id] });
                }}
              />
            </ClaimSection>
            <ClaimSection title="Profitability">
              <ProfitabilityTracker
                clientId={client.id}
                claimId={claim.id}
                onUpdate={() => {
                  queryClient.invalidateQueries({ queryKey: ['claims', client.id] });
                }}
              />
            </ClaimSection>
          </div>
        ),
      }))}
    />
    </>
  );
};

// ─────────────────────────────────────────────
// ClientDetail Page
// ─────────────────────────────────────────────

const ClientDetail: React.FC = () => {
  const { canAccessPath, canOpenScreen } = useAuth();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [tabParam, setTabParam] = useClientPageParam('tab');

  const {
    data: client,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['client', id],
    queryFn: () => clientService.getById(id!),
    enabled: !!id,
  });
  useBreadcrumbTitle(client?.display_name || null);
  const { data: fieldVisits = [] } = useClientFieldVisits(client?.id);

  // Jobs archived from AccuLynx - the tab only shows when there are some,
  // to people given the AccuLynx History screen
  const seesAccuLynx = canOpenScreen('acculynx_archive');
  const { data: archivedJobs = [], isLoading: archivedJobsLoading } = useQuery({
    queryKey: ['acculynx-archive-jobs', id],
    queryFn: () => acculynxArchiveService.listClientJobs(id!),
    enabled: !!id && seesAccuLynx,
  });

  // The client's claims, for the figures in the header (the Claims tab reads the same query)
  const { data: claimsData } = useQuery({
    queryKey: ['claims', id],
    queryFn: () => claimService.listByClient(id!),
    enabled: !!id,
  });

  const updateMutation = useMutation({
    mutationFn: (payload: Partial<ClientCreate>) => clientService.update(id!, payload),
    onSuccess: () => {
      message.success('Client updated successfully.');
      queryClient.invalidateQueries({ queryKey: ['client', id] });
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      setEditModalOpen(false);
    },
    onError: (err: any) => {
      message.error(err?.response?.data?.detail || 'Failed to update client.');
    },
  });

  // ── Loading / Error states ─────────────────
  if (isLoading) {
    return (
      <div style={{ textAlign: 'center', padding: 64 }}>
        <Spin size="large" />
      </div>
    );
  }

  if (error || !client) {
    return (
      <Alert
        message="Error"
        description="Failed to load client information."
        type="error"
        showIcon
        action={
          <Button size="small" onClick={() => navigate('/clients')}>
            Back to Clients
          </Button>
        }
        style={{ margin: '24px 0' }}
      />
    );
  }

  // A client created by the AccuLynx import leads with its AccuLynx history;
  // a client the import matched to an existing one keeps it at the end
  const isAccuLynxImport = client.source === 'acculynx' && seesAccuLynx;
  const accuLynxHistoryTab = {
    key: 'acculynx-history',
    label: (
      <span className="cl-tab-label">
        AccuLynx History
        <span className="ui-tab-count">{archivedJobs.length}</span>
      </span>
    ),
    children: <AccuLynxArchiveTab jobs={archivedJobs} isLoading={archivedJobsLoading} />,
  };

  const tabItems = [
    ...(isAccuLynxImport ? [accuLynxHistoryTab] : []),
    {
      key: 'claims',
      label: (
        <span className="cl-tab-label">
          Claims
          {client.claim_count > 0 && <span className="ui-tab-count">{client.claim_count}</span>}
        </span>
      ),
      children: <ClaimsTab client={client} />,
    },
    {
      key: 'financials',
      label: 'Financials',
      children: <FinancialsTab client={client} />,
    },
    {
      key: 'document-hub',
      label: 'Document Hub',
      children: <ClientDocumentHub clientId={client.id} />,
    },
    {
      key: 'documents',
      label: 'Specialty Documents',
      children: <AllDocumentsTab client={client} />,
    },
    ...(seesAccuLynx && !isAccuLynxImport && archivedJobs.length > 0 ? [accuLynxHistoryTab] : []),
    ...(fieldVisits.length > 0 ? [{
      key: 'field-visits',
      label: (
        <span className="cl-tab-label">
          Field visits
          <span className="ui-tab-count">{fieldVisits.length}</span>
        </span>
      ),
      children: <ClientFieldVisits visits={fieldVisits} />,
    }] : []),
  ];

  // The tab in the address; until a tab that comes and goes (Field visits,
  // AccuLynx History) has loaded, the page shows its first tab
  const defaultTab = isAccuLynxImport ? 'acculynx-history' : 'claims';
  const activeTab = tabItems.some(t => t.key === tabParam) ? tabParam! : defaultTab;

  const createDocumentItems = [
    { key: 'estimate', label: 'Estimate', path: '/create/estimate' },
    { key: 'invoice', label: 'Invoice', path: '/create/invoice' },
    { key: 'plumber-report', label: "Plumber's Report", path: '/create/plumber-report' },
  ]
    .filter(item => canAccessPath(item.path))
    .map(({ key, label, path }) => ({
      key,
      label,
      onClick: () => navigate(path, { state: { presetClient: client, ...returnHere(location) } }),
    }));

  return (
    <div className="cl-page">
      <ClientRecordHeader
        client={client}
        claims={claimsData?.claims ?? client.claims ?? []}
        actions={
          <>
            {createDocumentItems.length > 0 && (
              <Dropdown menu={{ items: createDocumentItems }} trigger={['click']}>
                <Button type="primary" icon={<FileAddOutlined />}>
                  Create Document <DownOutlined />
                </Button>
              </Dropdown>
            )}
            <Button icon={<EditOutlined />} onClick={() => setEditModalOpen(true)}>
              Edit
            </Button>
          </>
        }
      />

      <UnassignedContracts clientId={client.id} claims={client.claims} />

      <Tabs
        className="cl-tabs"
        activeKey={activeTab}
        onChange={(key) => setTabParam(key === defaultTab ? null : key)}
        items={tabItems}
      />

      {/* Edit Modal */}
      <EditClientModal
        open={editModalOpen}
        client={client}
        onCancel={() => setEditModalOpen(false)}
        onSubmit={async (vals) => { await updateMutation.mutateAsync(vals); }}
        loading={updateMutation.isPending}
      />
    </div>
  );
};

export default ClientDetail;
