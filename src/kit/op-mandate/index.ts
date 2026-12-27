// kit/op-mandate — the OP Elan's CEO tick (OP-ELAN-THINK-LAYER · graphs/policies/op-mandate.yaml · 내부 문서 `ELAN-COORDINATOR` §5).
import { organId } from '../../loop-agent/organ-id.js';
//
// S: direction 12-09 09:0x · 09:3x — the OP Elan is the federation's COO (the CEO sets only the top goals) and its final owner: it takes the guardian's diagnosis, the KPI tree and
//    every Elan's report, and returns the federation to normal by the first principle (observe → cognize → heal) by itself.
// C: today that loop is Claude OP by hand (and the eln OP terminal tab). Nothing declares what OP may do, nothing notices when the
//    guardian's diagnosis stops arriving, and an order that did not work is sent again to the same owner.
// Q: one tick that observes its inputs, finds the largest deviation, picks one action inside the mandate and verifies it next tick?
// A: a pure tick over facts: observe (required inputs present and fresh · the guardian's diagnosis missing is the first incident) →
//    cognize (deviations by severity · L4 = the same symptom on the previous ticks, uncleared · L5 = the first one · L6 = the
//    structure hypothesis when it repeats) → heal (the symptom's power · its door · the owner climbs the symptom's ladder on every
//    repeat · a door with status missing = a missing-organ cell instead of a pretend act · stand-in duties while the guardian is
//    down) → verify (the previous heal's symptom gone?). Only an irreversible symptom goes to the crown card.
//
// Three faces: observe = the tick row (observe · deviations) / judgement basis = facts ⊕ the mandate / repair & hand-off = heal ⊕ ladder.
import { applyOpKnobs, type OpRanges } from '../op-decide/knobs.js';
import type { KnobRow } from '../elan-ledger/index.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

import { loadLiaisonMap } from '../liaison/index.js';

export const MANDATE_PATH = join(import.meta.dir, '../../../graphs/policies/op-mandate.yaml');

export interface Symptom {
  readonly severity: number; readonly power: string; readonly owner: string; readonly order: string;
  readonly ladder: readonly string[]; readonly stand_in?: readonly string[]; readonly missing_organ?: boolean; readonly irreversible?: boolean;
}
export interface Mandate extends OpRanges {
  readonly accountable: string; readonly from: string; readonly order_due_min: number;
  /** OP-ELAN-DECIDES-FIRST: the ladder token for «OP decides itself» (graphs/policies/op-decide.yaml self) — never mailed */
  readonly self_decide?: string;
  readonly inputs: Readonly<Record<string, { readonly fresh_min: number; readonly rank: number; readonly files?: readonly string[]; readonly fresh_min_by_elan?: Readonly<Record<string, number>>; readonly elans?: Readonly<Record<string, string>> }>>;
  readonly op_think?: string;
  readonly powers: Readonly<Record<string, { readonly what: string; readonly doors: readonly { readonly id: string; readonly status: 'exists' | 'missing' }[] }>>;
  readonly doors: Readonly<Record<string, readonly string[]>>;
  readonly symptoms: Readonly<Record<string, Symptom>>;
  readonly rnr_down?: { readonly severity_min: number; readonly owner: string; readonly flap_window_min?: number };
  readonly no_acts: { readonly turns: number; readonly acts_max: number };
  readonly hq_overload: HqOverloadPolicy;
  readonly stage_owners: Readonly<Record<string, string>>;
  /** CEO-TICK-READS-THE-STAGES: what a deviation gets instead of the same order again · one search for each key in again_h hours */
  readonly cause_search?: { readonly owner: string; readonly again_h: number; readonly order: string };
  readonly revival: {
    readonly verify_within_min?: number | null; readonly stuck_owner?: string;
    readonly readback_sec: number; readonly tick_every_min: number; readonly op_stale_min: number; readonly nexus_attempts: number; readonly nexus_door: readonly string[]; readonly op_trigger?: string; readonly fallback: string;
    readonly roll_call: readonly string[]; readonly agents: Readonly<Record<string, string>>; readonly revive_door: readonly string[];
    readonly revive_ladder?: readonly (readonly string[])[]; readonly triggers?: Readonly<Record<string, string>>;
  };
}
/** HQ overload (cell OP-CEO-TICK-OVERLOAD-DOOR): load alone never promotes the standby — the tick ranks the observed load causes and
 *  orders each cause's owner door. measure cpu = cores of matching processes (with `ancestor`: only processes under an ancestor whose
 *  command matches it — e.g. the remote hands' ssh door) · worktrees = worktree dirs per seat · tui-evidence = cores of hand TUI
 *  sessions with stall evidence only (stalled screen · turn over and silent ≥ stall_min · a second session of the same seat) — a TUI that
 *  is alive and working is never a cause, whatever its CPU (OP-ORDER-HAND-TUI-FALSE-STALE · 12-11 #361631…#362421). */
export interface HqCause {
  readonly measure: 'cpu' | 'worktrees' | 'tui-evidence'; readonly match?: string; readonly ancestor?: string; readonly min: number; readonly owner: string; readonly order: string;
  /** the cell that already owns this cause — open (not green) = the order is held (no reissue while the owner works it) */
  readonly cell?: string;
  /** tui-evidence: pane kinds that are hand TUIs · minutes after a turn without output that count as a stall */
  readonly kinds?: readonly string[]; readonly stall_min?: number;
}
export interface HqOverloadPolicy {
  readonly load_per_cpu: number; readonly top: number;
  readonly worktrees: { readonly seats: string; readonly sub: string };
  readonly no_cause: { readonly owner: string; readonly order: string };
  readonly causes: Readonly<Record<string, HqCause>>;
  /** reissue guard: the same cause to the same owner within cooldown_min is not sent again · a threaded reply matching decline_match
   *  («정리 안 함 · 근거») holds that cause for decline_hold_min */
  readonly reissue?: { readonly cooldown_min: number; readonly decline_hold_min: number; readonly decline_match: string };
}
/** one observed load cause (value in the cause's measure unit · subject = the seat owning the worktrees / the TUI sessions with evidence · count = processes) */
export interface HqCauseSample { readonly cause: string; readonly value: number; readonly subject?: string; readonly count?: number; readonly costPerRun?: number | null; readonly runsPerHour?: number | null }
/** held = why this order was not sent (open-cell:<id> · cooldown · declined) · msgId = the posted order's id (read back for declines) ·
 *  failed = the door's rc when the post failed (a failed post neither starts a cooldown nor counts as a repeat — the next tick retries) */
