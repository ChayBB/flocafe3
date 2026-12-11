'use client';
import { Ltr } from '@/components/layout/Ltr';
import {
  summarizeZReportExpenses,
  zReportExpenseItems,
  zReportExpenseTime,
  type ZReportExpenseSnapshot,
} from '../../../../shared/print/z-report';

export interface ZReportExpenseLabels {
  expenses: string;
  total: string;
  paidTotal: string;
  unpaidTotal: string;
  byCategory: string;
  byMethod: string;
  unpaid: string;
  reversed: string;
  payee: string;
  note: string;
  recordedBy: string;
  notSpecified: string;
  methods: Record<string, string>;
}

type ZExpenseMessageKey =
  | 'zExpenses'
  | 'zExpensesTotal'
  | 'zExpensesPaidTotal'
  | 'zExpensesUnpaidTotal'
  | 'zExpensesByCategory'
  | 'zExpensesByMethod'
  | 'zExpenseUnpaid'
  | 'zExpenseReversed'
  | 'zExpensePayee'
  | 'zExpenseNote'
  | 'zExpenseRecordedBy'
  | 'zExpenseNotSpecified'
  | 'zExpenseMethodCash'
  | 'zExpenseMethodCard'
  | 'zExpenseMethodBankTransfer'
  | 'zExpenseMethodOther';

/** Expense labels from the `dashboard` messages, shared by the shift and day close screens. */
export function zReportExpenseLabels(t: (key: ZExpenseMessageKey) => string): ZReportExpenseLabels {
  return {
    expenses: t('zExpenses'),
    total: t('zExpensesTotal'),
    paidTotal: t('zExpensesPaidTotal'),
    unpaidTotal: t('zExpensesUnpaidTotal'),
    byCategory: t('zExpensesByCategory'),
    byMethod: t('zExpensesByMethod'),
    unpaid: t('zExpenseUnpaid'),
    reversed: t('zExpenseReversed'),
    payee: t('zExpensePayee'),
    note: t('zExpenseNote'),
    recordedBy: t('zExpenseRecordedBy'),
    notSpecified: t('zExpenseNotSpecified'),
    methods: {
      cash: t('zExpenseMethodCash'),
      card: t('zExpenseMethodCard'),
      bank_transfer: t('zExpenseMethodBankTransfer'),
      other: t('zExpenseMethodOther'),
    },
  };
}

export function expenseLineText(
  line: ZReportExpenseSnapshot,
  labels: ZReportExpenseLabels,
  businessDate?: string,
) {
  const name = [line.category, line.description].filter(Boolean).join(': ') || '-';
  const time = zReportExpenseTime(line, businessDate);
  const tags = [
    line.status === 'unpaid'
      ? labels.unpaid
      : line.method
        ? (labels.methods[line.method] ?? line.method)
        : null,
    line.status === 'reversed' ? labels.reversed : null,
  ].filter(Boolean);
  const head = time ? `${time} ${name}` : name;
  return tags.length ? `${head} (${tags.join(', ')})` : head;
}

/** Payee, note and recorder of an expense line, each with its label. */
export function expenseLineDetails(line: ZReportExpenseSnapshot, labels: ZReportExpenseLabels) {
  const details = [`${labels.payee}: ${line.payee || labels.notSpecified}`];
  if (line.notes) details.push(`${labels.note}: ${line.notes}`);
  if ('recordedBy' in line)
    details.push(`${labels.recordedBy}: ${line.recordedBy || labels.notSpecified}`);
  return details;
}

/** Summary rows of a Z report's expenses: totals, then per category and per payment method. */
export function expenseSummaryRows(
  lines: readonly ZReportExpenseSnapshot[],
  labels: ZReportExpenseLabels,
) {
  const summary = summarizeZReportExpenses(lines);
  return {
    totals: [
      { label: labels.total, cents: summary.total },
      { label: labels.paidTotal, cents: summary.paid },
      { label: labels.unpaidTotal, cents: summary.unpaid },
    ],
    groups: [
      {
        key: 'by-category',
        heading: labels.byCategory,
        rows: summary.byCategory.map(([category, cents]) => ({
          label: category || labels.notSpecified,
          cents,
        })),
      },
      {
        key: 'by-method',
        heading: labels.byMethod,
        rows: [
          ...summary.byMethod.map(([method, cents]) => ({
            label: method ? (labels.methods[method] ?? method) : labels.notSpecified,
            cents,
          })),
          ...(summary.unpaid !== 0 ? [{ label: labels.unpaid, cents: summary.unpaid }] : []),
        ],
      },
    ],
  };
}

/** Each expense of a Z report with its time, method, payee, note and amount, then the summary. */
export function ZReportExpenseLines({
  lines: rawLines,
  labels,
  format,
  businessDate,
  className = '',
}: {
  lines: unknown;
  labels: ZReportExpenseLabels;
  format: (cents: number) => string;
  businessDate?: string;
  className?: string;
}) {
  const lines = zReportExpenseItems(rawLines);
  if (lines.length === 0) return null;
  const summary = expenseSummaryRows(lines, labels);
  return (
    <div data-testid="z-report-expenses" className={`space-y-1 ${className}`}>
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground">{labels.expenses}</span>
      </div>
      {lines.map((line, index) => (
        <div
          key={index}
          data-testid="z-report-expense-line"
          data-status={line.status}
          className="ps-3 text-xs text-muted-foreground"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 break-words">
              {expenseLineText(line, labels, businessDate)}
            </span>
            <Ltr>{format(line.cents)}</Ltr>
          </div>
          {expenseLineDetails(line, labels).map((detail) => (
            <div key={detail} className="break-words ps-3 text-[11px]">
              {detail}
            </div>
          ))}
        </div>
      ))}
      {summary.totals.map((row) => (
        <div
          key={row.label}
          className="flex items-center justify-between gap-3 ps-3 text-xs font-semibold"
        >
          <span>{row.label}</span>
          <Ltr>{format(row.cents)}</Ltr>
        </div>
      ))}
      {summary.groups.map((group) => (
        <div
          key={group.key}
          data-testid={`z-report-expenses-${group.key}`}
          className="ps-3 text-xs"
        >
          <div className="text-muted-foreground">{group.heading}</div>
          {group.rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-3 ps-3">
              <span className="min-w-0 break-words">{row.label}</span>
              <Ltr>{format(row.cents)}</Ltr>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
