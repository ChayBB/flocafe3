import { businessLiveView } from './business-live';
import { dashboardView } from './dashboard';
import { incidentCenterUi, openDialog } from './incident-center';
import { controlCenterView, leaveControlCenter, type Row, openControlCenterBranch } from './control-center';
type Lang = 'th' | 'en';
type Role = 'admin' | 'support' | 'owner' | 'manager';
type User = { id: string; email: string; display_name: string; role: Role; tenant_id: string | null; monitoring?: boolean };
type Branch = {
  id: string;
  name: string;
  pos: { label: string; paired_at: string; last_seen_at: string | null } | null;
  code_expires_at: string | null;
  report_clock?: { timezone: string | null; day_start: string | null } | null;
  modules: Record<ModuleKey, boolean>;
};
type ModuleKey = 'qr_ordering' | 'menu_editing' | 'reports';
const MODULE_KEYS: ModuleKey[] = ['qr_ordering', 'menu_editing', 'reports'];
type Shop = { id: string; name: string; created_at: string; branches: Branch[] };
type PortalAccount = {
  id: string; email: string; username: string | null; display_name: string; role: Role; shop: string | null; tenant_id: string | null; branch_ids: string[];
  active: boolean; disabled_at: string | null;
};
type AuditEntry = { created_at: string; action: string; actor: string | null; shop: string | null; branch: string | null; detail: Record<string, unknown> };

