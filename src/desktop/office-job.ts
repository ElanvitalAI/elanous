import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
// Desktop office-plan entry. OFFICE-FANOUT-JOB supplies the transport ports; no host inventory lives here.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { SCREEN_LAYERS, type ScreenLayer } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { openOfficeRun, type OfficeTarget } from '../office/stop-all.js';
import { splitParts, type JobItem, type JobPart } from '../rtcu/multi-os/split-parts.js';

/** A divide job is prepared for the next stage, never executed by this entry. */
export interface DivideOfficeJob {
  readonly kind: 'divide';
  readonly items: readonly JobItem[];
  readonly pcs: readonly string[];
}
export interface PreparedOfficeJob {
  readonly status: 'prepared';
  readonly parts: readonly JobPart[];
}


export interface OfficeStep {
  readonly layer: ScreenLayer;
  // Closed reason codes only: never copy plan text, credentials or transport errors to receipts.
  readonly reason?: 'unit-not-applicable' | 'explicit-screen-required';
}
export interface OfficePorts {
  /** Trusted identity and transport-backed stop operations for this office target. */
  readonly owner: string;
  readonly target: OfficeTarget;
  // Trusted unit registry, not planner claims. PS/COM/CIM/UIA units use the API lane.
  layers(step: number): readonly ScreenLayer[];
  guard(step: number): Promise<'ready' | 'stopped' | 'needs-human'>;
  execute(step: number, layer: ScreenLayer): Promise<
    { status: 'done' | 'needs-human' | 'stopped' } | { status: 'failed'; noEffects: boolean }>;
  // Durable user/org-scope receipt sink; a failed write prevents further execution.
  receipt(row: OfficeRow): void;
}
export interface OfficeRow {
  readonly step: number;
  readonly layer: ScreenLayer | null;
  readonly reason: string;
  readonly status: 'selected' | 'done' | 'failed' | 'lint-red' | 'needs-human' | 'stopped';
}
export function loadOfficePolicy() {
  const raw = parse(readFileSync(join(policiesDir(), 'office-layer-first.yaml'), 'utf8'));
  const value = raw?.maxFallbacks;
  return { maxFallbacks: typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1, Math.floor(value))) : 0 };
}

/** Preflight every step before any effect; return the same layer/reason rows used by desktop receipts. */
export function lintOfficePlan(plan: readonly OfficeStep[], inventory: readonly (readonly ScreenLayer[])[]): OfficeRow[] {
  const rows: OfficeRow[] = [];
  for (const [step, unit] of plan.entries()) {
    const layer = SCREEN_LAYERS.includes(unit.layer) ? unit.layer : null;
    const available = inventory[step] ?? [];
    const validReason = unit.reason === 'unit-not-applicable' || unit.reason === 'explicit-screen-required';
    const reason = !layer ? 'missing-layer' : unit.reason !== undefined && !validReason ? 'invalid-reason'
      : !available.includes(layer) ? 'unit-unavailable'
      : layer === 'pixel' && available.includes('api') && !validReason ? 'screen-reason-required' : null;
    if (reason) rows.push({ step, layer, reason, status: 'lint-red' });
  }
  return rows;
}

export function runOfficeJob(job: DivideOfficeJob): Promise<PreparedOfficeJob>;
export function runOfficeJob(plan: readonly OfficeStep[], ports: OfficePorts): Promise<{ status: 'lint-red' | 'done' | 'failed' | 'stopped' | 'needs-human' }>;
export async function runOfficeJob(plan: readonly OfficeStep[] | DivideOfficeJob, ports?: OfficePorts): Promise<PreparedOfficeJob | { status: 'lint-red' | 'done' | 'failed' | 'stopped' | 'needs-human' }> {
  if (!Array.isArray(plan)) {
    const job = plan as DivideOfficeJob;
    if (job.kind !== 'divide') throw Error('Unknown office job kind');
    return { status: 'prepared' as const, parts: splitParts(job.items, job.pcs) };
  }
  if (!ports) throw Error('Office execution ports are required');
  const policy = loadOfficePolicy();
  const inventory = plan.map((_, step) => [...ports.layers(step)]);
  const errors = lintOfficePlan(plan, inventory);
  for (const row of errors) ports.receipt(row);
  if (errors.length) return { status: 'lint-red' as const };
  const run = openOfficeRun(ports.owner, [ports.target]);
  try {
  for (const [step, unit] of plan.entries()) {
    let layer = unit.layer;
    let reason: string = unit.reason ?? 'planned-layer';
    let fallbacks = 0;
    for (;;) {
      const state = await ports.guard(step);
      if (state !== 'ready') {
        const status = state === 'stopped' ? 'stopped' : 'needs-human';
        ports.receipt({ step, layer, reason: 'input-boundary', status });
        return { status };
      }
      ports.receipt({ step, layer, reason, status: 'selected' });
      let result: Awaited<ReturnType<OfficePorts['execute']>>;
      try {
        let work: ReturnType<OfficePorts['execute']> | undefined;
        if (!run.bind(ports.target.handle)(() => { work = ports.execute(step, layer); })) {
          ports.receipt({ step, layer, reason: 'input-boundary', status: 'stopped' });
          return { status: 'stopped' as const };
        }
        result = await work!;
        if (run.rows()[0]?.status !== 'running') {
          ports.receipt({ step, layer, reason: 'input-boundary', status: 'stopped' });
          return { status: 'stopped' as const };
        }
      } catch { result = { status: 'failed', noEffects: false }; }
      if (!result || !['done', 'failed', 'needs-human', 'stopped'].includes(result.status)) {
        result = { status: 'failed', noEffects: false };
      }
      ports.receipt({ step, layer, reason, status: result.status });
      if (result.status === 'done') break;
      if (result.status !== 'failed') return { status: result.status };
      // Advance exactly one RTCU layer, never jump over an unavailable layer or replay uncertain effects.
      const next = SCREEN_LAYERS[SCREEN_LAYERS.indexOf(layer) + 1];
      if (result.noEffects !== true || fallbacks >= policy.maxFallbacks || !next || !inventory[step]!.includes(next))
        return { status: 'failed' as const };
      layer = next;
      reason = 'previous-layer-failed-without-effects';
      fallbacks++;
    }
  }
  return { status: 'done' as const };
  } finally { run.close(); }
}

export { resolveDesktopHelpdeskLocation } from '../office/helpdesk-location-resolver.js';
