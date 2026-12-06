/** Last print outcome per kind, kept in memory for the Cloud heartbeat. A success means the job was sent, not that paper came out. */

import { emitPortalEvent } from './event-outbox';

export type PrintKind = 'receipt' | 'kot' | 'payment_ticket' | 'delivery_slip';

interface Outcome {
  seq: number;
  ok: boolean;
  at: string;
  failureClass: string | null;
}

const outcomes = new Map<PrintKind, Outcome>();
let consecutiveFailures = 0;
let sequence = 0;

export function notePrintOutcome(kind: PrintKind, ok: boolean, failureClass?: string | null): void {
  sequence += 1;
  outcomes.set(kind, {
    seq: sequence,
    ok,
    at: new Date().toISOString(),
    failureClass: ok ? null : (failureClass ?? 'unknown'),
  });
  // Failures are always reported; a success only when it ends a failure streak, to keep volume low.
  if (!ok)
    emitPortalEvent('printer.job_failed', {
      metadata: { kind, failure_class: failureClass ?? 'unknown' },
    });
  else if (consecutiveFailures > 0) emitPortalEvent('printer.job_sent', { metadata: { kind } });
  consecutiveFailures = ok ? 0 : consecutiveFailures + 1;
}

export interface PrintHealth {
  status: 'ok' | 'error' | 'unknown';
  detail?: string;
  at?: string;
}

export function printHealth(): PrintHealth {
  const latest = [...outcomes.entries()].sort((a, b) => b[1].seq - a[1].seq)[0];
  if (!latest) return { status: 'unknown' };
  const [kind, outcome] = latest;
  if (outcome.ok) return { status: 'ok', detail: `${kind} job sent`, at: outcome.at };
  return {
    status: 'error',
    detail: `${kind} ${outcome.failureClass}; ${consecutiveFailures} failed in a row`.slice(0, 120),
    at: outcome.at,
  };
}

export function __resetPrintHealthForTests(): void {
  outcomes.clear();
  consecutiveFailures = 0;
}