const TEXT = {
  th: {
    login: 'ที่อยู่อีเมล หรือ ชื่อผู้ใช้', showPassword: 'แสดงรหัสผ่าน', hidePassword: 'ซ่อนรหัสผ่าน',
    username: 'ชื่อผู้ใช้ (ไม่บังคับ)', setUsername: 'ตั้งชื่อผู้ใช้',
    usernamePrompt: 'ชื่อผู้ใช้ของ {email} (a-z, 0-9, . _ - ยาว 3-32 ตัว) เว้นว่างเพื่อลบ', forgotPassword: 'ลืมรหัสผ่าน?', forgotHint: 'ติดต่อผู้ดูแลระบบเพื่อขอลิงก์ตั้งรหัสผ่านใหม่',
    title: 'FloCafe Portal', email: 'อีเมล', password: 'รหัสผ่าน', signIn: 'เข้าสู่ระบบ', signOut: 'ออกจากระบบ',
    setPassword: 'ตั้งรหัสผ่าน', newPassword: 'รหัสผ่านใหม่ (อย่างน้อย 10 ตัว)', confirmPassword: 'ยืนยันรหัสผ่าน',
    passwordMismatch: 'รหัสผ่านไม่ตรงกัน', shops: 'ร้านและสาขา', users: 'บัญชีผู้ใช้', audit: 'ประวัติการใช้งาน',
    liveOrders: 'ออเดอร์ปัจจุบัน', liveKitchen: 'ครัว', salesReports: 'รายงานยอดขาย', events: 'ศูนย์เหตุการณ์', incidents: 'ศูนย์ปัญหา', notifications: 'แจ้งเตือน',
    notice_pos_offline: 'POS ขาดการติดต่อในช่วงเปิดร้าน', notice_qr_ack_delay: 'ร้านยังไม่ได้รับออเดอร์ QR',
    notice_qr_retry_exceeded: 'ส่งออเดอร์ QR ไม่สำเร็จหลายครั้ง', notice_printer_errors: 'เครื่องพิมพ์มีปัญหา',
    notice_sync_delay: 'ข้อมูลยังซิงก์ไม่ครบ', notice_kitchen_overdue: 'รายการอาหารล่าช้า',
    'notice_bill.refunded': 'คืนเงินแล้ว',
    noNotifications: 'ไม่มีรายการแจ้งเตือน',
    error_assignment_unavailable: 'เปลี่ยนผู้รับผิดชอบไม่ได้ กรุณาเปิดรายการใหม่', error_range_invalid: 'ช่วงเวลาไม่ถูกต้อง',
    manageBranch: 'จัดการสาขา', assignBranches: 'กำหนดสาขาที่เข้าถึงได้', error_user_not_found: 'ไม่พบบัญชีผู้จัดการสาขา',
    newShop: 'เพิ่มร้านใหม่', shopName: 'ชื่อร้าน', branchName: 'ชื่อสาขา', create: 'สร้าง', addBranch: 'เพิ่มสาขา',
    posNone: 'ยังไม่จับคู่ POS', posOnline: 'POS ออนไลน์', posLastSeen: 'POS ติดต่อล่าสุด {time}', posNever: 'POS จับคู่แล้ว ยังไม่เคยติดต่อ',
    issueCode: 'ออกรหัสจับคู่', newCode: 'ออกรหัสใหม่ (เปลี่ยนเครื่อง POS)', revokePos: 'ยกเลิก POS',
    deleteShop: 'ลบร้าน', deleteShopPrompt: 'ลบร้าน {shop} พร้อมทุกสาขา เมนู โต๊ะ ออเดอร์ และบัญชีพนักงานของร้าน? ลบแล้วกู้คืนไม่ได้\nพิมพ์ชื่อร้านเพื่อยืนยัน', deleteShopMismatch: 'ชื่อร้านไม่ตรง ยังไม่ได้ลบ',
    codeTitle: 'รหัสจับคู่สำหรับ {branch}', codeHint: 'ใช้ได้ครั้งเดียว หมดอายุ {time} กรอกที่ POS: ตั้งค่า > Cloud QR Ordering',
    codePending: 'มีรหัสที่ยังไม่ใช้ หมดอายุ {time}', close: 'ปิด', copy: 'คัดลอก', copied: 'คัดลอกแล้ว',
    newUser: 'เพิ่มบัญชี', displayName: 'ชื่อที่แสดง', role: 'บทบาท', roleOwner: 'เจ้าของร้าน', roleAdmin: 'ผู้ดูแลระบบ', roleSupport: 'ฝ่ายสนับสนุนเทคนิค', roleManager: 'ผู้จัดการสาขา',
    monitor: 'ศูนย์ควบคุม', revokePrompt: 'ยกเลิก POS ของ {branch}? เครื่องนี้จะรับออเดอร์ QR ไม่ได้จนกว่าจะจับคู่ใหม่\nพิมพ์ชื่อสาขาเพื่อยืนยัน', revokeMismatch: 'ชื่อสาขาไม่ตรง ยังไม่ได้ยกเลิก',
    replaceConfirm: '{branch} มี POS ที่จับคู่อยู่แล้ว รหัสใหม่จะใช้แทนเครื่องเดิมเมื่อกรอกที่เครื่องใหม่ ดำเนินการต่อ?', noAccess: 'บัญชีนี้ยังไม่มีหน้าที่ใช้งานได้ ติดต่อผู้ดูแลระบบ',
    shop: 'ร้าน', chooseShop: 'เลือกร้าน', inviteTitle: 'ลิงก์ตั้งรหัสผ่านสำหรับ {email}',
    inviteHint: 'ส่งลิงก์นี้ให้เจ้าของบัญชีทางช่องทางส่วนตัว ใช้ได้ครั้งเดียวภายใน 7 วัน', resendInvite: 'สร้างลิงก์ใหม่',
    disable: 'ปิดใช้งาน', enable: 'เปิดใช้งาน', statusActive: 'ใช้งานอยู่', statusInvited: 'รอตั้งรหัสผ่าน', statusDisabled: 'ปิดใช้งาน',
    when: 'เวลา', actor: 'ผู้ทำ', action: 'การกระทำ', branches: 'สาขา', yourShop: 'ร้านของคุณ', noShops: 'ยังไม่มีร้าน',
    module_qr_ordering: 'สั่งอาหารผ่าน QR', module_menu_editing: 'แก้เมนูจากเว็บ', module_reports: 'รายงานเจ้าของร้าน',
    modules: 'โมดูล', moduleOff: 'ปิด', moduleConfirmOff: 'ปิด "{module}" ของ {branch}?', noReportBranches: 'ยังไม่มีสาขาที่เปิดโมดูลรายงาน ติดต่อผู้ดูแลระบบ', error_module_disabled: 'สาขานี้ปิดโมดูลนี้อยู่',
    manageMenu: 'จัดการเมนู', dashboard: 'สรุปผู้บริหาร', myShop: 'เมนูและราคา', ownerArea: 'ระบบจัดการร้าน', back: 'กลับ',
    menuHint: 'แก้ราคาหรือรูปแล้ว POS ของสาขาจะรับไปใช้เองเมื่อออนไลน์ (ภายในประมาณ 1 นาที) ลูกค้า QR เห็นค่าใหม่หลัง POS รับแล้ว',
    menuEmpty: 'สาขานี้ยังไม่ได้เผยแพร่เมนูจาก POS', price: 'ราคา (บาท)', save: 'บันทึก', changePhoto: 'เปลี่ยนรูป', noPhoto: 'ไม่มีรูป',
    changes: 'รายการเปลี่ยนแปลง', pending: 'รอ POS รับ', applied: 'POS ใช้แล้ว', conflict: 'ชนกับ POS', kept_pos: 'ใช้ค่าจาก POS',
    cancelled: 'ยกเลิกแล้ว', failed: 'POS ใช้ไม่ได้', fieldPrice: 'ราคา', fieldImage: 'รูป',
    conflictHint: 'พนักงานแก้ค่านี้ที่ POS แล้ว (ตอนนี้ POS เป็น {pos}) เลือกว่าจะใช้ค่าไหน',
    keepWeb: 'ใช้ค่าจากเว็บ', keepPos: 'ใช้ค่าจาก POS', cancel: 'ยกเลิก', saved: 'ส่งไป POS แล้ว', unchanged: 'ค่าเท่าเดิม ไม่ต้องส่ง',
    photoTooLarge: 'ย่อรูปให้เล็กพอไม่ได้ ลองรูปอื่น', error_image_invalid: 'ไฟล์รูปไม่ถูกต้อง ใช้ JPG, PNG หรือ WebP',
    error_item_not_found: 'ไม่พบเมนูนี้แล้ว โหลดหน้าใหม่', error_change_not_found: 'รายการนี้เปลี่ยนสถานะไปแล้ว โหลดหน้าใหม่',
    error_branch_not_found: 'ไม่พบสาขา',
    error_invalid_credentials: 'อีเมล ชื่อผู้ใช้ หรือรหัสผ่านไม่ถูกต้อง', error_too_many_attempts: 'ลองหลายครั้งเกินไป รอ 15 นาที',
    error_invite_invalid: 'ลิงก์นี้ใช้ไม่ได้แล้ว ขอลิงก์ใหม่จากผู้ดูแล', error_password_too_short: 'รหัสผ่านต้องมีอย่างน้อย 10 ตัว',
    error_confirm_name_mismatch: 'ชื่อไม่ตรง ยังไม่ได้ทำรายการ', error_shop_exists: 'มีร้านชื่อนี้แล้ว', error_email_exists: 'มีบัญชีอีเมลนี้แล้ว', error_email_invalid: 'อีเมลไม่ถูกต้อง', error_username_invalid: 'ชื่อผู้ใช้ใช้ได้เฉพาะ a-z, 0-9, . _ - ยาว 3-32 ตัว', error_username_exists: 'มีชื่อผู้ใช้นี้แล้ว',
    error_shop_required: 'เลือกร้านของบัญชี', error_pos_not_paired: 'สาขานี้ยังไม่มี POS', error_cannot_disable_self: 'ปิดบัญชีตัวเองไม่ได้',
    error_signed_out: 'หมดเวลาเข้าสู่ระบบ เข้าสู่ระบบใหม่', error_generic: 'ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง',
  },
  en: {
    login: 'Email or username', showPassword: 'Show password', hidePassword: 'Hide password',
    username: 'Username (optional)', setUsername: 'Set username',
    usernamePrompt: 'Username for {email} (a-z, 0-9, . _ -, 3-32 characters). Leave empty to remove.', forgotPassword: 'Forgot password?', forgotHint: 'Ask the administrator for a new password link.',
    title: 'FloCafe Portal', email: 'Email', password: 'Password', signIn: 'Sign in', signOut: 'Sign out',
    setPassword: 'Set password', newPassword: 'New password (at least 10 characters)', confirmPassword: 'Confirm password',
    passwordMismatch: 'The passwords do not match', shops: 'Shops and branches', users: 'Accounts', audit: 'Activity',
    liveOrders: 'Live orders', liveKitchen: 'Kitchen', salesReports: 'Sales reports', events: 'Event Center', incidents: 'Incident Center', notifications: 'Notifications',
    notice_pos_offline: 'POS lost contact during opening hours', notice_qr_ack_delay: 'QR order still awaiting receipt',
    notice_qr_retry_exceeded: 'Repeated QR order delivery failures', notice_printer_errors: 'Printer needs attention',
    notice_sync_delay: 'Data is still waiting to sync', notice_kitchen_overdue: 'Kitchen items are overdue',
    'notice_bill.refunded': 'Refund issued',
    noNotifications: 'No notifications',
    error_assignment_unavailable: 'Assignment unavailable. Reopen the incident to see the latest status.', error_range_invalid: 'Invalid time range',
    manageBranch: 'Manage branch', assignBranches: 'Assign branches', error_user_not_found: 'Branch manager account not found',
    newShop: 'Add a shop', shopName: 'Shop name', branchName: 'Branch name', create: 'Create', addBranch: 'Add branch',
    posNone: 'No POS paired', posOnline: 'POS online', posLastSeen: 'POS last seen {time}', posNever: 'POS paired, not seen yet',
    issueCode: 'Issue pairing code', newCode: 'New code (replace POS)', revokePos: 'Revoke POS',
    deleteShop: 'Delete shop', deleteShopPrompt: 'Delete {shop} with every branch, menu, table, order and staff account? This cannot be undone.\nType the shop name to confirm.', deleteShopMismatch: 'The shop name does not match. Nothing was deleted.',
    codeTitle: 'Pairing code for {branch}', codeHint: 'One use, expires {time}. Enter it on the POS: Settings > Cloud QR Ordering.',
    codePending: 'Unused code expires {time}', close: 'Close', copy: 'Copy', copied: 'Copied',
    newUser: 'Add account', displayName: 'Display name', role: 'Role', roleOwner: 'Shop owner', roleAdmin: 'Administrator', roleSupport: 'Technical support', roleManager: 'Branch manager',
    monitor: 'Control Center', revokePrompt: 'Revoke the POS of {branch}? It stops receiving QR orders until it is paired again.\nType the branch name to confirm.', revokeMismatch: 'The branch name does not match. Nothing was revoked.',
    replaceConfirm: '{branch} already has a paired POS. The new code replaces it once entered on the new device. Continue?', noAccess: 'This account has no pages yet. Contact your administrator.',
    shop: 'Shop', chooseShop: 'Choose a shop', inviteTitle: 'Password link for {email}',
    inviteHint: 'Send this link privately to the account holder. It works once within 7 days.', resendInvite: 'New link',
    disable: 'Disable', enable: 'Enable', statusActive: 'Active', statusInvited: 'Invited', statusDisabled: 'Disabled',
    when: 'Time', actor: 'By', action: 'Action', branches: 'Branches', yourShop: 'Your shop', noShops: 'No shops yet',
    module_qr_ordering: 'QR ordering', module_menu_editing: 'Web menu editing', module_reports: 'Owner reports',
    modules: 'Modules', moduleOff: 'off', moduleConfirmOff: 'Turn off "{module}" for {branch}?', noReportBranches: 'No branch has the reports module on. Contact your administrator.', error_module_disabled: 'This module is turned off for this branch',
    manageMenu: 'Manage menu', dashboard: 'Executive summary', myShop: 'Menu and prices', ownerArea: 'Shop management', back: 'Back',
    menuHint: 'Change a price or photo and the branch POS applies it when online (about a minute). QR guests see the new value after the POS applies it.',
    menuEmpty: 'This branch has not published its menu from the POS yet', price: 'Price (THB)', save: 'Save', changePhoto: 'Change photo', noPhoto: 'No photo',
    changes: 'Changes', pending: 'Waiting for POS', applied: 'Applied by POS', conflict: 'Conflicts with POS', kept_pos: 'Kept POS value',
    cancelled: 'Cancelled', failed: 'POS could not apply', fieldPrice: 'Price', fieldImage: 'Photo',
    conflictHint: 'Staff changed this on the POS (the POS now has {pos}). Choose which value to keep.',
    keepWeb: 'Use web value', keepPos: 'Keep POS value', cancel: 'Cancel', saved: 'Sent to the POS', unchanged: 'Same value, nothing sent',
    photoTooLarge: 'Could not make this photo small enough. Try another.', error_image_invalid: 'Use a JPG, PNG or WebP image',
    error_item_not_found: 'This item is gone. Reload the page.', error_change_not_found: 'This change already moved on. Reload the page.',
    error_branch_not_found: 'Branch not found',
    error_invalid_credentials: 'Wrong email, username, or password', error_too_many_attempts: 'Too many attempts. Wait 15 minutes.',
    error_invite_invalid: 'This link no longer works. Ask the administrator for a new one.', error_password_too_short: 'Use at least 10 characters',
    error_confirm_name_mismatch: 'The name does not match. Nothing was changed.', error_shop_exists: 'A shop with this name exists', error_email_exists: 'An account with this email exists', error_email_invalid: 'Enter a valid email', error_username_invalid: 'Use 3-32 characters: a-z, 0-9, . _ -', error_username_exists: 'This username is taken',
    error_shop_required: 'Choose the account’s shop', error_pos_not_paired: 'This branch has no POS', error_cannot_disable_self: 'You cannot disable yourself',
    error_signed_out: 'Your session ended. Sign in again.', error_generic: 'That did not work. Try again.',
  },
} as const;
type Key = keyof typeof TEXT.th;

