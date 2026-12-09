'use client';

import { useEffect, useId, useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';

interface TrustedDevice {
  id: string;
  label: string;
  paired_by_name: string | null;
  paired_via: 'password' | 'code';
  created_at: string;
  last_seen_at: string | null;
}

const pairedViaLabel = {
  password: 'tdViaPassword',
  code: 'tdViaCode',
} as const;

/** Staff devices allowed to see the PIN picker, and one-time codes to pair new ones. */
export function TrustedDevicesSettings() {
  const t = useTranslations('settings');
  const titleId = useId();
  const { confirm, ConfirmDialog } = useConfirm();
  const [devices, setDevices] = useState<TrustedDevice[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ devices: TrustedDevice[] }>('/trusted-devices', { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setDevices(data.devices);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, []);

  async function createCode() {
    setBusy(true);
    try {
      const { data } = await api.post<{ code: string; expires_at: string }>(
        '/trusted-devices/pairing-code',
      );
      setCode(data);
    } catch {
      toast.error(t('tdError'));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string | null) {
    const ok = await confirm(t('tdRevokeHint'), {
      title: t(id ? 'tdRevokeTitle' : 'tdRevokeAllTitle'),
      confirmLabel: t('tdRevoke'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { data } = await api.delete<{ devices: TrustedDevice[] }>(
        id ? `/trusted-devices/${encodeURIComponent(id)}` : '/trusted-devices',
      );
      setDevices(data.devices);
    } catch {
      toast.error(t('tdError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      data-setting-section="trusted-devices"
      className="space-y-4 rounded-xl border border-border bg-card p-6"
    >
      <div className="flex items-start gap-3">
        <MonitorSmartphone size={24} className="mt-0.5 shrink-0" aria-hidden />
        <div>
          <h2 id={titleId} className="text-lg font-semibold text-foreground">
            {t('tdTitle')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('tdSubtitle')}</p>
        </div>
      </div>

      <div className="space-y-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => void createCode()}>
          {t('tdCreateCode')}
        </Button>
        {code && (
          <p className="text-sm" role="status">
            <span
              className="me-3 rounded-md bg-muted px-3 py-1 font-mono text-lg tracking-widest"
              data-testid="td-pairing-code"
            >
              {code.code.slice(0, 4)}-{code.code.slice(4)}
            </span>
            <span className="text-muted-foreground">
              {t('tdCodeHint', { time: new Date(code.expires_at).toLocaleTimeString() })}
            </span>
          </p>
        )}
      </div>

      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {t('tdError')}
        </p>
      ) : devices && devices.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('tdNone')}</p>
      ) : (
        devices && (
          <ul className="divide-y divide-border text-sm" data-testid="td-list">
            {devices.map((device) => (
              <li key={device.id} className="flex items-center justify-between gap-3 py-2">
                <span>
                  <span className="font-medium">{device.label || t('tdUnknownDevice')}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t('tdPairedBy', {
                      name: device.paired_by_name ?? '-',
                      via: t(pairedViaLabel[device.paired_via]),
                      date: new Date(device.created_at).toLocaleDateString(),
                      seen: device.last_seen_at
                        ? new Date(device.last_seen_at).toLocaleString()
                        : '-',
                    })}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void revoke(device.id)}
                >
                  {t('tdRevoke')}
                </Button>
              </li>
            ))}
          </ul>
        )
      )}
      {devices && devices.length > 1 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void revoke(null)}
        >
          {t('tdRevokeAll')}
        </Button>
      )}
      {ConfirmDialog}
    </section>
  );
}
