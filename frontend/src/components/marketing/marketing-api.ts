import api from '@/lib/api';
import type {
  AutomationRule,
  AutomationRunStatus,
  AutomationTrigger,
  CalendarEvent,
  CalendarMissingDate,
  CalendarOccurrence,
  CampaignSettings,
  ConsentPurpose,
  ConsentState,
  MarketingFlags,
  RfmBand,
  SegmentRules,
  SocialPostStatus,
  TierInput,
  TimelineEvent,
} from '@shared/marketing';

export interface MemberSummary {
  customer: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    birthday: string | null;
    is_active: number;
    qualifying_cents: number;
    tier_code: string | null;
    tier_override_code: string | null;
    tier_override_until: string | null;
  };
  stats: { visits: number; total_spent: number; last_visit: string | null };
  loyaltyMode: 'cashback' | 'points';
  pointsBalance: number;
  walletBalance: number;
  consents: ConsentState[];
}

export interface Tier extends TierInput {
  sort_order: number;
}

export interface Segment {
  id: string;
  name: string;
  rules: SegmentRules;
}

export interface SegmentPreview {
  count: number;
  members: {
    id: string;
    name: string;
    phone: string | null;
    tier_code: string | null;
    visits: number;
    total_spent: number;
    last_visit: string | null;
  }[];
}

export interface AutomationPreview {
  matched: number;
  alreadyHandled: number;
  eligible: number;
  skipped: Record<string, number>;
  samples: { name: string; phone: string | null; body: string | null }[];
  sendMode: string;
  quietHours: boolean;
}

export interface AutomationRun {
  id: number;
  customer_id: string;
  name: string | null;
  period_key: string;
  phone: string | null;
  body: string | null;
  status: AutomationRunStatus;
  skip_reason: string | null;
  send_mode: string | null;
  error: string | null;
  created_at: string;
}

export interface AutomationRunSummary {
  status: 'done' | 'quiet_hours' | 'live_unavailable';
  rules: number;
  dryRun: number;
  sent: number;
  skipped: number;
  failed: number;
}

export interface CalendarRange {
  today: string;
  from: string;
  to: string;
  occurrences: CalendarOccurrence[];
  missing: CalendarMissingDate[];
}

export interface CalendarEventInput {
  id?: string;
  name_th: string;
  name_en: string;
  rule?: 'fixed' | 'dated';
  month?: number;
  day?: number;
  date?: string;
  duration_days: number;
  active?: boolean;
}

export interface Campaign {
  id: string;
  name: string;
  segment_id: string | null;
  message: string;
  status: 'draft' | 'sending' | 'sent' | 'cancelled';
  send_mode: string | null;
  provider: string | null;
  recipient_count: number;
  sent_count: number;
  skipped_count: number;
  failed_count: number;
  created_at: string;
  sent_at: string | null;
}

export interface CampaignPreview {
  matched: number;
  eligible: number;
  skipped: Record<string, number>;
  samples: { name: string; phone: string | null; body: string | null }[];
  sms: { encoding: 'gsm7' | 'ucs2'; length: number; parts: number };
  sendMode: string;
  quietHours: boolean;
}

export interface CampaignRecipient {
  id: number;
  customer_id: string;
  name: string | null;
  phone: string | null;
  body: string | null;
  status: 'dry_run' | 'sent' | 'skipped' | 'failed';
  skip_reason: string | null;
  error: string | null;
}

export interface SocialPost {
  id: string;
  message: string;
  link: string | null;
  status: SocialPostStatus;
  scheduled_at: string | null;
  send_mode: string | null;
  provider: string | null;
  external_id: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  published_at: string | null;
}

export interface MemberAnalytics {
  from: string;
  to: string;
  members: { active: number; joined: number };
  repeat: {
    customers: number;
    repeatCustomers: number;
    rate: number | null;
    bills: number;
    revenue: number;
  };
  tierMix: { code: string | null; name: string | null; members: number }[];
  points: { mode: 'cashback' | 'points'; outstanding: number; value: number | null };
  rfm: { band: RfmBand; members: number; revenue: number }[];
}