let lang: Lang = localStorage.getItem('flo-portal-lang') === 'en' ? 'en' : 'th';
const tr = (key: Key, vars: Record<string, string> = {}) =>
  TEXT[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
const errorText = (code: string) => (`error_${code}` in TEXT.th ? tr(`error_${code}` as Key) : tr('error_generic'));
const when = (iso: string) =>
  new Intl.DateTimeFormat(lang === 'th' ? 'th-TH' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' }).format(new Date(iso));

type Child = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2), value as EventListener);
    else if (name === 'class') node.className = String(value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

class ApiError extends Error {
  constructor(public code: string) {
    super(code);
  }
}
async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/v1/portal${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: { 'x-flo-portal': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(typeof data.code === 'string' ? data.code : 'generic');
  return data as T;
}

const root = document.getElementById('app')!;
let current: User | null = null;
let tab: 'monitor' | 'events' | 'incidents' | 'shops' | 'users' | 'audit' = 'monitor';
let ownerTab: 'dashboard' | 'myShop' | 'notifications' | 'salesReports' | 'liveOrders' | 'liveKitchen' = 'dashboard';

function field(label: string, input: HTMLInputElement | HTMLSelectElement) {
  return h('label', { class: 'field' }, h('span', {}, label), input);
}
function errorLine() {
  return h('p', { class: 'error', role: 'alert' });
}
function showError(line: HTMLElement, error: unknown) {
  line.textContent = errorText(error instanceof ApiError ? error.code : 'generic');
  if (error instanceof ApiError && error.code === 'signed_out') setTimeout(() => void start(), 1500);
}
function copyBox(value: string) {
  const input = h('input', { readonly: true, value, class: 'copy-value' });
  const button = h('button', { type: 'button', class: 'secondary', onclick: async () => {
    await navigator.clipboard.writeText(value).catch(() => input.select());
    button.textContent = tr('copied');
  } }, tr('copy'));
  return h('div', { class: 'copy' }, input, button);
}
function dialog(title: string, ...content: Child[]) {
  const box = h('dialog', { class: 'dialog' }, h('h3', {}, title), ...content,
    h('button', { type: 'button', onclick: () => { box.close(); box.remove(); } }, tr('close')));
  document.body.append(box);
  box.showModal();
}

function header(nav?: HTMLElement) {
  return h('header', { class: 'top' },
    h('strong', {}, tr('title')), nav,
    h('div', { class: 'top-actions' },
      h('button', { type: 'button', class: 'link', onclick: () => {
        lang = lang === 'th' ? 'en' : 'th';
        localStorage.setItem('flo-portal-lang', lang);
        document.documentElement.lang = lang;
        render();
      } }, lang === 'th' ? 'English' : 'ไทย'),
      current && h('span', { class: 'muted' }, current.display_name),
      current && h('button', { type: 'button', class: 'secondary', onclick: async () => {
        await api('/logout', {}).catch(() => {});
        current = null;
        render();
      } }, tr('signOut'))));
}

function eyeIcon(open: boolean) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const paths = open
    ? ['M1.5 12S5.5 4.5 12 4.5 22.5 12 22.5 12 18.5 19.5 12 19.5 1.5 12 1.5 12Z', 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z']
    : ['M3 3l18 18', 'M10.6 5.1A10 10 0 0 1 12 4.5c6.5 0 10.5 7.5 10.5 7.5a17 17 0 0 1-3 3.9M6.6 6.6A17 17 0 0 0 1.5 12S5.5 19.5 12 19.5a9.6 9.6 0 0 0 5.4-1.6', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'];
  for (const d of paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function loginView() {
  const login = h('input', { type: 'text', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: tr('login') });
  const password = h('input', { type: 'password', required: true, autocomplete: 'current-password', placeholder: tr('password') });
  const error = errorLine();
  const hint = h('p', { class: 'muted small', role: 'status' });
  const eye = h('button', { type: 'button', class: 'eye', 'aria-label': tr('showPassword'), onclick: () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    eye.setAttribute('aria-label', tr(show ? 'hidePassword' : 'showPassword'));
    eye.replaceChildren(eyeIcon(!show));
  } }, eyeIcon(true));
  return h('form', { class: 'login-card', onsubmit: async (event: Event) => {
    event.preventDefault();
    error.textContent = '';
    try {
      current = (await api<{ user: User }>('/login', { email: login.value, password: password.value })).user;
      render();
    } catch (failure) {
      showError(error, failure);
    }
  } },
  h('h2', { class: 'login-head' }, tr('signIn')),
  h('div', { class: 'login-body' },
    field(`${tr('login')} *`, login),
    h('label', { class: 'field' }, h('span', {}, `${tr('password')} *`), h('div', { class: 'password-box' }, password, eye)),
    hint, error),
  h('div', { class: 'login-foot' },
    h('button', { type: 'button', class: 'link', onclick: () => { hint.textContent = tr('forgotHint'); } }, tr('forgotPassword')),
    h('button', { type: 'submit', class: 'login-submit' }, tr('signIn'))));
}

function inviteView(token: string) {
  const password = h('input', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' });
  const confirm = h('input', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' });
  const error = errorLine();
  return h('form', { class: 'card narrow', onsubmit: async (event: Event) => {
    event.preventDefault();
    if (password.value !== confirm.value) {
      error.textContent = tr('passwordMismatch');
      return;
    }
    try {
      current = (await api<{ user: User }>('/invite/accept', { token, password: password.value })).user;
      history.replaceState(null, '', location.pathname);
      render();
    } catch (failure) {
      showError(error, failure);
    }
  } }, h('h2', {}, tr('setPassword')), field(tr('newPassword'), password), field(tr('confirmPassword'), confirm), error,
  h('button', { type: 'submit' }, tr('setPassword')));
}

function posStatus(branch: Branch) {
  if (!branch.pos) return h('span', { class: 'badge' }, tr('posNone'));
  const seen = branch.pos.last_seen_at;
  if (!seen) return h('span', { class: 'badge warn' }, tr('posNever'));
  const online = Date.now() - new Date(seen).getTime() < 3 * 60_000;
  return h('span', { class: online ? 'badge ok' : 'badge warn' }, online ? tr('posOnline') : tr('posLastSeen', { time: when(seen) }));
}

async function issuePairingCode(shopName: string, branch: { id: string; name: string }, hasPos: boolean, error: HTMLElement) {
  const label = `${shopName} · ${branch.name}`;
  if (hasPos && !confirm(tr('replaceConfirm', { branch: label }))) return;
  try {
    const code = await api<{ code: string; expires_at: string }>(`/admin/branches/${branch.id}/pairing-code`, {});
    dialog(tr('codeTitle', { branch: label }), h('p', { class: 'code' }, code.code), h('p', { class: 'muted' }, tr('codeHint', { time: when(code.expires_at) })));
  } catch (failure) {
    showError(error, failure);
  }
}

async function revokeBranchPos(shopName: string, branch: { id: string; name: string }, error: HTMLElement) {
  const typed = prompt(tr('revokePrompt', { branch: `${shopName} · ${branch.name}` }));
  if (typed === null) return false;
  if (typed.trim() !== branch.name) {
    error.textContent = tr('revokeMismatch');
    return false;
  }
  try {
    await api(`/admin/branches/${branch.id}/revoke-pos`, { confirm_name: typed.trim() });
    return true;
  } catch (failure) {
    showError(error, failure);
    return false;
  }
}

function monitorContext(actionError: HTMLElement) {
  return {
    h, api, lang,
    canReadMonitoring: current?.monitoring !== false,
    canManagePos: current?.role === 'admin' || current?.role === 'support',
    canEditSettings: current?.role === 'admin',
    userId: current?.id,
    canManageIncidents: current?.role === 'admin' || current?.role === 'support',
    issueCode: (row: Row) => issuePairingCode(row.tenant_name, { id: row.branch_id, name: row.branch_name }, !!row.installation_id, actionError),
    revokePos: async (row: Row) => { await revokeBranchPos(row.tenant_name, { id: row.branch_id, name: row.branch_name }, actionError); },
    showError,
  };
}

async function monitorView(container: HTMLElement) {
  const actionError = errorLine();
  container.before(actionError);
  await controlCenterView(container, {
    ...monitorContext(actionError),
    openShops: current?.role === 'admin' ? () => { tab = 'shops'; render(); } : undefined,
  });
}

async function operationalView(container: HTMLElement, full: 'events' | 'incidents') {
  container.className = 'cc-dashboard cc-management cc-operational';
  const kit = incidentCenterUi({
    h, api, lang, when, userId: current?.id, full, canManage: true, canEditRules: false, showError,
    since: (iso) => iso ? when(iso) : '—',
    openBranch: (branchId, title) => {
      void openControlCenterBranch(monitorContext(errorLine()), branchId, title);
    },
  });
  await kit.mountFull(container);
}

async function businessNotices(branch = '') {
  const query = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const { notifications } = await api<{
    notifications: { kind: string; branch_name: string; occurred_at: string }[];
  }>(`/owner/notifications${query}`);
  return notifications;
}

function businessNoticeList(notifications: Awaited<ReturnType<typeof businessNotices>>) {
  return notifications.length ? h('ul', { class: 'cc-list' }, ...notifications.map((item) => {
    const key = `notice_${item.kind}` as Key;
    return h('li', {}, h('strong', {}, tr(key)), h('time', { datetime: item.occurred_at, class: 'muted small' }, when(item.occurred_at)),
      h('span', { class: 'cc-wide muted' }, item.branch_name));
  })) : h('p', { class: 'muted' }, tr('noNotifications'));
}

async function ownerNotifications(container: HTMLElement) {
  const notifications = await businessNotices();
  container.replaceChildren(h('section', { class: 'card' }, h('h2', {}, tr('notifications')), businessNoticeList(notifications)));
}

function branchRow(branch: Branch) {
  return h('li', { class: 'branch' }, h('div', {}, h('strong', {}, branch.name), ' ', posStatus(branch),
    branch.code_expires_at && h('span', { class: 'muted small' }, ' ', tr('codePending', { time: when(branch.code_expires_at) })),
    h('div', { class: 'modules', 'aria-label': tr('modules') }, ...MODULE_KEYS.map((key) =>
      h('span', { class: branch.modules?.[key] === false ? 'badge' : 'badge ok' },
        tr(`module_${key}`), branch.modules?.[key] === false ? ` · ${tr('moduleOff')}` : '')))));
}

function branchMenu(row: Row, refresh: () => void) {
  const label = `${row.tenant_name} · ${row.branch_name}`;
  return h('button', { type: 'button', class: 'secondary', 'aria-label': `${tr('manageBranch')} · ${label}`, onclick: () => {
    const { box, body } = openDialog(h, lang, label, 'cc-detail');
    const error = errorLine();
    const context = monitorContext(error);
    const branchName = h('input', { required: true, maxlength: 100 });
    const add = h('form', { class: 'inline', onsubmit: async (event: Event) => {
      event.preventDefault();
      try {
        await api(`/admin/shops/${row.tenant_id}/branches`, { name: branchName.value });
        box.close();
        refresh();
      } catch (failure) { showError(error, failure); }
    } }, field(tr('branchName'), branchName), h('button', { type: 'submit', class: 'secondary' }, tr('addBranch')));
    const remove = async () => {
      const typed = prompt(tr('deleteShopPrompt', { shop: row.tenant_name }));
      if (typed === null) return;
      if (typed.trim() !== row.tenant_name) {
        error.textContent = tr('deleteShopMismatch');
        return;
      }
      try {
        await api(`/admin/shops/${row.tenant_id}/delete`, { confirm_name: typed.trim() });
        box.close();
        refresh();
      } catch (failure) { showError(error, failure); }
    };
    const modules = MODULE_KEYS.map((key) => {
      const name = tr(`module_${key}`);
      const input = h('input', { type: 'checkbox', checked: row.modules?.[key] !== false });
      input.addEventListener('change', async () => {
        const enabled = input.checked;
        if (!enabled && !confirm(tr('moduleConfirmOff', { module: name, branch: label }))) {
          input.checked = true;
          return;
        }
        input.disabled = true;
        try {
          await api(`/admin/branches/${row.branch_id}/modules`, { module: key, enabled });
          refresh();
        } catch (failure) {
          input.checked = !enabled;
          showError(error, failure);
        } finally { input.disabled = false; }
      });
      return h('label', { class: 'module-toggle' }, input, name);
    });
    body.append(h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'secondary', onclick: async () => { await context.issueCode(row); refresh(); } }, row.installation_id ? tr('newCode') : tr('issueCode')),
      row.installation_id && h('button', { type: 'button', class: 'danger', onclick: async () => { if (await revokeBranchPos(row.tenant_name, { id: row.branch_id, name: row.branch_name }, error)) { box.close(); refresh(); } } }, tr('revokePos')),
      h('button', { type: 'button', class: 'danger', onclick: remove }, tr('deleteShop'))),
      h('div', { class: 'modules', 'aria-label': tr('modules') }, ...modules), add, error);
  } }, '⋯');
}

async function shopsView(container: HTMLElement) {
  const slot = h('div', { class: 'cc-dashboard cc-management' });
  const error = errorLine();
  const shopName = h('input', { required: true, maxlength: 100 });
  const branchName = h('input', { required: true, maxlength: 100 });
  const create = h('form', { class: 'inline', onsubmit: async (event: Event) => {
    event.preventDefault();
    try {
      await api('/admin/shops', { shop: shopName.value, branch: branchName.value });
      shopName.value = branchName.value = '';
      error.textContent = '';
      loadTable();
    } catch (failure) { showError(error, failure); }
  } }, field(tr('shopName'), shopName), field(tr('branchName'), branchName),
  h('button', { type: 'submit' }, tr('create')), error);
  container.replaceChildren(h('details', { class: 'card' }, h('summary', {}, tr('newShop')), create), slot);
  function loadTable() {
    return controlCenterView(slot, { ...monitorContext(error), management: { title: tr('shops'), menu: branchMenu } });
  }
  await loadTable();
}

const roleLabel = (role: Role) =>
  tr(role === 'admin' ? 'roleAdmin' : role === 'support' ? 'roleSupport' : role === 'manager' ? 'roleManager' : 'roleOwner');

async function usersView(container: HTMLElement) {
  const [{ users }, { shops }] = await Promise.all([
    api<{ users: PortalAccount[] }>('/admin/users'),
    api<{ shops: Shop[] }>('/admin/shops'),
  ]);
  const refresh = () => void usersView(container);
  const inviteDialog = (email: string, url: string) =>
    dialog(tr('inviteTitle', { email }), copyBox(url), h('p', { class: 'muted' }, tr('inviteHint')));
  const email = h('input', { type: 'email', required: true, maxlength: 200 });
  const name = h('input', { required: true, maxlength: 100 });
  const username = h('input', { maxlength: 32, autocapitalize: 'none', spellcheck: 'false' });
  const role = h('select', {}, h('option', { value: 'owner' }, tr('roleOwner')), h('option', { value: 'manager' }, tr('roleManager')), h('option', { value: 'support' }, tr('roleSupport')), h('option', { value: 'admin' }, tr('roleAdmin')));
  const shop = h('select', {}, h('option', { value: '' }, tr('chooseShop')),
    ...shops.map((entry) => h('option', { value: entry.id }, entry.name)));
  role.addEventListener('change', () => { shop.disabled = role.value !== 'owner' && role.value !== 'manager'; });
  const error = errorLine();
  const create = h('form', { class: 'card inline', onsubmit: async (event: Event) => {
    event.preventDefault();
    try {
      const created = await api<{ invite_url: string }>('/admin/users', {
        email: email.value, display_name: name.value, role: role.value,
        ...(username.value.trim() ? { username: username.value.trim() } : {}),
        ...(!shop.disabled && shop.value ? { tenant_id: shop.value } : {}),
      });
      inviteDialog(email.value, created.invite_url);
      refresh();
    } catch (failure) {
      showError(error, failure);
    }
  } }, h('h3', {}, tr('newUser')), field(tr('email'), email), field(tr('username'), username), field(tr('displayName'), name), field(tr('role'), role),
  field(tr('shop'), shop), h('button', { type: 'submit' }, tr('create')), error);

  function assignBranches(user: PortalAccount) {
    const branches = shops.find((entry) => entry.id === user.tenant_id)?.branches ?? [];
    const { box, body } = openDialog(h, lang, tr('assignBranches'), 'cc-detail cc-drawer');
    const error = errorLine();
    const assigned = new Set(user.branch_ids);
    const options = branches.map((branch) => ({
      id: branch.id,
      input: h('input', { type: 'checkbox', checked: assigned.has(branch.id) }),
    }));
    const save = h('button', { type: 'submit' }, tr('save'));
    body.append(h('p', {}, `${user.display_name} · ${user.shop ?? ''}`),
      h('form', { onsubmit: async (event: Event) => {
        event.preventDefault();
        save.disabled = true;
        try {
          await api(`/admin/users/${user.id}/branches`, { branch_ids: options.filter(({ input }) => input.checked).map(({ id }) => id) });
          box.close();
          refresh();
        } catch (failure) { showError(error, failure); }
        finally { save.disabled = false; }
      } }, h('div', { class: 'cc-assignment-list' }, ...options.map(({ input }, index) =>
        h('label', { class: 'module-toggle' }, input, branches[index].name))), save, error));
  }

  const rows = users.map((user) => {
    const rowError = errorLine();
    const status = user.disabled_at ? tr('statusDisabled') : user.active ? tr('statusActive') : tr('statusInvited');
    return h('tr', {},
      h('td', {}, user.display_name, h('div', { class: 'muted small' }, user.username ? `${user.email} · ${user.username}` : user.email)),
      h('td', {}, roleLabel(user.role), user.shop ? ` · ${user.shop}` : ''),
      h('td', {}, status),
      h('td', { class: 'actions' },
        user.role === 'manager' && h('button', { type: 'button', class: 'secondary', onclick: () => assignBranches(user) }, tr('assignBranches')),
        !user.disabled_at && h('button', { type: 'button', class: 'secondary', onclick: async () => {
          try {
            inviteDialog(user.email, (await api<{ invite_url: string }>(`/admin/users/${user.id}/invite`, {})).invite_url);
          } catch (failure) {
            showError(rowError, failure);
          }
        } }, tr('resendInvite')),
        h('button', { type: 'button', class: 'secondary', onclick: async () => {
          const next = prompt(tr('usernamePrompt', { email: user.email }), user.username ?? '');
          if (next === null) return;
          try {
            await api(`/admin/users/${user.id}/username`, { username: next.trim() });
            refresh();
          } catch (failure) {
            showError(rowError, failure);
          }
        } }, tr('setUsername')),
        user.id !== current?.id && h('button', { type: 'button', class: user.disabled_at ? 'secondary' : 'danger', onclick: async () => {
          try {
            await api(`/admin/users/${user.id}/disabled`, { disabled: !user.disabled_at });
            refresh();
          } catch (failure) {
            showError(rowError, failure);
          }
        } }, user.disabled_at ? tr('enable') : tr('disable')), rowError));
  });
  container.replaceChildren(create, h('section', { class: 'card' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, tr('displayName')), h('th', {}, tr('role')), h('th', {}, ''), h('th', {}, ''))),
    h('tbody', {}, ...rows))));
}

