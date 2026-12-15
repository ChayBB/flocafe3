'use client';

import { useEffect, useId, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Lock,
  MinusCircle,
  Server,
  XCircle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';

type OrderingState = 'OPEN' | 'PAUSED' | 'CLOSING' | 'CLOSED';

interface GatewayStatus {
  cloud_enabled: boolean;
  settings: { enabled: boolean; port: number };
  runtime: {
    running: boolean;
    port: number | null;
    host: string | null;
    source: 'env' | 'settings';
    error: string | null;
    protocol: 'http' | 'https' | null;
    page_available: boolean;
  };
  network: { primary_ip: string; addresses: string[] };
  branch_host: string | null;
  certificate: {
    host: string | null;
    state: 'no_host' | 'none' | 'pending' | 'installed' | 'renewing';
    not_after: string | null;
    last_error: string | null;
    secure_storage: boolean;
  };
  guest_qr_enabled: boolean;
  ordering: { state: OrderingState; business_date: string } | null;
  duplicate_protection: boolean;
  server_app_guest_routes: boolean;
  cloud_sync: {
    available: boolean;
    pending: number;
    rejected: number;
    last_success_at: string | null;
    last_error: string | null;
    menu_ids_ready: boolean;
  };
}

type CheckId = keyof typeof checkTitle;
type CheckCode = keyof typeof checkMessage;

interface SelfCheckResult {
  checked_at: string;
  checks: {
    id: CheckId;
    status: 'ok' | 'warn' | 'fail' | 'skip';
    code: CheckCode;
    params: Record<string, string>;
  }[];
}

const checkTitle = {
  gateway: 'lomCheckGateway',
  page: 'lomCheckPage',
  port: 'lomCheckPort',
  domain: 'lomCheckDomain',
  dns: 'lomCheckDns',
  certificate: 'lomCheckCertificate',
  reach: 'lomCheckReach',
  ordering: 'lomCheckOrdering',
  sync: 'lomCheckSync',
} as const;

const checkMessage = {
  gateway_running: 'lomCk_gateway_running',
  gateway_error: 'lomCk_gateway_error',
  gateway_off: 'lomCk_gateway_off',
  page_ok: 'lomCk_page_ok',
  page_missing: 'lomCk_page_missing',
  port_standard: 'lomCk_port_standard',
  port_custom: 'lomCk_port_custom',
  domain_ok: 'lomCk_domain_ok',
  domain_none: 'lomCk_domain_none',
  dns_here: 'lomCk_dns_here',
  dns_elsewhere: 'lomCk_dns_elsewhere',
  dns_failed: 'lomCk_dns_failed',
  dns_skipped: 'lomCk_dns_skipped',
  cert_ok: 'lomCk_cert_ok',
  cert_expiring: 'lomCk_cert_expiring',
  cert_pending: 'lomCk_cert_pending',
  cert_none: 'lomCk_cert_none',
  cert_skipped: 'lomCk_cert_skipped',
  reach_ok: 'lomCk_reach_ok',
  reach_failed: 'lomCk_reach_failed',
  reach_loopback: 'lomCk_reach_loopback',
  reach_http: 'lomCk_reach_http',
  reach_wrong_cert: 'lomCk_reach_wrong_cert',
  reach_untrusted: 'lomCk_reach_untrusted',
  reach_skipped: 'lomCk_reach_skipped',
  ordering_open: 'lomCk_ordering_open',
  ordering_qr_off: 'lomCk_ordering_qr_off',
  ordering_closed: 'lomCk_ordering_closed',
  sync_ok: 'lomCk_sync_ok',
  sync_rejected: 'lomCk_sync_rejected',
  sync_menu_ids: 'lomCk_sync_menu_ids',
  sync_error: 'lomCk_sync_error',
  sync_off: 'lomCk_sync_off',
} as const;

const checkIcon = {
  ok: <CheckCircle2 size={18} className="shrink-0 text-emerald-600" aria-hidden />,
  warn: <AlertTriangle size={18} className="shrink-0 text-amber-600" aria-hidden />,
  fail: <XCircle size={18} className="shrink-0 text-destructive" aria-hidden />,
  skip: <MinusCircle size={18} className="shrink-0 text-muted-foreground" aria-hidden />,
} as const;

const orderingLabel = {
  OPEN: 'qcOrderAccessOpen',
  PAUSED: 'qcOrderAccessPaused',
  CLOSING: 'qcOrderAccessClosing',
  CLOSED: 'qcOrderAccessClosed',
} as const;

const certificateLabel = {
  no_host: 'lomCert_no_host',
  none: 'lomCert_none',
  pending: 'lomCert_pending',
  installed: 'lomCert_installed',
  renewing: 'lomCert_renewing',
} as const;

function Behaviour({
  state,
  children,
}: {
  state: 'on' | 'off' | 'locked' | 'unavailable';
  children: React.ReactNode;
}) {
  const icon =
    state === 'on' ? (
      <CheckCircle2 size={20} className="shrink-0 text-emerald-600" aria-hidden />
    ) : state === 'locked' ? (
      <Lock size={20} className="shrink-0 text-muted-foreground" aria-hidden />
    ) : state === 'off' ? (
      <XCircle size={20} className="shrink-0 text-muted-foreground" aria-hidden />
    ) : (
      <CircleDashed size={20} className="shrink-0 text-muted-foreground" aria-hidden />
    );
  return (
    <li className="flex items-start gap-3">
      {icon}
      <span className={state === 'unavailable' ? 'text-muted-foreground' : undefined}>
        {children}
      </span>
    </li>
  );
}

const fieldClass =
  'w-full rounded-full border border-border bg-background px-4 py-2 text-sm disabled:bg-muted disabled:text-muted-foreground';

/** Local Offline Mode: the guest-only gateway that serves table QR orders over the shop Wi-Fi. */
export function LocalOfflineModeSettings({ canManage }: { canManage: boolean }) {
  const t = useTranslations('settings');
  const titleId = useId();
  const portId = useId();
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [port, setPort] = useState('');
  const [saving, setSaving] = useState(false);
  const [selfCheck, setSelfCheck] = useState<SelfCheckResult | null>(null);
  const [selfCheckError, setSelfCheckError] = useState(false);
  const [checking, setChecking] = useState(false);
  const [certBusy, setCertBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);

  function apply(data: GatewayStatus) {
    setStatus(data);
    setEnabled(data.settings.enabled);
    setPort(String(data.settings.port));
  }

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<GatewayStatus>('/local-qr-gateway', { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) apply(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, []);

  async function save(nextEnabled = enabled, guestRoutes?: boolean) {
    setSaving(true);
    try {
      const { data } = await api.put<GatewayStatus>('/local-qr-gateway', {
        enabled: nextEnabled,
        port: Number(port),
        ...(guestRoutes === undefined ? {} : { server_app_guest_routes: guestRoutes }),
      });
      apply(data);
      toast.success(t('lomSaved'));
    } catch {
      toast.error(t('lomSaveError'));
    } finally {
      setSaving(false);
    }
  }

  async function requestCertificate() {
    setCertBusy(true);
    try {
      const { data } = await api.post<GatewayStatus>('/local-qr-gateway/certificate');
      apply(data);
    } catch {
      toast.error(t('lomSaveError'));
    } finally {
      setCertBusy(false);
    }
  }

  async function runSelfCheck() {
    setChecking(true);
    setSelfCheckError(false);
    try {
      const { data } = await api.post<SelfCheckResult>('/local-qr-gateway/self-check');
      setSelfCheck(data);
    } catch {
      setSelfCheckError(true);
    } finally {
      setChecking(false);
    }
  }

  function checkParams(params: Record<string, string>) {
    const next = { ...params };
    if (next.date) next.date = new Date(next.date).toLocaleDateString();
    if (next.state && next.state in orderingLabel)
      next.state = t(orderingLabel[next.state as OrderingState]);
    return next;
  }

  if (loadError) {
    return (
      <p
        role="alert"
        className="rounded-xl border border-border bg-card p-6 text-sm text-destructive"
      >
        {t('lomLoadError')}
      </p>
    );
  }
  if (!status) return null;

  const { runtime, network } = status;
  const others = network.addresses.filter((address) => address !== network.primary_ip);
  const portValid =
    /^\d+$/.test(port) &&
    (Number(port) === 443 || Number(port) >= 1024) &&
    Number(port) <= 65535 &&
    ![3001, 3002, 3003].includes(Number(port));
  const dirty = enabled !== status.settings.enabled || port !== String(status.settings.port);
  const offlineInUse = status.settings.enabled || runtime.running;
  const showDetails = offlineInUse || expanded;

  return (
    <section
      aria-labelledby={titleId}
      data-setting-section="local-offline-mode"
      className="space-y-5 rounded-xl border border-border bg-card p-6"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <Server size={24} className="mt-0.5 shrink-0" aria-hidden />
          <div>
            <h2 id={titleId} className="text-lg font-semibold text-foreground">
              {t('lomTitle')}
            </h2>
            <p className="text-sm text-muted-foreground">{t('lomSubtitle')}</p>
          </div>
        </div>
        <div role="radiogroup" aria-labelledby={titleId} className="flex shrink-0 gap-1">
          {([true, false] as const).map((value) => (
            <button
              key={String(value)}
              type="button"
              role="radio"
              aria-checked={enabled === value}
              disabled={!canManage || saving || runtime.source === 'env'}
              onClick={() => {
                setEnabled(value);
                if (portValid) void save(value);
              }}
              className={`rounded-full px-4 py-2 text-sm ${enabled === value ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'}`}
            >
              {t(value ? 'lomOn' : 'lomOff')}
            </button>
          ))}
        </div>
      </div>

      {!offlineInUse && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted/50 p-3 text-sm">
          <p className="text-muted-foreground">{t('lomFoldedHint')}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={expanded}
            data-testid="lom-details-toggle"
            onClick={() => setExpanded((value) => !value)}
          >
            {t(expanded ? 'lomHideDetails' : 'lomShowDetails')}
          </Button>
        </div>
      )}

      {showDetails && (
        <>
          {!status.guest_qr_enabled && (
            <p
              role="alert"
              className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
            >
              {t('lomGuestQrOff')}
            </p>
          )}

          <div className="space-y-4 border-t border-border pt-4">
            <h3 className="text-sm text-muted-foreground">{t('lomNetwork')}</h3>
            <div className="space-y-1">
              <p className="text-sm font-medium">{t('lomGatewayIp')}</p>
              <p className={fieldClass} data-testid="lom-gateway-ip">
                {network.primary_ip}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('lomGatewayIpHint', { others: others.length ? others.join(', ') : '-' })}
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium">{t('lomDomain')}</p>
              {status.branch_host ? (
                <p className={fieldClass} data-testid="lom-domain">
                  {status.branch_host}
                </p>
              ) : (
                <p className="text-sm text-amber-700 dark:text-amber-300">{t('lomDomainNone')}</p>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={portId} className="text-sm font-medium">
                  {t('lomPort')}
                </label>
                <input
                  id={portId}
                  inputMode="numeric"
                  value={port}
                  disabled={!canManage || saving || runtime.source === 'env'}
                  onChange={(event) => setPort(event.target.value.trim())}
                  aria-invalid={!portValid}
                  className={fieldClass}
                />
                <p className="text-xs text-muted-foreground">{t('lomPortHint')}</p>
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium">{t('lomConnectionMode')}</p>
                <p className={fieldClass}>
                  {t(status.cloud_enabled ? 'lomModeHybrid' : 'lomModeLocal')}
                </p>
              </div>
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium">{t('lomProtocol')}</p>
              <p className="text-sm text-muted-foreground" data-testid="lom-protocol">
                {status.certificate.state === 'installed' || status.certificate.state === 'renewing'
                  ? t('lomProtocolHttps', {
                      date: new Date(status.certificate.not_after ?? '').toLocaleDateString(),
                    })
                  : t('lomProtocolHttp')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(certificateLabel[status.certificate.state])}
                {status.certificate.last_error && (
                  <span className="ms-2 text-amber-700 dark:text-amber-300">
                    {t('lomCertError', { code: status.certificate.last_error })}
                  </span>
                )}
              </p>
              {!status.certificate.secure_storage && (
                <p className="text-xs text-destructive">{t('lomCertNoStorage')}</p>
              )}
              {canManage && status.certificate.host && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={certBusy}
                  onClick={() => void requestCertificate()}
                >
                  {t(certBusy ? 'lomCertWorking' : 'lomCertRequest')}
                </Button>
              )}
            </div>
            {canManage && dirty && (
              <Button
                type="button"
                size="sm"
                disabled={saving || !portValid}
                onClick={() => void save()}
              >
                {t('lomSave')}
              </Button>
            )}
          </div>

          <div className="space-y-2 border-t border-border pt-4 text-sm">
            <h3 className="text-muted-foreground">{t('lomStatus')}</h3>
            <p role="status">
              {runtime.running
                ? t('lomRunning', {
                    port: String(runtime.port),
                    protocol: (runtime.protocol ?? 'http').toUpperCase(),
                  })
                : runtime.error === 'EADDRINUSE'
                  ? t('lomPortInUse', { port: String(status.settings.port) })
                  : runtime.error
                    ? t('lomStartError', { code: runtime.error })
                    : t('lomStopped')}
            </p>
            {!runtime.page_available && (
              <p role="alert" className="text-xs text-destructive">
                {t('lomPageMissing')}
              </p>
            )}
            {runtime.source === 'env' && (
              <p className="text-xs text-muted-foreground">{t('lomEnvManaged')}</p>
            )}
          </div>

          <div className="space-y-3 border-t border-border pt-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-muted-foreground">{t('lomSelfCheckTitle')}</h3>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={checking}
                onClick={() => void runSelfCheck()}
              >
                {t(checking ? 'lomSelfChecking' : 'lomSelfCheck')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('lomSelfCheckHint')}</p>
            {selfCheckError && (
              <p role="alert" className="text-xs text-destructive">
                {t('lomSelfCheckFailed')}
              </p>
            )}
            {selfCheck && (
              <>
                <ul className="space-y-2" data-testid="lom-self-check">
                  {selfCheck.checks.map((item) => (
                    <li
                      key={item.id}
                      data-check={item.id}
                      data-status={item.status}
                      className="flex items-start gap-3"
                    >
                      {checkIcon[item.status]}
                      <span>
                        <span className="font-medium">{t(checkTitle[item.id])}</span>
                        <span className="block text-xs text-muted-foreground">
                          {t(checkMessage[item.code], checkParams(item.params))}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  {t('lomSelfCheckAt', {
                    time: new Date(selfCheck.checked_at).toLocaleTimeString(),
                  })}
                </p>
              </>
            )}
          </div>

          <div className="space-y-3 border-t border-border pt-4 text-sm">
            <h3 className="text-muted-foreground">{t('lomBehavior')}</h3>
            <ul className="space-y-3">
              <Behaviour state={status.settings.enabled ? 'on' : 'off'}>
                {t('lomAutoStart')}
              </Behaviour>
              <Behaviour state="locked">
                {t('lomBlockClosed')}
                {status.ordering && (
                  <span className="ms-2 text-muted-foreground">
                    {t('lomBlockClosedState', { state: t(orderingLabel[status.ordering.state]) })}
                  </span>
                )}
              </Behaviour>
              <Behaviour state={status.cloud_sync.available ? 'on' : 'off'}>
                {t('lomSync')}
                <span className="block text-xs text-muted-foreground" data-testid="lom-sync">
                  {status.cloud_sync.available
                    ? t('lomSyncState', {
                        pending: String(status.cloud_sync.pending),
                        last: status.cloud_sync.last_success_at
                          ? new Date(status.cloud_sync.last_success_at).toLocaleString()
                          : '-',
                      })
                    : t('lomSyncOff')}
                  {status.cloud_sync.rejected > 0 &&
                    ` ${t('lomSyncRejected', { count: String(status.cloud_sync.rejected) })}`}
                  {status.cloud_sync.last_error &&
                    ` ${t('lomCertError', { code: status.cloud_sync.last_error })}`}
                </span>
                {status.cloud_sync.available && !status.cloud_sync.menu_ids_ready && (
                  <span className="block text-xs text-amber-700 dark:text-amber-300">
                    {t('lomSyncMenuIds')}
                  </span>
                )}
              </Behaviour>
              <Behaviour state="locked">{t('lomDuplicate')}</Behaviour>
              <Behaviour state={status.server_app_guest_routes ? 'off' : 'on'}>
                {t('lomGatewayOnly')}
                <span className="block text-xs text-muted-foreground">
                  {t('lomGatewayOnlyHint')}
                </span>
                {canManage && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    data-testid="lom-gateway-only"
                    disabled={saving || !portValid}
                    onClick={() =>
                      void save(status.settings.enabled, !status.server_app_guest_routes)
                    }
                  >
                    {t(
                      status.server_app_guest_routes
                        ? 'lomGatewayOnlyTurnOn'
                        : 'lomGatewayOnlyTurnOff',
                    )}
                  </Button>
                )}
              </Behaviour>
            </ul>
          </div>
        </>
      )}
    </section>
  );
}
