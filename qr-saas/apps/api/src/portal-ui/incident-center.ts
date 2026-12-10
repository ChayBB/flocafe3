type Lang = 'th' | 'en';
type Child = Node | string | null | false | undefined;
type H = <K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, unknown>, ...children: Child[]) => HTMLElementTagNameMap[K];
type Api = <T>(path: string, body?: unknown) => Promise<T>;

export interface Incident {
  id: string | number; tenant_id: string; branch_id: string; rule_key: string; status: string; severity: string; title: string;
  detail: Record<string, unknown>; first_seen_at: string; last_seen_at: string; occurrences: number;
  acknowledged_at: string | null; resolved_at: string | null; auto_resolved: boolean; resolution_note: string | null;
  assigned_to?: string | null; assignee_name?: string | null;
  tenant_name: string; branch_name: string; acknowledged_by_name: string | null; resolved_by_name: string | null;
}
export interface PosEvent {
  event_id: string; event_type: string; severity: string; source: string; occurred_at: string; received_at: string;
  correlation_id?: string | null; installation_id?: string | null; installation_label?: string | null;
  order_ref: string | null; bill_ref: string | null; message: string | null; metadata: Record<string, unknown>;
  tenant_name: string; branch_name: string; branch_id: string;
}
interface AlertRule { rule_key: string; enabled: boolean; severity: string; threshold: Record<string, number> }

export interface IncidentKit {
  h: H;
  api: Api;
  lang: Lang;
  canManage: boolean;
  userId?: string;
  full?: 'events' | 'incidents';
  canEditRules: boolean;
  when(iso: string): string;
  since(iso: string | null): string;
  showError(line: HTMLElement, error: unknown): void;
  openBranch(branchId: string, label: string): void;
}

