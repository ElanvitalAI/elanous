// kit/elan-resident/pulse — the SAME resident organs (withElanOrgans: self-check ⊕ budgeted brain) for a body that runs its own
// pulse outside supervisorTick (the guardian · GUARDIAN-FULL-ELAN · ELAN.md §0i «맥박 끝에 withElanOrgans 를 같은 꼴로 감싼다»).
// No second form: this file only adapts one pulse's result (KPI · facts · facet · the acts that ran) into the AgentBody /
// BodyCtx shape the shared wrapper reads, keeps the wrapper's state in one JSON file, and returns its verdict and picks.
// The picks are the body's own (action, target) pairs — the pulse runs them on its next tick through its own ports.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentBody, BodyCtx, PlannedAction } from '../../loop-agent/runtime.js';
import { withElanOrgans, type ElanFacet, type ElanObservation, type ElanOrganDeps, type ElanResidentSpec } from './index.js';

export interface PulseElanInput {
  readonly agentId: string; readonly address: string;
  /** the L0 the contradiction incident names */
  readonly supervisor: string;
  readonly kpi: { readonly name: string; readonly target: number; readonly dir: 'at_most' | 'at_least'; readonly unit: string };
  /** the pulse's KPI value (null = unknown — the organs stay quiet) */
  readonly value: number | null;
  /** Why the KPI is unknown; absent still means a blind reading. */
  readonly unobservable?: string;
  readonly facts: readonly string[];
  readonly facet: ElanFacet;
  /** the body's own acts that ran OK this pulse: `${action}:${target}` → at (acting = not stuck) */
  readonly acted: Readonly<Record<string, string>>;
  /** the body's action ids (the acted test counts only these) */
  readonly actions: readonly string[];
  readonly now: Date;
}
export interface PulseElanResult {
  readonly kpi: number | null; readonly facts: readonly string[];
  readonly versionDrift?: ElanObservation['versionDrift'];
  readonly incidents: ReadonlyArray<{ readonly key: string; readonly owner: string; readonly detail: string }>;
  readonly picks: readonly PlannedAction[];
}
interface PulseElanState { marks: Record<string, string>; acted: Record<string, string>; failStreak: Record<string, number> }

export const pulseElanStatePath = (stateRoot: string, agent: string): string => join(stateRoot, 'loop-agents', agent, 'elan-state.json');
export const pulseElanPicksPath = (stateRoot: string, agent: string): string => join(stateRoot, 'loop-agents', agent, 'elan-picks.json');
const readJson = <T>(p: string, fallback: T): T => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : fallback; } catch { return fallback; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(v)); renameSync(t, p); };

/** One organ pass over one pulse result. State (marks · acted) persists in <stateRoot>/loop-agents/<id>/elan-state.json; the
 *  picks are written to elan-picks.json for the next pulse (and returned). */
export async function runPulseElan(spec: ElanResidentSpec, deps: ElanOrganDeps, input: PulseElanInput, stateRoot: string): Promise<PulseElanResult> {
  const sp = pulseElanStatePath(stateRoot, input.agentId);
  const st = readJson<PulseElanState>(sp, { marks: {}, acted: {}, failStreak: {} });
  // acted keeps the newest stamp per pair · a day of history is enough for «acted since the contradiction began»
  const dayAgo = input.now.getTime() - 86_400_000;
  st.acted = Object.fromEntries(Object.entries({ ...st.acted, ...input.acted }).filter(([, t]) => Date.parse(t) >= dayAgo));
  const inner: AgentBody = {
    observe: () => ({ kpi: input.value, unobservable: input.unobservable, subjects: [], facts: [...input.facts], elan: input.facet } as ElanObservation),
    plan: () => [],   // the pulse already ran its rules · the wrapper adds only the brain's picks
    actions: Object.fromEntries(input.actions.map(a => [a, { describe: a, run: () => ({ ok: false, line: 'runs on the next pulse' }) }])),
  };
  const ctx = { now: input.now, recall: null, level: 'live', state: st,
    card: { id: input.agentId, address: input.address, supervisor: input.supervisor, kpi: input.kpi } } as unknown as BodyCtx;
  const wrapped = withElanOrgans(inner, spec, deps);
  const obs = await wrapped.observe(ctx) as ElanObservation;
  const picks = wrapped.plan(obs, ctx);
  writeJson(sp, st);
  writeJson(pulseElanPicksPath(stateRoot, input.agentId), { at: input.now.toISOString(), picks });
  return { kpi: obs.kpi, facts: obs.facts, versionDrift: obs.versionDrift, incidents: (obs.incidents ?? []).map(i => ({ key: i.key, owner: i.owner, detail: i.detail })), picks };
}

/** The next pulse takes the stored picks once (the file is emptied) · older than `maxAgeMin` = dropped (the world moved). */
export function takePulseElanPicks(stateRoot: string, agent: string, nowMs: number, maxAgeMin: number): PlannedAction[] {
  const p = pulseElanPicksPath(stateRoot, agent);
  const f = readJson<{ at?: string; picks?: PlannedAction[] }>(p, {});
  if (!f.picks?.length) return [];
  writeJson(p, { at: f.at, picks: [] });
  return f.at && nowMs - Date.parse(f.at) <= maxAgeMin * 60_000 ? f.picks : [];
}

/** ELAN-BRAIN-RESULT-WIRING r1 m1 — a listed body leases the stored picks instead of taking them: the file keeps them (leasedAt ·
 *  leases) until settlePulseElanPicks after the walk, so a crash or a killed tick mid-walk re-runs the same picks next tick. Each
 *  pick carries the set's `at` (the stamp a node keys its row with — a retry writes no second row). Past PICK_LEASES_MAX leases
 *  or older than `maxAgeMin` = dropped (the world moved) — the file keeps a `dropped` reason line. */
export const PICK_LEASES_MAX = 2; // not-policy: one retry after a crashed walk (a third crash is the run doctor's tick-stop incident)
export function leasePulseElanPicks(stateRoot: string, agent: string, nowMs: number, maxAgeMin: number): { at: string | null; picks: (PlannedAction & { at: string })[] } {
  const p = pulseElanPicksPath(stateRoot, agent);
  const f = readJson<{ at?: string; picks?: PlannedAction[]; leases?: number }>(p, {});
  if (!f.picks?.length || !f.at) return { at: null, picks: [] };
  const leases = f.leases ?? 0;
  const old = nowMs - Date.parse(f.at) > maxAgeMin * 60_000;
  if (old || leases >= PICK_LEASES_MAX) {
    writeJson(p, { at: f.at, picks: [], dropped: old ? `older than ${maxAgeMin} min` : `${leases} leases without a settled walk` });
    return { at: null, picks: [] };
  }
  writeJson(p, { ...f, leases: leases + 1, leasedAt: new Date(nowMs).toISOString() });
  return { at: f.at, picks: f.picks.map(x => ({ ...x, at: f.at! })) };
}
/** The walk settled: clear the leased set — only if the file still holds that set (a newer set the organ pass wrote is kept). */
export function settlePulseElanPicks(stateRoot: string, agent: string, at: string): void {
  const p = pulseElanPicksPath(stateRoot, agent);
  const f = readJson<{ at?: string; picks?: PlannedAction[] }>(p, {});
  if (f.at === at && f.picks?.length) writeJson(p, { at, picks: [] });
}
