// GUARDIAN-ORGANS-FOUR-3 — Wire host-load-shed for overloaded hosts within one tick.
import { writeHold, type HostHold } from '../res-organs/index.js';

export type GuardianHostLoadShedAction = 'host-load-shed';

export interface HostLoadSample {
  readonly host: string;
  readonly load1: number;
  readonly ncpu: number;
  readonly reachable?: boolean;
}

export interface GuardianHostLoadShedActionRecord {
  readonly at: string;
  readonly action: GuardianHostLoadShedAction;
  readonly target: string;
  readonly host: string;
  readonly load1: number;
  readonly ncpu: number;
  readonly ratio: number;
  readonly threshold: number;
  readonly until: string | null;
  readonly ok: boolean;
  readonly line: string;
}

export interface GuardianHostLoadShedReceipt {
  readonly at: string;
  readonly agent: 'guardian';
  readonly sub: 'host-load-shed';
  readonly fire: string;
  readonly comp: string;
  readonly cause: 'host-overload';
  readonly action: GuardianHostLoadShedAction;
  readonly target: string;
  readonly ratio: number;
  readonly threshold: number;
  readonly ok: boolean;
  readonly line: string;
  readonly undo: string;
}

export interface GuardianHostLoadShedOutcome {
  readonly action: GuardianHostLoadShedAction;
  readonly host: string;
  readonly ratio: number;
  readonly ok: boolean;
  readonly line: string;
  readonly until: string | null;
  readonly actionRecorded: boolean;
  readonly receiptRecorded: boolean;
  readonly writeErrors: readonly string[];
}

export interface GuardianHostLoadShedInput {
  readonly hosts: readonly HostLoadSample[];
  readonly nowMs: number;
  /** Policy threshold (`host_load_per_cpu_max`); a host with `load1 / ncpu > maxLoadPerCpu` is overloaded. */
  readonly maxLoadPerCpu: number;
  /** Hold window duration in minutes for shed hosts. */
  readonly holdMin: number;
  /** Optional RES root used when no custom `shedHost` port is provided (persists `holds.json`). */
  readonly resRoot?: string;
  /** Optional active holds map; already-held hosts are skipped without duplicate shed writes. */
  readonly activeHolds?: ReadonlyMap<string, HostHold>;
  /** Hosts protected by `never_auto` fences: `host-load-shed` must not shed them. */
  readonly neverAutoHosts?: ReadonlySet<string>;
}

export interface GuardianHostLoadShedPorts {
  readonly shedHost?: (params: {
    readonly host: string;
    readonly ratio: number;
    readonly untilMs: number;
    readonly why: string;
    readonly at: string;
  }) => { readonly ok: boolean; readonly line: string };
  readonly recordAction: (entry: GuardianHostLoadShedActionRecord) => void;
  readonly recordReceipt: (entry: GuardianHostLoadShedReceipt) => void;
}

export interface GuardianHostLoadShedTickResult {
  readonly at: string;
  readonly outcomes: readonly GuardianHostLoadShedOutcome[];
  readonly shedHosts: readonly string[];
  readonly refusedHosts: readonly string[];
  readonly skippedHosts: readonly string[];
  readonly failures: readonly string[];
}