export interface AttributionResult {
  messaged: number;
  returned: number;
  redeemed: number;
  bills: number;
  revenue: number;
}

export interface Attribution {
  from: string;
  to: string;
  windowDays: number;
  campaigns: (AttributionResult & {
    id: string;
    name: string;
    sendMode: string | null;
    at: string;
  })[];
  automations: (AttributionResult & {
    id: string;
    name: string;
    trigger: AutomationTrigger;
    dryRun: boolean;
  })[];
}

export function marketingErrorCode(error: unknown): string | null {
  return (error as { response?: { data?: { code?: string } } })?.response?.data?.code ?? null;
}

export const marketingApi = {
  flags: () =>
    api
      .get<MarketingFlags & { loyaltyMode: 'cashback' | 'points' }>('/marketing/flags')
      .then((r) => r.data),
  saveFlags: (patch: Partial<MarketingFlags>) =>
    api.put<MarketingFlags>('/marketing/flags', patch).then((r) => r.data),
  member: (id: string) => api.get<MemberSummary>(`/marketing/members/${id}`).then((r) => r.data),
  timeline: (id: string, before?: string) =>
    api
      .get<TimelineEvent[]>(`/marketing/members/${id}/timeline`, {
        params: { limit: 30, ...(before ? { before } : {}) },
      })
      .then((r) => r.data),
  recordConsent: (id: string, purpose: ConsentPurpose, status: 'granted' | 'withdrawn') =>
    api
      .post<ConsentState[]>(`/marketing/members/${id}/consents`, {
        purpose,
        status,
        source: 'staff',
      })
      .then((r) => r.data),
  adjustPoints: (id: string, points: number, reason: string) =>
    api
      .post<{ balance: number }>(`/marketing/members/${id}/points-adjust`, { points, reason })
      .then((r) => r.data),
  exportMember: (id: string) =>
    api.get<unknown>(`/marketing/members/${id}/export`).then((r) => r.data),
  anonymize: (id: string) =>
    api.post(`/marketing/members/${id}/anonymize`, { confirm: true }).then((r) => r.data),
  tiers: () => api.get<Tier[]>('/marketing/tiers').then((r) => r.data),
  saveTiers: (tiers: TierInput[]) =>
    api.put<Tier[]>('/marketing/tiers', { tiers }).then((r) => r.data),
  setLoyaltyMode: (mode: 'cashback' | 'points') =>
    api
      .put<{ mode: string }>('/marketing/loyalty-mode', { mode, confirm: true })
      .then((r) => r.data),
  segments: () => api.get<Segment[]>('/marketing/segments').then((r) => r.data),
  previewRules: (rules: SegmentRules) =>
    api.post<SegmentPreview>('/marketing/segments/preview', { rules }).then((r) => r.data),
  saveSegment: (segment: { id?: string; name: string; rules: SegmentRules }) =>
    (segment.id
      ? api.put<Segment>(`/marketing/segments/${segment.id}`, segment)
      : api.post<Segment>('/marketing/segments', segment)
    ).then((r) => r.data),
  deleteSegment: (id: string) => api.delete(`/marketing/segments/${id}`).then((r) => r.data),
  campaignSettings: () =>
    api.get<CampaignSettings>('/marketing/campaign-settings').then((r) => r.data),
  saveCampaignSettings: (patch: Partial<CampaignSettings>) =>
    api.put<CampaignSettings>('/marketing/campaign-settings', patch).then((r) => r.data),
  campaigns: () => api.get<Campaign[]>('/marketing/campaigns').then((r) => r.data),
  saveCampaign: (campaign: {
    id?: string;
    name: string;
    segment_id: string | null;
    message: string;
  }) =>
    (campaign.id
      ? api.put<Campaign>(`/marketing/campaigns/${campaign.id}`, campaign)
      : api.post<Campaign>('/marketing/campaigns', campaign)
    ).then((r) => r.data),
  deleteCampaign: (id: string) => api.delete(`/marketing/campaigns/${id}`).then((r) => r.data),
  previewCampaign: (id: string) =>
    api.post<CampaignPreview>(`/marketing/campaigns/${id}/preview`).then((r) => r.data),
  sendCampaign: (id: string) =>
    api.post<Campaign>(`/marketing/campaigns/${id}/send`, { confirm: true }).then((r) => r.data),
  recipients: (id: string) =>
    api.get<CampaignRecipient[]>(`/marketing/campaigns/${id}/recipients`).then((r) => r.data),
  socialPosts: () => api.get<SocialPost[]>('/marketing/social-posts').then((r) => r.data),
  saveSocialPost: (post: { id?: string; message: string; link: string | null }) =>
    (post.id
      ? api.put<SocialPost>(`/marketing/social-posts/${post.id}`, post)
      : api.post<SocialPost>('/marketing/social-posts', post)
    ).then((r) => r.data),
  deleteSocialPost: (id: string) => api.delete(`/marketing/social-posts/${id}`).then((r) => r.data),
  scheduleSocialPost: (id: string, scheduledAt: string) =>
    api
      .post<SocialPost>(`/marketing/social-posts/${id}/schedule`, {
        scheduled_at: scheduledAt,
        confirm: true,
      })
      .then((r) => r.data),
  unscheduleSocialPost: (id: string) =>
    api.post<SocialPost>(`/marketing/social-posts/${id}/unschedule`).then((r) => r.data),
  publishSocialPost: (id: string) =>
    api
      .post<SocialPost>(`/marketing/social-posts/${id}/publish`, { confirm: true })
      .then((r) => r.data),
  calendar: (from?: string, to?: string) =>
    api.get<CalendarRange>('/marketing/calendar', { params: { from, to } }).then((r) => r.data),
  calendarEvents: () => api.get<CalendarEvent[]>('/marketing/calendar/events').then((r) => r.data),
  saveCalendarEvent: (event: CalendarEventInput) =>
    (event.id
      ? api.put<CalendarEvent>(`/marketing/calendar/events/${event.id}`, event)
      : api.post<CalendarEvent>('/marketing/calendar/events', event)
    ).then((r) => r.data),
  deleteCalendarEvent: (id: string) =>
    api.delete(`/marketing/calendar/events/${id}`).then((r) => r.data),
  automationRules: () =>
    api.get<AutomationRule[]>('/marketing/automation-rules').then((r) => r.data),
  saveAutomationRule: (rule: {
    id?: string;
    name: string;
    trigger: AutomationTrigger;
    days: number;
    calendar_event_id: string | null;
    segment_id: string | null;
    message: string;
  }) =>
    (rule.id
      ? api.put<AutomationRule>(`/marketing/automation-rules/${rule.id}`, rule)
      : api.post<AutomationRule>('/marketing/automation-rules', rule)
    ).then((r) => r.data),
  deleteAutomationRule: (id: string) =>
    api.delete(`/marketing/automation-rules/${id}`).then((r) => r.data),
  enableAutomationRule: (id: string, enabled: boolean) =>
    api
      .post<AutomationRule>(`/marketing/automation-rules/${id}/enable`, { enabled })
      .then((r) => r.data),
  previewAutomationRule: (id: string) =>
    api.get<AutomationPreview>(`/marketing/automation-rules/${id}/preview`).then((r) => r.data),
  automationRuns: (id: string) =>
    api.get<AutomationRun[]>(`/marketing/automation-rules/${id}/runs`).then((r) => r.data),
  runAutomations: () =>
    api
      .post<AutomationRunSummary>('/marketing/automation/run', { confirm: true })
      .then((r) => r.data),
  memberAnalytics: (from: string, to: string) =>
    api
      .get<MemberAnalytics>('/marketing/analytics/members', { params: { from, to } })
      .then((r) => r.data),
  attribution: (from: string, to: string, window: number) =>
    api
      .get<Attribution>('/marketing/analytics/attribution', { params: { from, to, window } })
      .then((r) => r.data),
  setLunarDate: (festivalKey: string, year: number, date: string | null) =>
    api
      .put<CalendarEvent[]>('/marketing/calendar/lunar-dates', {
        festival_key: festivalKey,
        year,
        date,
      })
      .then((r) => r.data),
};