async function auditView(container: HTMLElement) {
  const { entries } = await api<{ entries: AuditEntry[] }>('/admin/audit');
  container.replaceChildren(h('section', { class: 'card' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, tr('when')), h('th', {}, tr('actor')), h('th', {}, tr('action')), h('th', {}, tr('shop')))),
    h('tbody', {}, ...entries.map((entry) => h('tr', {},
      h('td', {}, when(entry.created_at)), h('td', {}, entry.actor ?? '-'),
      h('td', {}, entry.action, entry.detail.email ? ` · ${String(entry.detail.email)}` : ''),
      h('td', {}, [entry.shop, entry.branch].filter(Boolean).join(' · ') || '-')))))));
}

async function ownerView(container: HTMLElement) {
  const { shop } = await api<{ shop: Shop }>('/owner/shop');
  container.replaceChildren(h('section', { class: 'card' },
    h('p', { class: 'muted' }, tr('yourShop')), h('h2', {}, shop.name), h('h3', {}, tr('branches')),
    h('ul', { class: 'branches' }, ...shop.branches.map((branch) => {
      const row = branchRow(branch);
      if (branch.modules?.menu_editing !== false)
        row.append(h('button', { type: 'button', class: 'secondary', onclick: () => void menuView(container, shop, branch) }, tr('manageMenu')));
      return row;
    }))));
}

