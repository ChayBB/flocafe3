'use client';

import { useState, type ReactNode } from 'react';
import {
  CircleAlert,
  CircleCheck,
  HandCoins,
  Info,
  ReceiptText,
  TriangleAlert,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { isCancelledItem } from '@/components/server-app/ItemStatus';
import type { GuestOrder, GuestOrderItem } from '@/components/server-app/GuestOrderHistory';

/** Rounds with the same backend line key, in first-ordered order; items without a key stay alone. */
export function guestBillLines(items: readonly GuestOrderItem[]) {
  const lines: { key: string; items: GuestOrderItem[]; quantity: number; total: number }[] = [];
  const byKey = new Map<string, (typeof lines)[number]>();
  for (const item of items) {
    const key = item.line_key ? `k:${item.line_key}` : `i:${item.id}`;
    const kept = byKey.get(key);
    if (kept) {
      kept.items.push(item);
      kept.quantity += Number(item.quantity) || 0;
      kept.total += Number(item.total) || 0;
      continue;
    }
    const line = {
      key,
      items: [item],
      quantity: Number(item.quantity) || 0,
      total: Number(item.total) || 0,
    };
    byKey.set(key, line);
    lines.push(line);
  }
  return lines;
}

type PaymentMethod = 'staff';

/** Why a guest's bill request failed, as the page reports it; null when it went through. */
export type GuestBillRequestFailure = 'nothing_to_bill' | 'weight_pending' | 'failed';

/** The guest's bill: what the table ordered, the backend's totals, and how to pay. */
export function GuestBill({
  order,
  tableName,
  formatPrice,
  onRequestBill,
}: {
  order: GuestOrder;
  tableName: string | null;
  formatPrice: (amount: number) => string;
  /** Asks staff to bring the bill. */
  onRequestBill: () => Promise<GuestBillRequestFailure | null>;
}) {
  const t = useTranslations('serverApp');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const tReceipt = useTranslations('receipt');
  const requested = Boolean(order.bill_requested_at);
  const [method, setMethod] = useState<PaymentMethod | null>(requested ? 'staff' : null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<GuestBillRequestFailure | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [showRequested, setShowRequested] = useState(false);
  const [openLine, setOpenLine] = useState<string | null>(null);
  const requestBill = async () => {
    setSending(true);
    setFailure(null);
    const result = await onRequestBill();
    setSending(false);
    setConfirming(false);
    setFailure(result);
    if (!result) setShowRequested(true);
  };
  const failureText = {
    nothing_to_bill: t('billRequestNothingYet'),
    weight_pending: t('billRequestWeightPending'),
    failed: t('billRequestFailedGuest'),
  };
  const { bill } = order;
  const billed = order.items.filter((item) => !isCancelledItem(item.status));
  const adjustments = (
    [
      [tCommon('discount'), -bill.discount_amount],
      [tReceipt('serviceCharge'), bill.service_charge],
      [bill.tax_included ? t('billTaxIncluded') : tCommon('tax'), bill.tax_amount],
      [tPos('roundOff'), bill.round_off],
    ] as [string, number][]
  ).filter(([, amount]) => amount !== 0);

  return (
    <>
      <div data-testid="server-app-guest-bill" className="flex-1 overflow-y-auto">
        <section className="px-5 pt-4 pb-5">
          <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
            <h3 className="text-lg font-bold">
              {t('billItemsHeading', { count: guestBillLines(billed).length })}
            </h3>
            {tableName && (
              <span
                data-testid="server-app-guest-bill-table"
                className="shrink-0 rounded-full bg-muted px-3 py-1 text-sm font-medium text-muted-foreground"
              >
                {t('billTable', { table: tableName })}
              </span>
            )}
          </div>
          <ul className="divide-y divide-border/60 border-b border-border">
            {guestBillLines(billed).map((line) => {
              const item = line.items[0];
              const orderedByOf = (round: GuestOrderItem) =>
                round.ordered_by ?? (round.ordered_by_guest ? t('guestLabel') : null);
              if (line.items.length === 1) {
                const orderedBy = orderedByOf(item);
                return (
                  <li key={line.key} data-testid="server-app-guest-bill-item" className="py-3">
                    <div className="flex items-start gap-3">
                      <Ltr className="w-8 shrink-0 font-bold text-brand tabular-nums">
                        {item.quantity}x
                      </Ltr>
                      <span className="min-w-0 flex-1 font-medium">{item.product_name}</span>
                      <Ltr className="shrink-0 tabular-nums">{formatPrice(item.total)}</Ltr>
                    </div>
                    {orderedBy && (
                      <p className="mt-1 ps-11 text-sm text-muted-foreground">
                        {t('orderedBy', { name: orderedBy })}
                      </p>
                    )}
                  </li>
                );
              }
              const open = openLine === line.key;
              return (
                <li key={line.key} data-testid="server-app-guest-bill-item" className="py-3">
                  <button
                    type="button"
                    aria-expanded={open}
                    data-testid="server-app-guest-bill-line"
                    onClick={() => setOpenLine(open ? null : line.key)}
                    className="flex w-full items-start gap-3 text-start"
                  >
                    <Ltr className="w-8 shrink-0 font-bold text-brand tabular-nums">
                      {line.quantity}x
                    </Ltr>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{item.product_name}</span>
                      <span className="block text-sm text-muted-foreground">
                        {tPos('billLineRounds', { count: line.items.length })}
                      </span>
                    </span>
                    <Ltr className="shrink-0 tabular-nums">{formatPrice(line.total)}</Ltr>
                  </button>
                  {open && (
                    <ul className="mt-2 space-y-1 ps-11 text-sm text-muted-foreground">
                      {line.items.map((round) => {
                        const orderedBy = orderedByOf(round);
                        return (
                          <li
                            key={round.id}
                            data-testid="server-app-guest-bill-round"
                            className="flex items-start justify-between gap-3"
                          >
                            <span className="min-w-0">
                              <Ltr className="tabular-nums">{round.quantity}x</Ltr>
                              {orderedBy ? ` · ${t('orderedBy', { name: orderedBy })}` : ''}
                            </span>
                            <Ltr className="shrink-0 tabular-nums">{formatPrice(round.total)}</Ltr>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          <dl className="space-y-1.5 pt-3 text-sm text-muted-foreground">
            {[[t('billSubtotal'), bill.subtotal] as [string, number], ...adjustments].map(
              ([label, amount]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt>{label}</dt>
                  <dd>
                    <Ltr className="tabular-nums">{formatPrice(amount)}</Ltr>
                  </dd>
                </div>
              ),
            )}
          </dl>
          <div className="mt-3 flex items-center justify-between gap-3 text-lg font-bold">
            <span>{bill.tax_amount ? t('billGrandTotalTaxIncluded') : t('billGrandTotal')}</span>
            <Ltr data-testid="server-app-guest-bill-total" className="tabular-nums">
              {formatPrice(bill.total)}
            </Ltr>
          </div>
        </section>

        <div aria-hidden="true" className="h-2 bg-muted" />
        <section className="px-5 pt-4 pb-6">
          <h3 className="text-lg font-bold">{t('paymentMethodHeading')}</h3>
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <Info size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
            {t('payAfterMealNotice')}
          </p>
          <div role="radiogroup" aria-label={t('paymentMethodHeading')} className="mt-3 space-y-2">
            <button
              type="button"
              role="radio"
              aria-checked={method === 'staff'}
              disabled={requested}
              onClick={() => setMethod('staff')}
              data-testid="server-app-guest-pay-staff"
              className={`flex w-full items-center gap-3 rounded-xl border-2 px-4 py-3.5 text-start transition-colors ${
                method === 'staff' ? 'border-brand bg-brand/5' : 'border-border'
              }`}
            >
              <HandCoins size={24} aria-hidden="true" className="shrink-0 text-brand" />
              <span className="flex-1 font-medium">{t('payWithStaff')}</span>
              <span
                aria-hidden="true"
                className={`flex size-5 shrink-0 items-center justify-center rounded-full border-2 ${
                  method === 'staff' ? 'border-brand' : 'border-muted-foreground/50'
                }`}
              >
                {method === 'staff' && <span className="size-2.5 rounded-full bg-brand" />}
              </span>
            </button>
          </div>
          {requested && (
            <p
              role="status"
              data-testid="server-app-guest-bill-requested"
              className="mt-4 flex items-start gap-2 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              <CircleCheck size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t('billRequestSent')}
            </p>
          )}
          {failure && !requested && (
            <p
              role="alert"
              data-testid="server-app-guest-bill-request-error"
              className="mt-4 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
            >
              <CircleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
              {failureText[failure]}
            </p>
          )}
        </section>
      </div>

      <footer className="shrink-0 border-t border-border bg-background px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          disabled={!method || sending || requested}
          onClick={() => setConfirming(true)}
          data-testid="server-app-guest-bill-continue"
          className="h-12 w-full rounded-xl bg-brand text-base font-semibold text-white hover:bg-brand/90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {requested
            ? t('billRequestedGuest')
            : sending
              ? t('billRequestSending')
              : tCommon('continue')}
        </button>
      </footer>

      <Dialog open={confirming} onOpenChange={(next) => !next && !sending && setConfirming(false)}>
        <DialogContent
          data-testid="server-app-guest-bill-confirm"
          showCloseButton={false}
          className="max-w-[calc(100%-2.5rem)] gap-0 rounded-2xl p-6 text-center sm:max-w-sm"
        >
          <BillArt icon={<ReceiptText size={40} aria-hidden="true" />} badge="฿" />
          <DialogTitle className="mt-4 text-xl font-bold">{t('billConfirmTitle')}</DialogTitle>
          <DialogDescription className="mt-4 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-start text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
            <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
            {t('billConfirmWarning')}
          </DialogDescription>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={sending}
              onClick={() => setConfirming(false)}
              data-testid="server-app-guest-bill-confirm-cancel"
              className="h-12 rounded-xl border-2 border-border text-base font-semibold hover:bg-muted disabled:opacity-50"
            >
              {tCommon('cancel')}
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => void requestBill()}
              data-testid="server-app-guest-bill-confirm-ok"
              className="h-12 rounded-xl bg-brand text-base font-semibold text-white hover:bg-brand/90 disabled:opacity-60"
            >
              {sending ? t('billRequestSending') : tCommon('confirm')}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showRequested} onOpenChange={setShowRequested}>
        <DialogContent
          data-testid="server-app-guest-bill-requested-modal"
          showCloseButton={false}
          className="max-w-[calc(100%-2.5rem)] gap-0 rounded-2xl p-6 text-center sm:max-w-sm"
        >
          <BillArt
            icon={<HandCoins size={40} aria-hidden="true" />}
            badge={<CircleCheck size={16} aria-hidden="true" />}
          />
          <DialogTitle className="mt-4 text-xl font-bold">{t('billRequestedTitle')}</DialogTitle>
          <DialogDescription className="mt-2 text-sm text-muted-foreground">
            {t('billRequestedSubtitle')}
          </DialogDescription>
          <button
            type="button"
            onClick={() => setShowRequested(false)}
            data-testid="server-app-guest-bill-requested-ok"
            className="mt-6 h-12 w-full rounded-xl bg-brand text-base font-semibold text-white hover:bg-brand/90"
          >
            {t('billRequestedOk')}
          </button>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A soft brand tile with a large icon and a small round badge, used on the bill modals. */
function BillArt({ icon, badge }: { icon: ReactNode; badge: ReactNode }) {
  return (
    <div aria-hidden="true" className="relative mx-auto flex size-24 items-center justify-center">
      <div className="absolute inset-0 rotate-6 rounded-3xl bg-brand/15" />
      <div className="relative flex size-20 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        {icon}
      </div>
      <span className="absolute -end-1 -bottom-1 flex size-8 items-center justify-center rounded-full bg-amber-400 text-sm font-bold text-white shadow ring-4 ring-background">
        {badge}
      </span>
    </div>
  );
}