const TEXT = {
  th: {
    filters: 'ตัวกรอง', tenant: 'ร้าน', branch: 'สาขา', device: 'เครื่อง POS', from: 'ตั้งแต่ (เวลาไทย)', to: 'ถึง (เวลาไทย)',
    orderRef: 'Order ID', billRef: 'Bill ID', correlation: 'Correlation ID', eventRef: 'Event ID', received: 'Cloud ได้รับเมื่อ',
    apply: 'ค้นหา', clear: 'ล้างตัวกรอง', claim: 'รับผิดชอบปัญหานี้', release: 'คืนการมอบหมาย', assignee: 'ผู้รับผิดชอบ',
    unassigned: 'ยังไม่ได้มอบหมาย', related: 'เหตุการณ์ของสาขาในช่วงที่เกิดปัญหา', firstCheck: 'ตรวจสอบเบื้องต้น',
    check_pos: 'ตรวจไฟและการเชื่อมต่ออินเทอร์เน็ตของ POS', check_qr: 'ตรวจสถานะ QR Connector และรายการ QR ที่รอรับ',
    check_printer: 'ตรวจไฟ กระดาษ และการเชื่อมต่อเครื่องพิมพ์', check_sync: 'ตรวจการเชื่อมต่อ Cloud และรายการรอซิงก์',
    check_resource: 'ตรวจทรัพยากรของเครื่องและโปรแกรมที่กำลังทำงาน', check_kitchen: 'ตรวจคิวงานค้างบนจอครัวของสาขา',
    incidents: 'ปัญหา (Incident)', events: 'เหตุการณ์ (Event)', rules: 'กฎการแจ้งเตือน', active: 'ยังไม่ปิด', resolvedOnly: 'ปิดแล้ว', all: 'ทั้งหมด',
    allTypes: 'ทุกประเภท', allSeverity: 'ทุกระดับ', loadMore: 'โหลดเพิ่ม', none: 'ไม่มี', firstSeen: 'พบครั้งแรก {time}', lastSeen: 'ล่าสุด {time}',
    occurrences: 'เกิด {n} ครั้ง', ack: 'รับทราบ', progress: 'กำลังแก้', resolve: 'ปิดปัญหา', resolveNote: 'บันทึกการแก้ไข (ไม่บังคับ)',
    by: 'โดย {name}', autoResolved: 'หายเองอัตโนมัติ', save: 'บันทึก', saved: 'บันทึกแล้ว', enabled: 'เปิดใช้',
    st_open: 'เปิด', st_acknowledged: 'รับทราบแล้ว', st_in_progress: 'กำลังแก้', st_resolved: 'ปิดแล้ว',
    sev_info: 'ข้อมูล', sev_warning: 'คำเตือน', sev_error: 'ผิดพลาด', sev_critical: 'วิกฤต',
    rule_pos_offline: 'POS ออฟไลน์', rule_qr_ack_delay: 'POS ยังไม่รับออเดอร์ QR', rule_qr_retry_exceeded: 'ออเดอร์ QR ล้มเหลวซ้ำ',
    rule_printer_errors: 'เครื่องพิมพ์ล้มเหลวต่อเนื่อง', rule_sync_delay: 'ซิงก์ล่าช้า', rule_disk_high: 'ดิสก์ใกล้เต็ม', rule_ram_high: 'RAM สูงต่อเนื่อง',
    rule_kitchen_overdue: 'ออเดอร์ครัวเกินเวลา',
    th_after_s: 'หลัง (วินาที)', th_count: 'จำนวน', th_window_s: 'ในช่วง (วินาที)', th_consecutive: 'ติดกัน (ครั้ง)', th_percent: 'เกิน (%)', th_sustain_s: 'นาน (วินาที)',
    type_pos: 'POS', type_order: 'ออเดอร์', type_kitchen: 'ครัว', type_bill: 'บิล', type_payment: 'ชำระเงิน', type_printer: 'เครื่องพิมพ์',
    type_qr: 'QR', type_sync: 'ซิงก์', type_security: 'ความปลอดภัย', branchIncidents: 'ปัญหาของสาขานี้', branchEvents: 'เหตุการณ์ล่าสุดของสาขานี้',
    order: 'ออเดอร์ {ref}', detail: 'รายละเอียด', recentEvents: 'เหตุการณ์ล่าสุด', previous: 'ก่อนหน้า', next: 'ถัดไป',
  },
  en: {
    filters: 'Filters', tenant: 'Shop', branch: 'Branch', device: 'POS device', from: 'From (Bangkok time)', to: 'To (Bangkok time)',
    orderRef: 'Order ID', billRef: 'Bill ID', correlation: 'Correlation ID', eventRef: 'Event ID', received: 'Cloud received at',
    apply: 'Search', clear: 'Clear filters', claim: 'Assign to me', release: 'Release assignment', assignee: 'Assignee',
    unassigned: 'Unassigned', related: 'Branch events around this incident', firstCheck: 'First checks',
    check_pos: 'Check POS power and network connectivity', check_qr: 'Check the QR connector and pending QR orders',
    check_printer: 'Check printer power, paper and connectivity', check_sync: 'Check the Cloud connection and pending sync queue',
    check_resource: 'Check POS resources and running applications', check_kitchen: 'Check the branch kitchen display for overdue items',
    incidents: 'Incidents', events: 'Events', rules: 'Alert rules', active: 'Unresolved', resolvedOnly: 'Resolved', all: 'All',
    allTypes: 'All types', allSeverity: 'All severities', loadMore: 'Load more', none: 'None', firstSeen: 'First seen {time}', lastSeen: 'last {time}',
    occurrences: '{n} occurrence(s)', ack: 'Acknowledge', progress: 'In progress', resolve: 'Resolve', resolveNote: 'Resolution note (optional)',
    by: 'by {name}', autoResolved: 'Cleared automatically', save: 'Save', saved: 'Saved', enabled: 'Enabled',
    st_open: 'Open', st_acknowledged: 'Acknowledged', st_in_progress: 'In progress', st_resolved: 'Resolved',
    sev_info: 'Info', sev_warning: 'Warning', sev_error: 'Error', sev_critical: 'Critical',
    rule_pos_offline: 'POS offline', rule_qr_ack_delay: 'QR orders not accepted by POS', rule_qr_retry_exceeded: 'QR orders failing repeatedly',
    rule_printer_errors: 'Printer failing repeatedly', rule_sync_delay: 'Sync delayed', rule_disk_high: 'Disk almost full', rule_ram_high: 'Memory high for a while',
    rule_kitchen_overdue: 'Kitchen orders overdue',
    th_after_s: 'After (s)', th_count: 'Count', th_window_s: 'Within (s)', th_consecutive: 'In a row', th_percent: 'Above (%)', th_sustain_s: 'For (s)',
    type_pos: 'POS', type_order: 'Orders', type_kitchen: 'Kitchen', type_bill: 'Bills', type_payment: 'Payments', type_printer: 'Printer',
    type_qr: 'QR', type_sync: 'Sync', type_security: 'Security', branchIncidents: 'Incidents for this branch', branchEvents: 'Recent events for this branch',
    order: 'Order {ref}', detail: 'Details', recentEvents: 'Recent events', previous: 'Previous', next: 'Next',
  },
} as const;
type Key = keyof typeof TEXT.th;

