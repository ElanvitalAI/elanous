// kit/homeostasis — the loop-agent homeostasis contract (CORE-ELAN-DUTY-SLA-RECOVERY · 대표 12-05 08:27 «가장 중요한 엘란이 멈추면
// 비상 복구» · 08:31 «쓰레드 하나를 자기 항상성 와치독 용도로 · 일반 계약화» · 08:34 RUN-DOCTOR 대리 · 08:35 레시피는 노하우에).
//
// S: GUARDIAN stayed alive overnight (12-04) while its duties went undone — disk 100% 5 h · two deadline requests unanswered ·
//    ~525 unread · pulse slower than its cadence. RUN-DOCTOR · COS · BRD showed the same shape: liveness is not duty performance.
// C: every loop agent already leaves facts (last-tick.json · cases.jsonl · ledgers); none declared which facts prove its duties,
//    by when, and who acts when they stop.
// Q: one contract every loop agent declares, executed by one shared kit (no per-agent TS)?
// A: agent.yaml `homeostasis:` = duties (id · observe · max_lag_min · playbook · recipe) ⊕ optional overrides of the kit defaults
//    graphs/policies/homeostasis.yaml (vitals ⊕ adaptive bands · self_heal ladder · deputy · escalation). This file parses both.
//
// 세 얼굴: 관측 = the parsed spec (`eln loop homeostasis spec <id>`) / 판단 근거 = graphs/policies/homeostasis.yaml ⊕ the agent block /
//          수복과 인계 = a refused spec is an error line in `eln loop agent lint` and the promotion gate, never a silent default.
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readAgentYamlSection } from '../agent-yaml-section.js';

export const HOMEOSTASIS_SCHEMA = 'homeostasis/1';
const REPO = resolve(import.meta.dir, '../../..');
export const homeostasisPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'homeostasis.yaml');

/** Where a duty's success shows: the newest matching row / timestamp / file mtime. Paths: `{state}/…` or relative to the agent home. */
export type Observe =
  | { readonly kind: 'json'; readonly file: string; readonly path: string }
  | { readonly kind: 'jsonl'; readonly file: string; readonly where: Readonly<Record<string, string>>; readonly at: string; readonly tailBytes: number }
  | { readonly kind: 'mtime'; readonly file: string }
  /** 대표 08:50 prescriptions: rows (id ⊕ deadline) minus the consumed ledger — the fact time is the oldest overdue unconsumed
   *  deadline — a deadline fact, late the moment it passes (none overdue = now · a missing / unreadable prescription ledger =
   *  unmeasured). Both ledgers are folded in full through a cursor index (ledger.ts readQueue). The auditor verifies; the owner never grades. */
  | { readonly kind: 'queue'; readonly file: string; readonly consumed: string; readonly id: string; readonly deadline: string };
