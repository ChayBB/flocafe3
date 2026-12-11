'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { X, ShoppingCart, Users, Printer, Loader2, ArrowRightLeft, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import TaxBreakdown from '@/components/pos/TaxBreakdown';
import api from '@/lib/api';
import {
  amountDue,
  checkCashierBillPrint,
  isAwaitingBillPayment,
  needsBillPrintBeforePayment,
  recordCashierBillPrint,
} from '@/lib/bill-print-flow';
import { useTranslations } from 'use-intl';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import toast from 'react-hot-toast';
import type { Table, Order, Bill, OrderItem } from '@/lib/types';
import { SplitCheckModal } from '@/components/pos/SplitCheckModal';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import MoveTableModal from '@/components/tables/MoveTableModal';
import EditOrderItemModal from '@/components/orders/EditOrderItemModal';
import { isTerminalItemStatus } from '../../../../shared/order-item-status';
import {
  itemAwaitingWeight,
  mergeOrderItemLines,
  orderAwaitingWeight,
  pendingPriceLabelKey,
} from '@/components/orders/OrderCard';
import { kdsItemLine } from '@/lib/item-options-note';
import {
  canCheckoutOrder,
  isOrderItemEditLocked,
  isOrderSettledPaid,
} from '@/lib/order-payment-state';
import {
  CHECKOUT_PRIMARY_CTA_CLASS,
  CheckoutHeaderChips,
  CheckoutQtyBadge,
  type CheckoutHeaderChipItem,
} from './checkout-ui';

interface Props {
  table: Table;
  currency: string;
  cartItemCount: number;
  onClose: () => void;
  onAddItems: (table: Table, order: Order) => void;
  /** Resolves true once the printer accepted the bill. */
  onPrintBill?: (bill: Bill, reservedWindow?: Window | null) => Promise<boolean>;
  reservePrintWindow?: () => Window | null | undefined;
  canGenerateBill: boolean;
  canReadBills?: boolean;
  onPayment: (bill: Bill, overridePin?: string) => void;
  onAddCartToOrder?: (table: Table, order: Order) => Promise<void> | void;
  onOrderMoved?: (result: { sourceTable: Table; targetTable: Table; order: Order }) => void;
  onRegisterDismissHandler?: (handler?: () => boolean) => void;
  tables?: Table[];
}