async function ownerDashboard(container: HTMLElement, reportMode = false) {
  const { shop } = await api<{ shop: Shop }>('/owner/shop');
  const branches = shop.branches.filter((branch) => branch.modules?.reports !== false);
  if (!branches.length) {
    container.replaceChildren(h('section', { class: 'card' }, h('p', {}, tr('noReportBranches'))));
    return;
  }
  await dashboardView(container, { h, api, lang, branches, canSetTarget: current?.role === 'owner', reportMode, showError,
    recent: current?.monitoring === false ? undefined : async (branch) => businessNoticeList((await businessNotices(branch)).slice(0, 5)),
  });
}

type MenuItem = { id: string; name: string; category: string | null; price_satang: number; image: string | null };
type MenuChange = {
  id: string; menu_item_id: string; field: 'price' | 'image'; base_value: string | null; new_value: string;
  status: 'pending' | 'applied' | 'conflict' | 'kept_pos' | 'cancelled' | 'failed'; pos_value: string | null;
  created_at: string; item_name: string;
};
const baht = (satang: number) =>
  (satang / 100).toLocaleString(lang === 'th' ? 'th-TH' : 'en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const imageUrl = (name: string) => `/api/v1/menu-images/${name}`;

/** Re-encodes a photo until it fits the POS limit, shrinking it when quality alone is not enough. */
async function shrinkPhoto(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = reject;
      node.src = url;
    });
    for (const edge of [960, 800, 640, 480, 360]) {
      const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.7, 0.55]) {
        let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
        if (blob?.type !== 'image/webp') blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= 95_000) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          return btoa(binary);
        }
      }
    }
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function changeValue(change: MenuChange, value: string | null): Child {
  if (change.field === 'price') return value === null ? '-' : `฿${baht(Number(value))}`;
  return value ? h('img', { class: 'thumb', src: imageUrl(value), alt: '' }) : tr('noPhoto');
}