export interface DutySpec {
  readonly id: string;
  readonly observe: Observe;
  readonly maxLagMin: number;
  /** The executable playbook (graph YAML, repo-relative) — the deputy runs it · null = no deterministic fallback (rung b skipped). */
  readonly playbook: string | null;
  /** The prose recipe: the knowhow item id in the owner's knowhow.md (linked by duty id) · null = none declared (lint warns). */
  readonly recipe: string | null;
  /** E10: a progress signal (a file/row that moves while the work is slow but alive) — fresh within progress_window_min → `slow`,
   *  never `late` (no takeover for genuinely huge work) · null = none. */
  readonly progress: Observe | null;
  readonly progressWindowMin: number;
}
export interface BandSpec { readonly base: number; readonly k: number; readonly minSamples: number }
export const HEAL_ACTIONS = ['cancel-turn', 'fold-backlog', 're-tick', 'request-restart'] as const;
export type HealAction = typeof HEAL_ACTIONS[number];
export interface HealStep { readonly action: HealAction; readonly when: readonly string[]; readonly cooldownMin: number; readonly afterFailed: number }
export interface HomeostasisSpec {
  readonly agent: string; readonly address: string;
  /** The agent's wake trigger graph (agent.yaml wake.registered_as) — the contract requires one and the outer checks the registry
   *  holds it (12-05 dump: «no registered trigger» must be a contract failure, not a mystery). null = none declared (refused). */
  readonly trigger: string | null;
  readonly duties: readonly DutySpec[];
  readonly vitals: Readonly<Record<string, BandSpec>>;
  readonly selfHeal: readonly HealStep[];
  readonly inner: { readonly sampleSec: number; readonly staleAfterSec: number; readonly history: number; readonly maxRuntimeH: number; readonly missingEntryRounds: number };
  /** summaryChars · digestLines: the digest mail the fold delivers to the agent itself (one line per folded mail up to digestLines,
   *  each its first summaryChars characters · every folded id in the digest row and the full list file). */
  readonly fold: { readonly cap: number; readonly keepNewest: number; readonly maxPerRun: number; readonly summaryChars: number; readonly digestLines: number };
  readonly doors: { readonly tick: readonly string[]; readonly restart: readonly string[] };
  readonly tick: Observe; readonly actions: Observe; readonly turnLock: string;
  /** Deputy agent id (runs only this agent's playbooks) · null = none (rung b skipped). E9: a list declares two → the first wins
   *  and `configErrors` says so (the gate reports it; the agent keeps running). */
  readonly deputy: string | null;
  readonly configErrors: readonly string[];
  /** E2: a fact time further in the future than this (clock skew) is unmeasured, not fresh. */
  readonly skewToleranceMin: number;
  /** E4: request-restart attempts per episode before the ladder climbs to the deputy (and the inner stops restarting). */
  readonly maxRestarts: number;
  /** E3: argv words a playbook door may never contain (release branches · the cut) — refused even in a release window. */
  readonly forbidArgv: readonly string[];
  /** The duty whose freshness proves the agent itself recovered (the handback signal) — never a duty the deputy covers. */
  readonly recoversBy: string | null;
  readonly brainFamily: string | null;
  readonly ladder: { readonly selfHealBudgetMin: number; readonly deputyBudgetMin: number; readonly humanRepeatMin: number; readonly handbackHealthySamples: number; readonly handbackMinIntervalMin: number; readonly leaseMin: number };
  readonly escalation: { readonly notify: 'telegram' | 'none'; readonly reportKind: string; readonly digestTo: string };
  readonly learn: { readonly promoteAfter: number };
}
/** The kit-wide (not per agent) part of the policy. */
export interface KitPolicy {
  readonly ring: Readonly<Record<string, readonly string[]>>;
  readonly outerStaleAfterMin: number;
  /** A ring watcher that is a SEAT (no loop-agent heartbeat) → the seat address whose own mail pulse also proves it alive. */
  readonly watcherSeats: Readonly<Record<string, string>>;
  readonly probe: { readonly watch: readonly string[]; readonly preferRoles: readonly string[]; readonly staleAfterMin: number; readonly dir: string; readonly cardRepeatMin: number };
  readonly gate: { readonly requireForPromotion: boolean; readonly warnExisting: boolean };
  readonly diversity: { readonly warnSharedBrainFamily: boolean };
  readonly emergency: { readonly cardRepeatMin: number };
  /** 대표 11:41 KPI: findings healed without a human / findings (null = not declared). */
  readonly kpi: KpiSpec | null;
}
export interface KpiSpec { readonly title: string; readonly ledger: string; readonly numerator: Readonly<Record<string, string | boolean>>; readonly denominator: Readonly<Record<string, string | boolean>>; readonly target: number }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
const posNum = (v: unknown, at: string, errs: string[], allowZero = false): number => {
  if (typeof v === 'number' && Number.isFinite(v) && (allowZero ? v >= 0 : v > 0)) return v;
  errs.push(`${at} must be a ${allowZero ? 'non-negative' : 'positive'} number`); return allowZero ? 0 : 1;
};
const strList = (v: unknown, at: string, errs: string[]): string[] => {
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x.trim())) { errs.push(`${at} must be a list of strings`); return []; }
  return v.map(x => String(x).trim());
};
/** Shallow merge of an agent override block over the default block (objects merge one level · scalars/lists replace). */
const merge = (base: unknown, over: unknown): unknown => {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(base[k]) && isObj(v) ? { ...(base[k] as Obj), ...v } : v;
  return out;
};

