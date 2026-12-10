// kit/op-mandate — the OP Elan's CEO tick (OP-ELAN-THINK-LAYER · graphs/policies/op-mandate.yaml · 내부 문서 `ELAN-COORDINATOR` §5).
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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const MANDATE_PATH = join(import.meta.dir, '../../../graphs/policies/op-mandate.yaml');

export interface Symptom {
  readonly severity: number; readonly power: string; readonly owner: string; readonly order: string;
  readonly ladder: readonly string[]; readonly stand_in?: readonly string[]; readonly missing_organ?: boolean; readonly irreversible?: boolean;
}
export interface Mandate {
  readonly accountable: string; readonly from: string; readonly order_due_min: number;
  readonly inputs: Readonly<Record<string, { readonly fresh_min: number; readonly rank: number; readonly files?: readonly string[]; readonly elans?: Readonly<Record<string, string>> }>>;
  readonly op_think?: string;
  readonly powers: Readonly<Record<string, { readonly what: string; readonly doors: readonly { readonly id: string; readonly status: 'exists' | 'missing' }[] }>>;
  readonly doors: Readonly<Record<string, readonly string[]>>;
  readonly symptoms: Readonly<Record<string, Symptom>>;
  readonly no_acts: { readonly turns: number; readonly acts_max: number };
  readonly hq_overload: HqOverloadPolicy;
  readonly stage_owners: Readonly<Record<string, string>>;
  readonly revival: {
    readonly tick_every_min: number; readonly op_stale_min: number; readonly nexus_attempts: number; readonly nexus_door: readonly string[]; readonly op_trigger?: string; readonly fallback: string;
    readonly roll_call: readonly string[]; readonly agents: Readonly<Record<string, string>>; readonly revive_door: readonly string[];
    readonly revive_ladder?: readonly (readonly string[])[]; readonly triggers?: Readonly<Record<string, string>>;
  };
}
/** HQ overload (cell OP-CEO-TICK-OVERLOAD-DOOR): load alone never promotes the standby — the tick ranks the observed load causes and
 *  orders each cause's owner door. measure cpu = cores of matching processes · worktrees = worktree dirs per seat. */
export interface HqCause { readonly measure: 'cpu' | 'worktrees'; readonly match?: string; readonly min: number; readonly owner: string; readonly order: string }
export interface HqOverloadPolicy {
  readonly load_per_cpu: number; readonly top: number;
  readonly worktrees: { readonly seats: string; readonly sub: string };
  readonly no_cause: { readonly owner: string; readonly order: string };
  readonly causes: Readonly<Record<string, HqCause>>;
}
/** one observed load cause (value in the cause's measure unit · subject = the seat owning the worktrees) */
export interface HqCauseSample { readonly cause: string; readonly value: number; readonly subject?: string }
export interface HqOrder { readonly cause: string; readonly owner: string; readonly value: number; readonly order: string; readonly argv: readonly string[] }

/** pure: processes (ps pcpu ⊕ command) and per-seat worktree counts → cause samples. A process counts for the first cause (policy order)
 *  whose `match` hits its command; worktrees report the seat with the most. */
export function groupLoadCauses(p: HqOverloadPolicy, procs: readonly { readonly pcpu: number; readonly cmd: string }[], worktrees: readonly { readonly seat: string; readonly count: number }[]): HqCauseSample[] {
  const cpu = Object.entries(p.causes).filter(([, c]) => c.measure === 'cpu' && c.match).map(([id, c]) => ({ id, re: new RegExp(c.match!, 'u'), cores: 0 }));
  for (const pr of procs) { const hit = cpu.find(c => c.re.test(pr.cmd)); if (hit) hit.cores += pr.pcpu / 100; } // not-policy: ps percent → cores
  const out: HqCauseSample[] = cpu.map(c => ({ cause: c.id, value: Math.round(c.cores * 10) / 10 }));
  const wt = Object.entries(p.causes).find(([, c]) => c.measure === 'worktrees');
  const most = [...worktrees].sort((a, b) => b.count - a.count)[0];
  if (wt && most) out.push({ cause: wt[0], value: most.count, subject: most.seat });
  return out;
}