async function menuView(container: HTMLElement, shop: Shop, branch: Branch) {
  const { items, changes } = await api<{ items: MenuItem[]; changes: MenuChange[] }>(`/owner/branches/${branch.id}/menu`);
  const top = errorLine();
  const notice = h('p', { class: 'notice', role: 'status' });
  const reload = (message = '') =>
    void menuView(container, shop, branch).then(() => {
      const fresh = container.querySelector('.notice');
      if (fresh) fresh.textContent = message;
    }).catch((failure) => showError(top, failure));
  const open = new Map(changes.filter((c) => c.status === 'pending' || c.status === 'conflict').map((c) => [`${c.menu_item_id}:${c.field}`, c]));
  const send = async (line: HTMLElement, path: string, body: unknown) => {
    line.textContent = '';
    try {
      const result = await api<{ unchanged?: boolean }>(path, body);
      reload(result.unchanged ? tr('unchanged') : tr('saved'));
    } catch (failure) {
      showError(line, failure);
    }
  };

  const changeRows = changes.map((change) => {
    const line = errorLine();
    const tone = change.status === 'applied' ? 'badge ok' : change.status === 'conflict' || change.status === 'failed' ? 'badge warn' : 'badge';
    const posValue = change.field === 'price' && change.pos_value !== null ? `฿${baht(Number(change.pos_value))}` : tr('fieldImage');
    return h('li', { class: 'change' },
      h('div', {}, h('strong', {}, change.item_name), ' · ', change.field === 'price' ? tr('fieldPrice') : tr('fieldImage'), ' ',
        h('span', { class: tone }, tr(change.status)), h('span', { class: 'muted small' }, ' ', when(change.created_at))),
      h('div', { class: 'values' }, changeValue(change, change.base_value), ' → ', changeValue(change, change.new_value)),
      change.status === 'conflict' && h('p', { class: 'small' }, tr('conflictHint', { pos: posValue })),
      change.status === 'conflict' && h('div', { class: 'actions' },
        h('button', { type: 'button', onclick: () => send(line, `/owner/changes/${change.id}/resolve`, { keep: 'web' }) }, tr('keepWeb')),
        h('button', { type: 'button', class: 'secondary', onclick: () => send(line, `/owner/changes/${change.id}/resolve`, { keep: 'pos' }) }, tr('keepPos'))),
      change.status === 'pending' && h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'secondary', onclick: () => send(line, `/owner/changes/${change.id}/cancel`, {}) }, tr('cancel'))),
      line);
  });

  let category: string | null | undefined;
  const itemRows: HTMLElement[] = [];
  for (const item of items) {
    if (item.category !== category) {
      category = item.category;
      itemRows.push(h('h4', { class: 'category' }, category ?? '-'));
    }
    const line = errorLine();
    const price = h('input', {
      type: 'number', min: '0', step: '0.01', inputmode: 'decimal', value: String(item.price_satang / 100),
      class: 'price-input', 'aria-label': `${tr('price')} ${item.name}`,
    });
    const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', class: 'hidden-file' });
    file.addEventListener('change', async () => {
      const picked = file.files?.[0];
      file.value = '';
      if (!picked) return;
      const data = await shrinkPhoto(picked).catch(() => null);
      if (!data) {
        line.textContent = tr('photoTooLarge');
        return;
      }
      await send(line, `/owner/branches/${branch.id}/menu/${item.id}/image`, { data });
    });
    const pendingPrice = open.get(`${item.id}:price`);
    const pendingImage = open.get(`${item.id}:image`);
    itemRows.push(h('div', { class: 'menu-item' },
      item.image ? h('img', { class: 'thumb', src: imageUrl(item.image), alt: '' }) : h('div', { class: 'thumb empty' }, tr('noPhoto')),
      h('div', { class: 'menu-name' }, h('strong', {}, item.name), h('div', { class: 'muted small' }, `฿${baht(item.price_satang)}`),
        pendingPrice && h('span', { class: pendingPrice.status === 'conflict' ? 'badge warn' : 'badge' }, `${tr('fieldPrice')}: ${tr(pendingPrice.status)}`),
        pendingImage && h('span', { class: pendingImage.status === 'conflict' ? 'badge warn' : 'badge' }, `${tr('fieldImage')}: ${tr(pendingImage.status)}`)),
      h('form', { class: 'actions', onsubmit: (event: Event) => {
        event.preventDefault();
        const satang = Math.round(Number(price.value) * 100);
        if (!Number.isFinite(satang) || satang < 0) return;
        void send(line, `/owner/branches/${branch.id}/menu/${item.id}/price`, { price_satang: satang });
      } }, price, h('button', { type: 'submit' }, tr('save')),
        h('button', { type: 'button', class: 'secondary', onclick: () => file.click() }, tr('changePhoto')), file),
      line));
  }

  container.replaceChildren(
    h('button', { type: 'button', class: 'link', onclick: () => void ownerView(container) }, `← ${tr('back')}`),
    h('section', { class: 'card' }, h('h2', {}, `${shop.name} · ${branch.name}`), h('p', { class: 'muted' }, tr('menuHint')), notice, top,
      changeRows.length ? h('div', {}, h('h3', {}, tr('changes')), h('ul', { class: 'changes' }, ...changeRows)) : null),
    h('section', { class: 'card' }, ...(itemRows.length ? itemRows : [h('p', { class: 'muted' }, tr('menuEmpty'))])));
}