export interface HqOrder { readonly cause: string; readonly owner: string; readonly value: number; readonly order: string; readonly argv: readonly string[]; held?: string; msgId?: number; failed?: string;
  /** OP decides this one itself (owner = self_decide or a no-reader address) — kit/op-decide, never a mail */
  readonly decide?: boolean; readonly subject?: string }
/** one process (ps) — pid/ppid let a cause look at the ancestry */
export interface HqProc { readonly pcpu: number; readonly cmd: string; readonly pid?: number; readonly ppid?: number }
/** one hand TUI session on this host (els ls --local: title/seat · pid · stalled · status · last output) */
export interface HqTui { readonly seat: string; readonly pid: number; readonly kind: string; readonly stalled: boolean; readonly working: boolean; readonly idleMin: number | null }

/** pure: the TUI sessions with stall evidence (stalled · turn over and silent ≥ stallMin · a second session of one seat — the extra ones,
 *  keeping the working / most recently active one). A session alive and working has no evidence. */
export function tuiEvidence(tuis: readonly HqTui[], kinds: readonly string[], stallMin: number): { tui: HqTui; why: 'stalled' | 'silent' | 'duplicate' }[] {
  // a session in a running turn is never a cause here, not even with a stalled busy screen (the els stall alert owns that one and
  // mails the pane's owner) — this cause is only «the turn is over and the session sits silent» or «a second session of one seat»
  const mine = tuis.filter(t => kinds.includes(t.kind) && !t.working);
  const out = new Map<number, { tui: HqTui; why: 'stalled' | 'silent' | 'duplicate' }>();
  for (const t of mine) {
    if (t.stalled) out.set(t.pid, { tui: t, why: 'stalled' });
    else if (!t.working && t.idleMin !== null && t.idleMin >= stallMin) out.set(t.pid, { tui: t, why: 'silent' });
  }
  const bySeat = new Map<string, HqTui[]>();
  for (const t of tuis.filter(x => kinds.includes(x.kind))) bySeat.set(t.seat, [...(bySeat.get(t.seat) ?? []), t]);
  for (const group of bySeat.values()) {
    if (group.length < 2) continue;
    const keep = [...group].sort((a, b) => Number(b.working) - Number(a.working) || (a.idleMin ?? Infinity) - (b.idleMin ?? Infinity))[0]!;
    for (const t of group) if (t !== keep && !t.working && !out.has(t.pid)) out.set(t.pid, { tui: t, why: 'duplicate' }); // a working session is never the extra one
  }
  return [...out.values()];
}

/** pure: processes (ps pcpu ⊕ command ⊕ pid/ppid), per-seat worktree counts and hand TUI sessions → cause samples. A process counts for
 *  the first cpu cause (policy order) whose `match` hits its command (and whose `ancestor`, if any, is above it); worktrees report the
 *  seat with the most; tui-evidence counts only the sessions with stall evidence (their processes never count for a cpu cause). */
export function groupLoadCauses(p: HqOverloadPolicy, procs: readonly HqProc[], worktrees: readonly { readonly seat: string; readonly count: number }[], tuis: readonly HqTui[] = []): HqCauseSample[] {
  const byPid = new Map<number, HqProc>();
  for (const pr of procs) if (pr.pid !== undefined) byPid.set(pr.pid, pr);
  const under = (pr: HqProc, re: RegExp): boolean => {
    let cur = pr.ppid; // not-policy: ancestry walk bound (a ps snapshot can carry a cycle)
    for (let hop = 0; hop < 16 && cur !== undefined && cur > 1; hop++) { const a = byPid.get(cur); if (!a) return false; if (re.test(a.cmd)) return true; cur = a.ppid; }
    return false;
  };
  const tuiPids = new Set(tuis.map(t => t.pid));
  const cpu = Object.entries(p.causes).filter(([, c]) => c.measure === 'cpu' && c.match)
    .map(([id, c]) => ({ id, re: new RegExp(c.match!, 'u'), anc: c.ancestor ? new RegExp(c.ancestor, 'u') : null, cores: 0, count: 0 }));
  for (const pr of procs) {
    if (pr.pid !== undefined && tuiPids.has(pr.pid)) continue;
    const hit = cpu.find(c => c.re.test(pr.cmd) && (!c.anc || under(pr, c.anc)));
    if (hit) { hit.cores += pr.pcpu / 100; hit.count++; } // not-policy: ps percent → cores
  }
  const out: HqCauseSample[] = cpu.map(c => ({ cause: c.id, value: Math.round(c.cores * 10) / 10, ...(c.anc ? { count: c.count } : {}) }));
  const wt = Object.entries(p.causes).find(([, c]) => c.measure === 'worktrees');
  const most = [...worktrees].sort((a, b) => b.count - a.count)[0];
  if (wt && most) out.push({ cause: wt[0], value: most.count, subject: most.seat });
  for (const [id, c] of Object.entries(p.causes).filter(([, c]) => c.measure === 'tui-evidence')) {
    const ev = tuiEvidence(tuis, c.kinds ?? [], c.stall_min ?? 0);
    const cores = ev.reduce((n, e) => n + (byPid.get(e.tui.pid)?.pcpu ?? 0) / 100, 0); // not-policy: ps percent → cores
    out.push({ cause: id, value: Math.round(cores * 10) / 10, count: ev.length, ...(ev.length ? { subject: ev.map(e => `${e.tui.seat}(${e.tui.pid} ${e.why})`).join(', ') } : {}) });
  }
  return out;
}