export function parseObserve(v: unknown, at: string, errs: string[]): Observe {
  const o = isObj(v) ? v : {};
  const file = typeof o.file === 'string' ? o.file.trim() : '';
  if (!file || isAbsolute(file) || file.includes('..')) errs.push(`${at}.file must be a relative path (or {state}/…) without ..`);
  if (o.kind === 'json') return { kind: 'json', file, path: typeof o.path === 'string' && o.path ? o.path : (errs.push(`${at}.path required`), 'at') };
  if (o.kind === 'mtime') return { kind: 'mtime', file };
  if (o.kind === 'queue') {
    const consumed = typeof o.consumed === 'string' ? o.consumed.trim() : '';
    if (!consumed || isAbsolute(consumed) || consumed.includes('..')) errs.push(`${at}.consumed must be a relative path (or {state}/…)`);
    return { kind: 'queue', file, consumed, id: typeof o.id === 'string' && o.id ? o.id : 'finding', deadline: typeof o.deadline === 'string' && o.deadline ? o.deadline : 'deadline' };
  }
  if (o.kind === 'jsonl') {
    const where: Record<string, string> = {};
    if (o.where !== undefined) { if (!isObj(o.where)) errs.push(`${at}.where must be a mapping`); else for (const [k, x] of Object.entries(o.where)) where[k] = String(x); }
    return { kind: 'jsonl', file, where, at: typeof o.at === 'string' && o.at ? o.at : 'at', tailBytes: o.tail_bytes === undefined ? 2_000_000 : posNum(o.tail_bytes, `${at}.tail_bytes`, errs) };
  }
  errs.push(`${at}.kind must be json | jsonl | mtime | queue`); return { kind: 'mtime', file };
}

export function readKitPolicyRaw(path = homeostasisPolicyPath()): Obj {
  const v = parse(readFileSync(path, 'utf8')) as unknown;
  if (!isObj(v)) throw new Error(`${path}: not a mapping`);
  return v;
}