const EVENT_MESSAGES: Record<string, string> = {
  'pos.started': 'เริ่มโปรแกรม POS', 'pos.operation_failed': 'POS ทำงานไม่สำเร็จ', 'pos.status_changed': 'สถานะการเชื่อมต่อ POS เปลี่ยน',
  'order.created': 'สร้างออเดอร์', 'order.cancelled': 'ยกเลิกออเดอร์', 'order.item_voided': 'ยกเลิกรายการอาหาร',
  'order.completed': 'ออเดอร์เสร็จสิ้น', 'order.failed': 'ดำเนินการออเดอร์ไม่สำเร็จ',
  'kitchen.started': 'เริ่มเตรียมอาหาร', 'kitchen.ready': 'อาหารพร้อมเสิร์ฟ', 'kitchen.served': 'เสิร์ฟอาหารแล้ว',
  'bill.refunded': 'คืนเงิน', 'payment.failed': 'ชำระเงินไม่สำเร็จ', 'printer.job_sent': 'ส่งงานไปยังเครื่องพิมพ์แล้ว',
  'printer.job_failed': 'ส่งงานพิมพ์ไม่สำเร็จ', 'qr.order_acked': 'POS รับออเดอร์ QR แล้ว',
  'qr.order_failed': 'ส่งออเดอร์ QR ไม่สำเร็จ', 'sync.failed': 'ซิงก์ข้อมูลไม่สำเร็จ', 'sync.recovered': 'ซิงก์ข้อมูลได้อีกครั้ง',
  'sync.outbox_dropped': 'คิวส่งเหตุการณ์เต็มหรือมีข้อมูลเกินขนาด', 'sync.outbox_rejected': 'Cloud ปฏิเสธเหตุการณ์บางรายการ',
  'security.pos_revoked': 'เพิกถอนการเชื่อมต่อ POS', 'security.pairing_used': 'ใช้รหัสจับคู่ POS',
};

const FIRST_CHECK: Record<string, Key> = {
  pos_offline: 'check_pos', qr_ack_delay: 'check_qr', qr_retry_exceeded: 'check_qr', printer_errors: 'check_printer',
  sync_delay: 'check_sync', disk_high: 'check_resource', ram_high: 'check_resource', kitchen_overdue: 'check_kitchen',
};
type IncidentCounts = Record<'critical' | 'warning' | 'open' | 'resolved', number>;
type EventSources = {
  branches: { id: string; name: string; tenant_id: string; tenant_name: string }[];
  devices: { id: string; label: string; branch_id: string }[];
};

const EVENT_TYPES = ['pos', 'order', 'kitchen', 'bill', 'payment', 'printer', 'qr', 'sync', 'security'] as const;
const SEVERITIES = ['critical', 'error', 'warning', 'info'] as const;
const colourOf = (severity: string) => (severity === 'critical' || severity === 'error' ? 'red' : severity === 'warning' ? 'yellow' : 'grey');

export function openDialog(h: H, lang: Lang, title: string, className: string) {
  const box = h('dialog', { class: `dialog ${className}`, 'aria-label': title });
  const body = h('div', { class: 'cc-dialog-body' });
  const close = h('button', { type: 'button', class: 'secondary', autofocus: true, onclick: () => box.close() }, lang === 'th' ? 'ปิด' : 'Close');
  box.append(h('header', { class: 'cc-dialog-head' }, h('h2', {}, title), close), body);
  box.addEventListener('close', () => box.remove(), { once: true });
  document.body.append(box);
  box.showModal();
  return { box, body };
}

