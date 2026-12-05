/** Marketing and membership contract shared by the Express routes and the renderer. */

export const MARKETING_FLAG_SETTINGS = {
  center: 'marketing_center_enabled',
  membership: 'marketing_membership_enabled',
  campaigns: 'marketing_campaigns_enabled',
  facebook: 'marketing_facebook_enabled',
  calendar: 'marketing_calendar_enabled',
  automation: 'marketing_automation_enabled',
  analytics: 'marketing_analytics_enabled',
} as const;

export type MarketingModule = Exclude<keyof typeof MARKETING_FLAG_SETTINGS, 'center'>;

export interface MarketingFlags {
  center: boolean;
  membership: boolean;
  campaigns: boolean;
  facebook: boolean;
  calendar: boolean;
  automation: boolean;
  analytics: boolean;
}

/** `live` exists in the schema but has no provider; the backend refuses it. */
export const SEND_MODES = ['dry_run', 'mock', 'live'] as const;
export type SendMode = (typeof SEND_MODES)[number];

export interface CampaignSettings {
  sendMode: SendMode;
  quietHoursStart: string;
  quietHoursEnd: string;
  frequencyCapDays: number;
}

export const CAMPAIGN_PLACEHOLDERS = [
  'name',
  'first_name',
  'tier',
  'points',
  'store_name',
] as const;
export type CampaignPlaceholder = (typeof CAMPAIGN_PLACEHOLDERS)[number];

export const CAMPAIGN_MESSAGE_MAX = 480;

export const SKIP_REASONS = ['no_phone', 'no_consent', 'frequency_cap', 'inactive'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** Replaces `{placeholder}` tokens; unknown tokens stay as typed so staff can see them. */
export function renderCampaignMessage(
  template: string,
  values: Partial<Record<CampaignPlaceholder, string | number | null | undefined>>,
): string {
  return template.replace(/\{([a-z_]+)\}/g, (token, key: string) =>
    (CAMPAIGN_PLACEHOLDERS as readonly string[]).includes(key)
      ? String(values[key as CampaignPlaceholder] ?? '')
      : token,
  );
}

/** SMS parts for a body: GSM-7 text fits 160 (153 per part), anything else such as Thai fits 70 (67). */
export function smsSegments(text: string): {
  encoding: 'gsm7' | 'ucs2';
  length: number;
  parts: number;
} {
  const gsm7 = /^[A-Za-z0-9 @$\n\r_!"#%&'()*+,\-./:;<=>?]*$/.test(text);
  const length = [...text].length;
  if (length === 0) return { encoding: gsm7 ? 'gsm7' : 'ucs2', length, parts: 0 };
  const [single, multi] = gsm7 ? [160, 153] : [70, 67];
  return {
    encoding: gsm7 ? 'gsm7' : 'ucs2',
    length,
    parts: length <= single ? 1 : Math.ceil(length / multi),
  };
}

export const CONSENT_PURPOSES = [
  'marketing_sms',
  'marketing_whatsapp',
  'marketing_social_audience',
  'profiling',
] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export const CONSENT_STATUSES = ['granted', 'withdrawn'] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const CONSENT_SOURCES = ['pos', 'qr', 'import', 'staff'] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export interface ConsentState {
  purpose: ConsentPurpose;
  status: ConsentStatus | null;
  source: ConsentSource | null;
  notice_version: string | null;
  created_at: string | null;
}

export const TIMELINE_KINDS = ['bill', 'points', 'wallet', 'tier', 'message', 'consent'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export interface TimelineEvent {
  kind: TimelineKind;
  ref: string;
  at: string;
  label: string;
  amount: number | null;
  detail: string | null;
}

/** Every rule is optional; an empty rule set matches every active customer. */
export interface SegmentRules {
  tiers?: string[];
  lastVisitWithinDays?: number;
  lastVisitOlderThanDays?: number;
  minVisits?: number;
  minTotalSpent?: number;
  birthdayMonth?: number;
  consentPurpose?: ConsentPurpose;
}

export interface TierInput {
  code: string;
  name: string;
  min_qualifying_cents: number;
  multiplier: number;
  benefits?: string | null;
}

const isPositiveInt = (value: unknown) => Number.isInteger(value) && (value as number) > 0;

export function validateSegmentRules(raw: unknown): { rules: SegmentRules; errors: string[] } {
  const errors: string[] = [];
  const rules: SegmentRules = {};
  if (raw === null || raw === undefined) return { rules, errors };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { rules, errors: ['rules_invalid'] };
  const input = raw as Record<string, unknown>;
  const known = new Set([
    'tiers',
    'lastVisitWithinDays',
    'lastVisitOlderThanDays',
    'minVisits',
    'minTotalSpent',
    'birthdayMonth',
    'consentPurpose',
  ]);
  for (const key of Object.keys(input)) if (!known.has(key)) errors.push(`unknown_rule:${key}`);

  if (input.tiers !== undefined) {
    if (
      !Array.isArray(input.tiers) ||
      input.tiers.length === 0 ||
      !input.tiers.every((code) => typeof code === 'string' && code.trim() !== '')
    )
      errors.push('tiers_invalid');
    else rules.tiers = [...new Set(input.tiers.map((code) => String(code).trim()))];
  }
  for (const key of ['lastVisitWithinDays', 'lastVisitOlderThanDays', 'minVisits'] as const) {
    if (input[key] === undefined) continue;
    if (!isPositiveInt(input[key])) errors.push(`${key}_invalid`);
    else rules[key] = input[key] as number;
  }
  if (input.minTotalSpent !== undefined) {
    const value = input.minTotalSpent;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      errors.push('minTotalSpent_invalid');
    else rules.minTotalSpent = value;
  }
  if (input.birthdayMonth !== undefined) {
    const month = input.birthdayMonth;
    if (!Number.isInteger(month) || (month as number) < 1 || (month as number) > 12)
      errors.push('birthdayMonth_invalid');
    else rules.birthdayMonth = month as number;
  }
  if (input.consentPurpose !== undefined) {
    if (!CONSENT_PURPOSES.includes(input.consentPurpose as ConsentPurpose))
      errors.push('consentPurpose_invalid');
    else rules.consentPurpose = input.consentPurpose as ConsentPurpose;
  }
  if (
    rules.lastVisitWithinDays !== undefined &&
    rules.lastVisitOlderThanDays !== undefined &&
    rules.lastVisitOlderThanDays >= rules.lastVisitWithinDays
  )
    errors.push('lastVisit_range_empty');
  return { rules, errors };
}

const TIER_CODE_PATTERN = /^[a-z0-9_-]{1,32}$/;

/** Tiers must have unique codes, start at zero spend, and climb in both spend and multiplier. */
export function validateTiers(raw: unknown): { tiers: TierInput[]; errors: string[] } {
  if (!Array.isArray(raw) || raw.length === 0) return { tiers: [], errors: ['tiers_required'] };
  if (raw.length > 10) return { tiers: [], errors: ['tiers_too_many'] };
  const errors: string[] = [];
  const tiers: TierInput[] = [];
  const codes = new Set<string>();
  raw.forEach((entry, index) => {
    const tier = (entry ?? {}) as Record<string, unknown>;
    const code = typeof tier.code === 'string' ? tier.code.trim() : '';
    const name = typeof tier.name === 'string' ? tier.name.trim() : '';
    const min = tier.min_qualifying_cents;
    const multiplier = tier.multiplier;
    if (!TIER_CODE_PATTERN.test(code)) errors.push(`tier_${index}_code_invalid`);
    else if (codes.has(code)) errors.push(`tier_${index}_code_duplicate`);
    codes.add(code);
    if (!name || name.length > 60) errors.push(`tier_${index}_name_invalid`);
    if (!Number.isInteger(min) || (min as number) < 0) errors.push(`tier_${index}_min_invalid`);
    if (
      typeof multiplier !== 'number' ||
      !Number.isFinite(multiplier) ||
      multiplier < 1 ||
      multiplier > 10
    )
      errors.push(`tier_${index}_multiplier_invalid`);
    const benefits =
      typeof tier.benefits === 'string' && tier.benefits.trim()
        ? tier.benefits.trim().slice(0, 500)
        : null;
    tiers.push({
      code,
      name,
      min_qualifying_cents: min as number,
      multiplier: multiplier as number,
      benefits,
    });
  });
  if (errors.length > 0) return { tiers: [], errors };
  const sorted = [...tiers].sort((a, b) => a.min_qualifying_cents - b.min_qualifying_cents);
  if (sorted[0].min_qualifying_cents !== 0) errors.push('tiers_first_must_start_at_zero');
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].min_qualifying_cents === sorted[i - 1].min_qualifying_cents)
      errors.push('tiers_thresholds_must_differ');
    if (sorted[i].multiplier < sorted[i - 1].multiplier) errors.push('tiers_multiplier_must_climb');
  }
  return { tiers: errors.length > 0 ? [] : sorted, errors };
}