/** pure: the busiest programs by CPU cores, one line each. */
export function busiest(procs: readonly HqProc[], n: number): string[] {
  const cores = new Map<string, number>();
  for (const p of procs) { const name = p.cmd.split(/\s+/u).slice(0, 3).map(w => w.split('/').at(-1)).join(' ').slice(0, 60); cores.set(name, (cores.get(name) ?? 0) + p.pcpu / 100); } // not-policy: ps percent → cores
  return [...cores].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, c]) => `${name} ${c.toFixed(1)}`);
}

/** pure: compute measured CPU share as costPerRun * runsPerHour when present, else finite positive value. */
export function measuredCpuShare(s: HqCauseSample): number | null {
  if (s.costPerRun !== undefined || s.runsPerHour !== undefined) {
    if (typeof s.costPerRun !== 'number' || typeof s.runsPerHour !== 'number'
      || !Number.isFinite(s.costPerRun) || !Number.isFinite(s.runsPerHour)
      || s.costPerRun <= 0 || s.runsPerHour <= 0) return null;
    return Math.round(s.costPerRun * s.runsPerHour * 1000) / 1000;
  }
  return typeof s.value === 'number' && Number.isFinite(s.value) && s.value > 0 ? s.value : null;
}

/** pure: rank load causes by measured CPU share (costPerRun * runsPerHour) when measured shares are present, else by value / min, isolating per-item errors. */
/** pure: who starts the processes. A load made of many short commands has no busy program, so the processes are counted under the
 *  service they descend from (the ancestor right under init). */
export function starters(procs: readonly HqProc[], n: number): string[] {
  const byPid = new Map(procs.flatMap(p => p.pid === undefined ? [] : [[p.pid, p] as const]));
  const groups = new Map<number, { name: string; count: number; cores: number }>();
  for (const p of procs) {
    let root = p;
    for (let hop = 0; hop < 16 && root.ppid !== undefined && root.ppid > 1; hop++) { const up = byPid.get(root.ppid); if (!up) break; root = up; } // not-policy: ancestry walk bound
    if (root === p || root.pid === undefined) continue;
    const g = groups.get(root.pid) ?? { name: root.cmd.split(/\s+/u).slice(0, 5).map(w => w.split('/').at(-1)).join(' ').slice(0, 60), count: 0, cores: 0 }; // not-policy: one short name
    g.count++; g.cores += p.pcpu / 100; groups.set(root.pid, g); // not-policy: ps percent → cores
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.cores - a.cores).slice(0, n).map(g => `${g.count} under ${g.name} ${g.cores.toFixed(1)}`);
}

export function rankLoadCauses(p: HqOverloadPolicy, samples: readonly HqCauseSample[]): HqCauseSample[] {
  const ranked: { sample: HqCauseSample; score: number }[] = [];
  for (const s of samples) {
    try {
      const policy = p.causes[s.cause];
      if (!policy) continue;
      if (policy.measure === 'worktrees' && s.costPerRun === undefined && s.runsPerHour === undefined) continue;
      const share = measuredCpuShare(s);
      if (share === null || share < policy.min) continue;
      const existing = ranked.findIndex(r => r.sample.cause === s.cause && (policy.measure !== 'worktrees' || r.sample.subject === s.subject));
      const entry = { sample: { ...s, value: share }, score: share };
      if (existing < 0) ranked.push(entry);
      else if (s.costPerRun !== undefined && ranked[existing]!.sample.costPerRun === undefined) ranked[existing] = entry;
    } catch {
      continue;
    }
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, p.top).map(r => r.sample);
}

export function loadMandate(path = MANDATE_PATH, rows: readonly KnobRow[] = []): Mandate {
  const m = parseYaml(readFileSync(path, 'utf8')) as Mandate;
  if (!m.accountable || !m.symptoms || !m.powers || !m.doors) throw new Error('op-mandate: accountable · powers · doors · symptoms required');
  for (const [id, s] of Object.entries(m.symptoms)) if (!m.powers[s.power]) throw new Error(`op-mandate: symptom ${id} names unknown power ${s.power}`);
  if (!m.hq_overload?.causes || !(m.hq_overload.load_per_cpu > 0) || !(m.hq_overload.top > 0)) throw new Error('op-mandate: hq_overload.load_per_cpu · top · causes required');
  applyOpKnobs('op-mandate', m, rows);
  return m;
}

export interface CeoFacts {
  /** minutes since the guardian's last diagnosis (null = none) */
  readonly guardianDiagnosisAgeMin: number | null;
  /** minutes since OP's own think layer last ticked (null = never) */
  readonly opThinkAgeMin: number | null;
  readonly guardian: {
    readonly brainExhausted: boolean; readonly turns: number | null; readonly acts: number | null;
    readonly harmful: { readonly act: string; readonly kpi: string } | null; readonly ledgerSplit: string | null;
  };
  /** unresponsive/rebooting = the only facts that earn a standby promotion · causes = observed load causes (overload only) */
  readonly hq: {
    readonly loadPerCpu: number | null; readonly rebooting: boolean; readonly unresponsive?: boolean; readonly causes?: readonly HqCauseSample[];
    readonly loadUnread?: string;
    readonly unobserved?: number;
    /** The busiest processes, so an order whose cause nobody recognised still says what to look at. */
    readonly top?: readonly string[];
    /** The guardian's fresh measure of where the load comes from, the largest first. */
    readonly origins?: readonly string[];
    /** the causes' cells (hq_overload.causes.*.cell) that are still open — such a cause's order is held */
    readonly openCells?: readonly string[];
    /** threaded replies to earlier orders that declined with a reason (decline_match) — the cause is held for decline_hold_min */
    readonly declines?: readonly { readonly cause: string; readonly atMs: number }[];
  };
  /** KPI order msgIds that received a reply from their owner (closed; a new breach tick may open a fresh order). */
  readonly closedKpiOrders?: readonly number[];
  readonly elans: readonly { readonly address: string; readonly tickAgeMin: number | null; readonly freshMin: number; /** its last run ended well and its next one waits for a slot, since then */ readonly waitingSince?: string; /** tick lock held within its run timeout */ readonly running?: true; readonly failure?: { readonly error: string; readonly at: string } }[];
  readonly kpis: readonly { readonly name: string; readonly stage: string; readonly value: number | null; readonly target: number }[];
  /** org sensor candidates (op.pattern rows) */
  readonly patterns: readonly { readonly kind: 'target-copy-drift' | 'ownerless-signal' | 'elan-zombie'; readonly key: string }[];
  readonly budgetOverrun: string | null;
  /** red stages of the fresh stage table (stage-capacity/latest.json), first stage first · null = no fresh table */
  readonly stages?: readonly { readonly id: string; readonly owner: string; readonly why: string }[] | null;
  /** the CEO's top goals as one stable string (throughput-targets top ⊕ crown directive ids) — read-only for OP */
  readonly topGoals?: string;
}