function recordShedOutcome(
  ports: GuardianHostLoadShedPorts,
  params: {
    readonly at: string;
    readonly sample: HostLoadSample;
    readonly ratio: number;
    readonly threshold: number;
    readonly until: string | null;
    readonly ok: boolean;
    readonly line: string;
    readonly undo: string;
  },
): GuardianHostLoadShedOutcome {
  const { at, sample, ratio, threshold, until, ok, line, undo } = params;
  const writeErrors: string[] = [];
  let actionRecorded = false;
  let receiptRecorded = false;

  try {
    ports.recordAction({
      at,
      action: 'host-load-shed',
      target: sample.host,
      host: sample.host,
      load1: sample.load1,
      ncpu: sample.ncpu,
      ratio,
      threshold,
      until,
      ok,
      line,
    });
    actionRecorded = true;
  } catch (err) {
    writeErrors.push(`action-record:${sample.host}:${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    ports.recordReceipt({
      at,
      agent: 'guardian',
      sub: 'host-load-shed',
      fire: `host:${sample.host}@${at}`,
      comp: `host:${sample.host}`,
      cause: 'host-overload',
      action: 'host-load-shed',
      target: sample.host,
      ratio,
      threshold,
      ok,
      line,
      undo,
    });
    receiptRecorded = true;
  } catch (err) {
    writeErrors.push(`receipt-record:${sample.host}:${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    action: 'host-load-shed',
    host: sample.host,
    ratio,
    ok,
    line,
    until,
    actionRecorded,
    receiptRecorded,
    writeErrors,
  };
}

/**
 * Evaluates host load samples within one guardian tick and triggers `host-load-shed`
 * whenever a reachable host exceeds `maxLoadPerCpu` (`load1 / ncpu > maxLoadPerCpu`).
 */
export function runGuardianHostLoadShedTick(
  input: GuardianHostLoadShedInput,
  ports: GuardianHostLoadShedPorts,
): GuardianHostLoadShedTickResult {
  if (!Number.isFinite(input.nowMs)) throw new Error('nowMs must be finite');
  if (!Number.isFinite(input.maxLoadPerCpu) || input.maxLoadPerCpu <= 0) {
    throw new Error('maxLoadPerCpu must be a positive finite number');
  }
  if (!Number.isFinite(input.holdMin) || input.holdMin <= 0) {
    throw new Error('holdMin must be a positive finite number');
  }

  const at = new Date(input.nowMs).toISOString();
  const untilMs = input.nowMs + input.holdMin * 60_000;
  const until = new Date(untilMs).toISOString();
  const undo = `release hold for host or let ${input.holdMin}m hold expire at ${until}`;

  const outcomes: GuardianHostLoadShedOutcome[] = [];
  const shedHosts: string[] = [];
  const refusedHosts: string[] = [];
  const skippedHosts: string[] = [];
  const failures: string[] = [];

  for (const sample of input.hosts) {
    if (sample.reachable === false || !Number.isFinite(sample.load1) || sample.load1 < 0 || !Number.isFinite(sample.ncpu) || sample.ncpu <= 0) {
      skippedHosts.push(sample.host);
      continue;
    }
    const ratio = Math.round((sample.load1 / sample.ncpu) * 1000) / 1000;
    if (ratio <= input.maxLoadPerCpu) continue;

    if (input.activeHolds?.has(sample.host)) {
      skippedHosts.push(sample.host);
      continue;
    }

    const why = `load/ncpu ${ratio.toFixed(2)} > ${input.maxLoadPerCpu.toFixed(2)}`;
    if (input.neverAutoHosts?.has(sample.host)) {
      const outcome = recordShedOutcome(ports, {
        at,
        sample,
        ratio,
        threshold: input.maxLoadPerCpu,
        until: null,
        ok: false,
        line: `refused: never_auto protects ${sample.host} (${why})`,
        undo,
      });
      outcomes.push(outcome);
      refusedHosts.push(sample.host);
      failures.push(...outcome.writeErrors);
      continue;
    }

    let shedResult: { readonly ok: boolean; readonly line: string };
    try {
      if (ports.shedHost) {
        shedResult = ports.shedHost({ host: sample.host, ratio, untilMs, why, at });
      } else if (input.resRoot) {
        const hold = writeHold(input.resRoot, { host: sample.host, untilMs, why, by: 'GUARDIAN', at }, input.nowMs);
        shedResult = { ok: true, line: `held ${hold.host} until ${hold.until} (${why})` };
      } else {
        shedResult = { ok: false, line: 'no shedHost port or resRoot provided' };
      }
    } catch (err) {
      shedResult = { ok: false, line: `host-load-shed threw: ${err instanceof Error ? err.message : String(err)}` };
    }

    if (shedResult.ok) shedHosts.push(sample.host);
    else refusedHosts.push(sample.host);

    const outcome = recordShedOutcome(ports, {
      at,
      sample,
      ratio,
      threshold: input.maxLoadPerCpu,
      until: shedResult.ok ? until : null,
      ok: shedResult.ok,
      line: shedResult.line,
      undo,
    });
    outcomes.push(outcome);
    failures.push(...outcome.writeErrors);
  }

  return {
    at,
    outcomes,
    shedHosts,
    refusedHosts,
    skippedHosts,
    failures,
  };
}
