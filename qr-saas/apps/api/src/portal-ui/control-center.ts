import { incidentCenterUi, openDialog } from './incident-center';

type Lang = 'th' | 'en';
type Child = Node | string | null | false | undefined;
type H = <K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, unknown>, ...children: Child[]) => HTMLElementTagNameMap[K];
type Api = <T>(path: string, body?: unknown) => Promise<T>;
type Colour = 'green' | 'yellow' | 'red' | 'grey';

export interface Row {
  tenant_id: string; tenant_name: string; branch_id: string; branch_name: string; installation_id: string | null;
  pos_label: string | null; paired_at: string | null; last_seen_at: string | null; app_version: string | null;
  code_expires_at: string | null; status: string; health: string; colour: Colour; last_heartbeat_at: string | null;
  issues: string[]; waiting_sync: boolean;
  modules?: Record<string, boolean>;
  qr_ordering?: { status: string; colour: Colour };
  kds?: { status: string; colour: Colour };
  open_incidents?: number;
}
interface Overview {
  generated_at: string; shops: number; branches: number; pos_registered: number;
  pos: { online: number; warning: number; offline: number; closed: number; unknown: number };
  health_issues: number; waiting_sync: number;
  open_incidents: { total: number; critical: number; error: number; warning: number } | null;
  cloud: { api: string; database: string; redis: string };
  freshness: { newest_heartbeat_at: string | null; newest_report_at: string | null };
  attention: Row[];
  recent_changes: { changed_at: string; status: string; health: string; reason: string | null; tenant_name: string; branch_name: string; branch_id: string }[];
  settings: Record<string, number>;
}
interface Detail {
  branch: Row;
  derived: { status: string; health: string; colour: Colour; age_s: number | null; stale: boolean; issues: string[];
    services: Record<string, { status: string; colour: Colour; detail: string | null }> };
  device: { os?: string; os_release?: string; arch?: string; device_name?: string; uptime_s?: number } | null;
  health: { cpu_percent: number | null; ram_used_percent: number | null; ram_total_mb: number | null; disk_used_percent: number | null; disk_free_mb: number | null } | null;
  business_open: boolean | null;
  sync: { outbox_pending?: number | null; outbox_oldest_s?: number | null; report_last_success_at?: string | null } | null;
  sent_at: string | null;
  history: { changed_at: string; status: string; health: string; reason: string | null }[];
}
export interface ControlCenterContext {
  h: H;
  api: Api;
  lang: Lang;
  openShops?: () => void;
  management?: { title: string; menu(row: Row, refresh: () => void): HTMLElement };
  canReadMonitoring: boolean;
  userId?: string;
  canManagePos: boolean;
  canEditSettings: boolean;
  canManageIncidents: boolean;
  issueCode(row: Row): Promise<void>;
  revokePos(row: Row): Promise<void>;
  showError(line: HTMLElement, error: unknown): void;
}