export function incidentCenterUi(kit: IncidentKit) {
  const { h, api, lang } = kit;
  const tr = (key: Key, vars: Record<string, string | number> = {}) =>
    TEXT[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''));
  const label = (prefix: string, value: string) => (`${prefix}${value}` in TEXT.th ? tr(`${prefix}${value}` as Key) : value);
  const dot = (severity: string, text: string) =>
    h('span', { class: `cc-status cc-${colourOf(severity)}` }, h('span', { class: 'cc-dot', 'aria-hidden': 'true' }), text);
  const eventLine = (event: PosEvent, showBranch: boolean) => h('li', {},
    h('span', {}, dot(event.severity, `${event.event_type} · ${label('sev_', event.severity)}`), showBranch
      ? h('button', { type: 'button', class: 'link small cc-branch-link', onclick: () => kit.openBranch(event.branch_id, `${event.tenant_name} · ${event.branch_name}`) }, `${event.tenant_name} · ${event.branch_name}`)
      : null),
    h('span', { class: 'muted small' }, kit.when(event.occurred_at)),
    h('span', { class: 'muted small cc-wide' }, [
      event.order_ref ? tr('order', { ref: event.order_ref }) : null,
      event.message || (lang === 'th' ? EVENT_MESSAGES[event.event_type] : null),
      showBranch ? (event.bill_ref || event.correlation_id || event.event_id) : null,
      typeof event.metadata?.status === 'string' ? event.metadata.status : null,
      ...(!showBranch ? [event.bill_ref, event.source, ...Object.entries(event.metadata ?? {}).map(([key, value]) => `${key}=${value}`)] : []),
    ].filter(Boolean).join(' · ')),
    showBranch ? h('button', { type: 'button', class: 'link small cc-feed-detail', onclick: () => {
      const { body } = openDialog(h, lang, event.event_type, 'cc-detail');
      body.append(h('p', {}, `${event.tenant_name} · ${event.branch_name}`),
        h('ul', { class: 'cc-list' }, eventLine(event, false)),
        h('dl', { class: 'cc-event-meta' }, ...[
          [tr('eventRef'), event.event_id], [tr('device'), event.installation_label || event.installation_id],
          [tr('orderRef'), event.order_ref], [tr('billRef'), event.bill_ref], [tr('correlation'), event.correlation_id],
          [tr('received'), event.received_at ? kit.when(event.received_at) : null],
        ].flatMap(([key, value]) => value ? [h('dt', {}, key), h('dd', {}, value)] : [])));
    } }, tr('detail')) : null);

  async function act(incident: Incident, action: 'ack' | 'progress' | 'resolve', status: HTMLElement, done: () => void) {
    let note: string | null = null;
    if (action === 'resolve') {
      note = window.prompt(tr('resolveNote'), '');
      if (note === null) return;
    }
    try {
      await api(`/cc/incidents/${incident.id}/${action}`, note ? { note } : {});
      done();
    } catch (error) {
      kit.showError(status, error);
    }
  }

  function incidentItem(incident: Incident, showBranch: boolean, done: () => void) {
    const status = h('span', { class: 'error small cc-wide', role: 'alert' });
    const detail = Object.entries(incident.detail ?? {}).filter(([, value]) => value !== null).map(([key, value]) => `${key}=${value}`).join(' · ');
    const who = incident.status === 'resolved'
      ? (incident.auto_resolved ? tr('autoResolved') : incident.resolved_by_name ? tr('by', { name: incident.resolved_by_name }) : '')
      : incident.acknowledged_by_name ? tr('by', { name: incident.acknowledged_by_name }) : '';
    return h('li', { class: `cc-incident cc-incident-${incident.severity}` },
      h('span', {}, dot(incident.severity, `${label('sev_', incident.severity)} · ${label('rule_', incident.rule_key)}`),
        showBranch ? h('button', { type: 'button', class: 'link small cc-branch-link', onclick: () => kit.openBranch(incident.branch_id, `${incident.tenant_name} · ${incident.branch_name}`) }, `${incident.tenant_name} · ${incident.branch_name}`) : null),
      h('span', { class: 'cc-badge' }, label('st_', incident.status)),
      h('span', { class: 'muted small cc-wide' }, [
        tr('firstSeen', { time: kit.when(incident.first_seen_at) }), tr('lastSeen', { time: kit.since(incident.last_seen_at) }),
        incident.occurrences > 1 ? tr('occurrences', { n: incident.occurrences }) : null, who, showBranch ? incident.title : detail,
        incident.resolution_note, !showBranch ? `${tr('assignee')} · ${incident.assignee_name ?? tr('unassigned')}` : null,
      ].filter(Boolean).join(' · ')),
      showBranch ? h('button', { type: 'button', class: 'link small cc-feed-detail', onclick: () => {
        const { box, body } = openDialog(h, lang, incident.title, 'cc-detail');
        const related = h('ul', { class: 'cc-list', 'aria-live': 'polite' }, h('li', {}, '…'));
        body.append(h('p', {}, `${incident.tenant_name} · ${incident.branch_name}`),
          h('ul', { class: 'cc-list' }, incidentItem(incident, false, () => { box.close(); done(); })),
          ...(FIRST_CHECK[incident.rule_key] ? [h('div', {}, h('h4', {}, tr('firstCheck')), h('p', {}, tr(FIRST_CHECK[incident.rule_key])))] : []),
          h('h4', {}, tr('related')), related);
        void api<{ events: PosEvent[] }>(`/cc/incidents/${incident.id}/events`).then(({ events }) => {
          related.replaceChildren(...(events.length ? events.map((event) => eventLine(event, false)) : [h('li', {}, tr('none'))]));
        }).catch((error) => {
          const line = h('li', { class: 'error', role: 'alert' });
          kit.showError(line, error);
          related.replaceChildren(line);
        });
      } }, tr('detail')) : null,
      !showBranch && kit.canManage && incident.status !== 'resolved' ? h('span', { class: 'actions cc-wide' },
        incident.status === 'open' && h('button', { type: 'button', class: 'secondary', onclick: () => void act(incident, 'ack', status, done) }, tr('ack')),
        incident.status !== 'in_progress' && h('button', { type: 'button', class: 'secondary', onclick: () => void act(incident, 'progress', status, done) }, tr('progress')),
        h('button', { type: 'button', onclick: () => void act(incident, 'resolve', status, done) }, tr('resolve')),
        kit.userId && (!incident.assigned_to || incident.assigned_to === kit.userId) ? h('button', {
          type: 'button', class: 'secondary', onclick: async (event: Event) => {
            const button = event.currentTarget as HTMLButtonElement;
            button.disabled = true;
            try {
              await api(`/cc/incidents/${incident.id}/assignment`, { claim: !incident.assigned_to });
              done();
            } catch (error) { kit.showError(status, error); }
            finally { button.disabled = false; }
          },
        }, tr(incident.assigned_to ? 'release' : 'claim')) : null) : null,
      status);
  }

  const view = { incidentStatus: 'active', incidentPage: 1, eventType: '', eventSeverity: '', cursor: null as string | null, loadedMore: false };
  let scopedFilters = new URLSearchParams();
  let incidentSeverity = '';
  const countsBox = h('div', { class: 'cc-incident-counts' });
  let incidentRequest = 0;
  let eventRequest = 0;
  const incidentList = h('ul', { class: 'cc-list' });
  const eventList = h('ul', { class: 'cc-list' });
  const incidentError = h('p', { class: 'error', role: 'alert' });
  const eventError = h('p', { class: 'error', role: 'alert' });
  const more = h('button', { type: 'button', class: 'secondary', hidden: true }, tr('loadMore'));

  const previous = h('button', { type: 'button', class: 'secondary', disabled: true, onclick: () => { view.incidentPage -= 1; void loadIncidents(); } }, tr('previous'));
  const next = h('button', { type: 'button', class: 'secondary', disabled: true, onclick: () => { view.incidentPage += 1; void loadIncidents(); } }, tr('next'));
  const incidentPager = h('div', { class: 'cc-toolbar cc-panel-footer', hidden: true }, previous, next);
  const statusSelect = h('select', { 'aria-label': tr('incidents') },
    ...[['active', 'active'], ['resolved', 'resolvedOnly'], ...(kit.full === 'incidents' ? [['open', 'st_open'], ['acknowledged', 'st_acknowledged'], ['in_progress', 'st_in_progress']] : []), ['all', 'all']].map(([value, key]) => h('option', { value }, tr(key as Key))));
  statusSelect.addEventListener('change', () => { view.incidentStatus = statusSelect.value; view.incidentPage = 1; incidentList.scrollTop = 0; void loadIncidents(); });
  const typeSelect = h('select', { 'aria-label': tr('allTypes') }, h('option', { value: '' }, tr('allTypes')),
    ...EVENT_TYPES.map((type) => h('option', { value: type }, tr(`type_${type}` as Key))),
    ...(kit.full === 'events' ? [h('optgroup', { label: tr('events') }, ...Object.keys(EVENT_MESSAGES).sort().map((type) =>
      h('option', { value: type }, lang === 'th' ? `${EVENT_MESSAGES[type]} · ${type}` : type)))] : []));
  const severitySelect = h('select', { 'aria-label': tr('allSeverity') }, h('option', { value: '' }, tr('allSeverity')),
    ...SEVERITIES.map((severity) => h('option', { value: severity }, tr(`sev_${severity}` as Key))));
  typeSelect.addEventListener('change', () => { view.eventType = typeSelect.value; void loadEvents(false); });
  severitySelect.addEventListener('change', () => { view.eventSeverity = severitySelect.value; void loadEvents(false); });
  more.addEventListener('click', () => void loadEvents(true));

  async function loadIncidents(poll = false) {
    if (poll && incidentsCard.contains(document.activeElement)) return;
    const request = ++incidentRequest;
    const page = view.incidentPage;
    try {
      const params = new URLSearchParams(scopedFilters);
      params.set('status', view.incidentStatus);
      params.set('size', '50');
      params.set('page', String(page));
      if (incidentSeverity) params.set('severity', incidentSeverity);
      const data = await api<{ total: number; incidents: Incident[]; counts?: IncidentCounts }>(`/cc/incidents?${params}`);
      if (request !== incidentRequest) return;
      const pages = Math.max(1, Math.ceil(data.total / 50));
      if (page > pages) {
        view.incidentPage = pages;
        return void loadIncidents();
      }
      if (kit.full === 'incidents' && data.counts) {
        const counts = data.counts;
        const metrics = [['critical', 'sev_critical'], ['warning', 'sev_warning'], ['open', 'st_open'], ['resolved', 'st_resolved']] as const;
        countsBox.replaceChildren(...metrics.map(([metric, key]) =>
          h('button', { type: 'button', class: 'cc-kpi', onclick: () => {
            view.incidentStatus = statusSelect.value = metric === 'critical' || metric === 'warning' ? 'active' : metric;
            incidentSeverity = incidentSeveritySelect.value = metric === 'critical' || metric === 'warning' ? metric : '';
            view.incidentPage = 1;
            statusSelect.focus();
            void loadIncidents();
          } }, h('strong', { class: 'cc-kpi-value' }, String(counts[metric])), h('span', { class: 'cc-kpi-label' }, tr(key)))));
      }
      previous.disabled = page <= 1;
      next.disabled = page >= pages;
      incidentPager.hidden = pages === 1;
      if (!poll) incidentList.scrollTop = 0;
      incidentError.textContent = '';
      incidentList.replaceChildren(...(data.incidents.length
        ? data.incidents.map((incident) => incidentItem(incident, true, () => void loadIncidents()))
        : [h('li', { class: 'muted' }, tr('none'))]));
    } catch (error) {
      if (request === incidentRequest) kit.showError(incidentError, error);
    }
  }

  async function loadEvents(append: boolean) {
    const request = ++eventRequest;
    const params = new URLSearchParams(scopedFilters);
    params.set('size', '50');
    if (view.eventType) params.set('type', view.eventType);
    if (view.eventSeverity) params.set('severity', view.eventSeverity);
    if (append && view.cursor) params.set('cursor', view.cursor);
    try {
      const data = await api<{ events: PosEvent[]; next_cursor: string | null }>(`/cc/events?${params}`);
      if (request !== eventRequest) return;
      eventError.textContent = '';
      view.cursor = data.next_cursor;
      view.loadedMore = append;
      const items = data.events.map((event) => eventLine(event, true));
      if (append) eventList.append(...items);
      else eventList.replaceChildren(...(items.length ? items : [h('li', { class: 'muted' }, tr('none'))]));
      more.hidden = !data.next_cursor;
    } catch (error) {
      if (request === eventRequest) {
        if (!append) {
          eventList.replaceChildren();
          view.cursor = null;
          more.hidden = true;
        }
        kit.showError(eventError, error);
      }
    }
  }

  async function rulesCard() {
    const box = h('div', { class: 'cc-settings' });
    try {
      const { rules } = await api<{ rules: AlertRule[] }>('/cc/alert-rules');
      for (const rule of rules) {
        const enabled = h('input', { type: 'checkbox', checked: rule.enabled, disabled: !kit.canEditRules });
        const severity = h('select', { disabled: !kit.canEditRules }, ...SEVERITIES.map((s) => h('option', { value: s, selected: rule.severity === s }, tr(`sev_${s}` as Key))));
        const inputs = Object.entries(rule.threshold).map(([key, value]) => [key, h('input', { type: 'number', step: 1, value, disabled: !kit.canEditRules })] as const);
        const status = h('span', { class: 'muted small', role: 'status' });
        box.append(h('form', { class: 'cc-rule', onsubmit: async (event: Event) => {
          event.preventDefault();
          try {
            await api(`/cc/alert-rules/${rule.rule_key}`, {
              enabled: enabled.checked, severity: severity.value,
              threshold: Object.fromEntries(inputs.map(([key, input]) => [key, Number(input.value)])),
            });
            status.textContent = tr('saved');
          } catch (error) {
            kit.showError(status, error);
          }
        } },
        h('strong', {}, label('rule_', rule.rule_key)),
        h('label', { class: 'cc-unit' }, enabled, tr('enabled')),
        severity,
        ...inputs.map(([key, input]) => h('label', { class: 'cc-unit' }, h('span', { class: 'small' }, label('th_', key)), input)),
        kit.canEditRules && h('button', { type: 'submit', class: 'secondary' }, tr('save')), status));
      }
    } catch (error) {
      const line = h('p', { class: 'error' });
      kit.showError(line, error);
      box.append(line);
    }
    return box;
  }

  /** Incidents and recent events for one branch, shown inside the POS detail dialog. */
  async function branchPanels(branchId: string, done: () => void): Promise<HTMLElement[]> {
    const [incidents, events] = await Promise.all([
      api<{ total: number; incidents: Incident[] }>(`/cc/incidents?status=active&branch=${branchId}&size=20`),
      api<{ events: PosEvent[] }>(`/cc/events?branch=${branchId}&size=20`),
    ]);
    return [
      h('h4', {}, tr('branchIncidents'), ' · ', String(incidents.total)),
      incidents.incidents.length
        ? h('ul', { class: 'cc-list' }, ...incidents.incidents.map((incident) => incidentItem(incident, false, done)))
        : h('p', { class: 'muted' }, tr('none')),
      h('h4', {}, tr('branchEvents')),
      events.events.length
        ? h('ul', { class: 'cc-list' }, ...events.events.map((event) => eventLine(event, false)))
        : h('p', { class: 'muted' }, tr('none')),
    ];
  }

  const incidentSeveritySelect = h('select', { 'aria-label': tr('allSeverity') }, h('option', { value: '' }, tr('allSeverity')),
    ...SEVERITIES.map((severity) => h('option', { value: severity }, tr(`sev_${severity}` as Key))));
  incidentSeveritySelect.addEventListener('change', () => { incidentSeverity = incidentSeveritySelect.value; view.incidentPage = 1; void loadIncidents(); });
  const count = h('span', { class: 'cc-badge' });
  const eventToolbar = h('div', { class: 'cc-toolbar' }, typeSelect, severitySelect);
  const scrollPanel = (label: string, list: HTMLElement, error: HTMLElement) =>
    h('div', { class: 'cc-feed', role: 'region', tabindex: 0, 'aria-label': label }, error, list);
  const incidentsCard = h('section', { class: 'card', id: 'cc-incidents' },
    h('div', { class: 'cc-head' }, h('h2', {}, tr('incidents'), ' ', kit.full ? null : count),
      h('div', { class: 'cc-toolbar' }, statusSelect, kit.full === 'incidents' ? incidentSeveritySelect : null)),
    kit.full === 'incidents' ? countsBox : null,
    scrollPanel(tr('incidents'), incidentList, incidentError), incidentPager);
  const eventsCard = h('section', { class: 'card' },
    h('div', { class: 'cc-head' }, h('h2', {}, tr(kit.full ? 'events' : 'recentEvents')), eventToolbar),
    scrollPanel(tr('recentEvents'), eventList, eventError), more);

  async function mountFull(container: HTMLElement) {
    const events = kit.full === 'events';
    const panel = events ? eventsCard : incidentsCard;
    const filtersError = h('p', { class: 'error', role: 'alert' });
    const tenant = h('select');
    const branch = h('select');
    const device = h('select');
    const fields = { from: h('input', { type: 'datetime-local' }), to: h('input', { type: 'datetime-local' }),
      order: h('input', { maxlength: 80 }), bill: h('input', { maxlength: 80 }), correlation: h('input', { maxlength: 80 }) };
    const field = (name: Key, input: HTMLElement) => {
      input.setAttribute('aria-label', tr(name));
      return h('label', { class: 'field' }, h('span', {}, tr(name)), input);
    };
    const choose = (input: HTMLSelectElement, entries: { id: string; name: string }[], keep = '') => {
      input.replaceChildren(h('option', { value: '' }, tr('all')), ...entries.map(({ id, name }) => h('option', { value: id }, name)));
      if (entries.some(({ id }) => id === keep)) input.value = keep;
    };
    let sources: EventSources = { branches: [], devices: [] };
    let branchNames = new Map<string, string>();
    const matchingBranches = () => sources.branches.filter((item) => !tenant.value || item.tenant_id === tenant.value);
    const updateDevices = () => {
      const ids = new Set(matchingBranches().map(({ id }) => id));
      choose(device, sources.devices.filter((item) => (branch.value ? item.branch_id === branch.value : ids.has(item.branch_id)))
        .map(({ id, label, branch_id }) => ({ id, name: `${label} · ${branchNames.get(branch_id) ?? branch_id} · ${id.slice(0, 8)}` })), device.value);
    };
    const updateBranches = () => {
      choose(branch, matchingBranches().map(({ id, name, tenant_name }) => ({ id, name: tenant.value ? name : `${tenant_name} · ${name}` })), branch.value);
      updateDevices();
    };
    tenant.addEventListener('change', updateBranches);
    branch.addEventListener('change', updateDevices);
    const reload = () => {
      view.incidentPage = 1;
      view.loadedMore = false;
      view.cursor = null;
      more.hidden = true;
      return events ? loadEvents(false) : loadIncidents();
    };
    const form = h('form', { class: 'cc-search-filters', onsubmit: (event: Event) => {
      event.preventDefault();
      scopedFilters = new URLSearchParams();
      for (const [name, input] of Object.entries(events ? { tenant, branch, device, ...fields } : { tenant, branch })) {
        const value = input.value.trim();
        if (value) scopedFilters.set(name, name === 'from' || name === 'to' ? new Date(`${value}+07:00`).toISOString() : value);
      }
      void reload();
    } }, field('tenant', tenant), field('branch', branch),
      ...(events ? [field('device', device), field('from', fields.from), field('to', fields.to),
        field('orderRef', fields.order), field('billRef', fields.bill), field('correlation', fields.correlation)] : []),
      h('div', { class: 'actions' }, h('button', { type: 'submit' }, tr('apply')),
        h('button', { type: 'button', class: 'secondary', onclick: () => {
          for (const input of [tenant, branch, device, ...Object.values(fields)]) input.value = '';
          updateBranches();
          scopedFilters = new URLSearchParams();
          void reload();
        } }, tr('clear'))), filtersError);
    choose(tenant, []);
    updateBranches();
    container.replaceChildren(h('details', { class: 'card', open: true }, h('summary', {}, tr('filters')), form), panel);
    void api<EventSources>('/cc/event-sources').then((data) => {
      sources = data;
      branchNames = new Map(data.branches.map(({ id, name }) => [id, name]));
      const tenants = new Map(data.branches.map(({ tenant_id, tenant_name }) => [tenant_id, tenant_name]));
      choose(tenant, [...tenants].map(([id, name]) => ({ id, name })));
      updateBranches();
    }).catch((error) => kit.showError(filtersError, error));
    await reload();
    let delay = events ? 5_000 : 20_000;
    const tick = async () => {
      if (!container.isConnected) return;
      if (!document.hidden && !panel.contains(document.activeElement) && (!events || !view.loadedMore)) {
        await (events ? loadEvents(false) : loadIncidents(true));
        delay = (events ? eventError : incidentError).textContent ? Math.min(delay * 2, 60_000) : events ? 5_000 : 20_000;
      }
      if (container.isConnected) setTimeout(() => void tick(), delay);
    };
    if (container.isConnected) setTimeout(() => void tick(), delay);
  }

  return {
    incidentsCard,
    eventsCard,
    mountFull,
    rulesCard,
    branchPanels,
    addEventAction(button: HTMLElement) { eventToolbar.append(button); },
    setOpenCount(total: number | undefined) { count.textContent = total === undefined ? '—' : `${tr('active')} · ${total}`; },
    focusIncidents() {
      view.incidentStatus = statusSelect.value = 'active';
      view.incidentPage = 1;
      statusSelect.focus();
      void loadIncidents();
    },
    async refresh() {
      await Promise.all([loadIncidents(true), view.loadedMore || eventsCard.contains(document.activeElement) ? Promise.resolve() : loadEvents(false)]);
    },
  };
}
