import React, { useState, useEffect, useCallback } from 'react';
import {
  Form,
  Input,
  Button,
  DatePicker,
  InputNumber,
  Select,
  Card,
  Row,
  Col,
  Space,
  Table,
  Modal,
  message,
  Divider,
  Switch,
  Checkbox,
  Typography,
  Tooltip,
  Popconfirm,
  Spin,
  Upload,
  AutoComplete,
  Radio,
  Collapse,
} from 'antd';
import {
  PlusOutlined,
  DeleteOutlined,
  SaveOutlined,
  EyeOutlined,
  EditOutlined,
  HolderOutlined,
  FileTextOutlined,
  ClearOutlined,
  CopyOutlined,
  RobotOutlined,
  CalendarOutlined,
  SendOutlined,
  MailOutlined,
  CameraOutlined,
  InfoCircleOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import {
  plumberReportService,
  PlumberReport,
  InvoiceItem,
  PaymentRecord,
  PhotoRecord,
  PAEmailInfo,
} from '../services/plumberReportService';
import AddressAutocomplete from '../components/common/AddressAutocomplete';
import SendingAccountSelect from '../components/common/SendingAccountSelect';
import { companyService } from '../services/companyService';
import { clientService, claimService } from '../services/clientService';
import { Company } from '../types';
import type { Client, ClientListItem, Claim } from '../types/client';
import RichTextEditor from '../components/editor/RichTextEditor';
import UnitSelect from '../components/common/UnitSelect';
import DraggableTable from '../components/common/DraggableTable';
import TemplateSelector from '../components/plumber-report/TemplateSelector';
import {
  DndContext,
  DragOverlay,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragStartEvent,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { returnToOf } from '../utils/returnTo';

const { Title, Text } = Typography;
const { TextArea } = Input;
const { Option } = Select;

// Normalizes a free-text address State into MD/VA/DC, or null if it can't be
// resolved confidently. Used to derive AI-generation tax state from the
// existing client/property address instead of a separate (and easy to skip
// or silently default) input field.
const normalizeUsState = (raw?: string | null): 'MD' | 'VA' | 'DC' | null => {
  const s = (raw || '').trim().toUpperCase();
  if (s === 'MD' || s === 'MARYLAND') return 'MD';
  if (s === 'VA' || s === 'VIRGINIA') return 'VA';
  if (['DC', 'D.C.', 'WASHINGTON DC', 'WASHINGTON, DC', 'DISTRICT OF COLUMBIA'].includes(s)) return 'DC';
  return null;
};

// Source of the leak for the AI generator: floor / room / fixture / leaking
// part, e.g. 2nd floor / master bathroom / shower / water line. The lists are
// suggestions; any text can be typed.
const AI_FLOOR_OPTIONS = ['Basement', '1st floor', '2nd floor', '3rd floor', '4th floor', '5th floor'];
const toOptions = (values: string[]) => values.map((value) => ({ value }));
const AI_ROOM_OPTIONS = toOptions([
  'Master bathroom', 'Hall bathroom', 'Guest bathroom', 'Powder room', 'Kitchen',
  'Laundry room', 'Utility room', 'Bedroom', 'Hallway', 'Closet', 'Garage',
]);
const AI_FIXTURE_OPTIONS = toOptions([
  'Shower', 'Bathtub', 'Toilet', 'Vanity sink', 'Kitchen sink', 'Dishwasher',
  'Refrigerator / ice maker', 'Washing machine', 'Water heater', 'Hose bib',
]);
const AI_COMPONENT_OPTIONS = toOptions([
  'Water line', 'Valve', 'Supply connector', 'Drain line', 'P-trap',
]);
const filterSuggestions = (input: string, option?: { value: string }) =>
  (option?.value || '').toLowerCase().includes(input.toLowerCase());
// The floor a leak can reach below: none from a basement. 2nd floor and up
// default to "yes" — the user's call (2026-11-03) that an upper-floor leak
// almost always reaches the ceiling below.
const aiFloorNumber = (floor?: string): number | null => {
  const text = (floor || '').toLowerCase();
  if (/basement|cellar|lower level/.test(text)) return 0;
  const match = text.match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
};

// Shown in the Import JSON guide and copied by Copy Example. Every key is one
// handleJsonImport reads; the wording follows the AI Generate report rules.
const JSON_IMPORT_EXAMPLE = `{
  "site_findings": "Technician responded to a reported leak at the shower in the 2nd-floor master bathroom. Active water staining was visible on the 1st-floor ceiling directly below the bathroom. The leak was believed to be at the supply line running to the shower valve inside the wall. The homeowner reported no signs of leakage at the shower before this event.",
  "work_performed": "Water supply to the affected line was isolated before any work began, and the bathroom floor and vanity were protected. A 1.5' x 1.5' section of tile and backer board was cut and removed around the shower valve; once exposed, the leak was traced to the supply line at the valve inlet. The failed section was replaced with Type L copper and soldered repair couplings, service was restored, and the repair held with no leaks under normal line pressure. The opening was temporarily sealed with plastic sheeting and tape before leaving.",
  "technician_name": "Sam Taylor",
  "license_number": "MP-12345",
  "invoice_items": [
    {
      "name": "Emergency Dispatch Fee",
      "description": "Emergency response and on-site assessment at the 2nd-floor shower",
      "quantity": 1,
      "unit": "EA",
      "unit_cost": 175.00
    },
    {
      "name": "Labor - Isolation, Protection & Access",
      "description": "Isolate supply, protect bathroom floor and vanity, cut and remove tile and backer board around the shower valve",
      "quantity": 1.25,
      "unit": "HR",
      "unit_cost": 185.00
    },
    {
      "name": "Labor - Repair, Testing & Seal-up",
      "description": "Replace failed supply section, restore service, check for leaks, temporarily seal the opening",
      "quantity": 2,
      "unit": "HR",
      "unit_cost": 185.00
    },
    {
      "name": "Materials",
      "description": "1.5 ft 1/2in Type L copper ($14.25), 2 repair couplings ($11.40), solder & flux ($7.85), protection sheeting & tape ($18.60)",
      "quantity": 1,
      "unit": "LOT",
      "unit_cost": 52.10
    }
  ],
  "tax_amount": 3.13,
  "discount": 0,
  "warranty_info": "All work performed is covered by a 30-day workmanship warranty from the date of service.",
  "terms_conditions": "Payment is due upon receipt.",
  "notes": "The opening in the shower wall has been temporarily sealed, pending restoration by others, and the shower should stay out of use until the wall is restored. The affected materials should be dried and confirmed dry before restoration, and the 1st-floor ceiling below should also be evaluated for drying and any needed restoration. No other plumbing issues were found in the work area."
}`;

// The AI Prompt Template: AI Generate's rules (backend plumber_report/
// ai_service.py — repair plan, report, invoice) in one prompt to paste into a
// chat by hand. Its answer goes back in through Import JSON. Keep the two in
// step when the backend rules change. Unlike AI Generate, nothing runs after
// the answer, so the model works out the tax here itself.
const MANUAL_AI_PROMPT = `You are an experienced licensed master plumber in the DMV area (DC, Maryland, Virginia).
Write the field service report and the invoice for an emergency plumbing repair call.
---
JOB DETAILS (fill in before sending):
- Floor: [e.g. 2nd floor]
- Room: [e.g. master bathroom]
- Fixture: [e.g. shower]
- Leaking part: [e.g. water line / valve / supply connector / drain line / P-trap]
- Pipe material: [copper / PEX / CPVC / PVC / cast iron / not specified]
- Did the water reach the floor below? [Yes / No]
- State: [MD / VA / DC] (for tax)
Photos may be attached: BEFORE photos show what was found, AFTER photos show the finished repair.
What a photo clearly shows counts as a fact; anything unclear does not.
---
STEP 1: WORK OUT THE PLUMBER'S PART (think it through; do not output it)
How would a DMV plumber repair this leak, opening as little finished surface as possible?
- Failed component: the line, valve, or connector the repair replaces, named by what it is
  and where it runs (e.g. "supply line feeding the shower valve, inside the shower wall").
- Access: tile, drywall, ceiling, access panel, under-sink cabinet, or exposed. When
  something is cut, its size: about 1' x 1' to 1.5' x 1.5' for one supply line or valve;
  2' x 2' to 2' x 3' for a drain, several fittings, or a search for the leak.
- A fixture taken out to reach the work (toilet, vanity, dishwasher...), if any. The
  plumber sets it back afterward, unless it can't go back until another trade finishes.
- Repair method:
  - flexible connector or stop valve: replace it whole
  - copper: Type L copper and soldered repair couplings
  - PEX: PEX and crimp couplings
  - CPVC / PVC: solvent-welded repair couplings
  - cast iron: PVC joined with shielded no-hub couplings
  - not specified: "code-compliant pipe and fittings matching the existing line"; name no
    material or joining method (solder, crimp, solvent weld) anywhere
  - a joint closed up inside a wall or ceiling: never slip-joint or compression fittings
- Hours on site: exposed connector 0.5-1; exposed stop valve or trap 0.75-1.5; pulling and
  resetting an appliance or toilet add 0.5-1; a line behind tile or drywall, or a drain
  through a ceiling or wall, 2.5-3.5.
The plumber's part, in order: isolate the supply (a drain line: take the fixture out of
service), protect finished surfaces, take out the fixture if any, cut the access opening,
repair, restore service and check for leaks, set the fixture back, temporarily seal the
opening with plastic sheeting and tape. Drying, removing wet materials, and rebuilding
(tile, drywall, paint, carpentry, flooring) belong to other trades, never the plumber.
---
GROUND RULES: WHAT YOU CANNOT KNOW
The report goes to an insurance adjuster and the property owner, so every sentence must
stay true whatever actually happened. Never state or imply:
- How the component failed (split, pinhole, cracked fitting), or whether it was the hot or
  the cold side, unless a photo clearly shows it.
- How long the leak ran, when it started, or how much water escaped.
- Whether water was still running or had stopped on arrival; any valve position or pressure.
- What the homeowner did or did not do before the technician arrived; any fault or delay.
- That the failure was sudden or gradual.
- The age, wear, or maintenance history of the plumbing.
- Anything inside a wall before it was opened (insulation, framing, studs).
- Water on any other floor, room, or unit beyond what JOB DETAILS says.
- The pipe material when it is not specified (unless a photo clearly shows it).
- A moisture-meter reading.
---
REPORT
1. SITE FINDINGS (-> site_findings): why the technician was called and what was seen
   before any work. No technician action at all (isolating, protecting, cutting, repairing).
   - Open on the reported leak by floor, room, and fixture, e.g. "Technician responded to a
     reported leak at the shower in the 2nd-floor master bathroom." Don't always start with
     "Upon arrival".
   - Water reached the floor below: "active water staining was visible on the 1st-floor
     ceiling directly below the bathroom" (that floor's ceiling, under the room). It did
     not: mention no other floor at all.
   - Where the leak was: an exposed part, "the leak was at the stop valve under the sink";
     behind tile, drywall, or a ceiling, only the suspected area, "a leak believed to be at
     the supply line running through this section of wall".
   - Once: "The homeowner reported no signs of leakage at the [fixture] before this event."
   - Record only what was present: never "no moisture", "no staining", or any absence.
   - Never "compromised", "failed section", or "damaged section".
2. WORK PERFORMED (-> work_performed): the plumber's part, in order, in 3-4 sentences.
   - Open with "Water supply to the affected line was isolated before any work began."
     (a drain line: "The affected fixture was taken out of service before work began.")
     Never who shut it off or when, or that the water was still running or already off.
   - Whenever tile, drywall, or a ceiling was cut, give the opening's size, and where the
     leak was confirmed once exposed ("once exposed, the leak was traced to ...").
   - A detached fixture: detached before the work and set back at the end (new wax ring,
     supply reconnected, as applicable).
   - The leak check under normal line pressure (not a "pressure test"; a drain or appliance
     gets a fill-and-drain check), that the repair held with no leaks, and the temporary
     seal over the opening before leaving.
3. WARRANTY (-> warranty_info): one sentence, a 30-day workmanship warranty from the date
   of service.
4. NOTES (-> notes): 2-3 sentences, agreeing with the sections above.
   - Water or staining recorded above: the affected materials should be dried and confirmed
     dry before restoration. None recorded: the opened cavity should be checked for
     moisture before it is closed up (nothing cut: watch the area around the repair).
   - Something cut open: it has been temporarily sealed, pending restoration by others; in
     a shower or tub wall, the shower or tub stays out of use until the wall is restored.
   - Water reached the floor below: that area should also be evaluated for drying and any
     needed restoration.
   - No other plumbing issues were found in the work area.
---
INVOICE (-> invoice_items): 3 to 6 lines, in this order.
1. "Emergency Dispatch Fee": 1 EA, $125-$200, "Emergency response and on-site assessment".
   Never call the leak active, ongoing, or stopped.
2. Labor at $185.00/HR: one line when nothing was cut open; 2-3 phases when an opening was
   cut (e.g. "Labor - Isolation, Protection & Access", "Labor - Repair, Testing & Seal-up").
   Quarter hours, adding up to the hours on site.
3. A fixture detached and set back: "Labor - [Fixture] Detach & Reset", 0.5-1.5 HR. Its
   detach and reset go on this line only.
4. "Materials": 1 LOT. List every item with its quantity and cost, adding up exactly to the
   LOT price: pipe no longer than the opening's longest side, 2 couplings per replaced
   section, solder and flux or primer and cement, a wax ring for a reset toilet,
   protection sheeting and tape. Realistic DMV costs, e.g. Type L copper $8-12/ft, PEX
   $1-2/ft, CPVC $3-5/ft, copper fittings $3-8 each, CPVC/PVC fittings $1-3, angle stop
   valve $12-25, supply line $8-15, wax ring $8-15, protection and tape $15-25 around a
   cut opening. No round or placeholder numbers.
Bill each task once: no "Drywall Removal" or "Tile Detach" line beside an access phase, and
no drying or rebuilding on this invoice.
tax_amount: 6% of the Materials line in MD and DC, 0 in VA, to the cent. No tax line item.
---
TONE: a professional field report by a licensed technician: clear, factual, plain. Not legal
writing, not defensive. Avoid: wear and tear, deterioration, age-related, neglect,
deferred maintenance.
---
OUTPUT FORMAT: Return ONLY a valid JSON object (no markdown, no code fences) in this shape.
Every name, description, quantity, and price comes from the rules above.
{
  "site_findings": "...",
  "work_performed": "...",
  "invoice_items": [
    { "name": "Emergency Dispatch Fee", "description": "...", "quantity": 1, "unit": "EA", "unit_cost": 0.00 },
    { "name": "Labor - ...", "description": "...", "quantity": 0, "unit": "HR", "unit_cost": 185.00 },
    { "name": "Materials", "description": "...", "quantity": 1, "unit": "LOT", "unit_cost": 0.00 }
  ],
  "tax_amount": 0.00,
  "warranty_info": "...",
  "notes": "..."
}`;

// Before/after repair photos for the AI generator only — sent with the
// generate request and never saved to the report.
interface AiPhoto {
  id: string;
  url: string;
  category: 'before' | 'after';
  caption?: string;
}

const PlumberReportCreation: React.FC = () => {
  const [form] = Form.useForm();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  // Opened from a client: Cancel goes back to it, before and after saving
  const returnTo = returnToOf(location.state);
  const presetClient = (location.state as { presetClient?: Client } | null)?.presetClient;

  // Loading states - separate for different operations
  const [isDataLoading, setIsDataLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);

  const [companies, setCompanies] = useState<Company[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<Company | null>(null);
  const [invoiceItems, setInvoiceItems] = useState<InvoiceItem[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [showPaymentDates, setShowPaymentDates] = useState(true);
  const [templateType, setTemplateType] = useState('standard');
  
  // Prompt modal state
  const [promptModalVisible, setPromptModalVisible] = useState(false);
  const [jsonPasteModalVisible, setJsonPasteModalVisible] = useState(false);
  const [jsonPasteValue, setJsonPasteValue] = useState('');
  const [aiGenerateModalVisible, setAiGenerateModalVisible] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiStep, setAiStep] = useState<string>('');
  const [aiPhotos, setAiPhotos] = useState<AiPhoto[]>([]);
  const [aiForm] = Form.useForm();

  // AI generation runs 15-25s+ in the background — closing/reloading the tab
  // mid-request strands the result with nowhere to land when it resolves.
  useEffect(() => {
    if (!aiGenerating) return;
    const warnBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [aiGenerating]);

  // Modal states
  const [itemModalVisible, setItemModalVisible] = useState(false);
  const [paymentModalVisible, setPaymentModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<InvoiceItem | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [itemForm] = Form.useForm();
  const [paymentForm] = Form.useForm();
  const [itemDescription, setItemDescription] = useState('');

  // Text input values
  const [siteFindings, setSiteFindings] = useState('');
  const [workPerformed, setWorkPerformed] = useState('');
  const [warrantyInfo, setWarrantyInfo] = useState('');
  const [termsConditions, setTermsConditions] = useState('');
  const [notes, setNotes] = useState('');

  // Client search
  const [clientSearch, setClientSearch] = useState('');
  const [clientSearchResults, setClientSearchResults] = useState<ClientListItem[]>([]);
  const [isClientSearching, setIsClientSearching] = useState(false);

  // Claim linking
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [clientClaims, setClientClaims] = useState<Claim[]>([]);
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);

  // Send to PA
  const [sendPAVisible, setSendPAVisible] = useState(false);
  const [sendPALoading, setSendPALoading] = useState(false);
  const [paEmailInfo, setPaEmailInfo] = useState<PAEmailInfo | null>(null);
  const [paForm] = Form.useForm();

  // Property same as client toggle
  const [propertyDifferent, setPropertyDifferent] = useState(false);

  // Derive AI-generation tax state from the client/property address already
  // on this form — reactive via useWatch so it updates as the user types.
  const watchedClientState = Form.useWatch('state', form);
  const watchedPropertyState = Form.useWatch('property_state', form);
  const resolvedAiState = normalizeUsState(
    propertyDifferent ? watchedPropertyState : watchedClientState
  );

  // Drag and drop states
  const [activeItemId, setActiveItemId] = useState<string | null>(null);

  // Template selection states
  const [selectedWarrantyTemplate, setSelectedWarrantyTemplate] = useState<any>(null);
  const [selectedTermsTemplate, setSelectedTermsTemplate] = useState<any>(null);
  const [selectedNotesTemplate, setSelectedNotesTemplate] = useState<any>(null);

  // Load companies only once on mount
  useEffect(() => {
    const loadCompanies = async () => {
      try {
        const data = await companyService.getCompanies();
        setCompanies(data);
        if (data.length > 0 && !id) {
          setSelectedCompany(data[0]);
          form.setFieldsValue({
            company_id: data[0].id,
          });

          // Generate report number for the first company
          try {
            const reportNumber = await plumberReportService.generateReportNumber(data[0].id);
            form.setFieldsValue({
              report_number: reportNumber
            });
          } catch (error) {
            console.error('Failed to generate report number:', error);
            // Fallback to manual generation
            const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14);
            form.setFieldsValue({
              report_number: `PLM-${timestamp}`
            });
          }
        }
      } catch (error) {
        console.error('Failed to load companies:', error);
      }
    };

    loadCompanies();
  }, []); // Empty dependency array - runs only once on mount

  // Client search with debounce
  useEffect(() => {
    if (clientSearch.length < 2) {
      setClientSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        setIsClientSearching(true);
        const result = await clientService.search(clientSearch, 20);
        setClientSearchResults(result.clients || []);
      } catch {
        setClientSearchResults([]);
      } finally {
        setIsClientSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [clientSearch]);

  const handleClientSelect = useCallback(async (clientId: string) => {
    const client = clientSearchResults.find((c) => c.id === clientId);
    if (client) {
      let street = client.address || '';
      let city = client.city || '';
      let state = client.state || '';
      let zipcode = client.zipcode || '';

      // Parse address string if city/state/zipcode are empty
      // Supports: "Street, City, State Zip" or "Street, City State Zip"
      if (street && !city && !state && !zipcode) {
        const parts = street.split(',').map((p) => p.trim());
        if (parts.length >= 3) {
          // "5213 Ashcroft Ct, Fairfax, VA 22032"
          street = parts[0];
          city = parts[1];
          const lastPart = parts[parts.length - 1];
          const stateZipMatch = lastPart.match(/^([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
          if (stateZipMatch) {
            state = stateZipMatch[1];
            zipcode = stateZipMatch[2];
          } else {
            state = lastPart;
          }
        } else if (parts.length === 2) {
          // "9512 Ash Hollow Pl, Gaithersburg MD 20886-1239"
          street = parts[0];
          const lastPart = parts[1];
          // Try "State Zip" first (e.g. "VA 22032")
          const stateZipOnly = lastPart.match(/^([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
          if (stateZipOnly) {
            state = stateZipOnly[1];
            zipcode = stateZipOnly[2];
          } else {
            // Try "City State Zip" (e.g. "Gaithersburg MD 20886-1239")
            const cityStateZip = lastPart.match(/^(.+?)\s+([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
            if (cityStateZip) {
              city = cityStateZip[1];
              state = cityStateZip[2];
              zipcode = cityStateZip[3];
            } else {
              city = lastPart;
            }
          }
        }
      }

      form.setFieldsValue({
        name: client.display_name,
        address: street,
        city,
        state,
        zipcode,
        phone: client.phone || '',
        email: client.email || '',
      });

      // Fetch claims for this client
      setSelectedClientId(clientId);
      setSelectedClaimId(null);
      setClientClaims([]);
      try {
        const result = await claimService.listByClient(clientId);
        const claims = result.claims || [];
        setClientClaims(claims);
        // Auto-select if only one claim
        if (claims.length === 1) {
          setSelectedClaimId(claims[0].id);
        }
      } catch {
        // Client may not have claims yet
      }
    }
  }, [clientSearchResults, form]);

  // Prefill client info when navigated here from a client's detail page
  useEffect(() => {
    if (id || !presetClient) return;

    const owner = presetClient.owners?.find((o) => o.is_primary) || presetClient.owners?.[0];
    form.setFieldsValue({
      name: presetClient.display_name,
      address: presetClient.address || '',
      city: presetClient.city || '',
      state: presetClient.state || '',
      zipcode: presetClient.zipcode || '',
      phone: presetClient.phone || owner?.phone || '',
      email: presetClient.email || owner?.email || '',
    });

    setSelectedClientId(presetClient.id);
    setClientSearchResults([presetClient as unknown as ClientListItem]);
    setSelectedClaimId(null);
    setClientClaims([]);
    claimService.listByClient(presetClient.id).then((result) => {
      const claims = result.claims || [];
      setClientClaims(claims);
      if (claims.length === 1) {
        setSelectedClaimId(claims[0].id);
      }
    }).catch(() => {
      // Client may not have claims yet
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, presetClient, form]);

  const [isDolLoading, setIsDolLoading] = useState(false);
  const handleFetchDateOfLoss = useCallback(async () => {
    const addr = form.getFieldValue('address') || '';
    const name = form.getFieldValue('name') || '';
    if (!addr && !name) {
      message.warning('Please enter client info first');
      return;
    }
    setIsDolLoading(true);
    try {
      // Search WM jobs by address or homeowner name
      const searchTerm = addr || name;
      const { data } = await (await import('../services/api')).default.get('/api/water-mitigation/jobs', {
        params: { search: searchTerm, page_size: 10 },
      });
      const jobs = data?.items || [];
      const jobsWithDol = jobs.filter((j: any) => j.date_of_loss);
      if (jobsWithDol.length > 0) {
        // Sort desc and pick latest
        jobsWithDol.sort((a: any, b: any) => new Date(b.date_of_loss).getTime() - new Date(a.date_of_loss).getTime());
        const parsed = dayjs(jobsWithDol[0].date_of_loss);
        if (parsed.isValid()) {
          form.setFieldsValue({ service_date: parsed });
          message.success(`Service Date set to ${parsed.format('MM/DD/YYYY')} (Date of Loss)`);
        }
      } else {
        message.info('No Water Mitigation date of loss found for this client');
      }
    } catch (err) {
      console.error('Failed to fetch date of loss:', err);
      message.error('Failed to fetch date of loss');
    } finally {
      setIsDolLoading(false);
    }
  }, [form]);

  // Load report when ID is available and companies are loaded
  useEffect(() => {
    if (!id || companies.length === 0) return;
    
    const loadReport = async () => {
      try {
        setIsDataLoading(true);
        const report = await plumberReportService.getReport(id);
        
        // Check if property is different from client
        const isDifferent = 
          report.property.address !== report.client.address ||
          report.property.city !== report.client.city ||
          report.property.state !== report.client.state ||
          report.property.zipcode !== report.client.zipcode;
        
        setPropertyDifferent(isDifferent);
        
        // Set form values
        form.setFieldsValue({
          report_number: report.report_number,
          template_type: report.template_type,
          company_id: report.company_id,
          service_date: report.service_date ? dayjs(report.service_date) : undefined,
          technician_name: report.technician_name,
          license_number: report.license_number,
          ...report.client,
          property_address: report.property.address,
          property_city: report.property.city,
          property_state: report.property.state,
          property_zipcode: report.property.zipcode,
          labor_cost: report.financial?.labor_cost,
          tax_amount: report.financial?.tax_amount,
          discount: report.financial?.discount,
        });

        // Set text content
        setSiteFindings(report.cause_of_damage || '');
        setWorkPerformed(report.work_performed || '');
        setWarrantyInfo(report.warranty_info || '');
        setTermsConditions(report.terms_conditions || '');
        setNotes(report.notes || '');

        // Set other states
        setInvoiceItems(report.invoice_items || []);
        setPayments(report.payments || []);
        setPhotos(report.photos || []);
        setShowPaymentDates(report.show_payment_dates ?? true);
        setTemplateType(report.template_type || 'standard');

        if (report.company_id) {
          const company = companies.find(c => c.id === report.company_id);
          if (company) {
            setSelectedCompany(company);
          }
        }

        // Restore claim link
        if (report.claim_id) {
          setSelectedClaimId(report.claim_id);
        }
      } catch (error) {
        message.error('Failed to load report');
        console.error(error);
      } finally {
        setIsDataLoading(false);
      }
    };

    loadReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, companies.length]); // Only re-run when id changes or companies are loaded

  const handleCompanyChange = async (companyId: string) => {
    const company = companies.find(c => c.id === companyId);
    if (company) {
      setSelectedCompany(company);

      // Generate new report number when company is selected
      try {
        const reportNumber = await plumberReportService.generateReportNumber(companyId);
        form.setFieldsValue({
          report_number: reportNumber
        });
      } catch (error) {
        console.error('Failed to generate report number:', error);
        // Fallback to manual generation
        const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14);
        form.setFieldsValue({
          report_number: `PLM-${timestamp}`
        });
      }
    }
  };

  const handleAddItem = () => {
    itemForm.resetFields();
    setEditingItem(null);
    setEditingIndex(null);
    setItemDescription('');
    setItemModalVisible(true);
  };

  const handleEditItem = (item: InvoiceItem, index: number) => {
    setEditingItem(item);
    setEditingIndex(index);
    itemForm.setFieldsValue(item);
    setItemDescription(item.description || '');
    setItemModalVisible(true);
  };

  const handleItemSubmit = () => {
    itemForm.validateFields().then(values => {
      const newItem: InvoiceItem = {
        id: editingItem?.id || crypto.randomUUID(),
        ...values,
        description: itemDescription,
        total_cost: values.quantity * values.unit_cost,
      };

      if (editingIndex !== null) {
        const updated = [...invoiceItems];
        updated[editingIndex] = newItem;
        setInvoiceItems(updated);
      } else {
        setInvoiceItems([...invoiceItems, newItem]);
      }

      setItemModalVisible(false);
      itemForm.resetFields();
      setEditingItem(null);
      setEditingIndex(null);
      setItemDescription('');
    });
  };

  const handleDeleteItem = (index: number) => {
    const updated = invoiceItems.filter((_, i) => i !== index);
    setInvoiceItems(updated);
  };

  const handleAddPayment = () => {
    paymentForm.resetFields();
    paymentForm.setFieldsValue({
      date: dayjs().format('YYYY-MM-DD'),
    });
    setPaymentModalVisible(true);
  };

  const handlePaymentSubmit = () => {
    paymentForm.validateFields().then(values => {
      const newPayment: PaymentRecord = {
        ...values,
        date: values.date || dayjs().format('YYYY-MM-DD'),
      };
      setPayments([...payments, newPayment]);
      setPaymentModalVisible(false);
      paymentForm.resetFields();
    });
  };

  const handleDeletePayment = (index: number) => {
    const updated = payments.filter((_, i) => i !== index);
    setPayments(updated);
  };

  // Drag and drop sensors and handlers
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragStart = (event: DragStartEvent) => {
    setActiveItemId(event.active.id as string);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;

    if (!over || active.id === over.id) {
      setActiveItemId(null);
      return;
    }

    const activeIndex = invoiceItems.findIndex((_, index) => `item-${index}` === active.id);
    const overIndex = invoiceItems.findIndex((_, index) => `item-${index}` === over.id);

    if (activeIndex !== -1 && overIndex !== -1) {
      const reorderedItems = arrayMove(invoiceItems, activeIndex, overIndex);
      setInvoiceItems(reorderedItems);
    }

    setActiveItemId(null);
  };

  // Strip HTML tags and check if content has actual text
  const cleanHtml = (html: string): string => {
    if (!html) return '';
    const text = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
    return text.length > 0 ? html : '';
  };

  const calculateTotals = () => {
    const subtotal = invoiceItems.reduce((sum, item) => sum + item.total_cost, 0);
    const taxAmount = form.getFieldValue('tax_amount') || 0;
    const discount = form.getFieldValue('discount') || 0;
    const total = subtotal + taxAmount - discount;
    const totalPaid = payments.reduce((sum, payment) => sum + payment.amount, 0);
    const balance_due = total - totalPaid;

    return {
      labor_cost: 0,
      materials_cost: 0,
      equipment_cost: 0,
      subtotal,
      tax_amount: taxAmount,
      discount,
      total_amount: total,
      balance_due,
    };
  };

  const handleSave = async () => {
    try {
      setIsSaving(true);
      const values = await form.validateFields();

      const totals = calculateTotals();
      const reportData: PlumberReport = {
        report_number: values.report_number || plumberReportService.generateReportNumber(),
        template_type: templateType,
        status: 'final',
        company_id: values.company_id,
        claim_id: selectedClaimId || undefined,
        client: {
          name: values.name,
          address: values.address,
          city: values.city,
          state: values.state,
          zipcode: values.zipcode,
          phone: values.phone,
          email: values.email,
        },
        property: {
          address: values.property_address || values.address,
          city: values.property_city || values.city,
          state: values.property_state || values.state,
          zipcode: values.property_zipcode || values.zipcode,
        },
        service_date: values.service_date ? values.service_date.format('YYYY-MM-DDTHH:mm:ss') : dayjs().format('YYYY-MM-DDTHH:mm:ss'),
        technician_name: values.technician_name,
        license_number: values.license_number,
        cause_of_damage: cleanHtml(siteFindings),
        work_performed: cleanHtml(workPerformed),
        invoice_items: invoiceItems,
        financial: totals,
        payments,
        show_payment_dates: showPaymentDates,
        photos,
        warranty_info: cleanHtml(warrantyInfo),
        terms_conditions: cleanHtml(termsConditions),
        notes: cleanHtml(notes),
      };

      let response;
      if (id) {
        response = await plumberReportService.updateReport(id, reportData);
      } else {
        response = await plumberReportService.createReport(reportData);
      }

      message.success(`Report ${id ? 'updated' : 'created'} successfully!`);
      navigate(`/plumber-reports/${response.id}`, { state: { returnTo } });
    } catch (error) {
      message.error(`Failed to ${id ? 'update' : 'create'} report`);
      console.error(error);
    } finally {
      setIsSaving(false);
    }
  };

  const handlePreviewPDF = async () => {
    try {
      setIsPreviewing(true);
      const values = await form.validateFields();
      const totals = calculateTotals();

      const reportData: PlumberReport = {
        report_number: values.report_number || plumberReportService.generateReportNumber(),
        template_type: templateType,
        company_data: selectedCompany,
        client: {
          name: values.name,
          address: values.address,
          city: values.city,
          state: values.state,
          zipcode: values.zipcode,
          phone: values.phone,
          email: values.email,
        },
        property: {
          address: values.property_address || values.address,
          city: values.property_city || values.city,
          state: values.property_state || values.state,
          zipcode: values.property_zipcode || values.zipcode,
        },
        service_date: values.service_date ? values.service_date.format('YYYY-MM-DDTHH:mm:ss') : dayjs().format('YYYY-MM-DDTHH:mm:ss'),
        technician_name: values.technician_name,
        license_number: values.license_number,
        cause_of_damage: cleanHtml(siteFindings),
        work_performed: cleanHtml(workPerformed),
        invoice_items: invoiceItems,
        financial: totals,
        payments,
        show_payment_dates: showPaymentDates,
        photos,
        warranty_info: cleanHtml(warrantyInfo),
        terms_conditions: cleanHtml(termsConditions),
        notes: cleanHtml(notes),
      };

      const htmlContent = await plumberReportService.previewHTML(reportData, {
        include_photos: true,
        include_financial: true,
      });

      const blob = new Blob([htmlContent], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (error) {
      message.error('Failed to generate preview');
      console.error(error);
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleJsonImport = useCallback(() => {
    try {
      const data = JSON.parse(jsonPasteValue);

      // Site Findings & Assessment
      if (data.site_findings) setSiteFindings(data.site_findings);

      // Work Performed
      if (data.work_performed) setWorkPerformed(data.work_performed);

      // Technician
      if (data.technician_name) form.setFieldsValue({ technician_name: data.technician_name });
      if (data.license_number) form.setFieldsValue({ license_number: data.license_number });

      // Invoice items
      if (data.invoice_items && Array.isArray(data.invoice_items)) {
        const items: InvoiceItem[] = data.invoice_items.map((item: any) => ({
          id: crypto.randomUUID(),
          name: item.name || '',
          description: item.description || '',
          quantity: item.quantity || 1,
          unit: item.unit || 'EA',
          unit_cost: item.unit_cost || 0,
          total_cost: (item.quantity || 1) * (item.unit_cost || 0),
        }));
        setInvoiceItems(items);
      }

      // Financial
      if (data.tax_amount !== undefined) form.setFieldsValue({ tax_amount: data.tax_amount });
      if (data.discount !== undefined) form.setFieldsValue({ discount: data.discount });

      // Warranty / Terms / Notes
      if (data.warranty_info) setWarrantyInfo(data.warranty_info);
      if (data.terms_conditions) setTermsConditions(data.terms_conditions);
      if (data.notes) setNotes(data.notes);

      setJsonPasteModalVisible(false);
      setJsonPasteValue('');
      message.success('JSON data imported successfully');
    } catch {
      message.error('Invalid JSON format. Please check and try again.');
    }
  }, [jsonPasteValue, form]);

  // Persist AI Generate modal inputs so they survive generation, navigation, and page reloads
  const aiFormStorageKey = `plumberReportAiDraft_${id || 'new'}`;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(aiFormStorageKey);
      if (saved) {
        aiForm.setFieldsValue(JSON.parse(saved));
      }
    } catch (error) {
      console.error('Failed to restore AI form draft:', error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAiFormValuesChange = useCallback((changed: Record<string, unknown>) => {
    // Picking a floor sets the floor-below answer to its usual value; the
    // technician can still flip it. setFieldsValue doesn't re-fire this.
    if ('floor' in changed) {
      const floorNumber = aiFloorNumber(changed.floor as string);
      aiForm.setFieldsValue({ reached_floor_below: floorNumber !== null && floorNumber >= 2 });
    }
    try {
      localStorage.setItem(aiFormStorageKey, JSON.stringify(aiForm.getFieldsValue()));
    } catch (error) {
      console.error('Failed to save AI form draft:', error);
    }
  }, [aiForm, aiFormStorageKey]);

  const handleClearAiForm = useCallback(() => {
    aiForm.resetFields();
    setAiPhotos([]);
    try {
      localStorage.removeItem(aiFormStorageKey);
    } catch (error) {
      console.error('Failed to clear AI form draft:', error);
    }
  }, [aiForm, aiFormStorageKey]);

  // Downscale to a 1568px long edge — the largest size Claude uses without
  // resizing it again — so fittings and staining stay readable while the
  // request stays small. Also converts formats the AI can't read to JPEG.
  const compressImage = (file: File, maxEdge = 1568, quality = 0.8): Promise<string> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`Could not read ${file.name}`));
      };
      img.src = url;
    });
  };

  const handleAddPhoto = async (file: File, category: 'before' | 'after') => {
    try {
      const url = await compressImage(file);
      setAiPhotos((prev) => [
        ...prev,
        { id: `photo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, url, category },
      ]);
    } catch {
      message.error(`Could not read ${file.name} — please upload a JPG or PNG.`);
    }
  };

  const renderPhotoGroup = (category: 'before' | 'after') => {
    const groupPhotos = aiPhotos.filter((p) => p.category === category);
    return (
      <div>
        <Space style={{ marginBottom: 8 }}>
          <Typography.Text strong>
            {category === 'before' ? 'Before Repair' : 'After Repair'} ({groupPhotos.length})
          </Typography.Text>
          <Upload
            accept="image/*"
            multiple
            showUploadList={false}
            beforeUpload={(file) => {
              handleAddPhoto(file, category);
              return false;
            }}
          >
            <Button size="small" icon={<CameraOutlined />}>Add Photos</Button>
          </Upload>
        </Space>
        {groupPhotos.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {groupPhotos.map((photo) => (
              <div
                key={photo.id}
                style={{ width: 140, border: '1px solid #e8e8e8', borderRadius: 6, overflow: 'hidden', background: '#fafafa' }}
              >
                <div style={{ position: 'relative' }}>
                  <img
                    src={photo.url}
                    alt={photo.caption || category}
                    style={{ width: '100%', height: 100, objectFit: 'cover', display: 'block' }}
                  />
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    style={{ position: 'absolute', top: 4, right: 4, background: 'rgba(255,255,255,0.85)', border: 'none' }}
                    onClick={() => setAiPhotos((prev) => prev.filter((p) => p.id !== photo.id))}
                  />
                </div>
                <Input
                  size="small"
                  variant="borderless"
                  placeholder="Caption (e.g. 1st fl. ceiling)"
                  value={photo.caption}
                  onChange={(e) => {
                    const caption = e.target.value;
                    setAiPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, caption } : p)));
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const handleAiGenerate = useCallback(async () => {
    try {
      const values = await aiForm.validateFields();

      if (!resolvedAiState) {
        message.error('Please enter a valid client/property State (MD, VA, or DC) before generating — it determines the materials tax calculation.');
        return;
      }

      setAiGenerating(true);
      setAiStep("Working out the repair, then writing the plumber's part as the report and invoice...");

      const data = await plumberReportService.generateAI({
        floor: values.floor,
        room: (values.room || '').trim(),
        fixture: (values.fixture || '').trim(),
        component: (values.component || '').trim(),
        pipe_material: values.pipe_material || '',
        // No floor below a basement; the question is hidden there
        reached_floor_below: aiFloorNumber(values.floor) !== 0 && values.reached_floor_below === true,
        state: resolvedAiState,
        photos: aiPhotos.map(({ url, category, caption }) => ({ url, category, caption })),
      });

      // The backend runs both steps — update UI to reflect completion
      setAiStep('Applying results...');

      // Apply generated data to form
      if (data.site_findings) setSiteFindings(data.site_findings);
      if (data.work_performed) setWorkPerformed(data.work_performed);

      if (data.invoice_items && Array.isArray(data.invoice_items)) {
        const items: InvoiceItem[] = data.invoice_items.map((item: any) => ({
          id: crypto.randomUUID(),
          name: item.name || '',
          description: item.description || '',
          quantity: item.quantity || 1,
          unit: item.unit || 'EA',
          unit_cost: item.unit_cost || 0,
          total_cost: (item.quantity || 1) * (item.unit_cost || 0),
        }));
        setInvoiceItems(items);
      }

      if (data.tax_amount !== undefined) form.setFieldsValue({ tax_amount: data.tax_amount });
      if (data.warranty_info) setWarrantyInfo(data.warranty_info);
      if (data.notes) setNotes(data.notes);

      setAiGenerateModalVisible(false);
      message.success(
        `AI report generated from ${data.repair_plan?.plumber_steps?.length ?? 0} plumber steps — review it before saving`
      );
    } catch (error: any) {
      if (error?.errorFields) return; // form validation error
      console.error('[AI Generate] failed:', error);
      message.error(error?.response?.data?.detail || 'AI generation failed. Please try again.');
    } finally {
      setAiGenerating(false);
      setAiStep('');
    }
  }, [aiForm, form, resolvedAiState, aiPhotos]);

  const totals = calculateTotals();

  // Show loading spinner when editing an existing report
  if (id && isDataLoading) {
    return (
      <div style={{ padding: '24px', display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
        <Spin size="large" tip="Loading report..." />
      </div>
    );
  }

  return (
    <div style={{ padding: '24px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <Title level={2} style={{ margin: 0 }}>{id ? 'Edit' : 'Create'} Plumber's Report</Title>
        <Space>
          <Tooltip title="Generate report content with AI">
            <Button
              icon={<RobotOutlined />}
              onClick={() => setAiGenerateModalVisible(true)}
              size="small"
              type="primary"
            >
              AI Generate
            </Button>
          </Tooltip>
          <Tooltip title="Import AI JSON Result">
            <Button
              icon={<FileTextOutlined />}
              onClick={() => setJsonPasteModalVisible(true)}
              size="small"
            >
              Import JSON
            </Button>
          </Tooltip>
          <Tooltip title="AI Prompt Template">
            <Button
              icon={<RobotOutlined />}
              onClick={() => setPromptModalVisible(true)}
              size="small"
              type="text"
            />
          </Tooltip>
        </Space>
      </div>
      
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          service_date: dayjs(),
          template_type: 'standard',
        }}
      >
        <Row gutter={24}>
          {/* Report Details */}
          <Col xs={24}>
            <Card title="Report Details" style={{ marginBottom: 24 }}>
              <Row gutter={16}>
                <Col xs={24} md={8}>
                  <Form.Item
                    name="company_id"
                    label="Select Company"
                    rules={[{ required: true, message: 'Please select a company' }]}
                  >
                    <Select
                      placeholder="Select a company"
                      onChange={handleCompanyChange}
                    >
                      {companies.map(company => (
                        <Option key={company.id} value={company.id}>
                          {company.name}
                        </Option>
                      ))}
                    </Select>
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item
                    name="report_number"
                    label="Report Number"
                    rules={[{ required: true }]}
                  >
                    <Input />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item
                    name="service_date"
                    label={
                      <Space size={4}>
                        <span>Service Date</span>
                        <Tooltip title="Fill from WM Date of Loss">
                          <Button
                            type="link"
                            size="small"
                            icon={<CalendarOutlined />}
                            loading={isDolLoading}
                            onClick={handleFetchDateOfLoss}
                            style={{ padding: 0, height: 'auto', fontSize: 12 }}
                          >
                            DOL
                          </Button>
                        </Tooltip>
                      </Space>
                    }
                    rules={[{ required: true }]}
                  >
                    <DatePicker style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item
                    name="technician_name"
                    label="Technician Name"
                  >
                    <Input />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item
                    name="license_number"
                    label="License Number"
                  >
                    <Input />
                  </Form.Item>
                </Col>
              </Row>
            </Card>
          </Col>

          {/* Client Information */}
          <Col xs={24}>
            <Card title="Client Information" style={{ marginBottom: 24 }}>
              <Row gutter={16} style={{ marginBottom: 16 }}>
                <Col xs={24} md={12}>
                  <Form.Item label="Search Client (DB)" style={{ marginBottom: 0 }}>
                    <Select
                      showSearch
                      allowClear
                      placeholder="Type client name or address to search..."
                      filterOption={false}
                      loading={isClientSearching}
                      onSearch={(val) => setClientSearch(val)}
                      onSelect={(val: string) => handleClientSelect(val)}
                      onClear={() => setClientSearch('')}
                      notFoundContent={
                        clientSearch.length < 2
                          ? <Text type="secondary">Type 2+ characters to search</Text>
                          : isClientSearching
                            ? <Spin size="small" />
                            : <Text type="secondary">No clients found</Text>
                      }
                      options={clientSearchResults.map((c) => ({
                        label: `${c.display_name}${c.address ? ` — ${c.address}` : ''}`,
                        value: c.id,
                      }))}
                    />
                  </Form.Item>
                </Col>
                {clientClaims.length > 0 && (
                  <Col xs={24} md={12}>
                    <Form.Item label="Link to Claim (for PA email)" style={{ marginBottom: 0 }}>
                      <Select
                        allowClear
                        placeholder="Select claim to link..."
                        value={selectedClaimId || undefined}
                        onChange={(val) => setSelectedClaimId(val || null)}
                        options={clientClaims.map((c) => ({
                          label: `${c.claim_number} — ${c.insurance_company || 'N/A'}${c.date_of_loss ? ` (DOL: ${dayjs(c.date_of_loss).format('MM/DD/YYYY')})` : ''}`,
                          value: c.id,
                        }))}
                      />
                    </Form.Item>
                  </Col>
                )}
              </Row>
              <Row gutter={16}>
                {/* Client Name, Email, Phone in one row */}
                <Col xs={24} md={8}>
                  <Form.Item
                    name="name"
                    label="Client Name"
                  >
                    <Input placeholder="Enter client name" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item name="email" label="Email">
                    <Input type="email" placeholder="Enter email address" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={8}>
                  <Form.Item name="phone" label="Phone">
                    <Input placeholder="Enter phone number" />
                  </Form.Item>
                </Col>

                {/* Address, City, State, Zip in one row */}
                <Col xs={24} md={12}>
                  <Form.Item name="address" label="Address">
                    <AddressAutocomplete
                      placeholder="Enter street address"
                      onSelect={(addr) => form.setFieldsValue({
                        city: addr.city,
                        state: addr.state,
                        zipcode: addr.zip,
                      })}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24} md={6}>
                  <Form.Item name="city" label="City">
                    <Input placeholder="Enter city" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={3}>
                  <Form.Item name="state" label="State">
                    <Input placeholder="Enter state" />
                  </Form.Item>
                </Col>
                <Col xs={24} md={3}>
                  <Form.Item name="zipcode" label="ZIP Code">
                    <Input placeholder="Enter ZIP code" />
                  </Form.Item>
                </Col>
              </Row>
            </Card>
          </Col>

          {/* Property Information */}
          <Col xs={24}>
            <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
              <Checkbox
                checked={propertyDifferent}
                onChange={(e) => {
                  setPropertyDifferent(e.target.checked);
                  if (!e.target.checked) {
                    form.setFieldsValue({
                      property_address: undefined,
                      property_city: undefined,
                      property_state: undefined,
                      property_zipcode: undefined,
                    });
                  }
                }}
              >
                Property address different from client
              </Checkbox>
            </div>
            {propertyDifferent && (
              <Card size="small" style={{ marginBottom: 24 }}>
                <Row gutter={16}>
                  <Col xs={24} md={12}>
                    <Form.Item name="property_address" label="Property Address" style={{ marginBottom: 8 }}>
                      <AddressAutocomplete
                        placeholder="Enter property address"
                        onSelect={(addr) => form.setFieldsValue({
                          property_city: addr.city,
                          property_state: addr.state,
                          property_zipcode: addr.zip,
                        })}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={5}>
                    <Form.Item name="property_city" label="City" style={{ marginBottom: 8 }}>
                      <Input placeholder="City" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={4}>
                    <Form.Item name="property_state" label="State" style={{ marginBottom: 8 }}>
                      <Input placeholder="State" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={3}>
                    <Form.Item name="property_zipcode" label="ZIP" style={{ marginBottom: 8 }}>
                      <Input placeholder="ZIP" />
                    </Form.Item>
                  </Col>
                </Row>
              </Card>
            )}
          </Col>

          {/* Report Content */}
          <Col xs={24}>
            <Card title="Report Content" style={{ marginBottom: 24 }}>
              <Form.Item label="Site Findings & Assessment">
                <RichTextEditor
                  value={siteFindings}
                  onChange={setSiteFindings}
                  placeholder="Describe site findings and assessment (supports rich text formatting)..."
                  minHeight={150}
                />
              </Form.Item>

              <Form.Item label="Work Performed">
                <RichTextEditor
                  value={workPerformed}
                  onChange={setWorkPerformed}
                  placeholder="Describe the work performed (supports rich text formatting)..."
                  minHeight={150}
                />
              </Form.Item>
            </Card>
          </Col>

          {/* Invoice Items */}
          <Col xs={24}>
            <Card
              title="Invoice Items"
              style={{ marginBottom: 24 }}
              extra={
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={handleAddItem}
                >
                  Add Item
                </Button>
              }
            >
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                modifiers={[restrictToVerticalAxis]}
              >
                <SortableContext items={invoiceItems.map((_, index) => `item-${index}`)} strategy={verticalListSortingStrategy}>
                  <DraggableTable
                dataSource={invoiceItems.map((item, index) => ({ ...item, key: index }))}
                onReorder={() => {}} // Handled by drag handlers above
                showDragHandle={true}
                dragHandlePosition="start"
                dragColumnWidth={30}
                getRowId={(record, index) => `item-${index}`}
                disableDrag={false}
                activeId={activeItemId}
                scroll={{ x: 800 }}
                columns={[
                  {
                    title: '#',
                    key: 'index',
                    width: 50,
                    render: (_: any, __: any, index: number) => index + 1,
                  },
                  {
                    title: 'Item',
                    dataIndex: 'name',
                    key: 'name',
                    width: 150,
                    ellipsis: true,
                  },
                  {
                    title: 'Description',
                    dataIndex: 'description',
                    key: 'description',
                    ellipsis: true,
                  },
                  {
                    title: 'Qty',
                    dataIndex: 'quantity',
                    key: 'quantity',
                    width: 80,
                    align: 'center' as const,
                  },
                  {
                    title: 'Unit',
                    dataIndex: 'unit',
                    key: 'unit',
                    width: 80,
                  },
                  {
                    title: 'Unit Cost',
                    dataIndex: 'unit_cost',
                    key: 'unit_cost',
                    width: 100,
                    align: 'right' as const,
                    render: (value: number) => `$${value.toFixed(2)}`,
                  },
                  {
                    title: 'Total',
                    dataIndex: 'total_cost',
                    key: 'total_cost',
                    width: 120,
                    align: 'right' as const,
                    render: (value: number) => `$${value.toFixed(2)}`,
                  },
                  {
                    title: 'Actions',
                    key: 'actions',
                    width: 100,
                    render: (_: any, record: InvoiceItem, index: number) => (
                      <Space>
                        <Tooltip title="Edit">
                          <Button
                            size="small"
                            icon={<EditOutlined />}
                            onClick={() => handleEditItem(record, index)}
                          />
                        </Tooltip>
                        <Popconfirm
                          title="Delete this item?"
                          onConfirm={() => handleDeleteItem(index)}
                        >
                          <Button
                            size="small"
                            danger
                            icon={<DeleteOutlined />}
                          />
                        </Popconfirm>
                      </Space>
                    ),
                  },
                ]}
                pagination={false}
                summary={() => (
                  <Table.Summary>
                    <Table.Summary.Row>
                      <Table.Summary.Cell index={0} colSpan={6} align="right">
                        <strong>Subtotal:</strong>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={1} align="right">
                        <strong>${totals.subtotal.toFixed(2)}</strong>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={2} />
                    </Table.Summary.Row>
                  </Table.Summary>
                )}
              />
                </SortableContext>
                <DragOverlay>
                  {activeItemId ? (
                    <div
                      style={{
                        backgroundColor: 'white',
                        border: '1px solid #d9d9d9',
                        borderRadius: '6px',
                        padding: '8px 12px',
                        boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
                        fontSize: '13px',
                        minWidth: '200px',
                        opacity: 0.95,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      <HolderOutlined style={{ color: '#8c8c8c', fontSize: '12px' }} />
                      <span style={{ fontWeight: '500' }}>
                        {(() => {
                          const index = parseInt(activeItemId.split('-')[1]);
                          const item = invoiceItems[index];
                          return item ? item.name || 'Item' : 'Item';
                        })()}
                      </span>
                      <span style={{ color: '#1890ff', marginLeft: 'auto' }}>
                        ${(() => {
                          const index = parseInt(activeItemId.split('-')[1]);
                          const item = invoiceItems[index];
                          return item ? (item.total_cost || 0).toFixed(2) : '0.00';
                        })()}
                      </span>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            </Card>
          </Col>

          {/* Financial Summary & Payments */}
          <Col xs={24} lg={12}>
            <Card title="Invoice Summary" style={{ marginBottom: 24 }}>
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item name="tax_amount" label="Tax Amount">
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      formatter={value => `$ ${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                      parser={(value: any) => value!.replace(/\$\s?|(,*)/g, '') as any}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item name="discount" label="Discount">
                    <InputNumber
                      style={{ width: '100%' }}
                      min={0}
                      formatter={value => `$ ${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                      parser={(value: any) => value!.replace(/\$\s?|(,*)/g, '') as any}
                    />
                  </Form.Item>
                </Col>
              </Row>

              <Divider />
              
              <div style={{ fontSize: '16px' }}>
                <Row justify="space-between" style={{ marginBottom: 8 }}>
                  <Col>Subtotal:</Col>
                  <Col>${totals.subtotal.toFixed(2)}</Col>
                </Row>
                {totals.tax_amount > 0 && (
                  <Row justify="space-between" style={{ marginBottom: 8 }}>
                    <Col>Tax:</Col>
                    <Col>${totals.tax_amount.toFixed(2)}</Col>
                  </Row>
                )}
                {totals.discount > 0 && (
                  <Row justify="space-between" style={{ marginBottom: 8 }}>
                    <Col>Discount:</Col>
                    <Col>-${totals.discount.toFixed(2)}</Col>
                  </Row>
                )}
                <Divider />
                <Row justify="space-between" style={{ fontWeight: 'bold', fontSize: '18px' }}>
                  <Col>Total:</Col>
                  <Col>${totals.total_amount.toFixed(2)}</Col>
                </Row>
              </div>
            </Card>
          </Col>

          <Col xs={24} lg={12}>
            <Card 
              title={
                <Space>
                  <span>Payment Records</span>
                  <Switch
                    size="small"
                    checked={showPaymentDates}
                    onChange={setShowPaymentDates}
                    checkedChildren="Show Dates"
                    unCheckedChildren="Hide Dates"
                  />
                </Space>
              }
              style={{ marginBottom: 24 }}
              extra={
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={handleAddPayment}
                >
                  Add Payment
                </Button>
              }
            >
              <Space direction="vertical" style={{ width: '100%' }}>
                {payments.map((payment, index) => (
                  <div key={index} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px', background: '#f5f5f5', borderRadius: '4px' }}>
                    <Space>
                      {showPaymentDates && payment.date && (
                        <Text type="secondary">{payment.date}</Text>
                      )}
                      <Text strong>${payment.amount.toFixed(2)}</Text>
                      {payment.method && <Text>({payment.method})</Text>}
                      {payment.reference && <Text type="secondary">Ref: {payment.reference}</Text>}
                    </Space>
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => handleDeletePayment(index)}
                    />
                  </div>
                ))}
              </Space>

              <Divider />
              
              <div style={{ fontSize: '16px' }}>
                <Row justify="space-between" style={{ marginBottom: 8 }}>
                  <Col>Total Amount:</Col>
                  <Col>${totals.total_amount.toFixed(2)}</Col>
                </Row>
                <Row justify="space-between" style={{ marginBottom: 8 }}>
                  <Col>Total Paid:</Col>
                  <Col>${payments.reduce((sum, p) => sum + p.amount, 0).toFixed(2)}</Col>
                </Row>
                <Divider />
                <Row justify="space-between" style={{ fontWeight: 'bold', color: totals.balance_due > 0 ? '#ff4d4f' : '#52c41a' }}>
                  <Col>Balance Due:</Col>
                  <Col>${totals.balance_due.toFixed(2)}</Col>
                </Row>
              </div>
            </Card>
          </Col>

          {/* Additional Information */}
          <Col xs={24}>
            <Card title="Additional Information" style={{ marginBottom: 24 }}>
              <Row gutter={[16, 24]}>
                <Col xs={24}>
                  <Form.Item label="Warranty Information">
                    <TemplateSelector
                      companyId={form.getFieldValue('company_id') || selectedCompany?.id || ''}
                      templateType="warranty"
                      selectedTemplate={selectedWarrantyTemplate}
                      onTemplateSelect={(content, template) => {
                        setWarrantyInfo(content);
                        setSelectedWarrantyTemplate(template);
                      }}
                      onTemplateClear={() => {
                        setSelectedWarrantyTemplate(null);
                      }}
                      disabled={!selectedCompany}
                    />
                    <RichTextEditor
                      value={warrantyInfo}
                      onChange={setWarrantyInfo}
                      placeholder="Enter warranty details or select a template above..."
                      minHeight={120}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24}>
                  <Form.Item label="Terms & Conditions">
                    <TemplateSelector
                      companyId={form.getFieldValue('company_id') || selectedCompany?.id || ''}
                      templateType="terms"
                      selectedTemplate={selectedTermsTemplate}
                      onTemplateSelect={(content, template) => {
                        setTermsConditions(content);
                        setSelectedTermsTemplate(template);
                      }}
                      onTemplateClear={() => {
                        setSelectedTermsTemplate(null);
                      }}
                      disabled={!selectedCompany}
                    />
                    <RichTextEditor
                      value={termsConditions}
                      onChange={setTermsConditions}
                      placeholder="Enter terms and conditions or select a template above..."
                      minHeight={120}
                    />
                  </Form.Item>
                </Col>
                <Col xs={24}>
                  <Form.Item label="Additional Notes">
                    <TemplateSelector
                      companyId={form.getFieldValue('company_id') || selectedCompany?.id || ''}
                      templateType="notes"
                      selectedTemplate={selectedNotesTemplate}
                      onTemplateSelect={(content, template) => {
                        setNotes(content);
                        setSelectedNotesTemplate(template);
                      }}
                      onTemplateClear={() => {
                        setSelectedNotesTemplate(null);
                      }}
                      disabled={!selectedCompany}
                    />
                    <RichTextEditor
                      value={notes}
                      onChange={setNotes}
                      placeholder="Any additional notes or select a template above..."
                      minHeight={120}
                    />
                  </Form.Item>
                </Col>
              </Row>
            </Card>
          </Col>
        </Row>

        {/* Action Buttons */}
        <Card>
          <Space size="middle">
            <Button
              type="primary"
              icon={<SaveOutlined />}
              onClick={handleSave}
              loading={isSaving}
              disabled={isPreviewing || isDataLoading}
            >
              Save Report
            </Button>
            <Button
              icon={<EyeOutlined />}
              onClick={handlePreviewPDF}
              loading={isPreviewing}
              disabled={isSaving || isDataLoading}
            >
              Preview PDF
            </Button>
            {id && (
              <Button
                icon={<SendOutlined />}
                onClick={async () => {
                  try {
                    setSendPALoading(true);
                    const info = await plumberReportService.getPAEmailInfo(id);
                    setPaEmailInfo(info);
                    if (info.message && info.to.length === 0) {
                      message.warning(info.message);
                      return;
                    }
                    const address = form.getFieldValue('address') || '';
                    paForm.setFieldsValue({
                      to_addresses: info.to.map((t) => t.email),
                      cc_addresses: info.cc.map((c) => c.email),
                      subject: `Plumber's Report — ${address}`,
                      body_html:
                        `<p>Please find attached the Plumber's Report for ${address}.</p>` +
                        `<p>If you have any questions, please don't hesitate to reach out.</p>` +
                        `<p>Thank you.</p>`,
                      email_account_id: info.email_accounts?.[0]?.id || undefined,
                    });
                    setSendPAVisible(true);
                  } catch (err: any) {
                    message.error('Failed to load PA info');
                  } finally {
                    setSendPALoading(false);
                  }
                }}
                loading={sendPALoading}
                disabled={isSaving || isPreviewing}
              >
                Send to PA
              </Button>
            )}
            <Button
              onClick={() => navigate(returnTo ?? '/plumber-reports')}
              disabled={isSaving || isPreviewing}
            >
              Cancel
            </Button>
          </Space>
        </Card>
      </Form>

      {/* Item Modal */}
      <Modal
        title={editingItem ? 'Edit Item' : 'Add Item'}
        open={itemModalVisible}
        onOk={handleItemSubmit}
        onCancel={() => {
          setItemModalVisible(false);
          itemForm.resetFields();
          setItemDescription('');
        }}
        width={600}
      >
        <Form
          form={itemForm}
          layout="vertical"
          initialValues={{
            quantity: 1,
            unit: 'EA',
            unit_cost: 0,
          }}
        >
          <Form.Item
            name="name"
            label="Name"
            rules={[{ required: true }]}
          >
            <Input />
          </Form.Item>
          <Form.Item label="Description">
            <RichTextEditor
              value={itemDescription}
              onChange={setItemDescription}
              placeholder="Enter item description (supports rich text formatting)..."
              minHeight={100}
            />
          </Form.Item>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item
                name="quantity"
                label="Quantity"
                rules={[{ required: true }]}
              >
                <InputNumber style={{ width: '100%' }} min={0} step={1} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="unit"
                label="Unit"
              >
                <UnitSelect />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="unit_cost"
                label="Unit Cost"
                rules={[{ required: true }]}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  step={0.01}
                  formatter={value => `$ ${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                  parser={(value: any) => value!.replace(/\$\s?|(,*)/g, '') as any}
                />
              </Form.Item>
            </Col>
          </Row>
          {itemForm.getFieldValue('quantity') && itemForm.getFieldValue('unit_cost') ? (
            <div style={{ textAlign: 'right', fontSize: '16px', fontWeight: 'bold' }}>
              Total: ${(itemForm.getFieldValue('quantity') * itemForm.getFieldValue('unit_cost')).toFixed(2)}
            </div>
          ) : null}
        </Form>
      </Modal>

      {/* Payment Modal */}
      <Modal
        title="Add Payment"
        open={paymentModalVisible}
        onOk={handlePaymentSubmit}
        onCancel={() => {
          setPaymentModalVisible(false);
          paymentForm.resetFields();
        }}
        width={500}
      >
        <Form
          form={paymentForm}
          layout="vertical"
        >
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="amount"
                label="Amount"
                rules={[{ required: true }]}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  step={0.01}
                  formatter={value => `$ ${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                  parser={(value: any) => value!.replace(/\$\s?|(,*)/g, '') as any}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="date"
                label="Payment Date"
              >
                <Input type="date" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="method"
                label="Payment Method"
              >
                <Select placeholder="Select method">
                  <Option value="cash">Cash</Option>
                  <Option value="check">Check</Option>
                  <Option value="credit_card">Credit Card</Option>
                  <Option value="bank_transfer">Bank Transfer</Option>
                  <Option value="other">Other</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="reference"
                label="Reference/Check #"
              >
                <Input />
              </Form.Item>
            </Col>
            <Col span={24}>
              <Form.Item
                name="notes"
                label="Notes"
              >
                <TextArea rows={2} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>

      {/* AI Generate Modal */}
      <Modal
        title={
          <Space>
            <RobotOutlined />
            <span>AI Report Generator</span>
          </Space>
        }
        open={aiGenerateModalVisible}
        onCancel={() => {
          if (aiGenerating) return; // generation in flight — closing now would strand the result when it lands
          setAiGenerateModalVisible(false);
        }}
        closable={!aiGenerating}
        maskClosable={!aiGenerating}
        keyboard={!aiGenerating}
        width={640}
        footer={[
          <Button key="clear" onClick={handleClearAiForm} disabled={aiGenerating}>
            Clear Fields
          </Button>,
          <Button key="close" onClick={() => setAiGenerateModalVisible(false)} disabled={aiGenerating}>
            Cancel
          </Button>,
          <Button
            key="generate"
            type="primary"
            icon={<RobotOutlined />}
            loading={aiGenerating}
            disabled={!resolvedAiState}
            onClick={handleAiGenerate}
          >
            {aiGenerating ? 'Generating...' : 'Generate Report'}
          </Button>,
        ]}
      >
        {aiGenerating && aiStep && (
          <div style={{ marginBottom: 16, padding: '8px 12px', background: '#e6f4ff', borderRadius: 6, fontSize: 13 }}>
            <Spin size="small" style={{ marginRight: 8 }} />{aiStep}
            <div style={{ marginTop: 4, color: '#8c8c8c' }}>
              This can take up to 30 seconds — please keep this window open until it finishes.
            </div>
          </div>
        )}
        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
          Enter where the leak came from. AI works out how it gets repaired across every trade, keeps only the plumber&apos;s part (access, repair, test, temporary seal — not drying or rebuilding), and writes the report and a priced invoice from it.
        </Typography.Text>
        <Typography.Text type={resolvedAiState ? 'secondary' : 'danger'} style={{ display: 'block', marginBottom: 16 }}>
          {resolvedAiState
            ? `Materials tax will be calculated for state: ${resolvedAiState} (from the client/property address above).`
            : 'No valid State (MD, VA, or DC) found on the client/property address — fill that in before generating, it determines the materials tax calculation.'}
        </Typography.Text>
        <Form form={aiForm} layout="vertical" onValuesChange={handleAiFormValuesChange}>
          <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
            Source of Damage
          </Typography.Text>
          <Row gutter={12}>
            <Col xs={24} sm={10}>
              <Form.Item
                name="floor"
                label="Floor"
                rules={[{ required: true, message: 'Pick the floor' }]}
              >
                <Select placeholder="Select floor" options={AI_FLOOR_OPTIONS.map((value) => ({ value, label: value }))} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={14}>
              <Form.Item
                name="room"
                label="Room"
                rules={[{ required: true, whitespace: true, message: 'Enter the room' }]}
              >
                <AutoComplete options={AI_ROOM_OPTIONS} filterOption={filterSuggestions} placeholder="e.g. master bathroom" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="fixture"
                label="Fixture"
                rules={[{ required: true, whitespace: true, message: 'Enter the fixture' }]}
              >
                <AutoComplete options={AI_FIXTURE_OPTIONS} filterOption={filterSuggestions} placeholder="e.g. shower, kitchen sink" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="component"
                label="Leaking Part"
                rules={[{ required: true, whitespace: true, message: 'Enter what leaked' }]}
              >
                <AutoComplete options={AI_COMPONENT_OPTIONS} filterOption={filterSuggestions} placeholder="e.g. water line, valve, drain" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item
            name="pipe_material"
            label="Pipe Material (optional)"
          >
            <Select placeholder="Leave blank if unknown — AI will not guess" allowClear>
              <Select.Option value="Type L copper">Type L Copper</Select.Option>
              <Select.Option value="CPVC">CPVC</Select.Option>
              <Select.Option value="PEX">PEX</Select.Option>
              <Select.Option value="PVC (DWV)">PVC (DWV)</Select.Option>
              <Select.Option value="Cast iron">Cast Iron</Select.Option>
              <Select.Option value="braided stainless">Braided Stainless</Select.Option>
            </Select>
          </Form.Item>
          <Form.Item
            noStyle
            shouldUpdate={(prev, cur) => prev.floor !== cur.floor}
          >
            {({ getFieldValue }) =>
              aiFloorNumber(getFieldValue('floor')) === 0 ? null : (
                <Form.Item
                  name="reached_floor_below"
                  label="Did the Water Reach the Floor Below?"
                  rules={[{ required: true, message: 'Answer yes or no' }]}
                  extra="Yes records fresh staining on the ceiling directly below the source. Set to Yes for the 2nd floor and up — change it if the water stayed on that floor."
                >
                  <Radio.Group>
                    <Radio value={true}>Yes</Radio>
                    <Radio value={false}>No</Radio>
                  </Radio.Group>
                </Form.Item>
              )
            }
          </Form.Item>
        </Form>
        <Divider style={{ margin: '8px 0 16px' }} />
        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          Before / after photos (optional) — AI reads them to describe the damage and the repair. They are not saved to the report. Up to 10 are analyzed. Captions like "1st floor ceiling" help.
        </Typography.Text>
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          {renderPhotoGroup('before')}
          {renderPhotoGroup('after')}
        </Space>
      </Modal>

      {/* AI Prompt Template Modal */}
      <Modal
        title={
          <Space>
            <RobotOutlined />
            <span>AI Prompt Template</span>
          </Space>
        }
        open={promptModalVisible}
        onCancel={() => setPromptModalVisible(false)}
        width={700}
        footer={[
          <Button key="close" onClick={() => setPromptModalVisible(false)}>
            Close
          </Button>,
          <Button
            key="copy"
            type="primary"
            icon={<CopyOutlined />}
            onClick={() => {
              navigator.clipboard.writeText(MANUAL_AI_PROMPT).then(() => {
                message.success('Prompt copied to clipboard');
              });
            }}
          >
            Copy to Clipboard
          </Button>,
        ]}
      >
        <div
          id="plumber-prompt-text"
          style={{
            maxHeight: '60vh',
            overflowY: 'auto',
            background: '#f5f5f5',
            borderRadius: 8,
            padding: 16,
            fontSize: 13,
            lineHeight: 1.7,
            whiteSpace: 'pre-wrap',
            fontFamily: 'monospace',
          }}
        >{MANUAL_AI_PROMPT}</div>
      </Modal>

      {/* JSON Import Modal */}
      <Modal
        title={
          <Space>
            <FileTextOutlined />
            <span>Import JSON from AI</span>
          </Space>
        }
        open={jsonPasteModalVisible}
        onCancel={() => {
          setJsonPasteModalVisible(false);
          setJsonPasteValue('');
        }}
        width={800}
        footer={[
          <Button key="close" onClick={() => {
            setJsonPasteModalVisible(false);
            setJsonPasteValue('');
          }}>
            Cancel
          </Button>,
          <Button
            key="import"
            type="primary"
            disabled={!jsonPasteValue.trim()}
            onClick={handleJsonImport}
          >
            Import
          </Button>,
        ]}
      >
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          Paste the JSON output from AI below. It will auto-fill Site Findings, Work Performed, Invoice Items, and other fields.
        </Text>
        <TextArea
          rows={14}
          value={jsonPasteValue}
          onChange={(e) => setJsonPasteValue(e.target.value)}
          placeholder='Paste JSON here... e.g. { "site_findings": "...", "work_performed": "...", ... }'
          style={{ fontFamily: 'monospace', fontSize: 12, marginBottom: 12 }}
        />

        {/* JSON Format Guide */}
        <Collapse
          size="small"
          items={[{
            key: 'guide',
            label: <span><InfoCircleOutlined style={{ marginRight: 6 }} />JSON Format Guide & Example</span>,
            children: (
              <div>
                <Typography.Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 13 }}>
                  Every field is optional: only the fields given are filled, the rest stay as they are.
                  <Typography.Text code>invoice_items</Typography.Text> replaces all invoice items.
                </Typography.Paragraph>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 12 }}>
                  <div>
                    <Typography.Text strong style={{ fontSize: 12 }}>Available Fields:</Typography.Text>
                    <ul style={{ fontSize: 12, margin: '4px 0', paddingLeft: 16 }}>
                      <li><Typography.Text code>site_findings</Typography.Text> — Site Findings & Assessment</li>
                      <li><Typography.Text code>work_performed</Typography.Text> — Work Performed</li>
                      <li><Typography.Text code>technician_name</Typography.Text>, <Typography.Text code>license_number</Typography.Text></li>
                      <li><Typography.Text code>invoice_items[]</Typography.Text> — name, description, quantity, unit, unit_cost</li>
                      <li><Typography.Text code>tax_amount</Typography.Text>, <Typography.Text code>discount</Typography.Text> — dollar amounts</li>
                      <li><Typography.Text code>warranty_info</Typography.Text>, <Typography.Text code>terms_conditions</Typography.Text>, <Typography.Text code>notes</Typography.Text></li>
                    </ul>
                  </div>
                  <div>
                    <Typography.Text strong style={{ fontSize: 12 }}>Unit Examples:</Typography.Text>
                    <div style={{ fontSize: 11, marginTop: 4, lineHeight: '1.8' }}>
                      EA=Each, HR=Hour, LOT=Lot (materials), LF=Lin Ft, SF=Sq Ft
                    </div>
                  </div>
                </div>
                <Typography.Text strong style={{ fontSize: 12 }}>Full Example:</Typography.Text>
                <pre style={{
                  background: '#f5f5f5', padding: 12, borderRadius: 6, fontSize: 11,
                  maxHeight: 280, overflow: 'auto', marginTop: 4, lineHeight: '1.5',
                  border: '1px solid #e8e8e8', whiteSpace: 'pre-wrap',
                }}>
{JSON_IMPORT_EXAMPLE}
                </pre>
                <Space style={{ marginTop: 8 }}>
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() => {
                      navigator.clipboard.writeText(JSON_IMPORT_EXAMPLE);
                      message.success('Example JSON copied to clipboard!');
                    }}
                  >
                    Copy Example
                  </Button>
                  <Button
                    size="small"
                    onClick={() => setJsonPasteValue(JSON_IMPORT_EXAMPLE)}
                  >
                    Paste Example Above
                  </Button>
                </Space>
              </div>
            ),
          }]}
        />
      </Modal>

      {/* Send to PA Modal */}
      <Modal
        title={
          <Space>
            <MailOutlined />
            <span>Send Plumber&apos;s Report to PA</span>
          </Space>
        }
        open={sendPAVisible}
        onCancel={() => setSendPAVisible(false)}
        width={700}
        okText="Send Email"
        okButtonProps={{ icon: <SendOutlined />, loading: sendPALoading }}
        onOk={async () => {
          try {
            const values = await paForm.validateFields();
            if (!values.to_addresses?.length) {
              message.error('At least one recipient is required');
              return;
            }
            setSendPALoading(true);
            await plumberReportService.sendToPA(id!, {
              to_addresses: values.to_addresses,
              cc_addresses: values.cc_addresses || [],
              subject: values.subject,
              body_html: values.body_html,
              email_account_id: values.email_account_id || undefined,
            });
            message.success('Plumber\'s Report sent to PA successfully!');
            setSendPAVisible(false);
          } catch (err: any) {
            message.error(err?.response?.data?.detail || 'Failed to send email');
          } finally {
            setSendPALoading(false);
          }
        }}
      >
        {paEmailInfo && (
          <Form form={paForm} layout="vertical">
            {paEmailInfo.pa_company && (
              <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
                PA Company: <strong>{paEmailInfo.pa_company}</strong>
                {paEmailInfo.job && (
                  <> | Claim: <strong>{paEmailInfo.job.claim_number}</strong></>
                )}
              </Text>
            )}
            <Form.Item
              name="email_account_id"
              label="Send From"
              rules={[{ required: true, message: 'Choose a sending account' }]}
            >
              <SendingAccountSelect accounts={paEmailInfo.email_accounts} />
            </Form.Item>
            <Form.Item
              name="to_addresses"
              label="To (PA)"
              rules={[{ required: true, message: 'At least one recipient' }]}
            >
              <Select
                mode="tags"
                placeholder="Recipient email(s)"
                tokenSeparators={[',', ';']}
              />
            </Form.Item>
            <Form.Item name="cc_addresses" label="CC (Same Company PAs)">
              <Select
                mode="tags"
                placeholder="CC email(s)"
                tokenSeparators={[',', ';']}
              />
            </Form.Item>
            <Form.Item
              name="subject"
              label="Subject"
              rules={[{ required: true }]}
            >
              <Input />
            </Form.Item>
            <Form.Item
              name="body_html"
              label="Message"
              rules={[{ required: true }]}
              getValueFromEvent={(val: string) => val}
              trigger="onChange"
              valuePropName="value"
            >
              <RichTextEditor minHeight={150} maxHeight={300} />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </div>
  );
};

export default PlumberReportCreation;