const TEXT = {
  th: {
    pendingCode: 'รหัสจับคู่หมดอายุ {time}', installation: 'รหัสการลงทะเบียน POS', cloudContact: 'ติดต่อ Cloud ล่าสุด', refresh: 'รีเฟรช', auto: 'อัปเดตอัตโนมัติทุก 20 วินาที', systemSettings: 'ตั้งค่าระบบ', monitoring: 'ติดตามสาขา', posStatus: 'สถานะ POS', actions: 'การดำเนินการ', rules: 'กฎการแจ้งเตือน',
    overview: 'ภาพรวมระบบ', shops: 'ร้าน', branches: 'สาขา', registered: 'POS ที่ลงทะเบียน', online: 'ออนไลน์', warning: 'ขาดการติดต่อชั่วคราว',
    offline: 'ออฟไลน์', closed: 'ร้านปิด', unknown: 'ไม่ทราบสถานะ', not_paired: 'ยังไม่จับคู่', issues: 'POS มีปัญหา', waitingSync: 'สาขาที่มีข้อมูลรอซิงก์',
    incidents: 'ปัญหาที่ยังเปิดอยู่', notYet: 'ยังไม่เปิดใช้', cloud: 'Cloud Health', api: 'API', database: 'PostgreSQL', redis: 'Redis',
    freshness: 'การซิงก์ข้อมูล', lastHeartbeat: 'Heartbeat ล่าสุด', lastReport: 'รายงานยอดขายล่าสุด', never: 'ยังไม่มี',
    attention: 'สาขาที่ต้องดู', recent: 'ประวัติการเปลี่ยนสถานะ', none: 'ไม่มี', search: 'ค้นหาร้าน สาขา หรือ POS', allStatus: 'ทุกสถานะ',
    sortStatus: 'เรียง: สถานะ', sortShop: 'เรียง: ร้าน', sortBranch: 'เรียง: สาขา', sortHeartbeat: 'เรียง: Heartbeat', sortVersion: 'เรียง: เวอร์ชัน',
    shopBranch: 'ร้าน · สาขา', status: 'สถานะ', health: 'สุขภาพ', version: 'เวอร์ชัน', prev: 'ก่อนหน้า', next: 'ถัดไป',
    pageOf: 'หน้า {page} / {pages} · {total} สาขา', detail: 'รายละเอียด', issueCode: 'ออกรหัสจับคู่', newCode: 'ออกรหัสใหม่', revoke: 'ยกเลิก POS',
    health_ok: 'ปกติ', health_warning: 'มีคำเตือน', health_error: 'มีข้อผิดพลาด', health_unknown: 'ไม่ทราบ',
    device: 'เครื่อง', resources: 'ทรัพยากร', services: 'บริการ', sync: 'การซิงก์', history: 'ประวัติสถานะ',
    cpu: 'CPU', ram: 'RAM', disk: 'ดิสก์', free: 'ว่าง {value}', uptime: 'เปิดเครื่องมา {value}', businessOpen: 'ร้านเปิดอยู่', businessClosed: 'ร้านปิด',
    businessUnknown: 'ไม่ทราบว่าร้านเปิดหรือปิด', outbox: 'รอส่ง {n} รายการ', oldest: 'เก่าสุด {value}', reportOk: 'ส่งรายงานล่าสุด {time}',
    staleNote: 'ข้อมูลนี้เป็นสถานะล่าสุดที่ทราบ เมื่อ {time}', noHeartbeat: 'POS นี้ยังไม่เคยส่ง heartbeat (อาจเป็นเวอร์ชันเก่า) ติดต่อล่าสุด {time}',
    local_api: 'Local API', svc_database: 'ฐานข้อมูล POS', qr_connector: 'QR Connector', qr_ordering: 'QR Ordering', kds: 'KDS', cloud_sync: 'Cloud Sync', printer: 'เครื่องพิมพ์',
    svc_ok: 'ปกติ', svc_warning: 'คำเตือน', svc_error: 'ผิดพลาด', svc_unknown: 'ไม่ทราบ', svc_off: 'ปิดใช้งาน',
    settings: 'ตั้งค่าการเฝ้าระวัง', save: 'บันทึก', saved: 'บันทึกแล้ว', seconds: 'วินาที', percent: '%',
    heartbeat_interval_s: 'ส่ง heartbeat ทุก', warning_after_s: 'เตือนเมื่อขาดการติดต่อเกิน', offline_after_s: 'ถือว่าออฟไลน์เมื่อเกิน',
    closed_grace_s: 'ระยะผ่อนผันหลังร้านปิด', disk_warning_percent: 'เตือนดิสก์เกิน', ram_warning_percent: 'เตือน RAM เกิน',
    cpu_warning_percent: 'เตือน CPU เกิน', sync_delay_s: 'เตือนซิงก์ล่าช้าเกิน', ago: '{value} ที่แล้ว', updated: 'อัปเดต {time}',
    issue_disk_high: 'ดิสก์ใกล้เต็ม', issue_ram_high: 'RAM สูง', issue_cpu_high: 'CPU สูง', issue_sync_delayed: 'ซิงก์ล่าช้า', issue_reports_delayed: 'รายงานยอดขายล่าช้า',
  },
  en: {
    pendingCode: 'Pairing code expires {time}', installation: 'POS installation ID', cloudContact: 'Last cloud contact', refresh: 'Refresh', auto: 'Auto-refresh every 20 seconds', systemSettings: 'System settings', monitoring: 'Branch monitoring', posStatus: 'POS status', actions: 'Actions', rules: 'Alert rules',
    overview: 'System overview', shops: 'Shops', branches: 'Branches', registered: 'Registered POS', online: 'Online', warning: 'Missed heartbeats',
    offline: 'Offline', closed: 'Store closed', unknown: 'Unknown', not_paired: 'Not paired', issues: 'POS with issues', waitingSync: 'Branches waiting to sync',
    incidents: 'Open issues', notYet: 'Not enabled yet', cloud: 'Cloud Health', api: 'API', database: 'PostgreSQL', redis: 'Redis',
    freshness: 'Data sync', lastHeartbeat: 'Latest heartbeat', lastReport: 'Latest sales report', never: 'None yet',
    attention: 'Needs attention', recent: 'Recent changes', none: 'None', search: 'Search shop, branch or POS', allStatus: 'All statuses',
    sortStatus: 'Sort: status', sortShop: 'Sort: shop', sortBranch: 'Sort: branch', sortHeartbeat: 'Sort: heartbeat', sortVersion: 'Sort: version',
    shopBranch: 'Shop · branch', status: 'Status', health: 'Health', version: 'Version', prev: 'Previous', next: 'Next',
    pageOf: 'Page {page} of {pages} · {total} branches', detail: 'Details', issueCode: 'Issue pairing code', newCode: 'New code', revoke: 'Revoke POS',
    health_ok: 'OK', health_warning: 'Warning', health_error: 'Error', health_unknown: 'Unknown',
    device: 'Device', resources: 'Resources', services: 'Services', sync: 'Sync', history: 'Status history',
    cpu: 'CPU', ram: 'RAM', disk: 'Disk', free: '{value} free', uptime: 'Up {value}', businessOpen: 'Store open', businessClosed: 'Store closed',
    businessUnknown: 'Store open/closed not reported', outbox: '{n} waiting to send', oldest: 'oldest {value}', reportOk: 'Last report sent {time}',
    staleNote: 'Last known state, from {time}', noHeartbeat: 'This POS has never sent a heartbeat (it may be an older version). Last contact {time}',
    local_api: 'Local API', svc_database: 'POS database', qr_connector: 'QR connector', qr_ordering: 'QR ordering', kds: 'KDS', cloud_sync: 'Cloud sync', printer: 'Printer',
    svc_ok: 'OK', svc_warning: 'Warning', svc_error: 'Error', svc_unknown: 'Unknown', svc_off: 'Disabled',
    settings: 'Monitoring settings', save: 'Save', saved: 'Saved', seconds: 's', percent: '%',
    heartbeat_interval_s: 'Heartbeat every', warning_after_s: 'Warn after no contact for', offline_after_s: 'Offline after',
    closed_grace_s: 'Grace after store closes', disk_warning_percent: 'Disk warning above', ram_warning_percent: 'RAM warning above',
    cpu_warning_percent: 'CPU warning above', sync_delay_s: 'Sync delay warning after', ago: '{value} ago', updated: 'Updated {time}',
    issue_disk_high: 'Disk almost full', issue_ram_high: 'High RAM', issue_cpu_high: 'High CPU', issue_sync_delayed: 'Sync delayed', issue_reports_delayed: 'Sales reports delayed',
  },
} as const;
type Key = keyof typeof TEXT.th;

