// SUB-QUOTA-SENSE-1 — one observation per account, pool, and window.
// A failed query is evidence of failure, never a remaining percentage of zero.

export interface QuotaWindowKey {
  readonly account: string;
  readonly pool: string;
  readonly window: string;
}

export interface QuotaObservation extends QuotaWindowKey {
  readonly kind: 'observed';
  readonly remainingPercent: number;
  readonly resetAtMs: number;
  readonly observedAtMs: number;
  readonly acpTokenUsage: number;
}

export interface QuotaQueryFailure extends QuotaWindowKey {
  readonly kind: 'query-failed';
  readonly observedAtMs: number;
  readonly reason: string;
}

export type QuotaLedgerEntry = QuotaObservation | QuotaQueryFailure;

export interface QuotaLedger {
  recordObservation(input: Omit<QuotaObservation, 'kind'>): QuotaObservation;
  recordQueryFailure(input: Omit<QuotaQueryFailure, 'kind'>): QuotaQueryFailure;
  recordAcpTokenUsage(key: QuotaWindowKey, tokens: number, observedAtMs: number): QuotaObservation;
  read(key: QuotaWindowKey): QuotaLedgerEntry | undefined;
}

function clean(value: string, label: string): string {
  const text = value.trim();
  if (!text) throw new Error(`${label} is required`);
  return text;
}

function keyOf(key: QuotaWindowKey): string {
  return [clean(key.account, 'account'), clean(key.pool, 'pool'), clean(key.window, 'window')].join('\0');
}

function finite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite`);
  return value;
}

export function createQuotaLedger(nowMs: () => number = Date.now): QuotaLedger {
  const entries = new Map<string, QuotaLedgerEntry>();

  function recordObservation(input: Omit<QuotaObservation, 'kind'>): QuotaObservation {
    const remainingPercent = finite(input.remainingPercent, 'remainingPercent');
    if (remainingPercent < 0 || remainingPercent > 100) throw new Error('remainingPercent must be 0..100');
    const entry: QuotaObservation = {
      account: clean(input.account, 'account'),
      pool: clean(input.pool, 'pool'),
      window: clean(input.window, 'window'),
      kind: 'observed',
      remainingPercent,
      resetAtMs: finite(input.resetAtMs, 'resetAtMs'),
      observedAtMs: finite(input.observedAtMs, 'observedAtMs'),
      acpTokenUsage: finite(input.acpTokenUsage, 'acpTokenUsage'),
    };
    if (entry.acpTokenUsage < 0) throw new Error('acpTokenUsage must be non-negative');
    entries.set(keyOf(entry), entry);
    return entry;
  }

  return {
    recordObservation,
    recordQueryFailure(input) {
      const entry: QuotaQueryFailure = {
        account: clean(input.account, 'account'),
        pool: clean(input.pool, 'pool'),
        window: clean(input.window, 'window'),
        kind: 'query-failed',
        observedAtMs: finite(input.observedAtMs, 'observedAtMs'),
        reason: clean(input.reason, 'reason'),
      };
      entries.set(keyOf(entry), entry);
      return entry;
    },
    recordAcpTokenUsage(key, tokens, observedAtMs) {
      const current = entries.get(keyOf(key));
      if (!current || current.kind !== 'observed') {
        throw new Error('ACP token usage requires an existing quota observation');
      }
      const usage = finite(tokens, 'acpTokenUsage');
      if (usage < 0) throw new Error('acpTokenUsage must be non-negative');
      return recordObservation({
        ...current,
        acpTokenUsage: current.acpTokenUsage + usage,
        observedAtMs: finite(observedAtMs, 'observedAtMs'),
      });
    },
    read(key) {
      const entry = entries.get(keyOf(key));
      if (!entry) return undefined;
      return entry.observedAtMs <= nowMs() ? entry : undefined;
    },
  };
}