/** pure: rank the samples by value / min (≥ 1 counts) and take the top N. */
export function rankLoadCauses(p: HqOverloadPolicy, samples: readonly HqCauseSample[]): HqCauseSample[] {
  return samples.filter(s => p.causes[s.cause] && s.value >= p.causes[s.cause]!.min)
    .sort((a, b) => b.value / p.causes[b.cause]!.min - a.value / p.causes[a.cause]!.min).slice(0, p.top);
}

export function loadMandate(path = MANDATE_PATH): Mandate {
  const m = parseYaml(readFileSync(path, 'utf8')) as Mandate;
  if (!m.accountable || !m.symptoms || !m.powers || !m.doors) throw new Error('op-mandate: accountable · powers · doors · symptoms required');
  for (const [id, s] of Object.entries(m.symptoms)) if (!m.powers[s.power]) throw new Error(`op-mandate: symptom ${id} names unknown power ${s.power}`);
  if (!m.hq_overload?.causes || !(m.hq_overload.load_per_cpu > 0) || !(m.hq_overload.top > 0)) throw new Error('op-mandate: hq_overload.load_per_cpu · top · causes required');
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
  readonly hq: { readonly loadPerCpu: number | null; readonly rebooting: boolean; readonly unresponsive?: boolean; readonly causes?: readonly HqCauseSample[] };
  readonly elans: readonly { readonly address: string; readonly tickAgeMin: number | null; readonly freshMin: number }[];
  readonly kpis: readonly { readonly name: string; readonly stage: string; readonly value: number | null; readonly target: number }[];
  /** org sensor candidates (op.pattern rows) */
  readonly patterns: readonly { readonly kind: 'target-copy-drift' | 'ownerless-signal' | 'elan-zombie'; readonly key: string }[];
  readonly budgetOverrun: string | null;
  /** the CEO's top goals as one stable string (throughput-targets top ⊕ crown directive ids) — read-only for OP */
  readonly topGoals?: string;
}

export interface Deviation { readonly symptom: string; readonly key: string; readonly severity: number; readonly detail: string; readonly owner?: string }
export interface CeoTickRow {
  readonly at: string; readonly accountable: string;
  readonly observe: { readonly complete: boolean; readonly missing: readonly string[] };
  readonly deviations: readonly Deviation[];
  readonly cognize: { readonly l4: { readonly symptom: string; readonly repeats: number } | null; readonly l5: string | null; readonly l6: string | null };
  readonly heal: { readonly symptom: string; readonly key: string; readonly power: string; readonly door: string; readonly owner: string; readonly argv: readonly string[]; readonly standIn: readonly string[]; readonly revive?: readonly { readonly address: string; readonly argv: readonly string[] }[]; readonly orders?: readonly HqOrder[] } | null;
  readonly missingOrgans: readonly { readonly power: string; readonly door: string }[];
  readonly verify: { readonly prevSymptom: string; readonly cleared: boolean } | null;
  readonly topGoals?: string;
}

const fill = (argv: readonly string[], v: Readonly<Record<string, string>>): string[] =>
  argv.map(a => a.replace(/\{([a-z_]+)\}/gu, (m, k: string) => (k in v ? v[k]! : m)));

