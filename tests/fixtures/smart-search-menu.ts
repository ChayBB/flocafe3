import type { SearchableCategory, SearchableProduct } from '../../shared/smart-search';

export const SEARCH_CATEGORIES: SearchableCategory[] = [
  { id: 'c-rice', name: 'ข้าว / จานเดียว' },
  { id: 'c-fish', name: 'ปลา' },
  { id: 'c-fried', name: 'ผัด / ทอด' },
  { id: 'c-soup', name: 'ต้ม / แกง' },
  { id: 'c-drink', name: 'เครื่องดื่ม' },
];

const spice = {
  name: 'ระดับความเผ็ด',
  is_active: true,
  addons: [
    { name: 'ไม่เผ็ด', is_active: true },
    { name: 'เผ็ดมาก', is_active: true },
  ],
};
const extra = { name: 'เพิ่ม', is_active: true, addons: [{ name: 'ไข่ดาว', is_active: true }] };

const v = (id: string, name: string, extraFields: Record<string, unknown> = {}) => ({
  id,
  name,
  is_active: true,
  sort_order: 0,
  ...extraFields,
});

export const SEARCH_PRODUCTS: SearchableProduct[] = [
  {
    id: 'p-fried-rice',
    name: 'ข้าวผัด',
    category_id: 'c-rice',
    sku: 'R01',
    translations: { en: { name: 'Fried rice' } },
    variants: [
      v('v-fr-pork', 'หมู', { translations: { en: { name: 'Pork' } } }),
      v('v-fr-chicken', 'ไก่', { translations: { en: { name: 'Chicken' } } }),
      v('v-fr-shrimp', 'กุ้ง', { translations: { en: { name: 'Shrimp' } } }),
      v('v-fr-crab', 'ปู', { is_active: false }),
      v('v-fr-sea', 'ทะเล'),
    ],
    addon_groups: [spice, extra],
  },
  { id: 'p-bass-fried', name: 'ปลากะพงทอดน้ำปลา', category_id: 'c-fish' },
  { id: 'p-bass-lime', name: 'ปลากะพงนึ่งมะนาว', category_id: 'c-fish' },
  { id: 'p-bass-3', name: 'ปลากะพงสามรส', category_id: 'c-fish' },
  { id: 'p-bass-celery', name: 'ปลากะพงผัดขึ้นฉ่าย', category_id: 'c-fish' },
  { id: 'p-wing', name: 'ปีกไก่ทอดน้ำปลา', category_id: 'c-fried' },
  { id: 'p-kale-pork', name: 'คะน้าหมูกรอบ', category_id: 'c-fried' },
  {
    id: 'p-kaphrao',
    name: 'กะเพรา',
    category_id: 'c-rice',
    variants: [v('v-kp-minced', 'หมูสับ'), v('v-kp-crispy', 'หมูกรอบ'), v('v-kp-chicken', 'ไก่')],
    addon_groups: [spice, extra],
  },
  { id: 'p-crispy-fried', name: 'หมูกรอบทอด', category_id: 'c-fried' },
  { id: 'p-morning-glory', name: 'ผัดผักบุ้ง', category_id: 'c-fried' },
  { id: 'p-tomyum', name: 'ต้มยำกุ้ง', category_id: 'c-soup', addon_groups: [spice] },
  { id: 'p-curry-pork', name: 'ผัดพริกแกงหมู', category_id: 'c-fried' },
  {
    id: 'p-tea',
    name: 'ชาเย็น',
    category_id: 'c-drink',
    translations: { en: { name: 'Thai iced tea' } },
  },
  { id: 'p-hidden', name: 'ข้าวผัดปลาเค็ม', category_id: 'c-rice', is_active: false },
];

/** A large synthetic menu for timing: `count` dishes, a third of them with five variants. */
export function syntheticMenu(count: number): SearchableProduct[] {
  const meats = ['หมู', 'ไก่', 'กุ้ง', 'ปลาหมึก', 'เนื้อ', 'ทะเล', 'หมูกรอบ', 'ปลากะพง'];
  const dishes = ['ข้าวผัด', 'ผัดกะเพรา', 'ผัดพริกแกง', 'ต้มยำ', 'แกงเขียวหวาน', 'ผัดซีอิ๊ว', 'ราดหน้า', 'ทอดกระเทียม', 'ผัดผงกะหรี่', 'ยำ'];
  const products: SearchableProduct[] = [];
  for (let i = 0; i < count; i++) {
    const dish = dishes[i % dishes.length];
    const meat = meats[Math.floor(i / dishes.length) % meats.length];
    const withVariants = i % 3 === 0;
    products.push({
      id: `s-${i}`,
      name: withVariants ? `${dish} สูตร ${i}` : `${dish}${meat} ${i}`,
      category_id: `c-${i % 12}`,
      sku: `S${i}`,
      variants: withVariants ? meats.slice(0, 5).map((m, k) => v(`s-${i}-${k}`, m)) : [],
      addon_groups: [spice, extra],
    });
  }
  return products;
}
