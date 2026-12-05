import api from '@/lib/api';
import type {
  ConsentPurpose,
  ConsentState,
  MarketingFlags,
  SegmentRules,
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
};
