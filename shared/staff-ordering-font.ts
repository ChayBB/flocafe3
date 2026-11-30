export const STAFF_ORDERING_FONT_KEY = 'staff_ordering_font';
export const STAFF_ORDERING_FONT_SCALE_KEY = 'staff_ordering_font_scale';
export const STAFF_ORDERING_FONTS = ['th-sarabun-new', 'flo-sans-condensed', 'sukhumvit'] as const;
export type StaffOrderingFont = (typeof STAFF_ORDERING_FONTS)[number];
export const DEFAULT_STAFF_ORDERING_FONT: StaffOrderingFont = 'sukhumvit';

export function isStaffOrderingFont(value: unknown): value is StaffOrderingFont {
  return STAFF_ORDERING_FONTS.some((font) => font === value);
}

export function readStaffOrderingFont(value: unknown): StaffOrderingFont {
  return isStaffOrderingFont(value) ? value : DEFAULT_STAFF_ORDERING_FONT;
}
