export type KdsMenuDisplay = 'thai_customer' | 'customer';
export const KDS_UI_LANGUAGE_KEY = 'flo-kds-ui-language';
const MENU_KEY = 'flo-kds-menu-display';

export function readKdsMenuDisplay(): KdsMenuDisplay {
  try {
    return localStorage.getItem(MENU_KEY) === 'customer' ? 'customer' : 'thai_customer';
  } catch {
    return 'thai_customer';
  }
}

export function writeKdsMenuDisplay(mode: KdsMenuDisplay) {
  try {
    localStorage.setItem(MENU_KEY, mode);
  } catch {}
}