export const SOCIAL_POST_MAX = 2000;
export const SOCIAL_POST_STATUSES = [
  'draft',
  'scheduled',
  'publishing',
  'published',
  'failed',
] as const;
export type SocialPostStatus = (typeof SOCIAL_POST_STATUSES)[number];

export const CALENDAR_RULES = ['fixed', 'nth_weekday', 'lunar', 'dated'] as const;
export type CalendarRule = (typeof CALENDAR_RULES)[number];
export const CALENDAR_CATEGORIES = [
  'public',
  'buddhist',
  'cultural',
  'commercial',
  'custom',
] as const;
export type CalendarCategory = (typeof CALENDAR_CATEGORIES)[number];

export interface CalendarEvent {
  id: string;
  festival_key: string | null;
  name_th: string;
  name_en: string;
  rule: CalendarRule;
  month: number | null;
  day: number | null;
  weekday: number | null;
  nth: number | null;
  date: string | null;
  duration_days: number;
  category: CalendarCategory;
  source: 'bundled' | 'owner';
  active: number;
}

export interface CalendarOccurrence {
  eventId: string;
  festivalKey: string | null;
  nameTh: string;
  nameEn: string;
  category: CalendarCategory;
  start: string;
  end: string;
}

export interface CalendarMissingDate {
  festivalKey: string;
  nameTh: string;
  nameEn: string;
  year: number;
}

export const AUTOMATION_TRIGGERS = [
  'birthday',
  'winback',
  'tier_promoted',
  'points_expiry',
  'festival',
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

/** Default `days` per trigger: before the birthday, since the last visit, before expiry, before the festival. */
export const AUTOMATION_DEFAULT_DAYS: Record<AutomationTrigger, number> = {
  birthday: 0,
  winback: 30,
  tier_promoted: 0,
  points_expiry: 14,
  festival: 3,
};

export interface AutomationRule {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  days: number;
  calendar_event_id: string | null;
  segment_id: string | null;
  message: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export type AutomationRunStatus = 'pending' | 'dry_run' | 'sent' | 'skipped' | 'failed';

export const RFM_BANDS = ['champion', 'loyal', 'recent', 'at_risk', 'lapsed', 'no_visits'] as const;
export type RfmBand = (typeof RFM_BANDS)[number];