/** Parse one agent's homeostasis block over the kit defaults. `block` undefined → null (the agent did not adopt). Never throws. */
export function parseHomeostasis(agent: string, address: string, block: unknown, defaults: Obj, opts: { repo?: string; trigger?: string | null } = {}): { spec: HomeostasisSpec | null; errors: string[]; warnings: string[] } {
  const errors: string[] = []; const warnings: string[] = [];
  if (block === undefined || block === null) return { spec: null, errors, warnings };
  if (!isObj(block)) return { spec: null, errors: ['homeostasis: must be a mapping'], warnings };
  const m = (k: string): unknown => merge(defaults[k], block[k]);
  // duties (required · ≥ 1)
  const duties: DutySpec[] = [];
  if (!Array.isArray(block.duties) || !block.duties.length) errors.push('homeostasis.duties: at least one duty { id, observe, max_lag_min }');
  else for (const [i, raw] of block.duties.entries()) {
    const d = isObj(raw) ? raw : {}; const at = `homeostasis.duties[${i}]`;
    const id = typeof d.id === 'string' ? d.id.trim() : '';
    if (!ID_RE.test(id)) { errors.push(`${at}.id must be a slug`); continue; }
    if (duties.some(x => x.id === id)) errors.push(`${at}: duty ${id} twice`);
    const playbook = typeof d.playbook === 'string' && d.playbook.trim() ? d.playbook.trim() : null;
    if (playbook && (isAbsolute(playbook) || playbook.includes('..'))) errors.push(`${at}.playbook must be repo-relative`);
    else if (playbook && opts.repo && !existsSync(join(opts.repo, playbook))) errors.push(`${at}.playbook ${playbook}: no such file`);
    const recipe = typeof d.recipe === 'string' && d.recipe.trim() ? d.recipe.trim() : null;
    if (!recipe) warnings.push(`${at} ${id}: no recipe (knowhow item) — the deputy and the voice take over without prose`);
    const progress = d.progress === undefined || d.progress === null ? null : parseObserve(d.progress, `${at}.progress`, errors);
    // fed-auditor shorthand (COORD-PROBE-30M · #42822): `observed_by: <path>` = observe by file kind (.jsonl → newest row ·
    // .json → its own `at` · else mtime) · a per-duty `deputy` is a note for the voice — the lease holder is the block deputy
    const observeRaw = d.observe ?? (typeof d.observed_by === 'string' && d.observed_by.trim()
      ? { kind: d.observed_by.endsWith('.jsonl') ? 'jsonl' : d.observed_by.endsWith('.json') ? 'json' : 'mtime', file: d.observed_by.trim().replace(/^\{stateRoot\}/u, '{state}'), path: 'at' }
      : undefined);
    duties.push({ id, observe: parseObserve(observeRaw, `${at}.observe`, errors), maxLagMin: posNum(d.max_lag_min, `${at}.max_lag_min`, errors), playbook, recipe,
      progress, progressWindowMin: progress ? posNum(d.progress_window_min, `${at}.progress_window_min`, errors) : 0 });
  }
  // vitals ⊕ bands
  const vitalsRaw = m('vitals'); const vitals: Record<string, BandSpec> = {};
  if (!isObj(vitalsRaw)) errors.push('homeostasis vitals: must be a mapping');
  else for (const [k, v] of Object.entries(vitalsRaw)) {
    const b = isObj(v) ? v : {};
    vitals[k] = { base: posNum(b.base, `vitals.${k}.base`, errors), k: posNum(b.k, `vitals.${k}.k`, errors, true), minSamples: posNum(b.min_samples, `vitals.${k}.min_samples`, errors, true) };
  }
  // self-heal ladder
  const selfHeal: HealStep[] = [];
  const sh = m('self_heal');
  if (!Array.isArray(sh)) errors.push('self_heal: must be a list');
  else for (const [i, raw] of sh.entries()) {
    const s = isObj(raw) ? raw : {};
    if (!(HEAL_ACTIONS as readonly unknown[]).includes(s.action)) { errors.push(`self_heal[${i}].action must be one of ${HEAL_ACTIONS.join('|')}`); continue; }
    const when = strList(s.when, `self_heal[${i}].when`, errors);
    for (const w of when) if (!vitals[w]) errors.push(`self_heal[${i}].when names ${w} — not a vital`);
    selfHeal.push({ action: s.action as HealAction, when, cooldownMin: posNum(s.cooldown_min, `self_heal[${i}].cooldown_min`, errors), afterFailed: s.after_failed === undefined ? 0 : posNum(s.after_failed, `self_heal[${i}].after_failed`, errors, true) });
  }
  const o = (k: string): Obj => { const v = m(k); if (!isObj(v)) { errors.push(`${k}: must be a mapping`); return {}; } return v; };
  const inner = o('inner'); const fold = o('fold'); const doors = o('doors'); const ladder = o('ladder'); const esc = o('escalation'); const learn = o('learn');
  const turn = o('turn');
  const configErrors: string[] = [];
  const deputies = block.deputy === undefined || block.deputy === null ? [] : (Array.isArray(block.deputy) ? block.deputy : [block.deputy]).map(x => String(x).trim().toLowerCase()).filter(Boolean); // RUN-DOCTOR (address) = run-doctor (agent id)
  if (deputies.length > 1) configErrors.push(`homeostasis.deputy names ${deputies.length} deputies (${deputies.join(', ')}) — exactly one; ${deputies[0]} holds the lease`);
  const deputy = deputies[0] ?? null;
  const safety = o('safety');
  if (deputy !== null && !ID_RE.test(deputy)) errors.push('homeostasis.deputy must be a loop agent id');
  if (deputy === agent) errors.push('homeostasis.deputy cannot be the agent itself');
  const recoversBy = typeof block.recovers_by === 'string' ? block.recovers_by.trim() : (duties[0]?.id ?? null);
  if (recoversBy && !duties.some(d => d.id === recoversBy)) errors.push(`homeostasis.recovers_by ${recoversBy} is not a declared duty`);
  if (deputy && !duties.some(d => d.playbook)) warnings.push('homeostasis.deputy set but no duty has a playbook — rung b never fires');
  const notify = esc.notify === 'none' ? 'none' : 'telegram';
  const trigger = opts.trigger === undefined ? null : opts.trigger;
  if (opts.trigger !== undefined && !trigger) errors.push('homeostasis needs a wake trigger: agent.yaml wake.registered_as names none — nothing would ever tick this agent');
  else if (trigger && opts.repo && !existsSync(join(opts.repo, 'graphs', 'triggers', `${trigger}.yaml`))) errors.push(`wake.registered_as ${trigger}: no graphs/triggers/${trigger}.yaml — the registry cannot register it`);
  const spec: HomeostasisSpec = {
    agent, address, trigger, duties, vitals, selfHeal,
    inner: { sampleSec: posNum(inner.sample_sec, 'inner.sample_sec', errors), staleAfterSec: posNum(inner.stale_after_sec, 'inner.stale_after_sec', errors), history: posNum(inner.history, 'inner.history', errors), maxRuntimeH: posNum(inner.max_runtime_h, 'inner.max_runtime_h', errors), missingEntryRounds: posNum(inner.missing_entry_rounds, 'inner.missing_entry_rounds', errors) },
    fold: { cap: posNum(fold.cap, 'fold.cap', errors), keepNewest: posNum(fold.keep_newest, 'fold.keep_newest', errors, true), maxPerRun: posNum(fold.max_per_run, 'fold.max_per_run', errors), summaryChars: posNum(fold.summary_chars, 'fold.summary_chars', errors), digestLines: posNum(fold.digest_lines, 'fold.digest_lines', errors) },
    doors: { tick: strList(doors.tick, 'doors.tick', errors), restart: strList(doors.restart, 'doors.restart', errors) },
    tick: parseObserve(m('tick'), 'tick', errors), actions: parseObserve(m('actions'), 'actions', errors),
    turnLock: typeof turn.lock_file === 'string' && turn.lock_file ? turn.lock_file : 'tick.lock',
    deputy, configErrors, recoversBy: recoversBy || null,
    skewToleranceMin: posNum(safety.skew_tolerance_min, 'safety.skew_tolerance_min', errors, true),
    maxRestarts: posNum(safety.max_restarts, 'safety.max_restarts', errors),
    forbidArgv: strList(safety.forbid_argv, 'safety.forbid_argv', errors),
    brainFamily: typeof block.brain_family === 'string' && block.brain_family.trim() ? block.brain_family.trim() : null,
    ladder: {
      selfHealBudgetMin: posNum(ladder.self_heal_budget_min, 'ladder.self_heal_budget_min', errors), deputyBudgetMin: posNum(ladder.deputy_budget_min, 'ladder.deputy_budget_min', errors),
      humanRepeatMin: posNum(ladder.human_repeat_min, 'ladder.human_repeat_min', errors), handbackHealthySamples: posNum(ladder.handback_healthy_samples, 'ladder.handback_healthy_samples', errors),
      handbackMinIntervalMin: posNum(ladder.handback_min_interval_min, 'ladder.handback_min_interval_min', errors, true), leaseMin: posNum(ladder.lease_min, 'ladder.lease_min', errors),
    },
    escalation: { notify, reportKind: typeof esc.report_kind === 'string' ? esc.report_kind : 'op-report', digestTo: typeof esc.digest_to === 'string' ? esc.digest_to : 'COS' },
    learn: { promoteAfter: posNum(learn.promote_after, 'learn.promote_after', errors) },
  };
  return { spec: errors.length ? null : spec, errors, warnings };
}