function ownerSidebar() {
  const icons = { dashboard: '▤', myShop: '☰', notifications: '♧', salesReports: '▥', liveOrders: '▤', liveKitchen: '▦' } as const;
  const pages = [...(current?.role === 'manager' ? (['dashboard', 'salesReports'] as const) : (['dashboard', 'salesReports', 'myShop'] as const)),
    ...(current?.monitoring !== false ? (['liveOrders', 'liveKitchen', 'notifications'] as const) : [])];
  return h('aside', { class: 'owner-side' },
    h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, 'F'),
      h('span', {}, h('strong', {}, 'FloCafe'), h('small', {}, 'POS'))),
    h('div', { class: 'side-title' }, h('strong', {}, 'Executive Dashboard'), h('span', {}, tr('ownerArea'))),
    h('nav', { class: 'side-nav' }, ...pages.map((name) =>
      h('button', { type: 'button', class: ownerTab === name ? 'side-link active' : 'side-link', 'aria-current': ownerTab === name ? 'page' : undefined,
        onclick: () => { ownerTab = name; render(); } }, h('span', { class: 'side-icon', 'aria-hidden': 'true' }, icons[name]), tr(name)))),
    h('div', { class: 'side-foot' },
      h('span', { class: 'side-user' }, current?.display_name ?? ''),
      h('button', { type: 'button', class: 'side-link', onclick: () => {
        lang = lang === 'th' ? 'en' : 'th';
        localStorage.setItem('flo-portal-lang', lang);
        document.documentElement.lang = lang;
        render();
      } }, lang === 'th' ? 'English' : 'ไทย'),
      h('button', { type: 'button', class: 'side-link', onclick: async () => {
        await api('/logout', {}).catch(() => {});
        current = null;
        render();
      } }, tr('signOut'))));
}

