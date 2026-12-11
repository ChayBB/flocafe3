import type { DirectionalText, SemanticLabel } from './document';
import { directionalText } from './document';
import { resolveDirectionSpec, type DirectionSpec } from './direction';
import type { LabelConceptId, LabelResolver } from './document';
import type { PrintLanguageCode, ResolvedPrintLanguages, TextDirection } from './types';

export interface ZReportPaymentSnapshot {
  readonly method: string;
  readonly count: number;
  readonly totalCents?: number;
  readonly total?: number;
}

export interface ZReportTaxSnapshot {
  readonly title?: string;
  readonly label?: string;
  readonly amount: number;
}

export interface ZReportStaffSnapshot {
  readonly name?: string;
  readonly userId?: string;
  readonly orderCount?: number;
  readonly orders?: number;
  readonly revenueCents?: number;
  readonly revenue?: number;
}

export interface ZReportExpenseSnapshot {
  /** Store-local `YYYY-MM-DD HH:MM:SS` of the payment, or of the record for unpaid lines. */
  readonly at?: string | null;
  readonly category: string;
  readonly description: string;
  readonly payee?: string | null;
  readonly notes?: string | null;
  readonly method: string | null;
  readonly status: 'paid' | 'reversed' | 'unpaid';
  readonly cents: number;
  /** Present only when the viewer may see who recorded it; null when nobody is known. */
  readonly recordedBy?: string | null;
}

/** Expense lines of a stored Z report; anything malformed is left out. */
export function zReportExpenseItems(lines: unknown): ZReportExpenseSnapshot[] {
  if (!Array.isArray(lines)) return [];
  const text = (value: unknown) =>
    value == null || String(value).trim() === '' ? null : String(value).trim();
  return lines
    .filter(
      (line) =>
        line &&
        (line.status === 'paid' || line.status === 'reversed' || line.status === 'unpaid') &&
        Number.isFinite(Number(line.cents)),
    )
    .map((line) => ({
      at: text(line.at),
      category: String(line.category ?? ''),
      description: String(line.description ?? ''),
      payee: text(line.payee),
      notes: text(line.notes),
      method: line.method == null ? null : String(line.method),
      status: line.status,
      cents: Number(line.cents),
      ...('recorded_by' in line ? { recordedBy: text(line.recorded_by) } : {}),
    }));
}

export interface ZReportExpenseSummary {
  readonly total: number;
  readonly paid: number;
  readonly unpaid: number;
  /** Net amount per category, in first-seen order; reversals offset their payments. */
  readonly byCategory: readonly (readonly [category: string, cents: number])[];
  /** Net paid amount per payment method, in first-seen order; unpaid lines are not included. */
  readonly byMethod: readonly (readonly [method: string | null, cents: number])[];
}

/** Totals of a Z report's expense lines, shared by the screen and the printed report. */
export function summarizeZReportExpenses(
  items: readonly ZReportExpenseSnapshot[],
): ZReportExpenseSummary {
  const cents = (item: ZReportExpenseSnapshot) => {
    const value = Number(item.cents);
    return Number.isFinite(value) ? value : 0;
  };
  const grouped = <K>(
    list: readonly ZReportExpenseSnapshot[],
    keyOf: (item: ZReportExpenseSnapshot) => K,
  ) => {
    const totals = new Map<K, number>();
    for (const item of list) totals.set(keyOf(item), (totals.get(keyOf(item)) ?? 0) + cents(item));
    return [...totals].map(([key, value]) => [key, value] as const);
  };
  const settled = items.filter((item) => item.status !== 'unpaid');
  const sum = (list: readonly ZReportExpenseSnapshot[]) =>
    list.reduce((total, item) => total + cents(item), 0);
  return {
    total: sum(items),
    paid: sum(settled),
    unpaid: sum(items.filter((item) => item.status === 'unpaid')),
    byCategory: grouped(items, (item) => item.category.trim()),
    byMethod: grouped(settled, (item) => item.method || null),
  };
}