function parseKpi(v: unknown, errors: string[]): KpiSpec | null {
  if (v === undefined) return null;
  const k = isObj(v) && isObj(v.self_healed_ratio) ? v.self_healed_ratio : null;
  if (!k) { errors.push('kpi.self_healed_ratio: must be a mapping'); return null; }
  const match = (m: unknown, at: string): Record<string, string | boolean> => {
    if (!isObj(m)) { errors.push(`kpi.self_healed_ratio.${at}: must be a mapping`); return {}; }
    return Object.fromEntries(Object.entries(m).filter(([, x]) => typeof x === 'string' || typeof x === 'boolean')) as Record<string, string | boolean>;
  };
  const target = typeof k.target === 'number' && k.target > 0 && k.target <= 1 ? k.target : (errors.push('kpi.self_healed_ratio.target: a number in (0, 1]'), 1);
  return { title: typeof k.title === 'string' ? k.title : 'self-healed ratio', ledger: typeof k.ledger === 'string' && k.ledger ? k.ledger : (errors.push('kpi.self_healed_ratio.ledger: required'), ''), numerator: match(k.numerator, 'numerator'), denominator: match(k.denominator, 'denominator'), target };
}

export function parseKitPolicy(raw: Obj): { policy: KitPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const ring: Record<string, string[]> = {};
  if (!isObj(raw.ring)) errors.push('ring: must be a mapping');
  else for (const [k, v] of Object.entries(raw.ring)) ring[k.toUpperCase()] = strList(v, `ring.${k}`, errors);
  const p = isObj(raw.probe) ? raw.probe : (errors.push('probe: must be a mapping'), {} as Obj);
  const g = isObj(raw.gate) ? raw.gate : {}; const dv = isObj(raw.diversity) ? raw.diversity : {}; const em = isObj(raw.emergency) ? raw.emergency : {};
  const policy: KitPolicy = {
    ring, outerStaleAfterMin: posNum(raw.outer_stale_after_min, 'outer_stale_after_min', errors),
    watcherSeats: isObj(raw.watcher_seats) ? Object.fromEntries(Object.entries(raw.watcher_seats).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => [k.toUpperCase(), String(v).toUpperCase()])) : {},
    probe: { watch: strList(p.watch, 'probe.watch', errors), preferRoles: strList(p.prefer_roles, 'probe.prefer_roles', errors), staleAfterMin: posNum(p.stale_after_min, 'probe.stale_after_min', errors), dir: typeof p.dir === 'string' ? p.dir : 'homeostasis/probe', cardRepeatMin: posNum(p.card_repeat_min, 'probe.card_repeat_min', errors) },
    gate: { requireForPromotion: g.require_for_promotion !== false, warnExisting: g.warn_existing !== false },
    diversity: { warnSharedBrainFamily: dv.warn_shared_brain_family !== false },
    emergency: { cardRepeatMin: posNum(em.card_repeat_min, 'emergency.card_repeat_min', errors) },
    kpi: parseKpi(raw.kpi, errors),
  };
  return { policy: errors.length ? null : policy, errors };
}

