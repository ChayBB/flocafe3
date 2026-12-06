import { openDialog } from './incident-center';

type Lang = 'en' | 'th';
type Child = Node | string | false | null | undefined;
type H = <K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, unknown>, ...children: Child[]) => HTMLElementTagNameMap[K];
type Item = { id: number; name: string; quantity: number; status: string; station: string | null; received_at: string | null; overdue: boolean; kitchen: boolean };
type Order = {
  id: number; reference: string; table: string | null; staff: string | null; channel: string; status: string; payment: string; total: number;
  placed_at: string; timeline: { stage: string; at: string }[]; items: Item[]; items_truncated: boolean;
};
type Snapshot = { currency: string; captured_at: string; orders: Order[]; truncated: boolean; kitchen: Record<'pending' | 'preparing' | 'ready' | 'overdue', number> };

const TEXT = {
  en: {
    orders: 'Live orders', kitchen: 'Kitchen', branch: 'Branch', status: 'Status', station: 'Kitchen station',
    all: 'All', order: 'Order', table: 'Table', time: 'Ordered at', items: 'Items', value: 'Order value', channel: 'Channel',
    staff: 'Staff', pending: 'New / waiting', preparing: 'Preparing', ready: 'Ready to serve', served: 'Served', paid: 'Paid',
    unpaid: 'Awaiting payment', cancelled: 'Cancelled', completed: 'Completed', refunded: 'Refunded', unknown: 'Unknown',
    received: 'Received', cooking: 'Cooking started', item: 'Item', quantity: 'Quantity', overdue: 'Overdue',
    minutes: 'Wait (min)', loading: 'Loading…', empty: 'No matching records', noData: 'No snapshot received for this branch',
    stale: 'Waiting for a newer snapshot', limited: 'The snapshot has reached its record limit. Some rows are unavailable.',
    timing: 'Item-level cooking duration and completion times are unavailable. Waiting time starts at item creation or scheduled release, whichever is later.',
    average: 'Average item preparation', finished: 'Items completed today', unassigned: 'Station unknown',
    dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery',
  },
  th: {
    orders: 'ออเดอร์ปัจจุบัน', kitchen: 'ครัว', branch: 'สาขา', status: 'สถานะ', station: 'สถานีครัว',
    all: 'ทั้งหมด', order: 'ออเดอร์', table: 'โต๊ะ', time: 'เวลาสั่ง', items: 'รายการ', value: 'มูลค่าออเดอร์', channel: 'ช่องทาง',
    staff: 'พนักงาน', pending: 'ใหม่ / รอทำ', preparing: 'กำลังทำ', ready: 'พร้อมเสิร์ฟ', served: 'เสิร์ฟแล้ว', paid: 'ชำระแล้ว',
    unpaid: 'รอชำระเงิน', cancelled: 'ยกเลิก', completed: 'เสร็จแล้ว', refunded: 'คืนเงินแล้ว', unknown: 'ไม่ทราบ',
    received: 'รับออเดอร์', cooking: 'เริ่มทำอาหาร', item: 'รายการอาหาร', quantity: 'จำนวน', overdue: 'เกินเวลา',
    minutes: 'รอ (นาที)', loading: 'กำลังโหลด…', empty: 'ไม่พบรายการที่ตรงกัน', noData: 'ยังไม่ได้รับข้อมูลจากสาขานี้',
    stale: 'กำลังรอข้อมูลใหม่จากสาขา', limited: 'ข้อมูลถึงขีดจำกัดของรอบส่ง จึงแสดงได้บางรายการ',
    timing: 'ยังไม่มีเวลาเริ่มและเสร็จรายจาน เริ่มนับเวลารอจากเวลาสร้างรายการหรือเวลาปล่อยออเดอร์ตามกำหนด แล้วแต่ว่าเวลาใดมาทีหลัง',
    average: 'เวลาทำอาหารเฉลี่ยต่อรายการ', finished: 'รายการที่ทำเสร็จวันนี้', unassigned: 'ไม่ทราบสถานี',
    dine_in: 'ทานที่ร้าน', takeaway: 'ซื้อกลับบ้าน', delivery: 'จัดส่ง',
  },
} as const;

