/** Made-up kitchen tickets for the layout preview and test print; nothing here is a real order. */

export const KOT_LAYOUT_SAMPLES = [
  'basic',
  'multi',
  'longName',
  'notes',
  'modifiers',
  'addOn',
  'reprint',
  'cancel',
  'takeaway',
] as const;

export type KotLayoutSample = (typeof KOT_LAYOUT_SAMPLES)[number];

export function isKotLayoutSample(value: unknown): value is KotLayoutSample {
  return KOT_LAYOUT_SAMPLES.includes(value as KotLayoutSample);
}

interface SampleItem {
  product_name: string;
  quantity: number;
  status: string;
  special_instructions?: string;
  addons?: { name: string; quantity?: number }[];
  kot_category_name?: string;
  kot_category_order?: number;
}

const NAMES = {
  th: {
    table: '12',
    customer: 'คุณสมชาย',
    padThai: 'ผัดไทยกุ้งสด',
    tomYum: 'ต้มยำกุ้งน้ำข้น',
    rice: 'ข้าวสวย',
    tea: 'ชาเย็น',
    long: 'ข้าวผัดกะเพราหมูสับไข่ดาวไม่สุกพิเศษเผ็ดน้อยใส่ถั่วฝักยาว',
    noteSpicy: 'ไม่เผ็ด ไม่ใส่ผงชูรส',
    noteLong: 'แยกน้ำซุป ใส่ภาชนะกลับบ้าน ลูกค้าแพ้กุ้ง ห้ามใส่กะปิ',
    egg: 'ไข่ดาว',
    extraShrimp: 'กุ้งเพิ่ม',
    orderNote: 'ลูกค้าแพ้ถั่ว',
    mains: 'อาหารจานหลัก',
    soups: 'ต้มและแกง',
    drinks: 'เครื่องดื่ม',
  },
  en: {
    table: '12',
    customer: 'Alex',
    padThai: 'Pad Thai with Prawns',
    tomYum: 'Tom Yum Soup',
    rice: 'Steamed Rice',
    tea: 'Thai Iced Tea',
    long: 'Stir-fried Basil Pork with Runny Fried Egg, Extra Long Beans and Mild Chilli',
    noteSpicy: 'Not spicy, no MSG',
    noteLong: 'Soup on the side, takeaway box, guest is allergic to prawns, no shrimp paste',
    egg: 'Fried egg',
    extraShrimp: 'Extra prawns',
    orderNote: 'Guest is allergic to peanuts',
    mains: 'Mains',
    soups: 'Soups',
    drinks: 'Drinks',
  },
};

/** A sample order and its items, in the ticket language (Thai or English). */
export function kotLayoutSample(
  sample: KotLayoutSample,
  language: string,
  createdAt: string,
): { order: Record<string, unknown>; items: SampleItem[] } {
  const n = language === 'th' ? NAMES.th : NAMES.en;
  const order: Record<string, unknown> = {
    order_number: 'A-1024',
    created_at: createdAt,
    type: 'dine_in',
    table: { name: n.table },
    customer_name: n.customer,
  };
  const item = (product_name: string, quantity = 1, extra: Partial<SampleItem> = {}) => ({
    product_name,
    quantity,
    status: 'pending',
    ...extra,
  });
  switch (sample) {
    case 'multi': {
      const main = { kot_category_name: n.mains, kot_category_order: 1 };
      const soup = { kot_category_name: n.soups, kot_category_order: 2 };
      const drink = { kot_category_name: n.drinks, kot_category_order: 3 };
      return {
        order,
        items: [
          item(n.tea, 2, drink),
          item(n.padThai, 1, main),
          item(n.tomYum, 1, soup),
          item(n.padThai, 1, main),
          item(n.rice, 3, main),
        ],
      };
    }
    case 'addOn':
      return {
        order: { ...order, kot_preview_round: 2 },
        items: [item(n.tea, 2), item(n.rice)],
      };
    case 'reprint':
      return {
        order: { ...order, kot_preview_reprint: true },
        items: [item(n.padThai, 2), item(n.tomYum)],
      };
    case 'longName':
      return { order, items: [item(n.long), item(n.rice, 2)] };
    case 'notes':
      return {
        order: { ...order, special_instructions: n.orderNote },
        items: [
          item(n.padThai, 1, { special_instructions: n.noteSpicy }),
          item(n.tomYum, 1, { special_instructions: n.noteLong }),
        ],
      };
    case 'modifiers':
      return {
        order,
        items: [
          item(n.padThai, 2, {
            addons: [{ name: n.egg, quantity: 2 }, { name: n.extraShrimp }],
            special_instructions: n.noteSpicy,
          }),
          item(n.rice),
        ],
      };
    case 'cancel':
      return {
        order: { ...order, kot_ticket_kind: 'cancel' },
        items: [item(n.tomYum, 1, { status: 'cancelled' })],
      };
    case 'takeaway':
      return {
        order: { ...order, kot_ticket_kind: 'takeaway' },
        items: [item(n.padThai, 1, { status: 'preparing' })],
      };
    default:
      return { order, items: [item(n.padThai, 2), item(n.tomYum)] };
  }
}