const SERVICES = ['local_api', 'database', 'qr_connector', 'qr_ordering', 'kds', 'cloud_sync', 'printer'] as const;
const STATUS_FILTERS = ['online', 'warning', 'offline', 'closed', 'unknown', 'not_paired', 'waiting_sync', 'registered'] as const;
const SORTS = [['status', 'sortStatus'], ['shop', 'sortShop'], ['branch', 'sortBranch'], ['last_heartbeat', 'sortHeartbeat'], ['version', 'sortVersion']] as const;
const SETTING_KEYS = ['heartbeat_interval_s', 'warning_after_s', 'offline_after_s', 'closed_grace_s', 'sync_delay_s', 'disk_warning_percent', 'ram_warning_percent', 'cpu_warning_percent'] as const;
const POLL_MS = 20_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let activeRefresh: (() => void) | null = null;
let listening = false;
const monitorState = { q: '', status: '', sort: 'status', page: 1 };
const managementState = { ...monitorState };

/** Stops polling; called whenever the portal renders another view. */
export function stopControlCenter() {
  if (timer) clearTimeout(timer);
  timer = null;
}

export function leaveControlCenter() {
  stopControlCenter();
  activeRefresh = null;
}

function controlCenterKit(ctx: ControlCenterContext, onChange: () => void) {
  const { h, api, lang } = ctx;
  const tr = (key: Key, vars: Record<string, string | number> = {}) =>
    TEXT[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''));
  const when = (iso: string) =>
    new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Bangkok' }).format(new Date(iso));
  const duration = (seconds: number) => {
    if (seconds < 90) return `${Math.round(seconds)}${lang === 'th' ? ' วินาที' : 's'}`;
    if (seconds < 5400) return `${Math.round(seconds / 60)}${lang === 'th' ? ' นาที' : ' min'}`;
    if (seconds < 172_800) return `${Math.round(seconds / 3600)}${lang === 'th' ? ' ชั่วโมง' : ' h'}`;
    return `${Math.round(seconds / 86_400)}${lang === 'th' ? ' วัน' : ' d'}`;
  };
  const since = (iso: string | null) => (iso ? tr('ago', { value: duration((Date.now() - Date.parse(iso)) / 1000) }) : tr('never'));
  const dot = (colour: Colour, label: string) => h('span', { class: `cc-status cc-${colour}` }, h('span', { class: 'cc-dot', 'aria-hidden': 'true' }), label);
  const statusLabel = (status: string) => (status in TEXT.th ? tr(status as Key) : status);
  const statusColour = (status: string): Colour =>
    status === 'online' ? 'green' : status === 'warning' ? 'yellow' : status === 'offline' ? 'red' : 'grey';
  const healthColour = (health: string): Colour =>
    health === 'ok' ? 'green' : health === 'warning' ? 'yellow' : health === 'error' ? 'red' : 'grey';
  const issueLabel = (issue: string) => {
    const key = `issue_${issue}`;
    if (key in TEXT.th) return tr(key as Key);
    const service = issue.replace(/_(error|warning)$/, '');
    const name = service === 'database' ? tr('svc_database') : service in TEXT.th ? tr(service as Key) : service;
    return `${name}: ${issue.endsWith('_error') ? tr('svc_error') : tr('svc_warning')}`;
  };
  const incidents = incidentCenterUi({
    h, api, lang, userId: ctx.userId, canManage: ctx.canManageIncidents, canEditRules: ctx.canEditSettings, when, since, showError: ctx.showError,
    openBranch: (branchId, title) => void openDetail(branchId, title),
  });

  async function openDetail(branchId: string, title: string) {
    const { box, body } = openDialog(h, lang, title, 'cc-detail cc-drawer');
    body.append(h('p', { class: 'muted', role: 'status' }, '…'));
    try {
      const d = await api<Detail>(`/cc/branches/${branchId}`);
      const metric = (label: string, percent: number | null | undefined, extra?: string) =>
        h('div', { class: 'cc-metric' }, h('span', {}, label),
          h('strong', {}, typeof percent === 'number' ? `${Math.round(percent)}%` : '—'), extra ? h('span', { class: 'muted small' }, extra) : null);
      const mb = (value: number | null | undefined) => (typeof value === 'number' ? (value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${value} MB`) : '');
      const note = !d.sent_at
        ? h('p', { class: 'cc-note' }, tr('noHeartbeat', { time: d.branch.last_seen_at ? when(d.branch.last_seen_at) : tr('never') }))
        : d.derived.stale ? h('p', { class: 'cc-note' }, tr('staleNote', { time: when(d.branch.last_heartbeat_at!) })) : null;
      if (!box.open) return;
      body.replaceChildren(...[
        h('div', { class: 'cc-detail-head' }, dot(statusColour(d.derived.status), statusLabel(d.derived.status)),
          dot(healthColour(d.derived.health), `${tr('health')}: ${tr(`health_${d.derived.health}` as Key)}`),
          h('span', { class: 'muted' }, `${tr('lastHeartbeat')}: ${since(d.branch.last_heartbeat_at)}`)),
        note,
        d.derived.issues.length ? h('ul', { class: 'cc-issues' }, ...d.derived.issues.map((issue) => h('li', {}, issueLabel(issue)))) : null,
        h('section', { class: 'cc-grid' },
          h('div', {}, h('h4', {}, tr('device')),
            h('p', {}, [d.device?.device_name, d.device?.os, d.device?.os_release, d.device?.arch].filter(Boolean).join(' · ') || '—'),
            h('p', { class: 'muted small' }, [d.branch.pos_label, d.branch.app_version && `v${d.branch.app_version}`,
              typeof d.device?.uptime_s === 'number' ? tr('uptime', { value: duration(d.device.uptime_s) }) : null].filter(Boolean).join(' · ')),
            d.branch.installation_id ? h('p', { class: 'muted small' }, `${tr('installation')} · ${d.branch.installation_id}`) : null,
            h('p', { class: 'muted small' }, d.business_open === true ? tr('businessOpen') : d.business_open === false ? tr('businessClosed') : tr('businessUnknown'))),
          h('div', {}, h('h4', {}, tr('resources')),
            metric(tr('cpu'), d.health?.cpu_percent),
            metric(tr('ram'), d.health?.ram_used_percent, mb(d.health?.ram_total_mb)),
            metric(tr('disk'), d.health?.disk_used_percent, d.health?.disk_free_mb != null ? tr('free', { value: mb(d.health.disk_free_mb) }) : undefined))),
        h('h4', {}, tr('services')),
        h('ul', { class: 'cc-services' }, ...SERVICES.map((key) => {
          const service = d.derived.services[key];
          const name = key === 'database' ? tr('svc_database') : tr(key as Key);
          return h('li', {}, h('span', {}, name), dot(service.colour, tr(`svc_${service.status}` as Key)),
            service.detail ? h('span', { class: 'muted small cc-wide' }, service.detail) : null);
        })),
        h('h4', {}, tr('sync')),
        h('p', {}, [
          typeof d.sync?.outbox_pending === 'number' ? tr('outbox', { n: d.sync.outbox_pending }) : null,
          typeof d.sync?.outbox_oldest_s === 'number' && d.sync.outbox_oldest_s > 0 ? tr('oldest', { value: duration(d.sync.outbox_oldest_s) }) : null,
          d.sync?.report_last_success_at ? tr('reportOk', { time: when(d.sync.report_last_success_at) }) : null,
        ].filter(Boolean).join(' · ') || '—'),
        h('h4', {}, tr('history')),
        d.history.length
          ? h('table', {}, h('tbody', {}, ...d.history.map((entry) => h('tr', {},
            h('td', {}, when(entry.changed_at)), h('td', {}, dot(statusColour(entry.status), statusLabel(entry.status))),
            h('td', {}, tr(`health_${entry.health}` as Key))))))
          : h('p', { class: 'muted' }, tr('none'))].filter((child): child is HTMLElement => !!child));
      if (!ctx.canReadMonitoring) return;
      const panels = await incidents.branchPanels(branchId, () => { box.close(); onChange(); }).catch(() => []);
      if (box.open) body.append(...panels);
    } catch (error) {
      const line = h('p', { class: 'error' });
      ctx.showError(line, error);
      body.replaceChildren(line);
    }
  }

  return { tr, when, since, dot, statusLabel, statusColour, healthColour, issueLabel, incidents, openDetail };
}

export function openControlCenterBranch(ctx: ControlCenterContext, branchId: string, title: string) {
  return controlCenterKit(ctx, () => {}).openDetail(branchId, title);
}

export async function controlCenterView(container: HTMLElement, ctx: ControlCenterContext) {
  const { h, api, lang } = ctx;
  const state = ctx.management ? managementState : monitorState;
  const failed = h('p', { class: 'error', role: 'alert' });
  const { tr, when, since, dot, statusLabel, statusColour, healthColour, issueLabel, incidents, openDetail } =
    controlCenterKit(ctx, () => void refresh());

  const kpi = (label: string, value: number | string | null, colour?: Colour, onclick?: () => void) =>
    h(onclick ? 'button' : 'div', { class: `cc-kpi${colour ? ` cc-kpi-${colour}` : ''}`, type: onclick ? 'button' : undefined, onclick },
      h('span', { class: 'cc-kpi-value' }, value === null ? '—' : String(value)), h('span', { class: 'cc-kpi-label' }, label));

  const filterTo = (status: string) => {
    state.status = status;
    state.page = 1;
    void refresh();
  };

  function table(page: { total: number; page: number; size: number; rows: Row[] }) {
    const pages = Math.max(1, Math.ceil(page.total / page.size));
    const service = (value: Row['kds']) => value
      ? dot(value.colour, tr(`svc_${value.colour === 'grey' && value.status !== 'off' ? 'unknown' : value.status}` as Key))
      : '—';
    const heartbeat = (row: Row) => ctx.management ? row.last_seen_at : row.last_heartbeat_at;
    const rows = page.rows.map((row) => h('tr', {},
      ctx.management ? h('td', {}, row.tenant_name) : null,
      h('td', {}, row.installation_id || ctx.management
        ? h('button', { type: 'button', class: 'link cc-branch-name', onclick: () => void openDetail(row.branch_id, branchTitle(row)) },
          ctx.management ? row.branch_name : branchTitle(row))
        : branchTitle(row),
        row.code_expires_at ? h('div', { class: 'muted small' }, tr('pendingCode', { time: when(row.code_expires_at) })) : null),
      h('td', {}, dot(statusColour(row.status), statusLabel(row.status))),
      h('td', {}, row.status === 'not_paired' ? '—' : dot(healthColour(row.health), tr(`health_${row.health}` as Key)),
        row.issues.length ? h('div', { class: 'muted small' }, row.issues.slice(0, 2).map(issueLabel).join(', ')) : null),
      h('td', { class: 'muted small', title: heartbeat(row) ? when(heartbeat(row)!) : undefined }, row.installation_id ? since(heartbeat(row) ?? null) : '—'),
      h('td', { class: 'muted small' }, row.app_version ?? '—'),
      h('td', {}, service(row.qr_ordering)),
      h('td', {}, service(row.kds)),
      h('td', {}, row.waiting_sync ? tr('waitingSync') : '—'),
      h('td', {}, row.open_incidents === undefined ? '—' : String(row.open_incidents)),
      h('td', {}, h('div', { class: 'actions' },
        (row.installation_id || !!ctx.management) && h('button', { type: 'button', class: 'secondary', onclick: () => void openDetail(row.branch_id, `${row.tenant_name} · ${row.branch_name}`) }, tr('detail')),
        !ctx.management && ctx.canManagePos && h('button', { type: 'button', class: 'secondary', onclick: async () => { await ctx.issueCode(row); void refresh(); } },
          row.installation_id ? tr('newCode') : tr('issueCode')),
        !ctx.management && ctx.canManagePos && row.installation_id && h('button', { type: 'button', class: 'danger', onclick: async () => { await ctx.revokePos(row); void refresh(); } }, tr('revoke')),
        ctx.management?.menu(row, () => void refresh())))));
    return h('div', { class: 'cc-table-layout' },
      h('div', { class: 'cc-table-wrap', tabindex: 0, role: 'region', 'aria-label': tr('monitoring') }, h('table', { class: 'cc-table' },
        h('thead', {}, h('tr', {}, ctx.management ? h('th', {}, tr('shops')) : null, h('th', {}, tr(ctx.management ? 'branches' : 'shopBranch')), h('th', {}, tr('status')), h('th', {}, tr('health')),
          h('th', {}, tr(ctx.management ? 'cloudContact' : 'lastHeartbeat')), h('th', {}, tr('version')),
          h('th', {}, tr('qr_ordering')), h('th', {}, tr('kds')), h('th', {}, tr('sync')), h('th', {}, tr('incidents')), h('th', {}, tr('actions')))),
        h('tbody', {}, ...(rows.length ? rows : [h('tr', {}, h('td', { colspan: ctx.management ? 11 : 10, class: 'muted' }, tr('none')))])))),
      h('div', { class: 'cc-pager' },
        h('button', { type: 'button', class: 'secondary', disabled: page.page <= 1, onclick: () => { state.page -= 1; void refresh(); } }, tr('prev')),
        h('span', { class: 'muted small' }, tr('pageOf', { page: page.page, pages, total: page.total })),
        h('button', { type: 'button', class: 'secondary', disabled: page.page >= pages, onclick: () => { state.page += 1; void refresh(); } }, tr('next'))));
  }

  function settingsCard(settings: Record<string, number>) {
    const inputs = Object.fromEntries(SETTING_KEYS.map((key) => [key, h('input', { type: 'number', min: 0, step: 1, value: settings[key], disabled: !ctx.canEditSettings })]));
    const status = h('p', { class: 'muted small', role: 'status' });
    return h('div', { class: 'cc-settings' },
      h('form', { class: 'cc-settings-form', onsubmit: async (event: Event) => {
        event.preventDefault();
        try {
          await api('/cc/settings', { settings: Object.fromEntries(SETTING_KEYS.map((key) => [key, Number(inputs[key].value)])) });
          status.textContent = tr('saved');
        } catch (error) {
          ctx.showError(status, error);
        }
      } }, ...SETTING_KEYS.map((key) => h('label', { class: 'field' }, h('span', {}, tr(key)),
        h('span', { class: 'cc-unit' }, inputs[key], key.endsWith('_percent') ? tr('percent') : tr('seconds')))),
      ctx.canEditSettings && h('button', { type: 'submit' }, tr('save')), status));
  }

  const search = h('input', { type: 'search', placeholder: tr('search'), 'aria-label': tr('search'), value: state.q, maxlength: 100 });
  const branchTitle = (row: Row) => `${row.tenant_name} · ${row.branch_name}`;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  search.addEventListener('input', () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => { state.q = search.value; state.page = 1; void refresh(); }, 300);
  });
  const statusSelect = h('select', { 'aria-label': tr('status') }, h('option', { value: '' }, tr('allStatus')),
    ...STATUS_FILTERS.map((s) => h('option', { value: s, selected: state.status === s }, s === 'waiting_sync' ? tr('waitingSync') : statusLabel(s))));
  statusSelect.addEventListener('change', () => filterTo(statusSelect.value));
  const sortSelect = h('select', { 'aria-label': 'sort' }, ...SORTS.map(([value, key]) =>
    h('option', { value, selected: state.sort === value }, tr(ctx.management && value === 'last_heartbeat' ? 'cloudContact' : key))));
  sortSelect.addEventListener('change', () => { state.sort = sortSelect.value; state.page = 1; void refresh(); });

  const updated = h('span', { class: 'muted small' });
  const kpis = h('div', { class: 'cc-kpis' });
  const system = h('div', { class: 'cc-system' });
  const tableBox = h('div', { class: 'cc-table-slot' });
  const toolbar = h('div', { class: 'cc-toolbar' }, search, statusSelect, sortSelect);
  const incidentBox = h('div', { class: 'cc-incident-grid' }, incidents.incidentsCard, incidents.eventsCard);
  const modes = ['online', 'warning', 'offline', 'closed', 'unknown'] as const;
  let latest: Overview | undefined;
  let request = 0;
  let settingsBox: HTMLElement | undefined;
  let rulesBox: Promise<HTMLElement> | undefined;
  const settingsButton = h('button', { type: 'button', disabled: true, onclick: openSettings }, tr('systemSettings'));
  const attentionButton = h('button', { type: 'button', class: 'secondary', disabled: true, onclick: openAttention }, tr('attention'));
  incidents.addEventAction(h('button', { type: 'button', class: 'secondary', onclick: openChanges }, tr('recent')));
  const branchPanel = h('section', { class: 'card cc-branches' },
    h('div', { class: 'cc-head' }, h('h2', {}, ctx.management?.title ?? tr('monitoring')), toolbar, ctx.management ? null : attentionButton), tableBox);
  if (ctx.management) container.replaceChildren(failed, branchPanel);
  else container.replaceChildren(
    h('div', { class: 'cc-heading' }, h('h1', {}, tr('overview')),
      h('div', { class: 'cc-heading-actions' }, updated, h('span', { class: 'muted small' }, tr('auto')),
        h('button', { type: 'button', class: 'secondary', onclick: () => void refresh() }, tr('refresh')), settingsButton, failed)),
    kpis, system, branchPanel, incidentBox);

  function openSettings() {
    if (!latest) return;
    const { body } = openDialog(h, lang, tr('systemSettings'), 'cc-detail cc-drawer');
    settingsBox ??= settingsCard(latest.settings);
    const options = [tr('settings'), tr('rules')];
    const region = h('div', { id: 'cc-settings-panel', role: 'tabpanel' });
    let selection = 0;
    const tabs = options.map((label, i) => h('button', {
      id: `cc-settings-tab-${i}`, type: 'button', role: 'tab', 'aria-controls': region.id,
      onclick: () => select(i),
      onkeydown: (event: KeyboardEvent) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - i;
        select(next);
        tabs[next].focus();
      },
    }, label));
    function select(i: number) {
      selection = i;
      tabs.forEach((tab, index) => {
        tab.setAttribute('aria-selected', String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
      });
      region.setAttribute('aria-labelledby', tabs[i].id);
      if (i === 0) region.replaceChildren(settingsBox!);
      else {
        region.replaceChildren(h('p', { role: 'status' }, '…'));
        rulesBox ??= incidents.rulesCard();
        void rulesBox.then((rules) => { if (selection === 1 && body.isConnected) region.replaceChildren(rules); });
      }
    }
    body.append(h('div', { class: 'cc-settings-tabs', role: 'tablist', 'aria-label': tr('systemSettings') }, ...tabs), region);
    select(0);
  }

  function openAttention() {
    if (!latest) return;
    const { body } = openDialog(h, lang, tr('attention'), 'cc-detail');
    body.append(h('ul', { class: 'cc-list' }, ...(latest.attention.length ? latest.attention.map((row) =>
      h('li', {}, h('button', { type: 'button', class: 'link', onclick: () => void openDetail(row.branch_id, branchTitle(row)) }, branchTitle(row)),
        row.status === 'online' ? dot(healthColour(row.health), tr(`health_${row.health}` as Key)) : dot(statusColour(row.status), statusLabel(row.status)),
        h('span', { class: 'muted small cc-wide' }, row.issues.map(issueLabel).join(', '))))
      : [h('li', { class: 'muted' }, tr('none'))])));
  }

  function openChanges() {
    if (!latest) return;
    const { body } = openDialog(h, lang, tr('recent'), 'cc-detail');
    body.append(h('ul', { class: 'cc-list' }, ...(latest.recent_changes.length ? latest.recent_changes.map((entry) =>
      h('li', {}, `${entry.tenant_name} · ${entry.branch_name}`, dot(statusColour(entry.status), statusLabel(entry.status)),
        h('span', { class: 'muted small cc-wide' }, [when(entry.changed_at), tr(`health_${entry.health}` as Key), entry.reason].filter(Boolean).join(' · '))))
      : [h('li', { class: 'muted' }, tr('none'))])));
  }

  function renderOverview(overview: Overview) {
    latest = overview;
    settingsButton.disabled = false;
    attentionButton.disabled = false;
    updated.textContent = tr('updated', { time: when(overview.generated_at) });
    const focused = [...kpis.children].indexOf(document.activeElement!);
    kpis.replaceChildren(
      kpi(tr('shops'), overview.shops, undefined, ctx.openShops),
      kpi(tr('branches'), overview.branches, undefined, () => { search.value = state.q = ''; filterTo(''); search.focus(); }),
      kpi(tr('registered'), overview.pos_registered, undefined, () => filterTo('registered')),
      kpi(tr('online'), overview.pos.online, 'green', () => filterTo('online')),
      kpi(tr('offline'), overview.pos.offline, 'red', () => filterTo('offline')),
      kpi(tr('unknown'), overview.pos.unknown, 'grey', () => filterTo('unknown')),
      kpi(tr('incidents'), overview.open_incidents?.total ?? null,
        overview.open_incidents?.critical || overview.open_incidents?.error ? 'red' : undefined, incidents.focusIncidents));
    if (focused >= 0) (kpis.children[focused] as HTMLElement).focus({ preventScroll: true });
    incidents.setOpenCount(overview.open_incidents?.total);
    const services = ['api', 'database', 'redis'] as const;
    const distribution = h('div', { class: 'cc-distribution', 'aria-hidden': 'true' }, ...modes.filter((mode) => overview.pos[mode] > 0).map((mode) => {
      const segment = h('span', { class: `cc-segment cc-segment-${mode}` });
      segment.style.flexGrow = String(overview.pos[mode]);
      return segment;
    }));
    system.replaceChildren(
      h('section', { class: 'card cc-pos' }, h('h2', {}, tr('posStatus')), distribution,
        h('div', { class: 'cc-legend' }, ...modes.map((mode) =>
          h('button', { type: 'button', class: `link cc-legend-${mode}`, onclick: () => { filterTo(mode); statusSelect.focus(); } },
            dot(statusColour(mode), statusLabel(mode)), h('strong', {}, String(overview.pos[mode]))))),
        h('div', { class: 'small' }, `${tr('issues')} · ${overview.health_issues}`)),
      h('section', { class: 'card' }, h('h2', {}, tr('cloud')),
        h('div', { class: 'cc-cloud' }, ...services.map((service) => h('div', {}, h('strong', {}, tr(service)),
          dot(overview.cloud[service] === 'ok' ? 'green' : 'red', overview.cloud[service] === 'ok' ? tr('svc_ok') : tr('svc_error')))))),
      h('section', { class: 'card cc-sync' }, h('h2', {}, tr('freshness')),
        h('div', {}, h('span', {}, tr('lastHeartbeat')), h('strong', { title: overview.freshness.newest_heartbeat_at ? when(overview.freshness.newest_heartbeat_at) : undefined }, since(overview.freshness.newest_heartbeat_at))),
        h('div', {}, h('span', {}, tr('lastReport')), h('strong', { title: overview.freshness.newest_report_at ? when(overview.freshness.newest_report_at) : undefined }, since(overview.freshness.newest_report_at))),
        h('div', {}, h('button', { type: 'button', class: 'link', onclick: () => { filterTo('waiting_sync'); statusSelect.focus(); } }, tr('waitingSync')),
          h('strong', {}, String(overview.waiting_sync)))));
  }

  async function refresh(poll = false) {
    stopControlCenter();
    if (!container.isConnected) return;
    const generation = ++request;
    statusSelect.value = state.status;
    try {
      const params = new URLSearchParams({ page: String(state.page), size: '25', sort: ctx.management && state.sort === 'last_heartbeat' ? 'last_contact' : state.sort });
      if (state.q.trim()) params.set('q', state.q.trim());
      if (state.status) params.set('status', state.status);
      const [overview, page] = await Promise.all([
        ctx.management ? Promise.resolve(null) : api<Overview>('/cc/overview'),
        api<{ total: number; page: number; size: number; rows: Row[] }>(`/cc/branches?${params}`),
      ]);
      if (generation !== request || !container.isConnected) return;
      failed.textContent = '';
      if (overview) renderOverview(overview);
      const lastPage = Math.max(1, Math.ceil(page.total / page.size));
      if (page.page > lastPage) {
        state.page = lastPage;
        return void refresh();
      }
      const oldScroll = tableBox.querySelector('.cc-table-wrap');
      const oldTable = tableBox.firstElementChild;
      const key = params.toString();
      const newTable = table(page);
      if (!poll || !oldTable?.contains(document.activeElement) || key !== oldTable.getAttribute('data-query')) {
        newTable.setAttribute('data-query', key);
        const tableFocused = oldTable?.contains(document.activeElement);
        tableBox.replaceChildren(newTable);
        const scroll = newTable.querySelector('.cc-table-wrap')!;
        if (key === oldTable?.getAttribute('data-query') && oldScroll) {
          scroll.scrollTop = oldScroll.scrollTop;
          scroll.scrollLeft = oldScroll.scrollLeft;
        }
        if (tableFocused) {
          (scroll as HTMLElement).focus({ preventScroll: true });
        }
      }
      if (!ctx.management) await incidents.refresh();
    } catch (error) {
      if (generation === request) ctx.showError(failed, error);
    } finally {
      if (!ctx.management && generation === request && container.isConnected && !document.hidden) timer = setTimeout(() => void refresh(true), POLL_MS);
    }
  }

  if (!ctx.management) activeRefresh = () => { if (container.isConnected) void refresh(true); };
  if (!listening) {
    listening = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopControlCenter();
      else activeRefresh?.();
    });
  }
  await refresh();
}