export async function businessLiveView(container: HTMLElement, ctx: {
  h: H; lang: Lang; mode: 'orders' | 'kitchen'; branches: { id: string; name: string }[];
  api: <T>(path: string) => Promise<T>; showError(line: HTMLElement, error: unknown): void;
}) {
  const { h, lang, mode } = ctx;
  const labels = TEXT[lang];
  const label = (key: string) => Object.hasOwn(labels, key) ? labels[key as keyof typeof labels] : key;
  const stamp = (time: string) => new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB',
    { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' }).format(new Date(time));
  const select = (name: string, values: [string, string][]) => h('select', { 'aria-label': name },
    ...values.map(([value, text]) => h('option', { value }, text)));
  const branch = select(labels.branch, ctx.branches.map(({ id, name }) => [id, name]));
  const statuses = ['pending', 'preparing', 'ready', 'served', 'unpaid', 'paid', 'cancelled'];
  const status = select(labels.status, [['', labels.all], ...statuses.map((value): [string, string] => [value, label(value)])]);
  const station = select(labels.station, [['', labels.all]]);
  const error = h('p', { class: 'error', role: 'alert' });
  const meta = h('p', { class: 'small muted', role: 'status' });
  const summary = h('div', { class: 'metrics live-metrics' });
  const grid = h('div', { class: 'cc-table-wrap dash-report-table', role: 'region', tabindex: 0, 'aria-label': labels[mode] });
  const root = h('section', { class: 'card' }, h('h2', {}, labels[mode]), h('div', { class: 'dash-controls' }, branch, mode === 'orders' ? status : station),
    error, meta, summary, mode === 'kitchen' ? h('p', { class: 'small muted' }, labels.timing) : null, grid);
  container.replaceChildren(root);
  let snapshot: Snapshot | null = null;
  let received: string | null = null;
  let request = 0;
  const table = (headers: string[], rows: Child[][]) => h('table', {},
    h('thead', {}, h('tr', {}, ...headers.map((header) => h('th', { scope: 'col' }, header)))),
    h('tbody', {}, ...(rows.length ? rows.map((row) => h('tr', {}, ...row.map((cell) => h('td', {}, cell ?? '—'))))
      : [h('tr', {}, h('td', { colspan: headers.length, class: 'muted' }, labels.empty))])));
  const orderDetail = (order: Order) => {
    const { body } = openDialog(h, lang, order.reference, 'cc-detail cc-drawer');
    body.append(h('ul', { class: 'cc-list' }, ...order.timeline.map(({ stage, at }) => h('li', {}, label(stage), stamp(at)))),
      table([labels.item, labels.quantity, labels.status], order.items.map((item) => [item.name, String(item.quantity), label(item.status)])));
    if (order.items_truncated) body.append(h('p', { class: 'small muted' }, labels.limited));
  };
  function draw() {
    summary.replaceChildren();
    if (!snapshot) {
      meta.textContent = labels.noData;
      grid.replaceChildren();
      return;
    }
    const stale = !received || Date.now() - Date.parse(received) > 35_000;
    meta.textContent = [stamp(snapshot.captured_at), stale ? labels.stale : '', snapshot.truncated || snapshot.orders.some((order) => order.items_truncated) ? labels.limited : ''].filter(Boolean).join(' · ');
    if (mode === 'orders') {
      const money = new Intl.NumberFormat(lang === 'th' ? 'th-TH' : 'en-GB', { style: 'currency', currency: snapshot.currency });
      const rows = snapshot.orders.filter((order) => !status.value || order.status === status.value || order.payment === status.value);
      grid.replaceChildren(table([labels.order, labels.table, labels.time, labels.items, labels.value, labels.channel, labels.staff, labels.status],
        rows.map((order) => [h('button', { type: 'button', class: 'link', onclick: () => orderDetail(order) }, order.reference),
          order.table, stamp(order.placed_at), String(order.items.length) + (order.items_truncated ? '+' : ''),
          money.format(order.total), label(order.channel), order.staff,
          order.payment === 'unknown' ? label(order.status) : `${label(order.status)} · ${label(order.payment)}`])));
      return;
    }
    const entries = snapshot.orders.flatMap((order) => order.items
      .filter((item) => item.kitchen && ['pending', 'preparing', 'ready'].includes(item.status))
      .map((item) => ({ order, item })));
    const stations = [...new Set(entries.map(({ item }) => item.station ?? labels.unassigned))].sort();
    const previous = station.value;
    station.replaceChildren(h('option', { value: '' }, labels.all), ...stations.map((name) => h('option', { value: name, selected: name === previous }, name)));
    const visible = entries.filter(({ item }) => !station.value || (item.station ?? labels.unassigned) === station.value);
    type Key = keyof Snapshot['kitchen'];
    const counts: [string, string][] = (['pending', 'preparing', 'ready', 'overdue'] as const).map((key: Key) =>
      [label(key), String(station.value ? visible.filter(({ item }) => key === 'overdue' ? item.overdue : item.status === key).length : snapshot!.kitchen[key])]);
    counts.push([labels.average, '—'], [labels.finished, '—']);
    summary.replaceChildren(...counts.map(([name, value]) => h('div', { class: 'metric' }, h('span', { class: 'small muted' }, name), h('strong', {}, value))));
    grid.replaceChildren(table([labels.branch, labels.table, labels.item, labels.station, labels.time, labels.minutes, labels.status],
      [...visible].sort((a, b) => Number(b.item.overdue) - Number(a.item.overdue)
        || (a.item.received_at ?? '').localeCompare(b.item.received_at ?? ''))
        .map(({ order, item }) => [ctx.branches.find(({ id }) => id === branch.value)?.name, order.table, item.name,
          item.station ?? labels.unassigned, item.received_at ? stamp(item.received_at) : null,
          item.received_at ? String(Math.max(0, Math.floor((Date.parse(snapshot!.captured_at) - Date.parse(item.received_at)) / 60_000))) : null,
          item.overdue ? `${label(item.status)} · ${labels.overdue}` : label(item.status)])));
  }
  async function load() {
    if (!branch.value) return draw();
    const id = ++request;
    try {
      const result = await ctx.api<{ snapshot: Snapshot | null; received_at: string | null }>(`/owner/live/${branch.value}`);
      if (id !== request || !root.isConnected) return;
      snapshot = result.snapshot;
      received = result.received_at;
      error.textContent = '';
      draw();
    } catch (failure) {
      if (id !== request || !root.isConnected) return;
      snapshot = null;
      draw();
      ctx.showError(error, failure);
    }
  }
  branch.addEventListener('change', () => {
    snapshot = null;
    grid.replaceChildren();
    summary.replaceChildren();
    meta.textContent = labels.loading;
    void load();
  });
  for (const filter of [status, station]) filter.addEventListener('change', draw);
  meta.textContent = labels.loading;
  await load();
  const poll = async () => {
    if (!root.isConnected) return;
    if (!document.hidden && !grid.contains(document.activeElement) && !document.querySelector('dialog[open]')) await load();
    if (root.isConnected) setTimeout(() => void poll(), 8_000);
  };
  if (root.isConnected) setTimeout(() => void poll(), 8_000);
}