/** Stored cash-closure truth normalized for the print document builder. */
export interface ZReportPrintData {
  readonly zNumber: string | number;
  readonly businessDate: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly openingFloatCents: number;
  readonly payInCents: number;
  readonly payOutCents: number;
  /** Each cash pay-out of the period, such as an expense paid from the drawer. */
  readonly payOutItems?: readonly { readonly reason: string; readonly cents: number }[];
  readonly safeDropCents: number;
  /** Each expense of the period, any payment method, with what it was for. */
  readonly expenseItems?: readonly ZReportExpenseSnapshot[];
  readonly paymentMethods: readonly ZReportPaymentSnapshot[];
  readonly refundCount: number;
  readonly refundedCents: number;
  readonly taxComponents: readonly ZReportTaxSnapshot[];
  readonly staffSales: readonly ZReportStaffSnapshot[];
  readonly expectedCashCents: number;
  readonly countedCashCents: number;
  readonly varianceCents: number;
  readonly closedByName: string;
  readonly businessName: string;
  readonly businessAddress: string;
  readonly taxRegistrationNumber: string;
  readonly isReprint: boolean;
}

const EXPENSE_PAYMENT_PREFIX = /^Expense payment:\s*/;

/**
 * Cash pay-outs of a stored Z report, each named by what it paid for. `withoutExpenses` leaves out
 * drawer pay-outs made by expense payments when the report lists those expenses on their own.
 */
export function zReportPayOutItems(
  movements: unknown,
  options: { readonly withoutExpenses?: boolean } = {},
): { readonly reason: string; readonly cents: number }[] {
  if (!Array.isArray(movements)) return [];
  return movements
    .filter((movement) => movement?.movement_type === 'pay_out' && !movement?.voided_at)
    .filter(
      (movement) =>
        !options.withoutExpenses || !EXPENSE_PAYMENT_PREFIX.test(String(movement?.reason ?? '')),
    )
    .map((movement) => ({
      reason:
        String(movement.reason ?? '')
          .replace(EXPENSE_PAYMENT_PREFIX, '')
          .trim() || '-',
      cents: Number(movement.amount_cents) || 0,
    }));
}

export interface ZReportContext {
  readonly languages: ResolvedPrintLanguages;
  readonly baseDirection: TextDirection;
  readonly resolveLabel: LabelResolver;
}

export interface ZReportPeriodRow {
  readonly label: SemanticLabel;
  readonly value: DirectionalText;
}

export interface ZReportPaymentRow {
  readonly method: string;
  readonly label: SemanticLabel;
  readonly countLabel: SemanticLabel;
  readonly count: number;
  readonly totalCents: number;
}

export interface ZReportAmountRow {
  readonly label: SemanticLabel;
  readonly amount: number;
}

export interface ZReportExpenseRow extends ZReportAmountRow {
  /** Payee, note and recorder lines printed under the expense, already labelled. */
  readonly details: readonly SemanticLabel[];
}

export interface ZReportAmountGroup {
  readonly heading: SemanticLabel;
  readonly rows: readonly ZReportAmountRow[];
}

export interface ZReportCountAmountBlock {
  readonly heading: SemanticLabel;
  readonly countLabel: SemanticLabel;
  readonly count: number;
  readonly totalLabel: SemanticLabel;
  readonly totalCents: number;
}

export interface ZReportSection<T> {
  readonly heading: SemanticLabel;
  readonly none: SemanticLabel;
  readonly rows: readonly T[];
}

