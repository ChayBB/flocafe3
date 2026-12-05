'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Search } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { Ltr } from '@/components/layout/Ltr';
import type { CampaignSettings, MarketingFlags } from '@shared/marketing';
import { MemberPanel } from './MemberPanel';
import { TiersEditor } from './TiersEditor';
import { SegmentsPanel } from './SegmentsPanel';
import { CampaignsPanel } from './CampaignsPanel';
import { SocialPanel } from './SocialPanel';
import { CalendarPanel } from './CalendarPanel';
import { AnalyticsPanel } from './AnalyticsPanel';
import { AutomationPanel } from './AutomationPanel';
import { marketingApi } from './marketing-api';

interface CustomerRow {
  id: string;
  name: string;
  phone: string | null;
  is_active?: number;
}

export function MarketingCenter() {
  const t = useTranslations('marketing');
  const tenant = useAuthStore((s) => s.currentTenant);
  const canSettings = tenantCan(tenant, 'marketing.settings.manage');
  const [flags, setFlags] = useState<MarketingFlags | null>(null);
  const [tab, setTab] = useState('members');
  const [search, setSearch] = useState('');
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [loyaltyMode, setLoyaltyMode] = useState<'cashback' | 'points' | null>(null);
  const [pendingMode, setPendingMode] = useState<'cashback' | 'points' | null>(null);

  useEffect(() => {
    marketingApi
      .flags()
      .then(({ loyaltyMode: mode, ...next }) => {
        setFlags(next);
        setLoyaltyMode(mode);
      })
      .catch(() => toast.error(t('loadFailed')));
  }, [t]);

  const enabled = !!flags?.center && !!flags?.membership;
  const facebookOn = !!flags?.center && !!flags?.facebook;
  const calendarOn = !!flags?.center && !!flags?.calendar;
  const campaignsOn = enabled && !!flags?.campaigns;
  const automationOn = campaignsOn && !!flags?.automation;
  const analyticsOn = enabled && !!flags?.analytics;
  const availableTabs = [
    ...(enabled ? ['members', 'tiers', 'segments'] : []),
    ...(campaignsOn ? ['campaigns'] : []),
    ...(automationOn ? ['automation'] : []),
    ...(analyticsOn ? ['analytics'] : []),
    ...(facebookOn ? ['facebook'] : []),
    ...(calendarOn ? ['calendar'] : []),
    'settings',
  ];
  const currentTab = availableTabs.includes(tab) ? tab : availableTabs[0];

  const searchCustomers = useCallback(async (term: string) => {
    try {
      const { data } = await api.get<{ data: CustomerRow[] }>('/customers', {
        params: { search: term || undefined, per_page: 50 },
      });
      setCustomers(data.data ?? []);
    } catch {
      setCustomers([]);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => void searchCustomers(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [enabled, search, searchCustomers]);

  const saveFlags = async (patch: Partial<MarketingFlags>) => {
    try {
      const saved = await marketingApi.saveFlags(patch);
      setFlags({
        center: saved.center,
        membership: saved.membership,
        campaigns: saved.campaigns,
        facebook: saved.facebook,
        calendar: saved.calendar,
        automation: saved.automation,
        analytics: saved.analytics,
      });
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  const confirmMode = async () => {
    if (!pendingMode) return;
    try {
      const result = await marketingApi.setLoyaltyMode(pendingMode);
      setLoyaltyMode(result.mode as 'cashback' | 'points');
      setPendingMode(null);
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  const settingsCard = (
    <div
      className="space-y-4 rounded-xl border border-border bg-card p-5"
      data-testid="marketing-settings"
    >
      <FlagRow
        label={t('flagCenter')}
        hint={t('flagCenterHint')}
        value={!!flags?.center}
        disabled={!canSettings}
        onChange={(value) => saveFlags({ center: value })}
        testId="flag-center"
      />
      <FlagRow
        label={t('flagMembership')}
        hint={t('flagMembershipHint')}
        value={!!flags?.membership}
        disabled={!canSettings}
        onChange={(value) => saveFlags({ membership: value })}
        testId="flag-membership"
      />
      {enabled && (
        <FlagRow
          label={t('flagCampaigns')}
          hint={t('flagCampaignsHint')}
          value={!!flags?.campaigns}
          disabled={!canSettings}
          onChange={(value) => saveFlags({ campaigns: value })}
          testId="flag-campaigns"
        />
      )}
      {enabled && flags?.campaigns && (
        <FlagRow
          label={t('flagAutomation')}
          hint={t('flagAutomationHint')}
          value={!!flags?.automation}
          disabled={!canSettings}
          onChange={(value) => saveFlags({ automation: value })}
          testId="flag-automation"
        />
      )}
      {enabled && (
        <FlagRow
          label={t('flagAnalytics')}
          hint={t('flagAnalyticsHint')}
          value={!!flags?.analytics}
          disabled={!canSettings}
          onChange={(value) => saveFlags({ analytics: value })}
          testId="flag-analytics"
        />
      )}
      {flags?.center && (
        <FlagRow
          label={t('flagFacebook')}
          hint={t('flagFacebookHint')}
          value={!!flags?.facebook}
          disabled={!canSettings}
          onChange={(value) => saveFlags({ facebook: value })}
          testId="flag-facebook"
        />
      )}
      {flags?.center && (
        <FlagRow
          label={t('flagCalendar')}
          hint={t('flagCalendarHint')}
          value={!!flags?.calendar}
          disabled={!canSettings}
          onChange={(value) => saveFlags({ calendar: value })}
          testId="flag-calendar"
        />
      )}
      {(campaignsOn || facebookOn) && <CampaignSettingsForm canEdit={canSettings} />}
      {enabled && canSettings && (
        <div className="border-t border-border pt-4">
          <p className="font-medium text-foreground">{t('loyaltyModeTitle')}</p>
          <p className="mb-2 text-sm text-muted-foreground">{t('loyaltyModeHint')}</p>
          <div className="flex gap-2">
            {(['cashback', 'points'] as const).map((mode) => (
              <Button
                key={mode}
                type="button"
                variant={loyaltyMode === mode ? 'default' : 'outline'}
                onClick={() => setPendingMode(mode)}
              >
                {mode === 'cashback' ? t('modeCashback') : t('modePoints')}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  if (!flags) return <p className="p-6 text-sm text-muted-foreground">{t('loading')}</p>;

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 md:p-6" data-testid="marketing-center">
      <div>
        <h1 className="text-xl font-semibold text-foreground">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      {!enabled && !facebookOn && !calendarOn ? (
        <div className="space-y-4">
          <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
            {canSettings ? t('disabledOwner') : t('disabled')}
          </p>
          {settingsCard}
        </div>
      ) : (
        <Tabs value={currentTab} onValueChange={setTab}>
          <TabsList>
            {enabled && (
              <>
                <TabsTrigger value="members">{t('tabMembers')}</TabsTrigger>
                <TabsTrigger value="tiers">{t('tabTiers')}</TabsTrigger>
                <TabsTrigger value="segments">{t('tabSegments')}</TabsTrigger>
              </>
            )}
            {campaignsOn && <TabsTrigger value="campaigns">{t('tabCampaigns')}</TabsTrigger>}
            {automationOn && <TabsTrigger value="automation">{t('tabAutomation')}</TabsTrigger>}
            {analyticsOn && <TabsTrigger value="analytics">{t('tabAnalytics')}</TabsTrigger>}
            {facebookOn && <TabsTrigger value="facebook">{t('tabFacebook')}</TabsTrigger>}
            {calendarOn && <TabsTrigger value="calendar">{t('tabCalendar')}</TabsTrigger>}
            <TabsTrigger value="settings">{t('tabSettings')}</TabsTrigger>
          </TabsList>

          <TabsContent value="members">
            <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
              <div className="space-y-2">
                <div className="relative">
                  <Search
                    size={15}
                    className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    className="ps-9"
                    value={search}
                    placeholder={t('searchPlaceholder')}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                <ul className="max-h-[65vh] divide-y divide-border overflow-y-auto rounded-lg border border-border">
                  {customers.length === 0 && (
                    <li className="px-3 py-2 text-sm text-muted-foreground">{t('noMembers')}</li>
                  )}
                  {customers.map((customer) => (
                    <li key={customer.id}>
                      <button
                        type="button"
                        className={`w-full px-3 py-2 text-start text-sm hover:bg-muted/50 ${
                          selected === customer.id ? 'bg-muted' : ''
                        }`}
                        onClick={() => setSelected(customer.id)}
                      >
                        <span className="block truncate font-medium text-foreground">
                          {customer.name}
                        </span>
                        {customer.phone && (
                          <span className="block text-xs text-muted-foreground">
                            <Ltr>{customer.phone}</Ltr>
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl border border-border bg-card p-5">
                {selected ? (
                  <MemberPanel
                    key={selected}
                    customerId={selected}
                    onChanged={() => void searchCustomers(search.trim())}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">{t('pickMember')}</p>
                )}
              </div>
            </div>
          </TabsContent>

          <TabsContent value="tiers">
            <TiersEditor />
          </TabsContent>

          <TabsContent value="segments">
            <SegmentsPanel
              onOpenMember={(id) => {
                setSelected(id);
                setTab('members');
              }}
            />
          </TabsContent>

          {campaignsOn && (
            <TabsContent value="campaigns">
              <CampaignsPanel />
            </TabsContent>
          )}

          {facebookOn && (
            <TabsContent value="facebook">
              <SocialPanel />
            </TabsContent>
          )}

          {automationOn && (
            <TabsContent value="automation">
              <AutomationPanel />
            </TabsContent>
          )}

          {analyticsOn && (
            <TabsContent value="analytics">
              <AnalyticsPanel />
            </TabsContent>
          )}

          {calendarOn && (
            <TabsContent value="calendar">
              <CalendarPanel />
            </TabsContent>
          )}

          <TabsContent value="settings">{settingsCard}</TabsContent>
        </Tabs>
      )}

      <Dialog open={pendingMode !== null} onOpenChange={(open) => !open && setPendingMode(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('loyaltyModeConfirmTitle')}</DialogTitle>
            <DialogDescription>
              {pendingMode === 'points' ? t('loyaltyModeToPoints') : t('loyaltyModeToCashback')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingMode(null)}>
              {t('cancel')}
            </Button>
            <Button type="button" onClick={confirmMode}>
              {t('confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FlagRow({
  label,
  hint,
  value,
  disabled,
  onChange,
  testId,
}: {
  label: string;
  hint: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
  testId: string;
}) {
  return (
    <label className="flex items-start justify-between gap-4">
      <span className="min-w-0">
        <span className="block font-medium text-foreground">{label}</span>
        <span className="block text-sm text-muted-foreground">{hint}</span>
      </span>
      <input
        type="checkbox"
        className="mt-1 h-5 w-5 shrink-0 accent-primary"
        checked={value}
        disabled={disabled}
        data-testid={testId}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

function CampaignSettingsForm({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('marketing');
  const [settings, setSettings] = useState<CampaignSettings | null>(null);

  useEffect(() => {
    marketingApi
      .campaignSettings()
      .then(setSettings)
      .catch(() => toast.error(t('loadFailed')));
  }, [t]);

  if (!settings) return null;

  const save = async () => {
    try {
      setSettings(
        await marketingApi.saveCampaignSettings({
          ...settings,
          sendMode: settings.sendMode === 'mock' ? 'mock' : 'dry_run',
        }),
      );
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  return (
    <div className="space-y-3 border-t border-border pt-4" data-testid="campaign-settings">
      <p className="font-medium text-foreground">{t('campaignSettingsTitle')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('sendMode')}</span>
          <select
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
            value={settings.sendMode === 'mock' ? 'mock' : 'dry_run'}
            disabled={!canEdit}
            onChange={(e) =>
              setSettings({ ...settings, sendMode: e.target.value as CampaignSettings['sendMode'] })
            }
          >
            <option value="dry_run">{t('modeDryRun')}</option>
            <option value="mock">{t('modeMock')}</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('frequencyCapDays')}</span>
          <Input
            type="number"
            min={0}
            max={90}
            value={settings.frequencyCapDays}
            disabled={!canEdit}
            onChange={(e) => setSettings({ ...settings, frequencyCapDays: Number(e.target.value) })}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('quietHoursStart')}</span>
          <Input
            type="time"
            value={settings.quietHoursStart}
            disabled={!canEdit}
            onChange={(e) => setSettings({ ...settings, quietHoursStart: e.target.value })}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('quietHoursEnd')}</span>
          <Input
            type="time"
            value={settings.quietHoursEnd}
            disabled={!canEdit}
            onChange={(e) => setSettings({ ...settings, quietHoursEnd: e.target.value })}
          />
        </label>
      </div>
      <p className="text-xs text-muted-foreground">{t('sendModeHint')}</p>
      {canEdit && (
        <Button type="button" variant="outline" onClick={save}>
          {t('save')}
        </Button>
      )}
    </div>
  );
}
