// PR-STEWARD-ELAN observe (the pr-steward loop agent's body · graphs/loop-agents/pr-steward/agent.yaml). The acting steps run where the
// open set is already read (the gh door's create gate · the steward tick inside `land triage run`); this node reads their numbers:
// the PR inventory the triage writes (<stateRoot>/land-graph/pr-triage.json `inventory` · PR-INVENTORY-KPI) ⊕ the steward's acts
// (<stateRoot>/<steward.ledger>) ⊕ the create gate's rows (<stateRoot>/<create_gate.ledger>) in the last window → <home>/pr-steward.json.
// 세 얼굴: 관측 = <home>/pr-steward.json (kpi · acts · gate) / 판단 근거 = the triage file and two ledgers (no GitHub read) /
// 수복과 인계 = an unreadable or absent inventory = null KPIs (unmeasured · never 0) — the KPI tree's unmeasured Rx goes to TC.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveCreateGatePolicy } from './create-gate.js';
import { liveStewardPolicy } from './tick.js';

const KPIS = ['open_pr_inventory', 'pr_age_p90_h', 'draft_stale_24h', 'red_fail_untouched_4h'] as const;
export type StewardKpi = Record<(typeof KPIS)[number], number | null>;

export interface StewardObservation {
  readonly at: string;
  readonly kpi: StewardKpi;
  /** steward acts / create-gate decisions in the window, by kind */
  readonly acts: Readonly<Record<string, number>>;
  readonly gate: Readonly<Record<string, number>>;
  /** the steward acts of the LAST triage run (one tick writes all its rows with one `at`) — kept whatever the window · null = none yet */
  readonly lastRun: { readonly at: string; readonly acts: Readonly<Record<string, number>> } | null;
  /** a ledger that exists but cannot be read (permission · I/O) — named, never a silent zero */
  readonly unreadable: readonly string[];
}

type Rows = { readonly byKey: Record<string, number>; readonly last: { at: string; acts: Record<string, number> } | null } | null;

/** Count rows at/after `sinceMs` by `key` ⊕ the rows of the latest `at` (the last run) · absent file = empty · unreadable = null. */
function rowsSince(file: string, sinceMs: number, key: string): Rows {
  const out: Record<string, number> = {};
  if (!existsSync(file)) return { byKey: out, last: null };
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return null; }
  let lastAt: string | null = null; let last: Record<string, number> = {};
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      if (typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at))) continue;
      const k = String(r[key] ?? '?') + (r.ok === false ? ':refused' : '');
      if (lastAt === null || Date.parse(r.at) > Date.parse(lastAt)) { lastAt = r.at; last = {}; }
      if (r.at === lastAt) last[k] = (last[k] ?? 0) + 1;
      if (Date.parse(r.at) < sinceMs) continue;
      out[k] = (out[k] ?? 0) + 1;
    } catch { /* a torn line */ }
  }
  return { byKey: out, last: lastAt ? { at: lastAt, acts: last } : null };
}

/** Read the numbers and write <home>/pr-steward.json. `windowMs` = how far back acts count. */
export function observeSteward(o: { stateRoot: string; home: string; nowMs: number; windowMs: number }): StewardObservation {
  let inv: Record<string, unknown> | null = null;
  try { inv = (JSON.parse(readFileSync(join(o.stateRoot, 'land-graph', 'pr-triage.json'), 'utf8')) as { inventory?: Record<string, unknown> }).inventory ?? null; } catch { inv = null; }
  const kpi = Object.fromEntries(KPIS.map(k => [k, inv && typeof inv[k] === 'number' && Number.isFinite(inv[k]) ? inv[k] as number : null])) as StewardKpi;
  const since = o.nowMs - o.windowMs;
  const sp = liveStewardPolicy(); const gp = liveCreateGatePolicy();
  const acts = sp ? rowsSince(join(o.stateRoot, sp.ledger), since, 'act') : { byKey: {}, last: null };
  const gate = gp ? rowsSince(join(o.stateRoot, gp.ledger), since, 'decision') : { byKey: {}, last: null };
  const unreadable = [...(acts ? [] : [sp!.ledger]), ...(gate ? [] : [gp!.ledger])];
  const obs: StewardObservation = { at: new Date(o.nowMs).toISOString(), kpi,
    acts: acts?.byKey ?? {}, gate: gate?.byKey ?? {}, lastRun: acts?.last ?? null, unreadable };
  mkdirSync(o.home, { recursive: true });
  const file = join(o.home, 'pr-steward.json');
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obs)); renameSync(tmp, file);
  return obs;
}