function render() {
  leaveControlCenter();
  const invite = new URLSearchParams(location.hash.slice(1)).get('invite');
  const body = h('div', { class: 'content' });
  root.replaceChildren(header(), body);
  if (invite && !current) return body.append(inviteView(invite));
  if (!current) return body.append(loginView());
  const view = h('div', {});
  const failed = errorLine();
  const load = (run: (container: HTMLElement) => Promise<void>) => run(view).catch((failure) => showError(failed, failure));
  if (current.role === 'owner' || current.role === 'manager') {
    if ((current.role === 'manager' && ownerTab === 'myShop') || (current.monitoring === false && ['notifications', 'liveOrders', 'liveKitchen'].includes(ownerTab))) ownerTab = 'dashboard';
    const main = h('div', { class: 'owner-main' }, failed, view);
    root.replaceChildren(h('div', { class: 'owner-shell' }, ownerSidebar(), main));
    if (ownerTab === 'liveOrders' || ownerTab === 'liveKitchen') {
      const mode = ownerTab === 'liveOrders' ? 'orders' : 'kitchen';
      return void load(async (container) => {
        const { shop } = await api<{ shop: Shop }>('/owner/shop');
        await businessLiveView(container, { h, api, lang, mode, showError, branches: shop.branches.filter((branch) => branch.modules?.reports !== false) });
      });
    }
    if (ownerTab === 'salesReports') return void load((container) => ownerDashboard(container, true));
    return void load(ownerTab === 'dashboard' ? ownerDashboard : ownerTab === 'notifications' ? ownerNotifications : ownerView);
  }
  const adminTabs = ['shops', 'users', 'audit'] as const;
  const allowed = [...(current.monitoring !== false ? (['monitor', 'events', 'incidents'] as const) : []),
    ...(current.role === 'admin' ? adminTabs : [])];
  if (!allowed.length) return body.append(h('p', { class: 'card muted' }, tr('noAccess')));
  if (!allowed.includes(tab)) tab = allowed[0];
  const tabs = h('nav', { class: 'tabs' }, ...allowed.map((name) =>
    h('button', { type: 'button', class: tab === name ? 'tab active' : 'tab', 'aria-current': tab === name ? 'page' : undefined, onclick: () => { tab = name; render(); } }, tr(name))));
  if (tab === 'monitor') {
    body.className = 'cc-workspace';
    view.className = 'cc-dashboard';
    root.replaceChildren(h('div', { class: 'cc-shell' }, header(tabs), body));
    body.append(failed, view);
  } else {
    if (tab === 'shops' || tab === 'events' || tab === 'incidents') body.classList.add('wide');
    body.append(tabs, failed, view);
  }
  if (tab === 'events' || tab === 'incidents') {
    const section = tab;
    return void load((container) => operationalView(container, section));
  }
  void load(tab === 'monitor' ? monitorView : tab === 'shops' ? shopsView : tab === 'users' ? usersView : auditView);
}

async function start() {
  document.documentElement.lang = lang;
  current = await api<{ user: User }>('/me').then((data) => data.user, () => null);
  render();
}

void start();
