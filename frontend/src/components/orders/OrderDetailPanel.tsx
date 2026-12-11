'use client';

import {
  OrderStatusBadge,
  allServedConfirmed,
  isAwaitingBillPayment,
} from '@/components/orders/BillRequestBadge';
import { amountDue, needsBillPrintBeforePayment } from '@/lib/bill-print-flow';
import {
  OrderFoodProgressBar,
  OrderFoodStageCounts,
  type FoodStage,
} from '@/components/orders/OrderFoodStatusBar';
import { useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import {
  Utensils,
  ShoppingBag,
  Truck,
  Globe,
  Clock,
  Printer,
  MoreHorizontal,
  User,
  Plus,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  CreditCard,
  RotateCcw,
  Send,
  AlertCircle,
  MapPin,
  Info,
  FileText,
  Ban,
  Trash2,
  Lock,
  XCircle,
  Loader2,
  ClipboardList,
  Bike,
  Pencil,
  UserCog,
  Tag,
  CheckCircle2,
  ArrowLeftRight,
  Merge,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { Order, OrderItem, Bill, Customer } from '@/lib/types';
import { OrderTableChangeBadges } from './OrderTableChangeBadges';
import { formatOrderCancellationReason } from './order-cancellation-reason';
import { receiptChargeLines } from '@/lib/charges';
import { Ltr } from '@/components/layout/Ltr';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import { parseDbTimestamp } from '@/lib/utils';
import { kdsItemLine } from '@/lib/item-options-note';
import { useAuthStore } from '@/store/auth';
import { isTerminalItemStatus } from '../../../../shared/order-item-status';
import { ROLE_ACCESS, hasRole } from '../../../../shared/role-permissions';
import {
  canCheckoutOrder,
  getOrderBills,
  getRefundEligibleBills,
  isBillPayableForCheckout,
  isOrderCustomerEditLocked,
  canLinkMemberToOrder,
  isOrderItemEditLocked,
  orderHasCollectedFunds,
  resolveOrderPaymentStatus,
} from '@/lib/order-payment-state';
import PendingOrderItemEdits from './PendingOrderItemEdits';
import { getPaymentCorrectionUnavailableMessage } from './CorrectPaymentMethodModal';
import {
  itemStatusDot,
  whatsappReceiptStatusBadge,
  itemAwaitingWeight,
  mergeOrderItemLines,
  orderAwaitingWeight,
  orderPendingLabelKey,
  pendingPriceLabelKey,
  ORDER_TYPE_KEYS,
} from './OrderCard';

/** Callbacks the Orders page already owns; the panel composes them and never
 * reimplements billing, checkout, cancel or refund behaviour. */
export interface OrderDetailPanelProps {
  order: Order | null;
  orderNotInCurrentList?: boolean;
  orderMissing?: boolean;
  settledTransition?: 'completed' | 'cancelled' | null;
  hasRemainingOrdersInTab?: boolean;
  onAdvanceAfterSettle?: () => void;
  onViewInCompleted?: () => void;
  now: number;
  canCancelItems: boolean;
  canEditItems?: boolean;
  onEditItem?: (order: Order, item: OrderItem) => void;
  onWeighItem?: (order: Order, item: OrderItem) => void;
  canOverridePrice?: boolean;
  onOverridePrice?: (order: Order, item: OrderItem) => void;
  canRestoreItems: boolean;
  canRefund: boolean;
  isWhatsAppReady: boolean;
  printHistory: Record<
    number,
    { id: number; print_type: string; user_name: string; printed_at: string }[]
  >;
  generatingBillId: number | null;
  printingBillId: number | null;
  printingSlipOrderId?: number | null;
  sendingWaOrderId: number | null;
  cancellingOrderId: number | null;
  convertingOrderId: number | null;
  isLinkingCustomer?: boolean;
  linkCustomerSearch?: string;
  linkCustomerResults?: Customer[];
  linkingCustomer?: boolean;
  onBack?: () => void;
  onCheckout: (orderId: number) => void;
  onPayBill?: (bill: Bill) => void;
  onAddItems: (order: Order) => void;
  onRefund: (order: Order, bills: Bill[]) => void;
  onCorrectPaymentMethod?: (order: Order, bills: Bill[]) => void;
  onConvertToTakeaway: (order: Order) => void;
  onTransferTable?: (order: Order, mode: 'move' | 'merge') => void;
  onCancelOrder: (order: Order) => void;
  onPrint: (billId: number) => void;
  onPrintOrder?: (order: Order) => void;
  onPrintDeliverySlip?: (order: Order) => void;
  onSendWhatsApp: (order: Order) => void;
  onLinkCustomer: (orderId: number) => void;
  onCancelLinkCustomer?: () => void;
  onSearchCustomer?: (query: string) => void;
  onSelectCustomer?: (orderId: number, customerId: string) => void;
  onCreateCustomer?: (orderId: number, search: string) => void;
  onCreateNewOrderForCustomer: (order: Order) => void;
  onPrintEnglish?: (billId: number) => void;
  onDeleteItem?: (orderId: number, itemId: number) => void;
  onVoidItem?: (orderId: number, itemId: number, productName: string) => void;
  onRestoreItem?: (orderId: number, itemId: number) => void;
  onItemEditResolved?: (orderId: number) => Promise<boolean> | void;
}

type PaymentDetailLine = NonNullable<Bill['payment_details']>[number];

export function normalizeBillPaymentDetails(raw: unknown): PaymentDetailLine[] {
  if (Array.isArray(raw)) {
    return raw.filter(
      (line): line is PaymentDetailLine => Boolean(line) && typeof line === 'object',
    );
  }
  if (raw && typeof raw === 'object') {
    return [raw as PaymentDetailLine];
  }
  return [];
}

function OrderDetailContent({
  order,
  now,
  canCancelItems,
  canEditItems = false,
  onEditItem,
  onWeighItem,
  canOverridePrice = false,
  onOverridePrice,
  canRestoreItems,
  canRefund,
  isWhatsAppReady,
  printHistory,
  generatingBillId,
  printingBillId,
  printingSlipOrderId,
  sendingWaOrderId,
  cancellingOrderId,
  convertingOrderId,
  isLinkingCustomer,
  linkCustomerSearch,
  linkCustomerResults,
  linkingCustomer,
  onCheckout,
  onPayBill,
  onAddItems,
  onRefund,
  onCorrectPaymentMethod,
  onConvertToTakeaway,
  onTransferTable,
  onCancelOrder,
  onPrint,
  onPrintOrder,
  onPrintDeliverySlip,
  onSendWhatsApp,
  onLinkCustomer,
  onCancelLinkCustomer,
  onSearchCustomer,
  onSelectCustomer,
  onCreateCustomer,
  onCreateNewOrderForCustomer,
  onPrintEnglish,
  onDeleteItem,
  onVoidItem,
  onRestoreItem,
  onItemEditResolved,
}: OrderDetailPanelProps & { order: Order }) {
  const tOrders = useTranslations('orders');
  const tServerApp = useTranslations('serverApp');
  const tTables = useTranslations('tables');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const tReceipt = useTranslations('receipt');
  const tWhatsappStatus = useTranslations('whatsapp.status');
  const fmt = useFormatCurrency();
  const { formatTime, formatDateTime } = useFormatDate();

  const [showOrderNotes, setShowOrderNotes] = useState(false);
  const [showVoidedItems, setShowVoidedItems] = useState(false);
  const [showPrintActivity, setShowPrintActivity] = useState(false);
  const [pendingResolveIds, setPendingResolveIds] = useState<number[]>([]);
  const [openLine, setOpenLine] = useState<string | null>(null);
  const [foodFilter, setFoodFilter] = useState<{ orderId: number; stage: FoodStage } | null>(null);
  const itemEditBlocked = (itemId: number) => pendingResolveIds.includes(itemId);

  const activeItems = (order.items || []).filter((i) => !isTerminalItemStatus(i.status));
  const showFoodStatus = order.status !== 'cancelled' && !allServedConfirmed(order.items ?? []);
  // The filter belongs to the order it was picked on, so opening another order shows everything.
  const stageFilter = showFoodStatus && foodFilter?.orderId === order.id ? foodFilter.stage : null;
  const shownItems = stageFilter
    ? activeItems.filter((item) => item.status === stageFilter)
    : activeItems;
  const awaitingWeight = orderAwaitingWeight(order);
  const money = (amount: number) => (awaitingWeight ? 'XXXX' : fmt(amount));
  const inactiveItems = (order.items || []).filter(
    (i) => ['cancelled', 'voided', 'refunded'].includes(i.status) && !i.superseded,
  );

  const bill = order.bill;
  const isPaid = bill?.payment_status === 'paid';
  const payStatus = resolveOrderPaymentStatus(order);

  const orderBills = getOrderBills(order);
  const splitBills = orderBills.filter((candidate) => Boolean(candidate.split_group_id));
  const paymentReferences = orderBills.flatMap((candidate) =>
    normalizeBillPaymentDetails(candidate.payment_details).filter((line) =>
      Boolean(line.transaction_id),
    ),
  );
  const canPaySplitBill = isBillPayableForCheckout;
  const hasUnpaidSplitBills = splitBills.some(canPaySplitBill);
  const paidBills = getRefundEligibleBills(order);
  const storeRole = useAuthStore(
    (s) => s.currentTenant?.role ?? (s.user as { role?: string } | null)?.role,
  );
  const authRole =
    storeRole ??
    useAuthStore.getState?.()?.currentTenant?.role ??
    (useAuthStore.getState?.()?.user as { role?: string } | null)?.role;
  const correctablePaidBills = orderBills.filter((b) => b.payment_status === 'paid');
  const canCorrectPaymentMethod =
    Boolean(onCorrectPaymentMethod) &&
    hasRole(authRole, ROLE_ACCESS.ownerManager) &&
    correctablePaidBills.length > 0;
  const hasCorrectablePayment = correctablePaidBills.some(
    (b) => b.payment_method_correction?.correctable === true,
  );
  const primaryCorrectionUnavailableReason =
    correctablePaidBills.find(
      (b) => b.payment_method_correction && !b.payment_method_correction.correctable,
    )?.payment_method_correction?.reason ?? null;
  const correctionUnavailableText = !hasCorrectablePayment
    ? getPaymentCorrectionUnavailableMessage(tOrders, primaryCorrectionUnavailableReason)
    : undefined;
  const hasEligibleRefund = paidBills.length > 0;
  const hasCollectedFunds = orderHasCollectedFunds(order);
  const customerEditLocked = isOrderCustomerEditLocked(order);
  const canLinkMember = canLinkMemberToOrder(order);
  const itemEditLocked = isOrderItemEditLocked(order);
  const canCheckout = canCheckoutOrder(order);
  const canAddItems = !isPaid && !itemEditLocked;
  const canSendWhatsAppReceipt =
    (isPaid || order.status === 'completed') && isWhatsAppReady && Boolean(order.customer?.phone);
  const cancelRequiresPin =
    order.status !== 'pending' ||
    Boolean(
      order.items?.some((i) => ['preparing', 'ready', 'served', 'completed'].includes(i.status)),
    ) ||
    hasCollectedFunds;

  const hasPaidBill =
    order.bills?.some((candidate) => candidate.payment_status === 'paid') ?? isPaid;
  const receiptStatusBadge =
    isWhatsAppReady && hasPaidBill && order.whatsapp_receipt_status
      ? whatsappReceiptStatusBadge[order.whatsapp_receipt_status] || null
      : null;
  const receiptStatusLabel = receiptStatusBadge
    ? receiptStatusBadge.labelKey === 'sent'
      ? tOrders('receiptSent')
      : receiptStatusBadge.labelKey === 'failed'
        ? tOrders('sendFailed')
        : tWhatsappStatus(receiptStatusBadge.labelKey)
    : '';

  const subtotal = bill ? Number(bill.subtotal) : Number(order.subtotal);
  const discount = bill ? Number(bill.discount_amount) : Number(order.discount_amount);
  const tax = bill ? Number(bill.tax_amount) : Number(order.tax_amount);
  const total = bill ? Number(bill.total) : Number(order.total);
  const deliveryCharge = bill
    ? Number(bill.delivery_charge || 0)
    : Number(order.delivery_charge || 0);
  const serviceCharge = bill ? Number(bill.service_charge || 0) : Number(order.service_charge || 0);
  const packagingCharge = bill
    ? Number(bill.packaging_charge || 0)
    : Number(order.packaging_charge || 0);
  const customCharges = receiptChargeLines(
    bill ? bill.charges_breakdown : order.charges_breakdown,
  ).filter((charge) => charge.id !== 'service_charge' && charge.id !== 'packaging_charge');

  const orderPrints = bill?.id ? printHistory[bill.id] || [] : [];
  const printCount = orderPrints.length;

  const getTimeSince = (createdAt: string) => {
    const minutes = Math.floor((now - parseDbTimestamp(createdAt).getTime()) / 60000);
    if (minutes < 1) return tCommon('justNow');
    if (minutes < 60) return tCommon('timeMinutesAgo', { m: minutes });
    return tCommon('timeHoursMinutesAgo', { h: Math.floor(minutes / 60), m: minutes % 60 });
  };

  const awaitingBillPayment = isAwaitingBillPayment(order);
  // An unpaid bill is printed first; the cashier then confirms the payment.
  const printBillFirst = needsBillPrintBeforePayment(order);
  const checkoutButtonLabel =
    generatingBillId === order.id
      ? tOrders('generating')
      : payStatus === 'partial'
        ? tOrders('takePayment')
        : awaitingBillPayment
          ? `${tOrders('confirmPayment')} ${money(amountDue(order))}`
          : tOrders('checkout');

  const orderTypeIcon = (() => {
    switch (order.type) {
      case 'dine_in':
        return <Utensils size={13} className="shrink-0 text-muted-foreground" />;
      case 'delivery':
        return <Truck size={13} className="shrink-0 text-muted-foreground" />;
      case 'online':
        return <Globe size={13} className="shrink-0 text-muted-foreground" />;
      default:
        return <ShoppingBag size={13} className="shrink-0 text-muted-foreground" />;
    }
  })();

  const renderItemRow = (item: OrderItem, nested = false) => {
    const dotConfig = itemStatusDot[item.status] || itemStatusDot.pending;
    const { name: heading, instructions } = kdsItemLine(item);
    return (
      <div
        key={item.id}
        data-testid={nested ? 'order-detail-item-round' : 'order-detail-item'}
        className={nested ? 'text-sm ps-3 border-s-2 border-border' : 'text-sm'}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${dotConfig.dot}`}
              title={tOrders(dotConfig.labelKey)}
            />
            <span className="font-semibold text-foreground shrink-0">{item.quantity}x</span>
            <span className="text-foreground truncate" title={heading}>
              {heading}
            </span>
            {item.weight != null && (
              <span className="text-xs text-muted-foreground shrink-0 tabular-nums">
                {tOrders('weightAmount', { weight: Number(item.weight).toFixed(2) })}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {itemAwaitingWeight(item) ? (
              onWeighItem && !isPaid && order.status !== 'completed' ? (
                <button
                  type="button"
                  onClick={() => onWeighItem(order, item)}
                  className="font-semibold text-orange-600 dark:text-orange-400 underline underline-offset-2 hover:text-orange-700 dark:hover:text-orange-300"
                >
                  {tPos(pendingPriceLabelKey(item))}
                </button>
              ) : (
                <span className="font-semibold text-orange-600 dark:text-orange-400">
                  {tPos(pendingPriceLabelKey(item))}
                </span>
              )
            ) : (
              <span className="text-muted-foreground font-medium">{fmt(Number(item.total))}</span>
            )}
            {canEditItems &&
              onEditItem &&
              !isPaid &&
              !itemEditLocked &&
              !['completed', 'cancelled'].includes(order.status) &&
              !itemEditBlocked(item.id) && (
                <button
                  type="button"
                  onClick={() => onEditItem(order, item)}
                  className="size-8 flex items-center justify-center text-muted-foreground hover:text-foreground rounded-md hover:bg-muted transition-colors"
                  title={tOrders('editItem')}
                >
                  <Pencil size={14} />
                </button>
              )}
            {canOverridePrice &&
              onOverridePrice &&
              !isPaid &&
              !itemEditLocked &&
              !['completed', 'cancelled'].includes(order.status) &&
              !['cancelled', 'voided', 'void_adjustment'].includes(item.status) &&
              !itemEditBlocked(item.id) && (
                <button
                  type="button"
                  onClick={() => onOverridePrice(order, item)}
                  className="size-8 flex items-center justify-center text-muted-foreground hover:text-foreground active:scale-95 rounded-md hover:bg-muted transition-colors touch-manipulation"
                  title={tOrders('overridePrice')}
                >
                  <Tag size={14} />
                </button>
              )}
            {canCancelItems &&
              !isPaid &&
              !itemEditLocked &&
              !['completed', 'cancelled'].includes(order.status) &&
              !itemEditBlocked(item.id) && (
                <div className="flex items-center gap-1 ms-1">
                  {(item.status === 'pending' || item.status === 'preparing') && onDeleteItem && (
                    <button
                      type="button"
                      onClick={() => onDeleteItem(order.id, item.id)}
                      className="size-8 flex items-center justify-center text-red-400 hover:text-red-600 rounded-md hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                      title={tCommon('removeItem')}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                  {item.status === 'ready' && onVoidItem && (
                    <button
                      type="button"
                      onClick={() => onVoidItem(order.id, item.id, heading)}
                      className="size-8 flex items-center justify-center text-red-400 hover:text-red-600 rounded-md hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                      title={tOrders('voidItem')}
                    >
                      <Ban size={14} />
                    </button>
                  )}
                </div>
              )}
          </div>
        </div>
        {Boolean(item.price_overridden) && (
          <div className="ps-6 mt-0.5 text-xs text-amber-600 dark:text-amber-400">
            {tOrders('priceOverriddenMenu', {
              price: fmt(Number(item.original_unit_price ?? 0)),
            })}
          </div>
        )}
        {instructions && (
          <div className="ps-6 mt-0.5 text-xs text-red-500/90 italic">
            &quot;{instructions}&quot;
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-card">
      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div className="px-4 py-3 bg-muted/40 border-b border-border shrink-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span className="font-bold text-lg text-foreground tracking-tight">
              #<Ltr>{order.order_number}</Ltr>
            </span>
            {awaitingWeight && (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-orange-100 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300">
                {tPos(orderPendingLabelKey(order))}
              </span>
            )}
            <OrderStatusBadge order={order} showRequester hideInService />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {(bill ||
              (onPrintOrder && order.type === 'dine_in' && order.status !== 'cancelled')) && (
              <Button
                variant="outline"
                size="icon"
                onClick={() => {
                  if (bill) onPrint(bill.id);
                  else if (onPrintOrder) onPrintOrder(order);
                }}
                disabled={
                  (bill && printingBillId === bill.id) ||
                  generatingBillId === order.id ||
                  awaitingWeight
                }
                className="size-9 rounded-lg border-border/70 text-muted-foreground hover:text-foreground"
                title={printCount > 0 ? tCommon('reprint') : tCommon('print')}
              >
                {(bill && printingBillId === bill.id) || generatingBillId === order.id ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Printer size={17} />
                )}
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="size-9 rounded-lg border-border/70 text-muted-foreground hover:text-foreground"
                >
                  <MoreHorizontal size={17} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {order.type === 'dine_in' && !['completed', 'cancelled'].includes(order.status) && (
                  <DropdownMenuItem
                    onClick={() => onConvertToTakeaway(order)}
                    disabled={convertingOrderId === order.id}
                  >
                    <ShoppingBag size={14} className="me-2" />
                    {convertingOrderId === order.id
                      ? tOrders('converting')
                      : tOrders('convertToTakeaway')}
                  </DropdownMenuItem>
                )}
                {onTransferTable &&
                  order.type === 'dine_in' &&
                  order.table_id &&
                  !['completed', 'cancelled'].includes(order.status) && (
                    <>
                      <DropdownMenuItem onClick={() => onTransferTable(order, 'move')}>
                        <ArrowLeftRight size={14} className="me-2" />
                        {tServerApp('moveTable')}
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => onTransferTable(order, 'merge')}>
                        <Merge size={14} className="me-2" />
                        {tServerApp('mergeTable')}
                      </DropdownMenuItem>
                    </>
                  )}
                {!customerEditLocked && (
                  <DropdownMenuItem onClick={() => onLinkCustomer(order.id)}>
                    <User size={14} className="me-2" />
                    {order.customer ? tOrders('changeCustomer') : tOrders('linkCustomer')}
                  </DropdownMenuItem>
                )}
                {bill && !awaitingWeight && onPrintEnglish && (
                  <DropdownMenuItem
                    data-testid="print-bill-english"
                    onClick={() => onPrintEnglish(bill.id)}
                  >
                    <Printer size={14} className="me-2" />
                    {tOrders('printEnglish')}
                  </DropdownMenuItem>
                )}
                {canCorrectPaymentMethod && onCorrectPaymentMethod && (
                  <DropdownMenuItem
                    data-testid="correct-payment-method-menu-item"
                    disabled={!hasCorrectablePayment}
                    title={correctionUnavailableText}
                    onClick={() => onCorrectPaymentMethod(order, correctablePaidBills)}
                  >
                    <CreditCard size={14} className="me-2" />
                    <span>
                      {tOrders('correctPaymentMethod')}
                      {!hasCorrectablePayment && (
                        <span className="block text-xs text-muted-foreground whitespace-normal">
                          {correctionUnavailableText}
                        </span>
                      )}
                    </span>
                  </DropdownMenuItem>
                )}
                {!['completed', 'cancelled', 'preparing'].includes(order.status) &&
                  !order.items?.some((item) => item.status === 'preparing') && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={() => onCancelOrder(order)}
                        disabled={cancellingOrderId === order.id}
                        className="text-red-600 focus:text-red-600 focus:bg-red-50 dark:focus:bg-red-950/40"
                      >
                        {!cancelRequiresPin ? (
                          <XCircle size={14} className="me-2" />
                        ) : (
                          <Lock size={14} className="me-2" />
                        )}
                        {cancellingOrderId === order.id ? tOrders('cancelling') : tCommon('cancel')}
                      </DropdownMenuItem>
                    </>
                  )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 font-medium capitalize text-foreground">
              {orderTypeIcon}
              {tOrders(ORDER_TYPE_KEYS[order.type])}
            </span>
            {order.table && (
              <span className="font-medium text-orange-600 dark:text-orange-400 bg-orange-50 dark:bg-orange-950/40 px-2 py-0.5 rounded-md">
                {order.table.name}
              </span>
            )}
            <OrderTableChangeBadges order={order} />
            {order.table_owner_name && (
              <span
                className="inline-flex items-center gap-1 text-muted-foreground"
                title={tTables('tableOwner')}
              >
                <UserCog size={12} />
                {order.table_owner_name}
              </span>
            )}
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Clock size={12} />
              {getTimeSince(order.created_at)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {showFoodStatus && (
              <OrderFoodStageCounts
                items={order.items || []}
                selected={stageFilter}
                onSelect={(stage) => setFoodFilter(stage ? { orderId: order.id, stage } : null)}
              />
            )}
            {receiptStatusBadge && (
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${receiptStatusBadge.bg} ${receiptStatusBadge.text}`}
              >
                {receiptStatusBadge.labelKey === 'sent' && <Send size={11} />}
                {receiptStatusBadge.labelKey === 'failed' && <AlertCircle size={11} />}
                {receiptStatusLabel}
              </span>
            )}
          </div>
        </div>
        {showFoodStatus && <OrderFoodProgressBar items={order.items || []} />}
      </div>

      {/* ── SCROLLING BODY ─────────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {order.status === 'cancelled' && (
          <div className="px-4 py-2 bg-red-50/80 dark:bg-red-950/30 border-b border-red-100 dark:border-red-900/40 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
            <Ban size={13} className="shrink-0 text-red-500" />
            <span className="truncate">
              {order.cancellation_reason
                ? tOrders('orderCancelledBanner', {
                    time: formatTime(order.cancelled_at || order.created_at),
                    reason: formatOrderCancellationReason(
                      order.cancellation_reason,
                      (orderNumber) => tOrders('orderMergedInto', { orderNumber }),
                    ),
                  })
                : tOrders('orderCancelledBannerNoReason', {
                    time: formatTime(order.cancelled_at || order.created_at),
                  })}
            </span>
          </div>
        )}

        {/* Customer card */}
        {isLinkingCustomer && (!customerEditLocked || canLinkMember) ? (
          <div className="px-4 py-2.5 bg-orange-50/80 dark:bg-orange-950/40 border-b border-orange-100 dark:border-orange-900/40 space-y-2">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={linkCustomerSearch || ''}
                disabled={linkingCustomer}
                onChange={(e) => onSearchCustomer?.(e.target.value)}
                placeholder={tOrders('searchCustomer')}
                className="flex-1 px-3 py-1.5 text-xs sm:text-sm border border-border bg-card rounded-lg focus:ring-2 focus:ring-orange-500 outline-none"
                autoFocus
              />
              <button
                type="button"
                onClick={onCancelLinkCustomer}
                className="text-muted-foreground hover:text-foreground p-1 rounded transition-colors"
              >
                <XCircle size={18} />
              </button>
            </div>
            {linkCustomerResults && linkCustomerResults.length > 0 && (
              <div className="max-h-40 overflow-y-auto space-y-1">
                {linkCustomerResults.map((customer) => (
                  <button
                    key={customer.id}
                    type="button"
                    onClick={() => onSelectCustomer?.(order.id, String(customer.id))}
                    disabled={linkingCustomer}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 bg-card hover:bg-muted rounded-md border border-border text-xs text-start disabled:opacity-50 transition-colors"
                  >
                    <div>
                      <span className="font-medium text-foreground">{customer.name}</span>
                      {customer.phone && (
                        <span className="text-muted-foreground ms-2">
                          <Ltr>{customer.phone}</Ltr>
                        </span>
                      )}
                    </div>
                    {linkingCustomer && (
                      <span className="text-muted-foreground text-[10px]">
                        {tOrders('linking')}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => onCreateCustomer?.(order.id, linkCustomerSearch || '')}
              disabled={linkingCustomer}
              className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-orange-600 dark:text-orange-400 bg-card hover:bg-orange-50 dark:hover:bg-orange-950/40 rounded-md border border-dashed border-orange-300 dark:border-orange-700 font-medium text-start disabled:opacity-50 transition-colors"
            >
              <Plus size={14} />
              {linkCustomerSearch?.trim()
                ? `${tPos('addCustomer')} "${linkCustomerSearch.trim()}"`
                : tPos('addCustomer')}
            </button>
          </div>
        ) : (
          <div className="px-4 py-2 bg-orange-50/50 dark:bg-orange-950/20 border-b border-orange-100/50 dark:border-orange-900/20 flex items-center justify-between min-h-[44px]">
            <div className="flex items-center gap-2 min-w-0 flex-1 py-1">
              <User size={14} className="text-orange-600 dark:text-orange-400 shrink-0" />
              {order.customer ? (
                <>
                  <span className="text-xs font-semibold text-orange-900 dark:text-orange-200 truncate">
                    {order.customer.name}
                  </span>
                  {order.customer.phone && (
                    <span className="text-xs text-orange-600 dark:text-orange-400 shrink-0">
                      <Ltr>{order.customer.phone}</Ltr>
                    </span>
                  )}
                  {order.type === 'delivery' && order.customer.address && (
                    <span className="inline-flex items-center gap-1 text-xs text-orange-700 dark:text-orange-300 truncate ms-1">
                      <MapPin size={11} className="shrink-0" />
                      <span className="truncate">{order.customer.address}</span>
                    </span>
                  )}
                </>
              ) : (
                <span className="text-xs font-medium text-muted-foreground">
                  {tOrders('walkInCustomer')}
                </span>
              )}
            </div>
            {order.customer && (
              <button
                type="button"
                onClick={() => onCreateNewOrderForCustomer(order)}
                className="flex items-center gap-1 text-xs font-semibold text-orange-700 dark:text-orange-300 bg-orange-100 dark:bg-orange-950/60 hover:bg-orange-200 dark:hover:bg-orange-900/60 px-3 py-1.5 min-h-[36px] rounded-lg transition-colors shrink-0 ms-2"
                title={tOrders('startNewOrderForCustomer')}
              >
                <Plus size={13} />
                <span>{tOrders('newOrder')}</span>
              </button>
            )}
            {canLinkMember && (
              <button
                type="button"
                onClick={() => onLinkCustomer(order.id)}
                className="flex items-center gap-1 text-xs font-medium text-orange-600 dark:text-orange-400 hover:text-orange-800 dark:hover:text-orange-300 px-3 py-1.5 min-h-[36px] rounded-lg transition-colors shrink-0 ms-2"
                title={tOrders('linkCustomer')}
              >
                <Plus size={13} />
                <span>{tOrders('linkCustomer')}</span>
              </button>
            )}
          </div>
        )}

        {order.special_instructions && (
          <div className="border-b border-amber-100 dark:border-amber-900/30">
            <button
              type="button"
              onClick={() => setShowOrderNotes((prev) => !prev)}
              aria-expanded={showOrderNotes}
              className="w-full px-4 py-1.5 bg-amber-50 dark:bg-amber-950/30 flex items-center justify-between text-xs text-amber-800 dark:text-amber-200 text-start transition-colors"
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                <FileText size={13} className="text-amber-600 shrink-0" />
                {tOrders('orderNoteTap', { count: 1 })}
              </span>
              <ChevronDown
                size={13}
                className={`text-amber-600 transition-transform duration-200 ${showOrderNotes ? 'rotate-180' : ''}`}
              />
            </button>
            {showOrderNotes && (
              <div className="px-4 py-2 bg-amber-50/50 dark:bg-amber-950/20 text-xs text-amber-900 dark:text-amber-200 border-t border-amber-100/60 dark:border-amber-900/30 break-words">
                {order.special_instructions}
              </div>
            )}
          </div>
        )}

        {/* Items — every line is visible here, no truncation chip. */}
        <div className="px-4 py-3 space-y-2">
          <PendingOrderItemEdits
            key={order.id}
            orderId={order.id}
            items={order.items}
            // Recovery is permission- and identity-gated; a paid or terminal order
            // still allows the same-key replay to be resolved.
            canEditItems={canEditItems}
            onPendingItemsChanged={setPendingResolveIds}
            onItemEditResolved={onItemEditResolved}
          />
          {mergeOrderItemLines(shownItems).map((line) => {
            if (line.items.length === 1) return renderItemRow(line.items[0]);
            const first = line.items[0];
            const open = openLine === line.key;
            const dotConfig =
              itemStatusDot[
                line.items.find((item) => item.status !== first.status) ? 'pending' : first.status
              ] || itemStatusDot.pending;
            return (
              <div key={line.key} className="space-y-1.5">
                <button
                  type="button"
                  data-testid="order-detail-item"
                  aria-expanded={open}
                  onClick={() => setOpenLine(open ? null : line.key)}
                  className="w-full flex items-center justify-between gap-2 text-sm text-start min-h-8"
                >
                  <span className="flex items-start gap-2 min-w-0 flex-1">
                    <span className={`w-2 h-2 mt-1.5 rounded-full shrink-0 ${dotConfig.dot}`} />
                    <span className="font-semibold text-foreground shrink-0">{line.quantity}x</span>
                    <span className="min-w-0">
                      <span className="block text-foreground break-words">
                        {kdsItemLine(first).name}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {tPos('billLineRounds', { count: line.items.length })}
                      </span>
                    </span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0 text-muted-foreground font-medium">
                    {fmt(line.total)}
                    <ChevronDown
                      size={14}
                      className={`transition-transform ${open ? 'rotate-180' : ''}`}
                    />
                  </span>
                </button>
                {!open && kdsItemLine(first).instructions && (
                  <div className="ps-6 text-xs text-red-500/90 italic">
                    &quot;{kdsItemLine(first).instructions}&quot;
                  </div>
                )}
                {open && line.items.map((item) => renderItemRow(item, true))}
              </div>
            );
          })}

          {inactiveItems.length > 0 && canRestoreItems && (
            <button
              type="button"
              onClick={() => setShowVoidedItems((prev) => !prev)}
              aria-expanded={showVoidedItems}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[32px] rounded-full text-xs font-medium bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300 hover:bg-red-100 transition-colors"
            >
              <Ban size={13} />
              <span>{tOrders('voidedItemsCount', { count: inactiveItems.length })}</span>
              <ChevronDown
                size={13}
                className={`transition-transform ${showVoidedItems ? 'rotate-180' : ''}`}
              />
            </button>
          )}

          {showVoidedItems && inactiveItems.length > 0 && canRestoreItems && (
            <div className="ps-2.5 border-s-2 border-red-200 dark:border-red-900/40 space-y-1.5 py-1">
              {inactiveItems.map((cItem: OrderItem) => (
                <div
                  key={cItem.id}
                  className="flex items-center justify-between text-xs opacity-70"
                >
                  <span className="line-through text-muted-foreground truncate">
                    {cItem.quantity}x {kdsItemLine(cItem).name}
                  </span>
                  {cItem.status === 'cancelled' &&
                    !isPaid &&
                    !itemEditLocked &&
                    !['completed', 'cancelled'].includes(order.status) &&
                    onRestoreItem && (
                      <button
                        type="button"
                        onClick={() => onRestoreItem(order.id, cItem.id)}
                        className="size-8 flex items-center justify-center hover:text-green-600 text-green-500 rounded"
                        title={tCommon('restore')}
                      >
                        <RotateCcw size={13} />
                      </button>
                    )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Totals */}
        <div className="px-4 pb-3 space-y-1 text-sm">
          <div className="border-t border-dashed border-border pt-3 space-y-1">
            <div className="flex justify-between text-muted-foreground">
              <span>{tCommon('subtotal')}</span>
              <span className="font-medium text-foreground">{money(subtotal)}</span>
            </div>
            {discount > 0 && (
              <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-medium">
                <span>{tCommon('discount')}</span>
                <span>-{money(discount)}</span>
              </div>
            )}
            {deliveryCharge > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <span>{tReceipt('deliveryCharge')}</span>
                <span className="font-medium text-foreground">{money(deliveryCharge)}</span>
              </div>
            )}
            {serviceCharge > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <span>{tReceipt('serviceCharge')}</span>
                <span className="font-medium text-foreground">{money(serviceCharge)}</span>
              </div>
            )}
            {packagingCharge > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <span>{tPos('packaging')}</span>
                <span className="font-medium text-foreground">{money(packagingCharge)}</span>
              </div>
            )}
            {customCharges.map((charge) => (
              <div key={charge.id} className="flex justify-between text-muted-foreground">
                <span>{charge.name}</span>
                <span className="font-medium text-foreground">{money(charge.amount)}</span>
              </div>
            ))}
            <div className="flex justify-between text-muted-foreground">
              <span>{tCommon('tax')}</span>
              <span className="font-medium text-foreground">{tax > 0 ? money(tax) : '-'}</span>
            </div>
            <div className="pt-1.5 border-t border-border flex justify-between text-lg font-bold text-foreground">
              <span>{tCommon('total')}</span>
              <span>{money(total)}</span>
            </div>
          </div>

          {bill && payStatus === 'partial' && (
            <div className="mt-2.5 p-2 rounded-lg bg-green-50/70 dark:bg-green-950/40 border border-green-200/60 dark:border-green-900/40 flex items-center justify-between text-xs">
              <span className="text-green-800 dark:text-green-300 flex items-center gap-1.5 font-medium">
                <CreditCard size={13} />
                {tOrders('paid')}: {money(Number(bill.paid_amount))}
              </span>
              <span className="text-red-600 dark:text-red-400 font-bold">
                {tOrders('balance')}: {money(Number(bill.balance))}
              </span>
            </div>
          )}

          {paymentReferences.length > 0 && (
            <div className="mt-2.5 space-y-1 text-xs text-muted-foreground">
              {paymentReferences.map((line, index) => (
                <div
                  key={`${line.method}:${line.transaction_id}:${index}`}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <CreditCard size={12} className="shrink-0" />
                    <span className="truncate">
                      {line.method === 'card' ? tPos('methodCard') : line.method} ·{' '}
                      {tOrders('transactionNumber')}: <Ltr>{line.transaction_id}</Ltr>
                    </span>
                  </span>
                  <span className="font-medium text-foreground">{fmt(Number(line.amount))}</span>
                </div>
              ))}
            </div>
          )}

          {bill && printCount > 0 && (
            <div className="mt-3 pt-2 border-t border-dashed border-border/60 text-xs text-muted-foreground flex items-center justify-between">
              <span className="inline-flex items-center gap-1">
                <Printer size={12} className="text-muted-foreground" />
                {tOrders('printedCount', { count: printCount })}
              </span>
              <button
                type="button"
                onClick={() => setShowPrintActivity((prev) => !prev)}
                aria-expanded={showPrintActivity}
                className="py-1 hover:underline text-brand font-medium inline-flex items-center gap-0.5 min-h-[32px]"
              >
                {tOrders('viewActivity')}
                <ChevronRight size={10} className="rtl-flip" />
              </button>
            </div>
          )}

          {showPrintActivity && orderPrints.length > 0 && (
            <div className="mt-1.5 ps-3 border-s border-border text-xs text-muted-foreground space-y-0.5">
              {orderPrints.map((p, idx) => (
                <div key={p.id || idx}>
                  {idx + 1}.{' '}
                  {tOrders('printHistoryEntry', {
                    printedType:
                      p.print_type === 'reprint' ? tOrders('reprint') : tOrders('printed'),
                    user: p.user_name,
                    time: formatDateTime(p.printed_at),
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── ACTION BAR ─────────────────────────────────────────────────────── */}
      <div className="px-4 py-3 border-t border-border bg-card shrink-0">
        {order.status === 'cancelled' ? (
          <div className="w-full py-2 text-center text-xs text-muted-foreground flex items-center justify-center gap-1.5 min-h-[40px]">
            <Info size={14} className="shrink-0 text-muted-foreground" />
            <span>{tOrders('noFurtherActions')}</span>
          </div>
        ) : hasUnpaidSplitBills ? (
          <div className="space-y-2">
            {splitBills.map((splitBill) => (
              <div
                key={splitBill.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border p-2.5"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    {splitBill.split_label || `#${splitBill.bill_number}`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {fmt(
                      Number(
                        splitBill.payment_status === 'paid' ? splitBill.total : splitBill.balance,
                      ),
                    )}{' '}
                    · {splitBill.payment_status === 'paid' ? tOrders('paid') : tOrders('balance')}
                  </p>
                </div>
                {canPaySplitBill(splitBill) && onPayBill && (
                  <Button
                    size="sm"
                    onClick={() => onPayBill({ ...splitBill, order })}
                    className="h-9 shrink-0"
                  >
                    {tPos('pay')}
                  </Button>
                )}
              </div>
            ))}
            {canRefund && hasEligibleRefund && (
              <Button
                variant="outline"
                onClick={() => onRefund(order, paidBills)}
                className="w-full h-10 border-border text-foreground hover:bg-muted font-semibold text-xs"
              >
                <RotateCcw size={15} className="me-1.5 text-muted-foreground" />
                {tOrders('refundButton')}
              </Button>
            )}
          </div>
        ) : !canCheckout ? (
          <div className="flex items-center gap-2">
            {bill && (
              <Button
                variant="outline"
                onClick={() => onPrint(bill.id)}
                disabled={printingBillId === bill.id}
                className="flex-1 h-10 border-border text-foreground hover:bg-muted font-semibold text-xs"
              >
                {printingBillId === bill.id ? (
                  <Loader2 size={15} className="animate-spin me-1.5" />
                ) : (
                  <Printer size={15} className="me-1.5 text-muted-foreground" />
                )}
                {printCount > 0 ? tCommon('reprint') : tCommon('print')}
              </Button>
            )}
            {canSendWhatsAppReceipt && (
              <Button
                variant="outline"
                onClick={() => onSendWhatsApp(order)}
                disabled={sendingWaOrderId === order.id}
                className="flex-1 h-10 border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 dark:hover:bg-emerald-950/40 font-semibold text-xs"
              >
                {sendingWaOrderId === order.id ? (
                  <Loader2 size={15} className="animate-spin me-1.5" />
                ) : (
                  <Send size={15} className="me-1.5" />
                )}
                {tOrders('sendReceipt')}
              </Button>
            )}
            {canCorrectPaymentMethod && onCorrectPaymentMethod && (
              <div className="flex-1">
                <Button
                  variant="outline"
                  data-testid="correct-payment-method-button"
                  disabled={!hasCorrectablePayment}
                  title={correctionUnavailableText}
                  onClick={() => onCorrectPaymentMethod(order, correctablePaidBills)}
                  className="flex-1 h-10 border-border text-foreground hover:bg-muted font-semibold text-xs"
                >
                  <CreditCard size={15} className="me-1.5 text-muted-foreground" />
                  {tOrders('correctPaymentMethod')}
                </Button>
              </div>
            )}
            {canRefund && hasEligibleRefund && (
              <Button
                variant="outline"
                onClick={() => onRefund(order, paidBills)}
                className="flex-1 h-10 border-border text-foreground hover:bg-muted font-semibold text-xs"
              >
                <RotateCcw size={15} className="me-1.5 text-muted-foreground" />
                {tOrders('refundButton')}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {printBillFirst ? (
              <Button
                data-testid="order-print-bill"
                onClick={() => {
                  if (bill) onPrint(bill.id);
                  else onPrintOrder?.(order);
                }}
                disabled={
                  (bill && printingBillId === bill.id) ||
                  generatingBillId === order.id ||
                  awaitingWeight ||
                  (!bill && !onPrintOrder)
                }
                className="flex-1 h-10 font-semibold text-xs bg-foreground text-background hover:bg-foreground/90"
              >
                {(bill && printingBillId === bill.id) || generatingBillId === order.id ? (
                  <Loader2 size={15} className="animate-spin me-1.5" />
                ) : (
                  <Printer size={15} className="me-1.5" />
                )}
                {tReceipt('printBill')}
              </Button>
            ) : (
              <Button
                data-testid="order-checkout"
                onClick={() => onCheckout(order.id)}
                disabled={generatingBillId === order.id || awaitingWeight}
                className={`flex-1 h-10 font-semibold text-xs ${
                  payStatus === 'partial'
                    ? 'bg-orange-600 hover:bg-orange-700 text-white'
                    : 'bg-foreground text-background hover:bg-foreground/90'
                }`}
              >
                <CreditCard size={15} className="me-1.5" />
                {checkoutButtonLabel}
              </Button>
            )}
            {canAddItems && (
              <Button
                variant="outline"
                onClick={() => onAddItems(order)}
                className="flex-1 h-10 border-green-300 text-green-600 hover:bg-green-50 hover:text-green-700 dark:hover:bg-green-950/40 dark:border-green-800 font-semibold text-xs"
              >
                <Plus size={15} className="me-1.5" />
                {tOrders('addItem')}
              </Button>
            )}
            {canRefund && hasEligibleRefund && (
              <Button
                variant="outline"
                onClick={() => onRefund(order, paidBills)}
                className="flex-1 h-10 border-border text-foreground hover:bg-muted font-semibold text-xs"
              >
                <RotateCcw size={15} className="me-1.5 text-muted-foreground" />
                {tOrders('refundButton')}
              </Button>
            )}
          </div>
        )}

        {onPrintDeliverySlip && order.type === 'delivery' && order.status !== 'cancelled' && (
          <Button
            variant="outline"
            onClick={() => onPrintDeliverySlip(order)}
            disabled={printingSlipOrderId === order.id}
            className="mt-2 w-full h-10 border-border text-foreground hover:bg-muted font-semibold text-xs"
          >
            {printingSlipOrderId === order.id ? (
              <Loader2 size={15} className="animate-spin me-1.5" />
            ) : (
              <Bike size={15} className="me-1.5 text-muted-foreground" />
            )}
            {tOrders('printDeliverySlip')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Right pane of the Orders master/detail layout. */
export function OrderDetailPanel({ onBack, ...props }: OrderDetailPanelProps) {
  const tOrders = useTranslations('orders');
  const tCommon = useTranslations('common');

  return (
    <div
      data-testid="orders-detail-panel"
      className="flex flex-col flex-1 w-full min-w-0 h-full min-h-0"
    >
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="md:hidden flex items-center gap-1 px-3 py-2 text-sm text-muted-foreground hover:text-foreground border-b border-border bg-card shrink-0"
        >
          <ChevronLeft size={16} className="rtl-flip" />
          {tCommon('back')}
        </button>
      )}
      {props.order && props.settledTransition === 'completed' ? (
        <div
          data-testid="order-settled-banner"
          className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2.5 dark:border-emerald-800/50 dark:bg-emerald-950/40"
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="text-sm font-medium text-emerald-900 dark:text-emerald-100">
              {tOrders('orderSettledBanner')}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {props.onViewInCompleted && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="view-in-completed-button"
                onClick={props.onViewInCompleted}
                className="min-h-[36px] text-xs"
              >
                {tOrders('viewInCompleted')}
              </Button>
            )}
            {props.onAdvanceAfterSettle && (
              <Button
                type="button"
                size="sm"
                data-testid="next-active-order-button"
                onClick={props.onAdvanceAfterSettle}
                className="min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white text-xs"
              >
                {props.hasRemainingOrdersInTab ? tOrders('nextActiveOrder') : tCommon('done')}
              </Button>
            )}
          </div>
        </div>
      ) : props.order && props.settledTransition === 'cancelled' ? (
        <div
          data-testid="order-cancelled-transition-bar"
          className="shrink-0 flex items-center justify-end gap-2 border-b border-border bg-muted/40 px-4 py-2"
        >
          {props.onAdvanceAfterSettle && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="next-active-order-button"
              onClick={props.onAdvanceAfterSettle}
              className="min-h-[36px] text-xs"
            >
              {props.hasRemainingOrdersInTab ? tOrders('nextActiveOrder') : tCommon('done')}
            </Button>
          )}
        </div>
      ) : props.order && props.orderNotInCurrentList ? (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800/40 dark:bg-amber-950/40 dark:text-amber-100">
          {props.order.status === 'completed'
            ? tOrders('orderCompletedNotice')
            : tOrders('orderNotInCurrentList')}
        </div>
      ) : null}
      {props.order ? (
        <OrderDetailContent key={props.order.id} {...props} order={props.order} />
      ) : (
        <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 text-center p-6 text-muted-foreground bg-card rounded-xl border border-dashed border-border">
          <ClipboardList size={40} className="opacity-40" />
          <p className="text-sm">
            {props.orderMissing ? tOrders('orderMissing') : tOrders('selectOrderPlaceholder')}
          </p>
        </div>
      )}
    </div>
  );
}