interface Flap { readonly flap: true; readonly revived_at: string; readonly down_again_at: string }
export interface Deviation extends Partial<Flap> { readonly symptom: string; readonly key: string; readonly severity: number; readonly detail: string; readonly owner?: string; readonly cause?: string | null }
/** symptom = the key of its route (graphs/policies/order-routes.yaml): the next tick sends it the same way, not to an owner without a door. */
export interface UnsentOrder { owner: string; cause: string; symptom?: string; argv: readonly string[]; at: string; rc?: number | null }
export interface CeoTickRow {
  /** OP owns these undelivered orders until a matching act is available. Stored with the tick in one append. */
  reviveRows?: import('./revival.js').ReviveRow[];
  pendingOrders?: { owner: string; body: string; reason: 'no-act-door' | 'send-failed'; rc: number; cause?: string; asked?: true; carded?: true; cardFailed?: true }[];
  /** Where each order of this tick went: the owner who can act, or the cell that builds the missing act. */
  routed?: import('../../msg/order-routes.js').Routed[];
  /** Orders this tick made but could not post before its deadline. The next tick posts them before it reads any fact. */
  unread?: string[];
  unsent?: UnsentOrder[];
  /** Orders that were never delivered inside their time. Each stays here until its Director card is out: asked = its row waits in the decide inbox · cardFailed = the card's door failed. */
  undelivered?: { owner: string; cause: string; rc: number | null; asked?: true; carded?: true; cardFailed?: true }[];
  resent?: { owner: string; cause: string; rc: number | null; msgId?: number }[];
  /** Wrong prescriptions detected from prior ticks (e.g. worktrees with no measured CPU share). */
  readonly wrongPrescriptions?: readonly { readonly at: string; readonly key: string; readonly cause: string; readonly reason: string }[];
  readonly at: string; readonly accountable: string;
  readonly organRevivals?: Readonly<Record<string, string>>;
  readonly flapCards?: readonly { readonly key: string; readonly revived_at: string; readonly argv: readonly string[]; sent?: boolean }[];
  readonly observe: { readonly complete: boolean; readonly missing: readonly string[] };
  /** the Elans whose tick is old only because their next run waits for a slot → since when (neither down nor revived) */
  readonly waiting?: Readonly<Record<string, string>>;
  readonly deviations: readonly Deviation[];
  readonly cognize: { readonly l4: { readonly symptom: string; readonly repeats: number } | null; readonly l5: string | null; readonly l6: string | null };
  readonly heal: { readonly symptom: string; readonly key: string; readonly power: string; readonly door: string; readonly owner: string; readonly argv: readonly string[]; readonly standIn: readonly string[]; readonly search?: string; readonly revive?: readonly { readonly address: string; readonly argv: readonly string[] }[]; readonly orders?: readonly HqOrder[]; msgId?: number; held?: string; failed?: string } | null;
  /** the tick's other deviations, each sent to its own owner beside `heal` (held = sent inside the reissue cooldown) */
  readonly also?: readonly NonNullable<CeoTickRow['heal']>[];
  readonly missingOrgans: readonly { readonly power: string; readonly door: string }[];
  readonly verify: { readonly prevSymptom: string; readonly cleared: boolean } | null;
  readonly topGoals?: string;
}

const fill = (argv: readonly string[], v: Readonly<Record<string, string>>): string[] =>
  argv.map(a => a.replace(/\{([a-z_]+)\}/gu, (m, k: string) => (k in v ? v[k]! : m)));