/** Read graphs/loop-agents/<id>/agent.yaml and parse its homeostasis block (null spec = not adopted or refused — see errors). */
export function loadAgentHomeostasis(id: string, opts: { repo?: string; policyPath?: string } = {}): { spec: HomeostasisSpec | null; adopted: boolean; errors: string[]; warnings: string[] } {
  const repo = opts.repo ?? REPO;
  let adopted = false;
  try {
    const dir = join(repo, 'graphs', 'loop-agents', id);
    const doc = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8')) as Obj | null;
    const ident = isObj(doc?.identity) ? doc!.identity as Obj : {};
    const address = (typeof ident.address === 'string' ? ident.address : id).toUpperCase();
    const block = doc?.homeostasis;
    if (block === undefined) return { spec: null, adopted: false, errors: [], warnings: [] };
    adopted = true;
    const wake = isObj(doc?.wake) ? doc!.wake as Obj : {};
    const trigger = typeof wake.registered_as === 'string' && wake.registered_as.trim() ? wake.registered_as.trim() : null;
    const r = parseHomeostasis(id, address, readAgentYamlSection(block, dir, 'homeostasis'), readKitPolicyRaw(opts.policyPath ?? homeostasisPolicyPath(repo)), { repo, trigger });
    return { ...r, adopted: true };
  } catch (e) { return { spec: null, adopted, errors: [`agent.yaml unreadable — ${e instanceof Error ? e.message : String(e)}`], warnings: [] }; }
}

/** Resolve an observe file: `{state}/x` → stateRoot/x · otherwise the agent home. */
export function observePath(file: string, stateRoot: string, home: string): string {
  return file.startsWith('{state}/') ? join(stateRoot, file.slice('{state}/'.length)) : join(home, file);
}