export function ceoTick(i: { readonly facts: CeoFacts; readonly mandate: Mandate; readonly prev: readonly CeoTickRow[]; readonly nowMs: number; readonly version: string }): CeoTickRow {
  const { facts: f, mandate: m } = i;
  const sym = (id: string): Symptom => { const s = m.symptoms[id]; if (!s) throw new Error(`op-mandate: symptom ${id} missing`); return s; };
  const dev: Deviation[] = [];
  /** key = the symptom ⊕ its subject (a KPI · an Elan · a pattern) — a repeat is the same key, not the same symptom */
  const add = (id: string, detail: string, owner?: string, subject?: string) =>
    dev.push({ symptom: id, key: subject ? `${id}:${subject}` : id, severity: sym(id).severity, detail, ...(owner ? { owner } : {}) });

  // ── observe ──
  const missing: string[] = [];
  const gFresh = m.inputs.guardian_diagnosis!.fresh_min;
  const guardianDown = f.guardianDiagnosisAgeMin === null || f.guardianDiagnosisAgeMin > gFresh;
  if (guardianDown) missing.push('guardian_diagnosis');
  if (!f.kpis.length || f.kpis.some(k => k.value === null)) missing.push('kpi_tree');
  const silent = f.elans.filter(e => e.tickAgeMin === null || e.tickAgeMin > e.freshMin);
  if (f.elans.length && f.elans.every(e => e.tickAgeMin === null)) missing.push('elan_reports'); // nothing readable = unobserved · stale = a deviation below
  const opDown = f.opThinkAgeMin === null || f.opThinkAgeMin > (m.inputs.elan_reports?.fresh_min ?? gFresh);

  // ── R2 roll call: any roll-call Elan whose tick is stale is down (the guardian included) ──
  const rollDown = m.revival.roll_call.filter(a => { const e = f.elans.find(x => x.address === a); return !!e && (e.tickAgeMin === null || e.tickAgeMin > e.freshMin); });
  // ── deviations ──
  if (rollDown.length) add('elans-down', `down: ${rollDown.join(' · ')}`, undefined, rollDown.join(','));
  if (guardianDown && opDown) add('op-and-guardian-down', `guardian diagnosis ${f.guardianDiagnosisAgeMin ?? '∅'}m · OP think ${f.opThinkAgeMin ?? '∅'}m`);
  else if (guardianDown) add('guardian-diagnosis-missing', `guardian diagnosis ${f.guardianDiagnosisAgeMin ?? 'never'}${f.guardianDiagnosisAgeMin === null ? '' : 'm old'} > ${gFresh}m`);
  if (f.budgetOverrun) add('budget-overrun', f.budgetOverrun);
  const lastGoals = i.prev.at(-1)?.topGoals;
  if (f.topGoals !== undefined && lastGoals !== undefined && f.topGoals !== lastGoals) add('top-goal-changed', `${lastGoals} → ${f.topGoals}`, undefined, f.topGoals);
  // HQ: a promotion only for an HQ that does not answer or is rebooting; load alone = its top causes, each to its owner door
  const hqCauses = rankLoadCauses(m.hq_overload, f.hq.causes ?? []);
  if (f.hq.unresponsive) add('hq-unresponsive', 'HQ not answering');
  else if (f.hq.rebooting) add('hq-reboot', 'HQ rebooting');
  else if (f.hq.loadPerCpu !== null && f.hq.loadPerCpu >= m.hq_overload.load_per_cpu) {
    const c0 = hqCauses[0];
    const owner0 = c0 ? m.hq_overload.causes[c0.cause]!.owner.replace('{subject}', c0.subject ?? '?') : m.hq_overload.no_cause.owner;
    add('hq-overload', `HQ load/cpu ${Math.round(f.hq.loadPerCpu * 100) / 100} · causes ${hqCauses.map(c => `${c.cause}${c.subject ? `@${c.subject}` : ''}=${c.value}`).join(' · ') || 'unobserved'}`, owner0, c0 ? c0.cause : 'unobserved');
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
  const short = f.kpis.filter(k => k.value !== null && k.value < k.target).sort((a, b) => (a.value! / a.target) - (b.value! / b.target));
  for (const k of short) add('kpi-below-target', `${k.name} ${k.value}/${k.target} (${k.stage})`, m.stage_owners[k.stage] ?? 'COS', k.name);
  dev.sort((a, b) => a.severity - b.severity);

  // ── verify the previous heal ──
  const last = i.prev.at(-1) ?? null;
  const verify = last?.heal ? { prevSymptom: last.heal.key, cleared: !dev.some(d => d.key === last.heal!.key) } : null;

  // ── cognize ──
  const top = dev[0] ?? null;
  let repeats = 0;
  if (top) for (let k = i.prev.length - 1; k >= 0; k--) { const h = i.prev[k]!.heal; if (h?.key === top.key) repeats++; else break; }
  const l4 = top && repeats > 0 ? { symptom: top.key, repeats } : null;
  const l6 = l4 ? `${top!.symptom} survived ${repeats} order(s) to ${i.prev.at(-1)?.heal?.owner ?? '?'} — the owner itself is the problem (structure), the order climbs the ladder` : null;

  // ── heal ──
  const missingOrgans: { power: string; door: string }[] = [];
  let heal: CeoTickRow['heal'] = null;
  if (top) {
    const s = sym(top.symptom);
    const ladder = s.ladder.map(o => (o === 'from-stage' || o === 'from-cause' ? top.owner ?? (o === 'from-cause' ? m.hq_overload.no_cause.owner : 'COS') : o));
    const owner = ladder[Math.min(repeats, ladder.length - 1)]!;
    const power = m.powers[s.power]!;
    for (const d of power.doors) if (d.status === 'missing') missingOrgans.push({ power: s.power, door: d.id });
    const live = power.doors.find(d => d.status === 'exists');
    const door = s.missing_organ || !live ? 'missing-organ-cell' : live.id;
    const cell = `OP-MANDATE-${(s.missing_organ ? top.symptom : `${s.power}-door`).toUpperCase()}`;
    const argv = fill(m.doors[door]!, { from: m.from, to: owner, due_min: String(m.order_due_min), body: `${s.order} · ${top.detail}`, title: s.order, cell, version: i.version });
    // R3: revive the dead in roll-call order through the revive door (one act each) — a repeat climbs to the fallback instead
    const reviveArgv = (m.revival.revive_ladder ?? [m.revival.revive_door])[Math.min(repeats, (m.revival.revive_ladder?.length ?? 1) - 1)]!;
    const revive = top.symptom === 'elans-down' && owner === 'OP'
      ? rollDown.map(address => ({ address, argv: fill(reviveArgv, { agent: m.revival.agents[address] ?? address.toLowerCase(), trigger: m.revival.triggers?.[address] ?? m.revival.agents[address] ?? address.toLowerCase() }) })) : undefined;
    // HQ overload: one order per ranked cause (the first climbs the ladder on a repeat) · none of them a promotion
    const orders: HqOrder[] | undefined = top.symptom === 'hq-overload'
      ? (hqCauses.length ? hqCauses : [null]).map((c, n) => {
        const pc = c ? m.hq_overload.causes[c.cause]! : null;
        const o = n === 0 ? owner : pc!.owner.replace('{subject}', c!.subject ?? '?');
        const text = pc ? pc.order.replaceAll('{subject}', c!.subject ?? '?').replaceAll('{value}', String(c!.value)) : m.hq_overload.no_cause.order;
        return { cause: c?.cause ?? 'unobserved', owner: o, value: c?.value ?? 0, order: text,
          argv: fill(m.doors[door]!, { from: m.from, to: o, due_min: String(m.order_due_min), body: `${text} · ${top.detail}`, title: text, cell, version: i.version }) };
      }) : undefined;
    heal = { symptom: top.symptom, key: top.key, power: s.power, door: revive ? 'revive' : door, owner, argv: revive ? revive[0]!.argv : orders ? orders[0]!.argv : argv,
      standIn: guardianDown ? [...(s.stand_in ?? [])] : [], ...(revive ? { revive } : {}), ...(orders ? { orders } : {}) };
  }
  return {
    at: new Date(i.nowMs).toISOString(), accountable: m.accountable,
    observe: { complete: missing.length === 0, missing }, deviations: dev,
    cognize: { l4, l5: top?.symptom ?? null, l6 }, heal, missingOrgans, verify,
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