export interface ZReportDocument {
  readonly version: 1;
  readonly direction: DirectionSpec;
  readonly languages: ResolvedPrintLanguages;
  readonly header: {
    readonly title: SemanticLabel;
    readonly zNumber: DirectionalText;
    readonly reprintMarker: SemanticLabel | null;
    readonly businessName: DirectionalText | null;
    readonly businessAddress: DirectionalText | null;
    readonly taxRegistrationNumber: DirectionalText | null;
  };
  readonly period: readonly ZReportPeriodRow[];
  readonly openingFloat: { readonly label: SemanticLabel; readonly cents: number };
  readonly cashMovements: {
    readonly heading: SemanticLabel;
    readonly payIn: { readonly label: SemanticLabel; readonly cents: number };
    readonly payOut: {
      readonly label: SemanticLabel;
      readonly cents: number;
      readonly items: readonly ZReportAmountRow[];
    };
    readonly safeDrop: { readonly label: SemanticLabel; readonly cents: number };
  };
  readonly expenses: ZReportSection<ZReportExpenseRow> & {
    readonly total: { readonly label: SemanticLabel; readonly cents: number };
    readonly paidTotal: { readonly label: SemanticLabel; readonly cents: number };
    readonly unpaidTotal: { readonly label: SemanticLabel; readonly cents: number };
    readonly byCategory: ZReportAmountGroup;
    readonly byMethod: ZReportAmountGroup;
  };
  readonly payments: ZReportSection<ZReportPaymentRow>;
  readonly refunds: ZReportCountAmountBlock;
  readonly tax: ZReportSection<ZReportAmountRow>;
  readonly staff: ZReportSection<ZReportPaymentRow>;
  readonly cash: {
    readonly expected: { readonly label: SemanticLabel; readonly cents: number };
    readonly counted: { readonly label: SemanticLabel; readonly cents: number };
    readonly variance: { readonly label: SemanticLabel; readonly cents: number };
  };
  readonly operator: {
    readonly label: SemanticLabel;
    readonly name: DirectionalText | null;
    readonly signatureLabel: SemanticLabel;
  };
  readonly footer: SemanticLabel;
}

const PAYMENT_METHOD_CONCEPTS: Readonly<Record<string, LabelConceptId>> = Object.freeze({
  cash: 'pos.methodCash',
  card: 'pos.methodCard',
  wallet: 'pos.methodWallet',
});

const EXPENSE_METHOD_CONCEPTS: Readonly<Record<string, LabelConceptId>> = Object.freeze({
  cash: 'pos.methodCash',
  card: 'pos.methodCard',
  bank_transfer: 'print.zReport.methodBankTransfer',
  other: 'print.zReport.methodOther',
});

function joinLabels(
  context: ZReportContext,
  parts: readonly (SemanticLabel | string)[],
): SemanticLabel {
  const pick = (secondary: boolean) =>
    parts
      .map((part) =>
        typeof part === 'string'
          ? part
          : secondary
            ? (part.secondary ?? part.primary)
            : part.primary,
      )
      .join('');
  const primary = pick(false);
  const secondary = context.languages[1] ? pick(true) : '';
  return Object.freeze({
    primary,
    ...(secondary && secondary !== primary ? { secondary } : {}),
  });
}

function expenseMethodLabel(context: ZReportContext, method: string | null): SemanticLabel | null {
  if (!method) return null;
  const concept = EXPENSE_METHOD_CONCEPTS[method];
  return concept ? label(context, concept) : literalLabel(method);
}

/** HH:MM of the expense, with MM-DD in front when it falls outside the business date. */
export function zReportExpenseTime(item: ZReportExpenseSnapshot, businessDate?: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(item.at ?? '');
  if (!match) return '';
  return match[1] === businessDate ? match[2] : `${match[1].slice(5)} ${match[2]}`;
}

function expenseRow(
  context: ZReportContext,
  item: ZReportExpenseSnapshot,
  businessDate: string,
): ZReportExpenseRow {
  const name = [item.category, item.description].filter(Boolean).join(': ') || '-';
  const time = zReportExpenseTime(item, businessDate);
  const head = time ? `${time} ${name}` : name;
  const tags = [
    item.status === 'unpaid'
      ? label(context, 'print.zReport.expenseUnpaid')
      : expenseMethodLabel(context, item.method),
    item.status === 'reversed' ? label(context, 'print.zReport.expenseReversed') : null,
  ].filter((value): value is SemanticLabel => value !== null);
  const tagParts = tags.flatMap((tag, index) => (index === 0 ? [tag] : [', ', tag]));
  const rowLabel = tags.length
    ? joinLabels(context, [`${head} (`, ...tagParts, ')'])
    : literalLabel(head);
  const notSpecified = label(context, 'print.zReport.notSpecified');
  const detail = (concept: LabelConceptId, value: string | null | undefined) =>
    joinLabels(context, [label(context, concept), ': ', value || notSpecified]);
  const details: SemanticLabel[] = [detail('print.zReport.expensePayee', item.payee)];
  if (item.notes) details.push(detail('print.zReport.expenseNote', item.notes));
  if ('recordedBy' in item)
    details.push(detail('print.zReport.expenseRecordedBy', item.recordedBy));
  return Object.freeze({
    label: rowLabel,
    amount: numberOrZero(item.cents),
    details: Object.freeze(details),
  });
}