export function ceoTick(i: { readonly facts: CeoFacts; readonly mandate: Mandate; readonly prev: readonly CeoTickRow[]; readonly nowMs: number; readonly version: string; readonly noReader?: readonly string[] }): CeoTickRow {
  const { facts: f, mandate: m } = i;
  // OP-ELAN-DECIDES-FIRST: an owner that is OP's own decision door or an address nobody reads (CLAUDE-OP · DIRECTOR) is decided by OP
  // itself (kit/op-decide) — 12-17: 315 orders to CLAUDE-OP evaporated
  const unreadable = new Set((i.noReader ?? []).map(a => a.trim().toUpperCase()));
  const selfOwners = new Set([...(m.self_decide ? [m.self_decide] : []), ...(i.noReader ?? [])].map(a => a.trim().toUpperCase()));
  const decides = (address: string) => selfOwners.has(address.trim().toUpperCase());
  // Skip an orphan without spending a tick or a repeat. Keep OP's decision door as the terminal fallback.
  const successor = (chain: string[], step: number) => {
    const readable = chain.filter(a => !unreadable.has(a.trim().toUpperCase()));
    const last = chain.at(-1)!;
    return readable[step] ?? (decides(last) ? m.self_decide ?? last : last);
  };
  const sym = (id: string): Symptom => { const s = m.symptoms[id]; if (!s) throw new Error(`op-mandate: symptom ${id} missing`); return s; };
  const dev: Deviation[] = [];
  /** key = the symptom ⊕ its subject (a KPI · an Elan · a pattern) — a repeat is the same key, not the same symptom */
  const organRevivals: Record<string, string> = {};
  const flapCards: NonNullable<CeoTickRow['flapCards']>[number][] = [];
  const add = (id: string, detail: string, owner?: string, subject?: string, severity = sym(id).severity, flap?: Flap, cause?: string | null) =>
    dev.push({ symptom: id, key: subject ? `${id}:${subject}` : id, severity, detail, ...(owner ? { owner } : {}), ...flap, ...(cause !== undefined ? { cause } : {}) });

  // ── observe ──
  const missing: string[] = [];
  const gFresh = m.inputs.guardian_diagnosis!.fresh_min;
  const guardianDown = f.guardianDiagnosisAgeMin === null || f.guardianDiagnosisAgeMin > gFresh;
  if (guardianDown) missing.push('guardian_diagnosis');
  // While the stage table names a red stage, one unread number of the two is not a missing tree (the row names it in `unobserved`). None read is.
  const unread = f.kpis.filter(k => k.value === null).length;
  if (unread === f.kpis.length || (unread && !f.stages?.length)) missing.push('kpi_tree');
  // WAITING-IS-NOT-DOWN: 12-23 RUN-DOCTOR ended every tick well but got a slot about once in 68 min; read as down it was «revived» every
  // 30 min and told it had died again. A loop that waits for a slot is not repaired by a restart — the late-windows card names it.
  const stale = (e: CeoFacts['elans'][number]): boolean => !e.waitingSince && !e.running && (e.tickAgeMin === null || e.tickAgeMin > e.freshMin);
  const silent = f.elans.filter(stale);
  const waiting = f.elans.flatMap(e => (e.waitingSince ? [[e.address, e.waitingSince] as const] : []));
  // a waiting one was read in the registry, so the reports are not all missing
  if (f.elans.length && f.elans.every(e => e.tickAgeMin === null && !e.waitingSince && !e.running)) missing.push('elan_reports'); // nothing readable = unobserved · stale = a deviation below
  const opDown = f.opThinkAgeMin === null || f.opThinkAgeMin > (m.inputs.elan_reports?.fresh_min ?? gFresh);

  // ── R2 roll call: any roll-call Elan whose tick is stale is down (the guardian included) ──
  const rollDown = m.revival.roll_call.filter(a => { const e = f.elans.find(x => x.address === a); return !!e && stale(e); });

  // ── deviations ──
  const policy = m.rnr_down;
  const lastRow = i.prev.at(-1);
  const at = new Date(i.nowMs).toISOString();
  const watchFlaps = policy?.flap_window_min !== undefined;
  const liaison = policy && rollDown.length ? loadLiaisonMap(undefined, i.nowMs) : null;
  const domains = [...(liaison?.rnr.domains.values() ?? [])];
  const ordinary: string[] = [];
  for (const address of m.revival.roll_call) {
    const e = f.elans.find(organ => organ.address === address);
    if (!e) continue;
    const key = `elans-down:${address}`;
    const priorDown = lastRow?.deviations.find(d => d.key === key);
    const beatMs = e.tickAgeMin === null ? null : i.nowMs - e.tickAgeMin * 60_000; // not-policy: unit conversion
    const newBeat = priorDown && beatMs !== null && beatMs > Date.parse(lastRow!.at);
    const revived = watchFlaps
      ? newBeat ? new Date(Math.round(beatMs)).toISOString() : lastRow?.organRevivals?.[address]
      : undefined;
    if (!rollDown.includes(address)) {
      if (revived) organRevivals[address] = revived;
      continue;
    }
    const lead = organId(address);
    const accountable = domains.find(d => d.A.includes(lead)) ?? domains.find(d => d.R.includes(lead));
    if (!policy || (!accountable && liaison) || (address === 'GUARDIAN' && guardianDown)) {
      ordinary.push(address);
      continue;
    }
    const owner = accountable?.A.length === 1 ? accountable.A[0]! : policy.owner;
    const flapWindowMs = (policy.flap_window_min ?? 0) * 60_000; // not-policy: unit conversion
    const revivedAt = revived ?? priorDown?.revived_at;
    const downAgainAt = newBeat ? at : priorDown?.down_again_at ?? at;
    const failure = e.failure && (beatMs === null || Date.parse(e.failure.at) >= Math.round(beatMs)) ? e.failure.error : null;
    const flap: Flap | undefined = revivedAt && Date.parse(downAgainAt) - Date.parse(revivedAt) < flapWindowMs
      ? { flap: true, revived_at: revivedAt, down_again_at: downAgainAt }
      : undefined;
    const cause = failure ?? (flap && !newBeat ? priorDown?.cause ?? null : null);
    add('elans-down', `down: ${address}`, owner, address, Math.max(sym('elans-down').severity, policy.severity_min), flap, cause);
    if (flap && m.doors['flap-card'] && i.nowMs - Date.parse(flap.revived_at) < flapWindowMs
      && !i.prev.some(r => r.at >= flap.revived_at && r.flapCards?.some(c => c.key === key && c.revived_at === flap.revived_at && c.sent))) {
      const body = `${address} · revived_at ${flap.revived_at} · down_again_at ${flap.down_again_at} · ${cause ?? 'trigger error unavailable'}`;
      flapCards.push({ key, revived_at: flap.revived_at, argv: fill(m.doors['flap-card'], { from: m.from, to: owner, body }) });
    }
  }
  if (ordinary.length) add('elans-down', `down: ${ordinary.join(' · ')}`, undefined, ordinary.join(','));
  if (guardianDown && opDown) add('op-and-guardian-down', `guardian diagnosis ${f.guardianDiagnosisAgeMin ?? '∅'}m · OP think ${f.opThinkAgeMin ?? '∅'}m`);
  else if (guardianDown) add('guardian-diagnosis-missing', `guardian diagnosis ${f.guardianDiagnosisAgeMin ?? 'never'}${f.guardianDiagnosisAgeMin === null ? '' : 'm old'} > ${gFresh}m`);
  if (f.budgetOverrun) add('budget-overrun', f.budgetOverrun);
  const lastGoals = i.prev.at(-1)?.topGoals;
  if (f.topGoals !== undefined && lastGoals !== undefined && f.topGoals !== lastGoals) add('top-goal-changed', `${lastGoals} → ${f.topGoals}`, undefined, f.topGoals);
  // HQ: a promotion only for an HQ that does not answer or is rebooting; load alone = its top causes, each to its owner door
  const hqCauses = rankLoadCauses(m.hq_overload, f.hq.causes ?? []);
  const wrongPrescriptions = i.prev.flatMap(r => {
    const hqHeals = [r.heal, ...(r.also ?? [])].filter((h): h is NonNullable<CeoTickRow['heal']> => !!h && h.symptom === 'hq-overload');
    const hit = hqHeals.some(h => h.key === 'hq-overload:worktrees' || h.orders?.some(o => o.cause === 'worktrees'));
    if (!hit) return [];
    const wtSample = f.hq.causes?.find(c => c.cause === 'worktrees');
    if (wtSample && measuredCpuShare(wtSample) !== null && m.hq_overload.causes.worktrees?.measure !== 'worktrees') return [];
    return [{ at: r.at, key: 'hq-overload:worktrees', cause: 'worktrees', reason: 'wrong prescription: worktrees has no measured CPU share' }];
  });
  const loadUnread = f.hq.loadUnread?.trim();
  if (f.hq.unresponsive) add('hq-unresponsive', 'HQ not answering');
  else if (f.hq.rebooting) add('hq-reboot', 'HQ rebooting');
  else if (f.hq.loadPerCpu !== null && f.hq.loadPerCpu >= m.hq_overload.load_per_cpu) {
    const c0 = loadUnread ? undefined : hqCauses[0];
    const owner0 = c0 ? m.hq_overload.causes[c0.cause]!.owner.replace('{subject}', c0.subject ?? '?') : m.hq_overload.no_cause.owner;
    const causeSummary = loadUnread ? `could not read (${loadUnread})` : (hqCauses.map(c => `${c.cause}${c.subject ? `@${c.subject}` : ''}=${c.value}`).join(' · ') || (f.hq.origins?.length ? 'measured' : 'unobserved'));
    add('hq-overload', `HQ load/cpu ${Math.round(f.hq.loadPerCpu * 100) / 100} · causes ${causeSummary}${f.hq.origins?.length ? ` · largest origins ${f.hq.origins.join(' · ')}` : ''}${f.hq.top?.length ? ` · busiest ${f.hq.top.join(', ')}` : ''}${f.hq.unobserved !== undefined ? ` · unobserved: ${f.hq.unobserved}` : ''}`, owner0, c0 ? c0.cause : !loadUnread && f.hq.origins?.length ? 'measured-cpu' : 'unobserved');
  }
  if (!guardianDown) {
    if (f.guardian.brainExhausted) add('guardian-brain-exhausted', 'guardian brain windows full');
    if (f.guardian.harmful) add('guardian-harmful-act', `${f.guardian.harmful.act} → ${f.guardian.harmful.kpi} fell`);
    if (f.guardian.ledgerSplit) add('guardian-ledger-split', f.guardian.ledgerSplit);
    if (f.guardian.turns !== null && f.guardian.acts !== null && f.guardian.turns >= m.no_acts.turns && f.guardian.acts <= m.no_acts.acts_max) add('guardian-no-acts', `${f.guardian.acts} acts in ${f.guardian.turns} turns`);
  }
  for (const p of f.patterns) add(p.kind, p.key, undefined, p.key);
  for (const e of silent) if (e.address !== 'GUARDIAN' && !rollDown.includes(e.address)) add('elan-report-missing', `${e.address} tick ${e.tickAgeMin ?? '∅'}m > ${e.freshMin}m`, undefined, e.address);
  // the KPI with the largest relative shortfall first
  // CEO-TICK-READS-THE-STAGES: on 12-23 the tick named only the HQ load while the judge signed 0 cells an hour and two stages stood red.
  // A red stage says more than the KPI of the same stage, so it takes that KPI's place.
  const redStages = f.stages ?? [];
  const short = f.kpis.filter(k => k.value !== null && k.value < k.target && !redStages.some(s => s.id === k.stage)).sort((a, b) => (a.value! / a.target) - (b.value! / b.target));
  for (const k of short) add('kpi-below-target', `${k.name} ${k.value}/${k.target} (${k.stage})`, m.stage_owners[k.stage] ?? 'COS', k.name);
  for (const s of redStages) add('stage-red', `${s.id}: ${s.why}`, s.owner, s.id);
  dev.sort((a, b) => a.severity - b.severity);

  // ── verify the previous heal ──
  const last = i.prev.at(-1) ?? null;
  const verify = last?.heal ? { prevSymptom: last.heal.key, cleared: !dev.some(d => d.key === last.heal!.key) } : null;

  // ── cognize ──
  const top = dev[0] ?? null;
  let repeats = 0;
  // a tick whose orders were all held (open cell · cooldown · declined) acted on nothing — it is not a repeat, so a hold never climbs the
  // ladder to a new owner that the cooldown would not cover (review r1 · OP-ORDER-HAND-TUI-FALSE-STALE)
  if (top) for (let k = i.prev.length - 1; k >= 0; k--) {
    const h = i.prev[k]!.heal;
    if (h?.key !== top.key) break;
    if (h.held || h.search) continue; // nothing was ordered, or a search was: the ladder does not climb
    // the repeat is the ladder order's (the first one) — held or failed, it reached nobody, so the retry stays with the same owner
    if (h.orders?.length ? h.orders[0]!.held || h.orders[0]!.failed : h.failed) continue;
    // OP-ELAN-DECIDES-FIRST (r1 must 2 · scene R1B): OP's own lever that made progress on that tick (decide.progress · e.g. the sweep
    // removed worktrees) is not a repeat — the cause stays with OP while it shrinks; a tick that moved nothing climbs the ladder
    if (h.orders?.[0]?.decide && (i.prev[k] as { decide?: { progress?: boolean } }).decide?.progress) continue;
    repeats++;
  }
  const l4 = top && repeats > 0 ? { symptom: top.key, repeats } : null;
  const l6 = l4 ? `${top!.symptom} survived ${repeats} order(s) to ${i.prev.at(-1)?.heal?.owner ?? '?'} — the owner itself is the problem (structure), the order climbs the ladder` : null;

  // ── heal ──
  const missingOrgans: { power: string; door: string }[] = [];
  type Heal = NonNullable<CeoTickRow['heal']>;
  /** The same deviation on a second tick running: the order did not help, so the tick asks why instead of sending it again. The first
   *  sight is held: no act of an owner has been shown to help. null = the usual order. */
  const searchOf = (d: Deviation): Heal | null => {
    const cs = m.cause_search, stage = d.symptom === 'stage-red';
    if (!cs || !(stage || (d.symptom === 'hq-overload' && !hqCauses.length && !f.hq.origins?.length))) return null;
    const seen = !!last?.deviations.some(x => x.key === d.key);
    const open = i.prev.some(r => i.nowMs - Date.parse(r.at) < cs.again_h * 3_600_000 // not-policy: unit conversion
      && [r.heal, ...(r.also ?? [])].some(h => h?.key === d.key && h.search && (!h.held || h.held === 'resent') && !h.failed));
    // Held on first sight too: a cell opened then would carry one reading, and the next tick's reading would not get into it.
    const held = open ? 'cause-search-open' : !seen ? 'first-sight' : null;
    return { symptom: d.symptom, key: d.key, power: sym(d.symptom).power, door: 'order', owner: cs.owner, standIn: [], search: `cause-search:${stage ? d.key.slice('stage-red:'.length) : d.symptom}`,
      argv: fill(m.doors.order!, { from: m.from, to: cs.owner, due_min: String(m.order_due_min), body: `${cs.order} · ${d.detail}` }), ...(held ? { held } : {}) };
  };
  const closedKpiOrders = new Set(f.closedKpiOrders ?? []);
  const openKpiOrderId = (key: string, owner: string): number | undefined => {
    for (let k = i.prev.length - 1; k >= 0; k--) {
      const row = i.prev[k]!;
      for (const h of [row.heal, ...(row.also ?? [])]) {
        if (h?.key === key && h.owner === owner && !h.held && !h.failed && typeof h.msgId === 'number') {
          return closedKpiOrders.has(h.msgId) ? undefined : h.msgId;
        }
      }
    }
    return undefined;
  };
  /** that tick delivered an order an earlier one could not */
  const carried = (r: CeoTickRow, cause: string, owner: string) => !!r.resent?.some(x => x.rc === 0 && x.cause === cause && x.owner === owner);
  const healOf = (top: Deviation, repeats: number, first: boolean): Heal => {
    const search = searchOf(top);
    // A cause-search without measured contributors must not invent an owner order.
    if (search && (search.held || top.symptom !== 'hq-overload' || !f.hq.top?.length)) return search;
    const s = sym(top.symptom);
    const ladder = s.ladder.map(o => (o === 'from-stage' || o === 'from-cause' ? top.owner ?? (o === 'from-cause' ? m.hq_overload.no_cause.owner : 'COS') : o));
    const owner = successor(ladder, repeats);
    const power = m.powers[s.power]!;
    if (first) for (const d of power.doors) if (d.status === 'missing') missingOrgans.push({ power: s.power, door: d.id });
    const live = power.doors.find(d => d.status === 'exists');
    const baseDoor = decides(owner) ? 'decide' : s.missing_organ || !live ? 'missing-organ-cell' : live.id;
    const openMsgId = top.symptom === 'kpi-below-target' && baseDoor === 'order' ? openKpiOrderId(top.key, owner) : undefined;
    const door = openMsgId !== undefined ? 'order-update' : baseDoor;
    const cell = `OP-MANDATE-${(s.missing_organ ? top.symptom : `${s.power}-door`).toUpperCase()}`;
    const argv = door === 'decide' ? []
      : door === 'order-update' ? ['msg', 'post', '--from', m.from, '--to', owner, '--kind', 'notice', '--reply-to', String(openMsgId), '--body', `[OP · 오더 갱신 #${openMsgId}] ${top.detail}`]
      : fill(m.doors[door]!, { from: m.from, to: owner, due_min: String(m.order_due_min), body: `${s.order} · ${top.detail}`, title: s.order, cell, version: i.version });
    // R3: revive the dead in roll-call order through the revive door (one act each) — a repeat climbs to the fallback instead
    const reviveArgv = (m.revival.revive_ladder ?? [m.revival.revive_door])[Math.min(repeats, (m.revival.revive_ladder?.length ?? 1) - 1)]!;
    const revive = top.symptom === 'elans-down' && owner === 'OP'
      ? rollDown.map(address => ({ address, argv: fill(reviveArgv, { agent: m.revival.agents[address] ?? address.toLowerCase(), trigger: m.revival.triggers?.[address] ?? m.revival.agents[address] ?? address.toLowerCase() }) })) : undefined;
    // reissue guard (OP-ORDER-HAND-TUI-FALSE-STALE): a cause whose cell is open, a cause declined with a reason, or the same cause to the
    // same owner inside the cooldown is held — recorded on the row, never sent (the owner already has it)
    const rg = m.hq_overload.reissue;
    // r1 must 2: only a cause OP owns by declaration (hq_overload.causes.<c>.owner = self_decide · the worktree sweep, idempotent and
    // capped) skips the cooldown — a cause that merely climbed its ladder to OP-DECIDE keeps it
    const selfCause = (cause: string) => !!m.self_decide && m.hq_overload.causes[cause]?.owner === m.self_decide;
    const holdReason = (cause: string, owner: string, cellId: string | undefined): string | undefined => {
      if (cellId && f.hq.openCells?.includes(cellId)) return `open-cell:${cellId}`;
      if (rg && f.hq.declines?.some(d => d.cause === cause && i.nowMs - d.atMs <= rg.decline_hold_min * 60_000)) return 'declined'; // not-policy: unit conversion
      if (rg && !selfCause(cause) && i.prev.some(r => i.nowMs - Date.parse(r.at) <= rg.cooldown_min * 60_000 && (carried(r, cause, owner) || [r.heal, ...(r.also ?? [])].some(h => h?.orders?.some(o => o.cause === cause && o.owner === owner && !o.held && !o.failed))))) return 'cooldown'; // not-policy: unit conversion
      return undefined;
    };
    // HQ overload: one order per ranked cause (the first climbs the ladder on a repeat) · none of them a promotion
    const orders: HqOrder[] | undefined = top.symptom === 'hq-overload'
      ? (!loadUnread && hqCauses.length ? hqCauses : [null]).map((c, n) => {
        const pc = c ? m.hq_overload.causes[c.cause]! : null;
        const o = n === 0 ? owner : successor([pc!.owner.replace('{subject}', c!.subject ?? '?'), ...ladder.slice(1)], 0);
        const text = pc ? pc.order.replaceAll('{subject}', c!.subject ?? '?').replaceAll('{value}', String(c!.value)).replaceAll('{count}', String(c!.count ?? 0)).replaceAll('{cell}', pc.cell ?? '') : loadUnread ? `could not read HQ load measurement (${loadUnread})` : f.hq.origins?.length ? `HQ overload: the largest origin is ${f.hq.origins[0]}. Its owner runs it elsewhere or less often; do not promote standby` : f.hq.top?.length ? 'HQ overload: investigate the measured CPU contributors and reduce load; do not promote standby' : m.hq_overload.no_cause.order;
        const causeId = c?.cause ?? (!loadUnread && (f.hq.origins?.length || f.hq.top?.length) ? 'measured-cpu' : 'unobserved');
        const held = holdReason(causeId, o, pc?.cell);
        const decide = decides(o);
        return { cause: causeId, owner: o, value: c?.value ?? 0, order: text, ...(held ? { held } : {}), ...(decide ? { decide, ...(c?.subject ? { subject: c.subject } : {}) } : {}),
          argv: decide ? [] : fill(m.doors[door === 'decide' ? 'order' : door]!, { from: m.from, to: o, due_min: String(m.order_due_min), body: `${text} · ${top.detail}`, title: text, cell, version: i.version }) };
      }) : undefined;
    if (search) return { ...search, orders };
    return { symptom: top.symptom, key: top.key, power: s.power, door: revive ? 'revive' : door, owner, argv: revive ? revive[0]!.argv : orders ? (orders.find(o => !o.held) ?? orders[0]!).argv : argv,
      standIn: guardianDown ? [...(s.stand_in ?? [])] : [], ...(openMsgId !== undefined ? { msgId: openMsgId } : {}), ...(revive ? { revive } : {}), ...(orders ? { orders } : {}) };
  };
  const heal = top ? healOf(top, repeats, true) : null;
  // CEO-TICK-EVERY-DEVIATION: the other deviations go to their own owners in the same tick. Before, a tick that revived one Elan sent
  // nothing about the HQ load or the missed KPI beside it (12-22 14:17: three deviations, one act). A dead Elan is the revive's own job.
  const quietMin = m.hq_overload.reissue?.cooldown_min;
  const sentLately = (key: string, owner: string) => quietMin !== undefined && i.prev.some(r => i.nowMs - Date.parse(r.at) <= quietMin * 60_000 // not-policy: unit conversion
    && (carried(r, key, owner) || [r.heal, ...(r.also ?? [])].some(h => h?.key === key && h.owner === owner && !h.held && !h.failed)));
  const reviving = new Set(heal?.revive?.map(r => r.address));
  const also = dev.slice(1).filter(d => !(heal?.revive && d.symptom === 'elans-down') && !(d.symptom === 'guardian-diagnosis-missing' && reviving.has('GUARDIAN'))).map((d): Heal => {
    const h = healOf(d, 0, false);
    const lastSent = h.door === 'order-update' ? [...i.prev].reverse().find(r => [r.heal, ...(r.also ?? [])].some(p => p?.key === d.key && p.owner === h.owner && !p.held && !p.failed)) : undefined;
    const changed = h.door === 'order-update' && lastSent?.deviations.find(p => p.key === d.key)?.detail !== d.detail;
    return !h.orders && !h.held && !changed && sentLately(d.key, h.owner) ? { ...h, held: 'cooldown' } : h;
  }).filter(h => h.door !== 'missing-organ-cell'); // a missing organ is one cell for the top deviation, not a row for each
  return {
    at, accountable: m.accountable,
    ...(wrongPrescriptions.length ? { wrongPrescriptions } : {}),
    ...(Object.keys(organRevivals).length ? { organRevivals } : {}),
    ...(flapCards.length ? { flapCards } : {}),
    observe: { complete: missing.length === 0, missing }, ...(waiting.length ? { waiting: Object.fromEntries(waiting) } : {}), deviations: dev,
    cognize: { l4, l5: top?.symptom ?? null, l6 }, heal, ...(also.length ? { also } : {}), missingOrgans, verify,
    ...(f.topGoals !== undefined ? { topGoals: f.topGoals } : {}),
  };
}

/** R1 — the HQ nexus keeps OP alive: OP's tick older than op_stale_min → restart through the nexus door; past nexus_attempts
 *  consecutive restarts without a fresh tick → the fallback (Director). Pure: the nexus daemon runs the argv. */
export function nexusWatch(opTickAgeMin: number | null, restartsSinceFresh: number, m: Mandate): { act: 'none' | 'restart' | 'fallback'; argv: readonly string[]; to: string | null } {
  if (opTickAgeMin !== null && opTickAgeMin <= m.revival.op_stale_min) return { act: 'none', argv: [], to: null };
  if (restartsSinceFresh < m.revival.nexus_attempts) return { act: 'restart', argv: m.revival.nexus_door, to: 'OP' };
  return { act: 'fallback', argv: [], to: m.revival.fallback };
}
