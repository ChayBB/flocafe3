'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { getCountryByCode, getCurrencyMinorUnitFactor } from '@/lib/countries';
import { marketingApi, marketingErrorCode } from './marketing-api';

interface Row {
  code: string;
  name: string;
  minSpend: string;
  multiplier: string;
  benefits: string;
}

export function TiersEditor() {
  const t = useTranslations('marketing');
  const tenant = useAuthStore((s) => s.currentTenant);
  const canManage = tenantCan(tenant, 'marketing.manage');
  const currency =
    tenant?.currency ||
    (tenant?.country ? getCountryByCode(tenant.country)?.currency : undefined) ||
    'THB';
  const minorFactor = getCurrencyMinorUnitFactor(currency);
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    marketingApi
      .tiers()
      .then((tiers) =>
        setRows(
          tiers.map((tier) => ({
            code: tier.code,
            name: tier.name,
            minSpend: String(tier.min_qualifying_cents / minorFactor),
            multiplier: String(tier.multiplier),
            benefits: tier.benefits ?? '',
          })),
        ),
      )
      .catch(() => toast.error(t('loadFailed')));
  }, [minorFactor, t]);

  const update = (index: number, patch: Partial<Row>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const save = async () => {
    setSaving(true);
    try {
      const saved = await marketingApi.saveTiers(
        rows.map((row) => ({
          code: row.code.trim().toLowerCase(),
          name: row.name.trim(),
          min_qualifying_cents: Math.round(Number(row.minSpend) * minorFactor),
          multiplier: Number(row.multiplier),
          benefits: row.benefits.trim() || null,
        })),
      );
      setRows(
        saved.map((tier) => ({
          code: tier.code,
          name: tier.name,
          minSpend: String(tier.min_qualifying_cents / minorFactor),
          multiplier: String(tier.multiplier),
          benefits: tier.benefits ?? '',
        })),
      );
      toast.success(t('saved'));
    } catch (error) {
      const code = marketingErrorCode(error);
      toast.error(
        code === 'tier_in_use'
          ? t('tierInUse')
          : code === 'tiers_invalid'
            ? t('tiersInvalid')
            : t('saveFailed'),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="marketing-tiers">
      <p className="text-sm text-muted-foreground">{t('tiersHint')}</p>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-start text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-start">{t('tierCode')}</th>
              <th className="px-3 py-2 text-start">{t('tierName')}</th>
              <th className="px-3 py-2 text-start">{t('tierMinSpend')}</th>
              <th className="px-3 py-2 text-start">{t('tierMultiplier')}</th>
              <th className="px-3 py-2 text-start">{t('tierBenefits')}</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row, index) => (
              <tr key={index}>
                <td className="px-3 py-2">
                  <Input
                    value={row.code}
                    disabled={!canManage}
                    onChange={(e) => update(index, { code: e.target.value })}
                  />
                </td>
                <td className="px-3 py-2">
                  <Input
                    value={row.name}
                    disabled={!canManage}
                    onChange={(e) => update(index, { name: e.target.value })}
                  />
                </td>
                <td className="px-3 py-2">
                  <Input
                    inputMode="decimal"
                    value={row.minSpend}
                    disabled={!canManage}
                    onChange={(e) => update(index, { minSpend: e.target.value })}
                  />
                </td>
                <td className="px-3 py-2">
                  <Input
                    inputMode="decimal"
                    value={row.multiplier}
                    disabled={!canManage}
                    onChange={(e) => update(index, { multiplier: e.target.value })}
                  />
                </td>
                <td className="px-3 py-2">
                  <Input
                    value={row.benefits}
                    disabled={!canManage}
                    onChange={(e) => update(index, { benefits: e.target.value })}
                  />
                </td>
                <td className="px-3 py-2">
                  {canManage && rows.length > 1 && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t('remove')}
                      onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                    >
                      <Trash2 size={15} />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canManage && (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={rows.length >= 10}
            onClick={() =>
              setRows((current) => [
                ...current,
                { code: '', name: '', minSpend: '', multiplier: '1', benefits: '' },
              ])
            }
          >
            <Plus size={15} className="me-1" />
            {t('addTier')}
          </Button>
          <Button type="button" disabled={saving} onClick={save}>
            {t('save')}
          </Button>
        </div>
      )}
    </div>
  );
}
