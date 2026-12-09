'use client';

import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';

type OrderAccess = {
  state: 'OPEN' | 'PAUSED' | 'CLOSING' | 'CLOSED';
  business_date: string;
};

const stateLabel = {
  OPEN: 'qcOrderAccessOpen',
  PAUSED: 'qcOrderAccessPaused',
  CLOSING: 'qcOrderAccessClosing',
  CLOSED: 'qcOrderAccessClosed',
} as const;

export function CloudOrderAccess({ canManage }: { canManage: boolean }) {
  const t = useTranslations('settings');
  const titleId = useId();
  const [access, setAccess] = useState<OrderAccess | null>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'load' | 'save' | 'closed'>();

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ access: OrderAccess | null }>('/qr-cloud/order-access', { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setAccess(data.access);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('load');
      });
    return () => controller.abort();
  }, []);

  async function changeState(state: 'OPEN' | 'PAUSED') {
    setSaving(true);
    setError(undefined);
    try {
      const { data } = await api.post<{ access: OrderAccess }>('/qr-cloud/order-access', { state });
      setAccess(data.access);
      if (data.access.state !== state) setError('closed');
    } catch {
      setError('save');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="space-y-2 rounded-md border border-border p-3 text-sm"
    >
      <h4 id={titleId} className="font-medium">
        {t('qcOrderAccessTitle')}
      </h4>
      <p role="status">
        {access
          ? t(stateLabel[access.state])
          : t(access === null ? 'qcOrderAccessUnset' : 'qcUnchecked')}
        {access && <span className="ms-2 text-muted-foreground">{access.business_date}</span>}
      </p>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={access === undefined || saving || access?.state === 'OPEN'}
            onClick={() => void changeState('OPEN')}
          >
            {t(
              access?.state === 'PAUSED' || access?.state === 'CLOSING'
                ? 'qcOrderAccessResumeAction'
                : 'qcOrderAccessOpenAction',
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={
              access === undefined || saving || (access !== null && access.state !== 'OPEN')
            }
            onClick={() => void changeState('PAUSED')}
          >
            {t('qcOrderAccessPauseAction')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {t(
            error === 'load'
              ? 'qcOrderAccessLoadError'
              : error === 'save'
                ? 'qcOrderAccessSaveError'
                : 'qcOrderAccessDayClosed',
          )}
        </p>
      )}
    </section>
  );
}