function label(context: ZReportContext, conceptId: LabelConceptId): SemanticLabel {
  const primary = context.languages[0] as PrintLanguageCode;
  const secondary = context.languages[1] as PrintLanguageCode | undefined;
  return Object.freeze({
    conceptId,
    primary: context.resolveLabel(conceptId, primary),
    ...(secondary ? { secondary: context.resolveLabel(conceptId, secondary) } : {}),
  });
}

function literalLabel(value: string): SemanticLabel {
  return Object.freeze({ primary: value });
}

function optionalValue(value: string, direction: TextDirection): DirectionalText | null {
  return value.length > 0 ? directionalText(value, direction) : null;
}

function paymentLabel(context: ZReportContext, method: string): SemanticLabel {
  const concept = PAYMENT_METHOD_CONCEPTS[method.toLowerCase()];
  return concept ? label(context, concept) : literalLabel(method);
}

function numberOrZero(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** Build a typed, localized Z-report document from stored closure truth. */
export function buildZReportDocument(
  data: ZReportPrintData,
  context: ZReportContext,
): ZReportDocument {
  const direction = context.baseDirection;
  const expenseItems = data.expenseItems ?? [];
  const expenseSummary = summarizeZReportExpenses(expenseItems);
  const periodLabel = (conceptId: LabelConceptId, value: string): ZReportPeriodRow =>
    Object.freeze({
      label: label(context, conceptId),
      value: directionalText(value, direction),
    });
  const paymentRows = data.paymentMethods.map((row) =>
    Object.freeze({
      method: row.method,
      label: paymentLabel(context, row.method),
      countLabel: label(context, 'print.zReport.paymentCount'),
      count: numberOrZero(row.count),
      totalCents: numberOrZero(row.totalCents ?? row.total),
    }),
  );
  const taxRows = data.taxComponents.map((row) =>
    Object.freeze({
      label: literalLabel(String(row.title ?? row.label ?? '')),
      amount: numberOrZero(row.amount),
    }),
  );
  const staffRows = data.staffSales.map((row) =>
    Object.freeze({
      method: String(row.name ?? row.userId ?? ''),
      label: literalLabel(String(row.name ?? row.userId ?? '')),
      countLabel: label(context, 'print.zReport.paymentCount'),
      count: numberOrZero(row.orderCount ?? row.orders),
      totalCents: numberOrZero(row.revenueCents ?? row.revenue),
    }),
  );

  return Object.freeze({
    version: 1 as const,
    direction: resolveDirectionSpec(direction),
    languages: context.languages,
    header: Object.freeze({
      title: label(context, 'print.zReport.title'),
      zNumber: directionalText(String(data.zNumber), direction),
      reprintMarker: data.isReprint ? label(context, 'receipt.reprint') : null,
      businessName: optionalValue(data.businessName, direction),
      businessAddress: optionalValue(data.businessAddress, direction),
      taxRegistrationNumber: optionalValue(data.taxRegistrationNumber, direction),
    }),
    period: Object.freeze([
      periodLabel('print.zReport.businessDate', data.businessDate),
      periodLabel('print.zReport.periodStart', data.periodStart),
      periodLabel('print.zReport.periodEnd', data.periodEnd),
    ]),
    openingFloat: Object.freeze({
      label: label(context, 'print.zReport.openingFloat'),
      cents: numberOrZero(data.openingFloatCents),
    }),
    cashMovements: Object.freeze({
      heading: label(context, 'print.zReport.cashMovements'),
      payIn: Object.freeze({
        label: label(context, 'print.zReport.payIn'),
        cents: numberOrZero(data.payInCents),
      }),
      payOut: Object.freeze({
        label: label(context, 'print.zReport.payOut'),
        cents: numberOrZero(data.payOutCents),
        items: Object.freeze(
          (data.payOutItems ?? []).map((item) =>
            Object.freeze({ label: literalLabel(item.reason), amount: numberOrZero(item.cents) }),
          ),
        ),
      }),
      safeDrop: Object.freeze({
        label: label(context, 'print.zReport.safeDrop'),
        cents: numberOrZero(data.safeDropCents),
      }),
    }),
    expenses: Object.freeze({
      heading: label(context, 'print.zReport.expenses'),
      none: label(context, 'print.zReport.none'),
      rows: Object.freeze(expenseItems.map((item) => expenseRow(context, item, data.businessDate))),
      total: Object.freeze({
        label: label(context, 'print.zReport.expensesTotal'),
        cents: expenseSummary.total,
      }),
      paidTotal: Object.freeze({
        label: label(context, 'print.zReport.expensesPaidTotal'),
        cents: expenseSummary.paid,
      }),
      unpaidTotal: Object.freeze({
        label: label(context, 'print.zReport.expensesUnpaidTotal'),
        cents: expenseSummary.unpaid,
      }),
      byCategory: Object.freeze({
        heading: label(context, 'print.zReport.expensesByCategory'),
        rows: Object.freeze(
          expenseSummary.byCategory.map(([category, cents]) =>
            Object.freeze({
              label: category
                ? literalLabel(category)
                : label(context, 'print.zReport.notSpecified'),
              amount: cents,
            }),
          ),
        ),
      }),
      byMethod: Object.freeze({
        heading: label(context, 'print.zReport.expensesByMethod'),
        rows: Object.freeze([
          ...expenseSummary.byMethod.map(([method, cents]) =>
            Object.freeze({
              label:
                expenseMethodLabel(context, method) ?? label(context, 'print.zReport.notSpecified'),
              amount: cents,
            }),
          ),
          ...(expenseSummary.unpaid !== 0
            ? [
                Object.freeze({
                  label: label(context, 'print.zReport.expenseUnpaid'),
                  amount: expenseSummary.unpaid,
                }),
              ]
            : []),
        ]),
      }),
    }),
    payments: Object.freeze({
      heading: label(context, 'print.zReport.payments'),
      none: label(context, 'print.zReport.none'),
      rows: Object.freeze(paymentRows),
    }),
    refunds: Object.freeze({
      heading: label(context, 'print.zReport.refunds'),
      countLabel: label(context, 'print.zReport.count'),
      count: numberOrZero(data.refundCount),
      totalLabel: label(context, 'print.zReport.amount'),
      totalCents: numberOrZero(data.refundedCents),
    }),
    tax: Object.freeze({
      heading: label(context, 'print.zReport.tax'),
      none: label(context, 'print.zReport.none'),
      rows: Object.freeze(taxRows),
    }),
    staff: Object.freeze({
      heading: label(context, 'print.zReport.staff'),
      none: label(context, 'print.zReport.none'),
      rows: Object.freeze(staffRows),
    }),
    cash: Object.freeze({
      expected: Object.freeze({
        label: label(context, 'print.zReport.expectedCash'),
        cents: numberOrZero(data.expectedCashCents),
      }),
      counted: Object.freeze({
        label: label(context, 'print.zReport.countedCash'),
        cents: numberOrZero(data.countedCashCents),
      }),
      variance: Object.freeze({
        label: label(context, 'print.zReport.variance'),
        cents: numberOrZero(data.varianceCents),
      }),
    }),
    operator: Object.freeze({
      label: label(context, 'print.zReport.closedBy'),
      name: optionalValue(data.closedByName, direction),
      signatureLabel: label(context, 'print.zReport.operatorSignature'),
    }),
    footer: label(context, 'print.zReport.footer'),
  });
}