export default function TableCheckoutModal({
  table,

  cartItemCount,
  onClose,
  onAddItems,
  onPrintBill,
  reservePrintWindow,
  canGenerateBill,
  canReadBills = true,
  onPayment,
  onAddCartToOrder,
  onOrderMoved,
  onRegisterDismissHandler,
  tables,
}: Props) {
  const t = useTranslations('pos');
  const tOrders = useTranslations('orders');
  const tTables = useTranslations('tables');
  const tReceipt = useTranslations('receipt');
  const { currentTenant } = useAuthStore();
  const canMoveTable = tenantCan(currentTenant, 'tables.orders.move');
  const canEditItems = tenantCan(currentTenant, 'orders.item.edit');
  const canUpdateOrderStatus = tenantCan(currentTenant, 'orders.status.update');
  const [editingItem, setEditingItem] = useState<OrderItem | null>(null);
  const [openLine, setOpenLine] = useState<string | null>(null);
  const fmt = useFormatCurrency();
  const formatItemTotal = (value: unknown, fallback: unknown) => {
    const total = Number(value);
    if (Number.isFinite(total)) return fmt(total);
    const subtotal = Number(fallback);
    return fmt(Number.isFinite(subtotal) ? subtotal : 0);
  };
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [addingItems, setAddingItems] = useState(false);
  const [closingTable, setClosingTable] = useState(false);
  const closingTableRef = useRef(false);
  const [splitChecksEnabled, setSplitChecksEnabled] = useState(false);
  const [splitBill, setSplitBill] = useState<Bill | null>(null);
  const [splitCheckSaving, setSplitCheckSaving] = useState(false);
  const [printingBill, setPrintingBill] = useState(false);
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [moveTableBusy, setMoveTableBusy] = useState(false);
  const moveTableBusyRef = useRef(false);
  const handleMoveTableBusyChange = useCallback((busy: boolean) => {
    moveTableBusyRef.current = busy;
    setMoveTableBusy(busy);
  }, []);
  const [editItemBusy, setEditItemBusy] = useState(false);
  const editItemBusyRef = useRef(false);
  const handleEditItemBusyChange = useCallback((busy: boolean) => {
    editItemBusyRef.current = busy;
    setEditItemBusy(busy);
  }, []);
  const editItemDismissRef = useRef<(() => boolean) | undefined>(undefined);
  const registerEditItemDismiss = useCallback((handler?: () => boolean) => {
    editItemDismissRef.current = handler;
  }, []);

  const dismissHandlerRef = useRef<() => boolean>(() => true);
  useEffect(() => {
    dismissHandlerRef.current = () => {
      if (
        generating ||
        addingItems ||
        closingTable ||
        closingTableRef.current ||
        printingBill ||
        splitCheckSaving ||
        moveTableBusy ||
        moveTableBusyRef.current ||
        editItemBusy ||
        editItemBusyRef.current
      ) {
        return true;
      }
      if (splitBill) {
        setSplitBill(null);
        return true;
      }
      if (showMoveModal) {
        setShowMoveModal(false);
        return true;
      }
      if (editingItem) {
        if (editItemDismissRef.current) {
          return editItemDismissRef.current();
        }
        setEditingItem(null);
        return true;
      }
      onClose();
      return true;
    };
  });

  useEffect(() => {
    if (!onRegisterDismissHandler) return;
    onRegisterDismissHandler(() => dismissHandlerRef.current());
    return () => onRegisterDismissHandler(undefined);
  }, [onRegisterDismissHandler]);

  useEffect(() => {
    if (
      onRegisterDismissHandler ||
      typeof window === 'undefined' ||
      typeof window.addEventListener !== 'function'
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      dismissHandlerRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onRegisterDismissHandler]);

  const handleMoveTable = () => {
    setShowMoveModal(true);
  };

  useEffect(() => {
    const controller = new AbortController();
    const fetchOrder = async () => {
      try {
        const { data } = await api.get(`/tables/${table.id}`, { signal: controller.signal });
        const tbl = data.table;
        const activeOrder = tbl.activeOrder || tbl.current_order;
        if (activeOrder) {
          const orderRes = await api.get(`/orders/${activeOrder.id}`, {
            signal: controller.signal,
          });
          setOrder(orderRes.data.order);
        }
      } catch {
        if (controller.signal.aborted) return;
        toast.error(t('loadOrderFailed'));
      } finally {
        setLoading(false);
      }
    };
    fetchOrder();
    return () => controller.abort();
  }, [table.id, t]);

  useEffect(() => {
    api
      .get('/settings/split_checks_enabled')
      .then((res) => setSplitChecksEnabled(res.data?.setting?.value === 'true'))
      .catch(() => setSplitChecksEnabled(false));
  }, []);

  const handlePayment = (bill: Bill) => onPayment(bill.order || !order ? bill : { ...bill, order });

  const handleCheckout = async () => {
    if (!order || !canCheckoutOrder(order)) return;
    setGenerating(true);
    try {
      if (order.bill) {
        handlePayment({ ...order.bill, order });
        return;
      }
      const { data } = await api.post('/bills/generate', { order_id: order.id });
      handlePayment(data.bill);
    } catch {
      toast.error(t('generateBillFailed'));
    } finally {
      setGenerating(false);
    }
  };

  const handleCloseTable = async () => {
    if (!order || closingTableRef.current) return;
    closingTableRef.current = true;
    setClosingTable(true);
    try {
      await api.patch(`/orders/${order.id}/status`, { status: 'completed' });
      onClose();
    } catch (err: unknown) {
      const message = (err as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
      toast.error(typeof message === 'string' && message ? message : t('closeTableFailed'));
    } finally {
      closingTableRef.current = false;
      setClosingTable(false);
    }
  };

  const handlePrintBill = async () => {
    if (!order || !onPrintBill) return;
    const reservedWindow = reservePrintWindow?.();
    let windowTransferred = false;
    setPrintingBill(true);
    try {
      let currentOrder: Order;
      try {
        const { data } = await api.get(`/orders/${order.id}`);
        currentOrder = data.order as Order;
      } catch {
        toast.error(t('loadOrderFailed'));
        return;
      }
      setOrder(currentOrder);
      const printFirst = needsBillPrintBeforePayment(currentOrder);
      if (printFirst) {
        const check = await checkCashierBillPrint(currentOrder.id);
        if (check !== 'ok') {
          toast.error(
            check === 'serve_unconfirmed'
              ? tOrders('serveConfirmNeeded')
              : tOrders('billRequestFailed'),
          );
          return;
        }
      }
      if (
        currentOrder.bill?.split_group_id ||
        currentOrder.bills?.some((bill) => bill.split_group_id)
      )
        return;

      let targetBill = currentOrder.bill;
      if (!targetBill) {
        if (!canGenerateBill) return;
        const { data } = await api.post('/bills/generate', { order_id: currentOrder.id });
        targetBill = data.bill;
        setOrder({ ...currentOrder, bill: targetBill });
      }
      if (targetBill?.split_group_id) {
        const { data } = await api.get(`/orders/${currentOrder.id}`);
        setOrder(data.order as Order);
        return;
      }
      if (targetBill) {
        windowTransferred = true;
        const printed = await onPrintBill(
          { ...targetBill, order: targetBill.order ?? currentOrder },
          reservedWindow,
        );
        // Only a bill that actually printed waits for the cashier to confirm the payment.
        if (printed && printFirst) {
          if (await recordCashierBillPrint(currentOrder.id)) {
            const { data } = await api.get(`/orders/${currentOrder.id}`);
            setOrder(data.order as Order);
          } else toast.error(tOrders('billRequestFailed'));
        }
      }
    } catch {
      toast.error(t('generateBillFailed'));
    } finally {
      if (!windowTransferred && reservedWindow && !reservedWindow.closed) reservedWindow.close();
      setPrintingBill(false);
    }
  };

  const handleSplitCheck = async (sourceBill?: Bill) => {
    if (!order) return;
    setGenerating(true);
    try {
      const bill = sourceBill
        ? ((await api.get(`/bills/${sourceBill.id}`)).data.bill as Bill)
        : order.bill || (await api.post('/bills/generate', { order_id: order.id })).data.bill;
      const detailedBill = bill.order
        ? bill
        : ((await api.get(`/bills/${bill.id}`)).data.bill as Bill);
      const splitOrder = detailedBill.order as Order | undefined;
      const splitItems = (splitOrder?.items || []).filter(
        (item) => !isTerminalItemStatus(item.status),
      );
      const hasDivisibleItems =
        splitItems.length > 0 &&
        splitItems.every(
          (item) => Number.isSafeInteger(Number(item.quantity)) && Number(item.quantity) > 0,
        ) &&
        splitItems.reduce((total, item) => total + Number(item.quantity), 0) >= 2;
      if (splitOrder?.type !== 'dine_in' || !hasDivisibleItems) {
        toast.error(t('splitCheckFailed'));
        return;
      }
      setSplitBill(detailedBill);
    } catch {
      toast.error(t('splitCheckFailed'));
    } finally {
      setGenerating(false);
    }
  };

  const handleAddCartToOrder = async () => {
    if (!order || !onAddCartToOrder) return;
    setAddingItems(true);
    try {
      await onAddCartToOrder(table, order);
    } catch {
      toast.error(t('addItemsFailed'));
    } finally {
      setAddingItems(false);
    }
  };

  if (loading) {
    return (
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
        <div className="bg-card rounded-2xl p-8">
          <div className="w-8 h-8 border-4 border-brand border-t-transparent rounded-full animate-spin mx-auto" />
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
        <div className="bg-card rounded-2xl p-6 w-full max-w-md">
          <p className="text-muted-foreground text-center py-4">{t('noActiveOrder')}</p>
          <Button onClick={onClose} variant="outline" className="w-full">
            {t('close')}
          </Button>
        </div>
      </div>
    );
  }

  // Filter active items (not cancelled)
  const activeItems = (order.items || []).filter(
    (item: OrderItem) => !isTerminalItemStatus(item.status),
  );
  const billLines = mergeOrderItemLines(activeItems);
  const splitBills = (order.bills || []).filter((bill) => Boolean(bill.split_group_id));
  const awaitingWeight = orderAwaitingWeight(order);
  // An unpaid bill is printed first; the cashier then confirms the payment.
  const printFirst = needsBillPrintBeforePayment(order);
  const showPrintButton = Boolean(order.bill || canGenerateBill) && !isAwaitingBillPayment(order);
  const canCheckout = canCheckoutOrder(order);
  const isPaidOrder = isOrderSettledPaid(order);
  const itemEditLocked = isOrderItemEditLocked(order);
  const canAddItems = canCheckout && !itemEditLocked;
  const canCloseTable = isPaidOrder && canUpdateOrderStatus;
  const showPrintBillButton = splitBills.length === 0 && showPrintButton;
  const printBillButton = showPrintBillButton ? (
    <Button
      variant={printFirst ? 'default' : 'outline'}
      onClick={handlePrintBill}
      disabled={generating || printingBill || closingTable || awaitingWeight}
      className="rounded-xl bg-card font-medium dark:border-white/10"
    >
      {printingBill ? (
        <Loader2 size={15} className="animate-spin me-1.5" />
      ) : (
        <Printer size={15} className="me-1.5" />
      )}
      {tReceipt('printBill')}
    </Button>
  ) : null;
  const gridColsClass: Record<number, string> = {
    1: 'grid-cols-1',
    2: 'grid-cols-2',
    3: 'grid-cols-3',
  };
  const checkoutActionCount =
    (canAddItems ? 1 : 0) + (showPrintBillButton ? 1 : 0) + (printFirst ? 0 : 1);
  const closeTableActionCount = (showPrintBillButton ? 1 : 0) + (canCloseTable ? 1 : 0);
  const nonPayableActionCount = (showPrintBillButton ? 1 : 0) + 1;
  const headerChips: CheckoutHeaderChipItem[] = [
    { key: 'order', label: t('orderNumber', { number: order.order_number }) },
    ...(order.bill?.bill_number
      ? [{ key: 'bill', label: t('billNumber', { number: order.bill.bill_number }) }]
      : []),
  ];
  const formatBillStatusLabel = (status: string | undefined) => {
    if (status === 'paid') return t('paid');
    if (status === 'partial' || status === 'partially_paid') return tOrders('partiallyPaid');
    if (status === 'refunded') return tOrders('refunded');
    if (status === 'partially_refunded') return tOrders('partiallyRefunded');
    return t('unpaid');
  };

  return (
    <>
      {editingItem && (
        <EditOrderItemModal
          orderId={order.id}
          item={editingItem}
          onClose={() => setEditingItem(null)}
          onIdentityChanged={onClose}
          onSaved={() => {
            api
              .get(`/orders/${order.id}`)
              .then(({ data }) => setOrder(data.order as Order))
              .catch(() => toast.error(t('loadOrderFailed')));
          }}
        />
      )}
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
        <div className="bg-card rounded-2xl w-full max-w-md max-h-[85vh] flex flex-col">
          <div className="flex justify-between items-center p-5 border-b border-border">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-foreground">{table.name}</h2>
                <span
                  className={`px-2 py-0.5 text-xs font-medium rounded-full ${
                    order.bill?.payment_status === 'paid'
                      ? 'bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-300 border border-green-200 dark:border-green-800/40'
                      : 'bg-orange-100 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 border border-orange-200 dark:border-orange-800/40'
                  }`}
                >
                  {order.bill?.payment_status === 'paid' ? t('paid') : t('unpaid')}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                {t('orderNumber', { number: order.order_number })}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {canMoveTable && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleMoveTable}
                  className="text-xs h-8 gap-1.5"
                >
                  <ArrowRightLeft size={13} />
                  {tTables('moveTable')}
                </Button>
              )}
              <button
                type="button"
                onClick={() => dismissHandlerRef.current()}
                className="touch-target rounded-xl border border-border/75 bg-muted/40 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground dark:border-white/10"
                aria-label={t('close')}
              >
                <X size={20} />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5">
            {/* Existing order items - shown as disabled/reference */}
            <div className="mb-3">
              <p className="text-xs text-muted-foreground uppercase tracking-wider mb-2">
                {t('previousItems')}
              </p>
              <div className="space-y-1">
                {billLines.map((billLine) => {
                  const merged = billLine.items.length > 1;
                  const open = merged && openLine === billLine.key;
                  const rows = open ? billLine.items : [];
                  const first = billLine.items[0];
                  const line = kdsItemLine(first);
                  return (
                    <div key={billLine.key} className="space-y-1">
                      <div
                        data-testid="checkout-bill-line"
                        className="flex justify-between items-start py-1.5 px-2 bg-muted rounded-lg"
                      >
                        <button
                          type="button"
                          disabled={!merged}
                          onClick={() => setOpenLine(open ? null : billLine.key)}
                          className="flex-1 min-w-0 text-start disabled:cursor-default"
                          aria-expanded={merged ? open : undefined}
                        >
                          <p className="text-xs text-foreground font-medium">
                            {billLine.quantity}x {line.name}
                          </p>
                          {line.instructions && (
                            <p className="text-xs text-muted-foreground italic">
                              {line.instructions}
                            </p>
                          )}
                          {merged && (
                            <p className="text-xs text-muted-foreground">
                              {t('billLineRounds', { count: billLine.items.length })}
                            </p>
                          )}
                        </button>
                        <span className="text-xs text-muted-foreground ms-2 font-medium">
                          {itemAwaitingWeight(first)
                            ? t(pendingPriceLabelKey(first))
                            : merged
                              ? fmt(billLine.total)
                              : formatItemTotal(first.total, first.subtotal)}
                        </span>
                        {!merged && canEditItems && order.bill?.payment_status !== 'paid' && (
                          <button
                            type="button"
                            onClick={() => setEditingItem(first)}
                            className="ms-1 size-6 flex items-center justify-center text-muted-foreground hover:text-foreground rounded-md hover:bg-background"
                            title={tOrders('editItem')}
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                      </div>
                      {rows.map((item) => (
                        <div
                          key={item.id}
                          data-testid="checkout-bill-round"
                          className="ms-4 flex justify-between items-center py-1 px-2 rounded-lg border border-border"
                        >
                          <span className="flex-1 text-xs text-muted-foreground">
                            {item.quantity}x {line.name}
                          </span>
                          <span className="text-xs text-muted-foreground ms-2">
                            {formatItemTotal(item.total, item.subtotal)}
                          </span>
                          {canEditItems && order.bill?.payment_status !== 'paid' && (
                            <button
                              type="button"
                              onClick={() => setEditingItem(item)}
                              className="ms-1 size-6 flex items-center justify-center text-muted-foreground hover:text-foreground rounded-md hover:bg-background"
                              title={tOrders('editItem')}
                            >
                              <Pencil size={12} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="p-5 border-t border-border space-y-3">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t('subtotal')}</span>
              <span>{awaitingWeight ? 'XXXX' : fmt(Number(order.subtotal))}</span>
            </div>
            <TaxBreakdown
              taxAmount={Number(order.tax_amount)}
              taxBreakdown={order.tax_breakdown}
              theme="light"
            />
            <div className="flex justify-between text-lg font-bold">
              <span>{t('total')}</span>
              <span className="text-brand">
                {awaitingWeight ? 'XXXX' : fmt(Number(order.total))}
              </span>
            </div>
            {order.bill &&
              order.bill.payment_status !== 'paid' &&
              Number(order.bill.balance) > 0 && (
                <div className="flex justify-between text-sm font-medium">
                  <span className="text-orange-600">{t('balanceDue')}</span>
                  <span className="text-orange-600">
                    {awaitingWeight ? 'XXXX' : fmt(Number(order.bill.balance))}
                  </span>
                </div>
              )}

            {splitBills.length > 0 && (
              <div className="space-y-2">
                {splitBills.map((bill) => (
                  <div
                    key={bill.id}
                    className="flex items-center justify-between rounded-lg border p-2"
                  >
                    <div>
                      <p className="text-sm font-medium">{bill.split_label}</p>
                      <p className="text-xs text-muted-foreground">
                        {fmt(Number(bill.total))} · {bill.payment_status}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {splitChecksEnabled &&
                        canReadBills &&
                        order.type === 'dine_in' &&
                        bill.payment_status === 'unpaid' &&
                        Number(bill.paid_amount || 0) === 0 &&
                        !bill.payment_details && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleSplitCheck(bill)}
                            disabled={generating}
                          >
                            <Users size={14} className="me-1" />
                            {t('splitCheck')}
                          </Button>
                        )}
                      {bill.payment_status !== 'paid' && !printFirst && (
                        <Button size="sm" onClick={() => handlePayment(bill)}>
                          {t('pay')}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Show different buttons based on cart state */}
            {splitBills.length === 0 &&
              splitChecksEnabled &&
              canReadBills &&
              order.type === 'dine_in' &&
              (!order.bill ||
                (order.bill.payment_status === 'unpaid' &&
                  Number(order.bill.paid_amount || 0) === 0 &&
                  !order.bill.payment_details)) && (
                <Button
                  variant="outline"
                  onClick={() => handleSplitCheck()}
                  disabled={generating}
                  className="w-full"
                >
                  <Users size={15} className="me-2" />
                  {t('splitCheck')}
                </Button>
              )}
            {isPaidOrder ? (
              <div className="space-y-2">
                {cartItemCount > 0 && (
                  <p className="text-xs text-muted-foreground text-center">
                    {t('paidOrderCloseTableHint')}
                  </p>
                )}
                {closeTableActionCount > 0 && (
                  <div className={`grid ${gridColsClass[closeTableActionCount]} gap-2`}>
                    {printBillButton}
                    {canCloseTable && (
                      <Button
                        onClick={handleCloseTable}
                        disabled={closingTable || printingBill}
                        className={`rounded-xl font-semibold ${CHECKOUT_PRIMARY_CTA_CLASS}`}
                      >
                        {closingTable ? (
                          <>
                            <Loader2 size={15} className="animate-spin me-1.5" />
                            {t('closingTable')}
                          </>
                        ) : (
                          t('closeTable')
                        )}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ) : !canCheckout ? (
              <div className={`grid ${gridColsClass[nonPayableActionCount]} gap-2`}>
                {printBillButton}
                <Button
                  variant="outline"
                  onClick={() => dismissHandlerRef.current()}
                  disabled={closingTable || printingBill}
                  className="rounded-xl bg-card dark:border-white/10"
                >
                  {t('close')}
                </Button>
              </div>
            ) : cartItemCount > 0 ? (
              <div className="space-y-2">
                {canAddItems ? (
                  <Button
                    onClick={handleAddCartToOrder}
                    disabled={addingItems || generating || printingBill || closingTable}
                    className={`w-full rounded-xl font-semibold ${CHECKOUT_PRIMARY_CTA_CLASS}`}
                    size="lg"
                  >
                    <ShoppingCart size={16} className="me-2" />
                    {addingItems ? t('adding') : t('addToOrder', { count: cartItemCount })}
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground text-center">
                    {t('scheduledEditLockedPaid')}
                  </p>
                )}
                {printFirst && printBillButton}
                {!printFirst && splitBills.length === 0 && (
                  <Button
                    onClick={handleCheckout}
                    variant={canAddItems ? 'outline' : 'default'}
                    className={
                      canAddItems
                        ? 'w-full rounded-xl bg-card dark:border-white/10'
                        : `w-full rounded-xl font-semibold ${CHECKOUT_PRIMARY_CTA_CLASS}`
                    }
                    disabled={generating || addingItems || printingBill || closingTable}
                  >
                    {generating
                      ? t('generating')
                      : canAddItems
                        ? t('checkoutInstead')
                        : t('checkout')}
                  </Button>
                )}
              </div>
            ) : splitBills.length === 0 ? (
              <div className={`grid ${gridColsClass[checkoutActionCount]} gap-2`}>
                {canAddItems && (
                  <Button
                    variant="outline"
                    className="rounded-xl bg-card dark:border-white/10"
                    onClick={() => onAddItems(table, order)}
                    disabled={generating || printingBill || closingTable || awaitingWeight}
                  >
                    {t('addItems')}
                  </Button>
                )}
                {printBillButton}
                {!printFirst && (
                  <Button
                    onClick={handleCheckout}
                    disabled={generating || printingBill || closingTable || awaitingWeight}
                    className={`rounded-xl font-semibold ${CHECKOUT_PRIMARY_CTA_CLASS}`}
                  >
                    {generating
                      ? t('generating')
                      : isAwaitingBillPayment(order)
                        ? `${tOrders('confirmPayment')} ${fmt(amountDue(order))}`
                        : t('checkout')}
                  </Button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {splitBill && (
        <SplitCheckModal
          bill={splitBill}
          order={splitBill.order || order}
          onSubmittingChange={setSplitCheckSaving}
          onClose={() => {
            if (!splitCheckSaving) setSplitBill(null);
          }}
          onSplit={(bills) => {
            setOrder((current) => {
              if (!current) return current;
              const existingBills = current.bills || (current.bill ? [current.bill] : []);
              return {
                ...current,
                bill: bills[0],
                bills: [
                  ...existingBills.filter((existing) => existing.id !== splitBill.id),
                  ...bills,
                ],
              };
            });
            setSplitBill(null);
          }}
        />
      )}
      {showMoveModal && (
        <MoveTableModal
          sourceTable={table}
          tables={tables}
          onClose={() => setShowMoveModal(false)}
          onSuccess={(data) => {
            setShowMoveModal(false);
            onOrderMoved?.(data);
            onClose();
          }}
        />
      )}
    </>
  );
}
