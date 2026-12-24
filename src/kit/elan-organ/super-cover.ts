// kit/elan-organ/super-cover — SUPER-COORDINATOR-COVERS-SUBS (0.4.18 P0 · 대표 12-18 02:1x «수호자는 RES 를 써도 되지만 끝까지 책임 ·
// RES 가 안 되면 스스로. 이것은 TC 도 마찬가지 — 서브 조율자를 데리고 있는 슈퍼 조율자는 서브 조율자 일까지 커버할 책임이 있게 하라»).
// S: 12-17 live — TRAIN-MANAGER's own-breach door escalated 9× (tc:self-breach:* rows · actor TC) and no TC body read them («TC missed»
//    → COS, the end) · a GATE-DESK tick stall became an Rx to RUN-DOCTOR whose relaunch was refused, handed past TC to COS · the guardian
//    delegated host heals to RES with no door of its own after the delegate's due.
// C: delegation existed; the owner who closes it to the end did not. A sub saying «I can't» reached nobody who could act.
// Q: one shared step that makes every super pick up its sub's «can't» and either act or say exactly what it cannot do?
// A: a cover case per subject on the super's tick (the shared tick door · fail-open): breach (the sub's own-breach ledger escalated in the
//    hour, or a row the super owes about the sub) · stalled (the same liveness verdict TC-SUBCOORD-WATCH reads) · delegated (an Rx row the
//    super gave a non-actor body — RES — past its due). The case opens as a row; after cover_after_min unresolved the super pulls, one per
//    verify window, the levers of the kind's order (super-cover.yaml): the sub's own levers under the super's authority (liaison up) ·
//    the sub loop's registry re-fire · the delegate table's direct levers — and at the end ONE first-class card naming what the super
//    cannot do. The case closes when its evidence clears («closed by sub» or «closed by super» — who closed it is the row).
//    Unmeasured evidence (no tick · no flow KPI · torn ledger) = act 0.
// 세 얼굴: 관측 = <state>/elan/self-breach/<SUPER>.jsonl (cover-open · cover-pulled · cover-failed · cover-skipped · cover-card ·
//   cover-closed) ⊕ undo/ / 판단 근거 = super-cover.yaml ⊕ liaison-map up ⊕ coordinator-authority (owner · per_hour_max) ⊕ the sub's own
//   ledgers / 수복과 인계 = the lever's undo snapshot · the card to card_to (liaison up of the super · OP → the Director's OP box).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { OwedRx } from './rx-actor.js';
import { judgeDemand, type judgeCap } from './judge-caps.js';
import type { FlowRead, SelfAuthority, SelfLever } from './self-breach-act.js';
import { selfBreachLogPath } from './lever-pulls.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const HOUR_MS = 60 * MIN_MS; // not-policy: «per hour» = 60 min
export const SUPER_COVER_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/super-cover.yaml');

export type CoverKind = 'breach' | 'stalled' | 'delegated';
export type CoverStep = 'sub-levers' | 'relaunch' | 'direct' | 'card';
const KINDS: readonly CoverKind[] = ['breach', 'stalled', 'delegated'];
const STEPS: readonly CoverStep[] = ['sub-levers', 'relaunch', 'direct', 'card'];
export interface DelegateRule { readonly family: string; readonly authority: string; readonly direct: readonly string[] }
export interface SuperRule { readonly kinds: readonly CoverKind[]; readonly runner: string | null; readonly cardTo: string | null; readonly delegated: Readonly<Record<string, DelegateRule>> }
export interface SuperCoverPolicy {
  readonly coverAfterMin: number; readonly perTickMax: number;
  readonly order: Readonly<Record<CoverKind, readonly CoverStep[]>>;
  readonly supers: Readonly<Record<string, SuperRule>>;
}

const ADDR = /^[A-Z][A-Z0-9-]*$/u;
/** Parse the table (refused with every reason). */
export function parseSuperCoverPolicy(raw: unknown): { policy: SuperCoverPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const doc = raw as { schema?: unknown; cover_after_min?: unknown; per_tick_max?: unknown; order?: unknown; supers?: unknown } | null;
  if (!doc || doc.schema !== 'super-cover@1') return { policy: null, errors: ['schema must be super-cover@1'] };
  const pos = (v: unknown, f: string): number => (typeof v === 'number' && v > 0 ? v : (errors.push(`${f}: a number > 0`), 0));
  const coverAfterMin = pos(doc.cover_after_min, 'cover_after_min');
  const perTickMax = pos(doc.per_tick_max, 'per_tick_max');
  const order = {} as Record<CoverKind, CoverStep[]>;
  const o = (doc.order ?? {}) as Record<string, unknown>;
  for (const k of KINDS) {
    const list = Array.isArray(o[k]) ? (o[k] as unknown[]) : [];
    const steps = list.filter((s): s is CoverStep => typeof s === 'string' && (STEPS as readonly string[]).includes(s));
    if (!steps.length || steps.length !== list.length) errors.push(`order.${k}: a list of ${STEPS.join(' | ')}`);
    if (steps.at(-1) !== 'card') errors.push(`order.${k}: must end with card (a cover never ends silent)`);
    order[k] = steps;
  }
  const supers: Record<string, SuperRule> = {};
  for (const [addr, r] of Object.entries((doc.supers ?? {}) as Record<string, { kinds?: unknown; runner?: unknown; card_to?: unknown; delegated?: unknown }>)) {
    if (!ADDR.test(addr)) { errors.push(`supers.${addr}: an actor address (upper case)`); continue; }
    const kinds = Array.isArray(r?.kinds) ? r.kinds.filter((k): k is CoverKind => (KINDS as readonly unknown[]).includes(k)) : [];
    if (!kinds.length) errors.push(`supers.${addr}.kinds: at least one of ${KINDS.join(' | ')}`);
    const runner = typeof r?.runner === 'string' && ADDR.test(r.runner) ? r.runner : null;
    if (r?.runner !== undefined && !runner) errors.push(`supers.${addr}.runner: an address`);
    const cardTo = typeof r?.card_to === 'string' && ADDR.test(r.card_to) ? r.card_to : null;
    if (r?.card_to !== undefined && !cardTo) errors.push(`supers.${addr}.card_to: an address`);
    const delegated: Record<string, DelegateRule> = {};
    for (const [d, x] of Object.entries((r?.delegated ?? {}) as Record<string, { family?: unknown; authority?: unknown; direct?: unknown }>)) {
      const direct = Array.isArray(x?.direct) ? x.direct.filter((l): l is string => typeof l === 'string' && /^[a-z][a-z0-9-]*$/u.test(l)) : [];
      if (!ADDR.test(d) || typeof x?.family !== 'string' || !x.family || typeof x?.authority !== 'string' || !x.authority || !direct.length) { errors.push(`supers.${addr}.delegated.${d}: family ⊕ authority ⊕ direct levers`); continue; }
      delegated[d] = { family: x.family, authority: x.authority, direct };
    }
    if (kinds.includes('delegated') && !Object.keys(delegated).length) errors.push(`supers.${addr}: kind delegated needs a delegated table`);
    supers[addr] = { kinds, runner, cardTo, delegated };
  }
  if (!Object.keys(supers).length) errors.push('supers: at least one');
  return errors.length ? { policy: null, errors } : { policy: { coverAfterMin, perTickMax, order, supers }, errors };
}
export function loadSuperCoverPolicy(path = SUPER_COVER_POLICY_PATH): SuperCoverPolicy {
  const { parse } = require('yaml') as typeof import('yaml');
  const r = parseSuperCoverPolicy(parse(readFileSync(path, 'utf8')));
  if (!r.policy) throw new Error(`super-cover.yaml refused: ${r.errors.join(' · ')}`);
  return r.policy;
}

/** A sub lever the super may pull: its id ⊕ the sub's authority decision ⊕ the body (null = not wired). */
export interface SubLever { readonly decision?: string; readonly id: string; readonly authority: SelfAuthority | null; readonly lever: SelfLever | null }
/** The facts and doors one super's cover step reads — the live ports read the real ledgers; scenes inject. */
export interface CoverPorts {
  /** liaison `up:` children of the super (the one relation source) */
  subs(superAddr: string): readonly string[];
  /** true = silent by the shared liveness rule · false = ticking · null = unmeasured (no loop · no tick) */
  stalled(sub: string): boolean | null;
  /** the sub's newest own-breach «escalated» time in the last hour (null = none) · throws = the ledger is torn (act 0) */
  escalatedAt(sub: string, nowMs: number): string | null;
  /** rows the super owes (open · assigned · handoff) — null = a ledger is torn (act 0 on breach evidence from rows) */
  owedBy(addr: string): readonly OwedRx[] | null;
  /** rows a delegate owes on one Rx ledger family (rxPath) — null = unreadable */
  delegateRows(family: string, delegate: string): readonly OwedRx[] | null;
  /** the sub's flow KPI read (a sub lever is never pulled blind) */
  flow(sub: string): FlowRead | null;
  /** the sub's levers (self-breach-levers ⊕ rx-levers ids) in order */
  subLevers(sub: string): readonly SubLever[];
  /** the sub's refused / pulled count of one lever in the last hour — ONE usage over every path that pulls it (the sub's own-breach
   *  door ⊕ the TC-row hook ⊕ a super's cover · #47630 r1 must 1) and every refusal (own-breach ⊕ TC-row hook · r1 must 2) */
  subLeverHour(sub: string, lever: string, nowMs: number): { refused: string | null; pulls: number };
  /** #47630 r1 must 1: a super's pull of a sub lever is recorded where the sub's doors count it (the shared lever log) */
  notePull(sub: string, lever: string, row: { readonly budget?: ReturnType<typeof judgeCap>; readonly at: string; readonly by: string; readonly ref: string; readonly ok: boolean; readonly why: string }): void;
  /** the registry re-fire of the sub's loop */
  relaunch(sub: string, reason: string, now: Date): { ok: boolean; why: string };
  /** a direct (super-owned) lever body · null = not wired */
  direct(lever: string): ((rx: OwedRx, now: Date) => { ok: boolean; why: string }) | null;
  /** coordinator-authority organs.<organ>.decisions.<id> */
  authority(organ: string, id: string): SelfAuthority | null;
  /** one first-class card (deduped by key) · false = not taken (retried next tick) */
  card(to: string, from: string, key: string, body: string): boolean;
  /** the super's up (card default) */
  upOf(addr: string): string | null;
  /** OP 12-18: the card took this row — close it «carded» (the sweep never hands it to COS a second time) · false = not closed */
  cardRow(rx: OwedRx, at: RxAt, c: { readonly by: string; readonly card: string; readonly to: string; readonly why: string; readonly seen: { readonly actor: string; readonly step: number } }): boolean;
  /** OP 12-18 (r1b must 1): a carded row's card — true = pending (an open matter on a person / OP) · false = the card's outcome is joined
   *  · null = unreadable (read as pending — a carded row is never taken as resolved without its outcome) */
  cardPending(rxId: string, at: RxAt): boolean | null;
}
/** Where an evidence row lives (rxPath family ⊕ vars). */
export interface RxAt { readonly family: string; readonly vars: Readonly<Record<string, string>> }

export type CoverResult = 'cover-open' | 'cover-pulled' | 'cover-failed' | 'cover-skipped' | 'cover-card' | 'cover-closed';
export interface CoverRow { readonly at: string; readonly actor: string; readonly kpi: string; readonly result: CoverResult; readonly case: string; readonly sub: string; readonly kind: CoverKind;
  readonly lever?: string; readonly step?: CoverStep; readonly why?: string; readonly undo?: string; readonly to?: string; readonly by?: 'sub' | 'super' | 'card'; readonly rx?: string; readonly due?: string;
  /** cover-card: the Rx rows the card closed «carded» (family ⊕ vars ⊕ id) — their outcome is joined when the case closes */
  readonly carded?: ReadonlyArray<{ readonly id: string } & RxAt> }
export interface CoverTickResult {
  readonly super: string; readonly open: readonly string[]; readonly acted: ReadonlyArray<{ readonly case: string; readonly step: CoverStep; readonly lever?: string; readonly ok: boolean; readonly why: string }>;
  readonly carded: readonly string[]; readonly closed: ReadonlyArray<{ readonly case: string; readonly by: 'sub' | 'super' | 'card' }>; readonly unmeasured: readonly string[]; readonly deferred: number; readonly incident: string | null;
}

interface Evidence { readonly key: string; readonly kind: CoverKind; readonly sub: string; readonly why: string; readonly rx?: OwedRx; readonly dueMs?: number;
  /** every evidence row of the case (what the card closes «carded») */
  readonly rows: ReadonlyArray<{ readonly rx: OwedRx; readonly at: RxAt }> }
const organAt = (r: OwedRx): RxAt => ({ family: 'organ', vars: { organ: r.organ } });

function readCoverRows(p: string): CoverRow[] {
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(l => l.trim()).map((l, i) => {
    try { return JSON.parse(l) as CoverRow; } catch { throw new Error(`${p} line ${i + 1} is torn`); }
  }).filter(r => typeof r?.result === 'string' && r.result.startsWith('cover-'));
}
const append = (p: string, row: CoverRow): void => { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${JSON.stringify(row)}\n`); };

/** SUPER-COORDINATOR-COVERS-SUBS (OP 12-18 «succession [COS, OP] 하드코딩 → liaison up 의 슈퍼 먼저»): the succession of a row about
 *  `subject` = the subject's super (liaison up) first, then the policy chain — never the row's own actor, never twice. A super-less
 *  subject (or one whose up is the actor) keeps the policy chain as it was. */
export function superFirstSuccession(base: readonly string[], superOfSubject: string | null, actor: string): string[] {
  const out: string[] = [];
  for (const a of [superOfSubject, ...base]) if (a && a.toUpperCase() !== actor.toUpperCase() && !out.some(x => x.toUpperCase() === a.toUpperCase())) out.push(a);
  return out;
}

/** The sub a row the super owes is about: its elan (an own-breach escalation) · its kpi `<x>:<SUB>` · its id `:<SUB>@` / `:<sub>:` — null = not a sub's row. */
export function subjectOf(r: Pick<OwedRx, 'elan' | 'kpi' | 'id'>, subs: readonly string[]): string | null {
  for (const s of subs) {
    if (r.elan.toUpperCase() === s || r.kpi.endsWith(`:${s}`) || r.id.includes(`:${s}@`) || r.id.includes(`:${s.toLowerCase()}:`)) return s;
  }
  return null;
}

/** One cover tick of one super. Never throws for a lever (a thrown lever = a failed pull with its reason). */
export function superCoverTick(o: { readonly stateRoot: string; readonly super: string; readonly now: Date; readonly ports: CoverPorts; readonly policy: SuperCoverPolicy }): CoverTickResult {
  const sup = o.super.toUpperCase();
  const at = o.now.toISOString(); const nowMs = o.now.getTime();
  const out = { super: sup, open: [] as string[], acted: [] as Array<{ case: string; step: CoverStep; lever?: string; ok: boolean; why: string }>, carded: [] as string[],
    closed: [] as Array<{ case: string; by: 'sub' | 'super' | 'card' }>, unmeasured: [] as string[], deferred: 0, incident: null as string | null };
  const rule = o.policy.supers[sup];
  if (!rule) return out;
  let demand: ReturnType<typeof judgeDemand> | undefined;
  const p = selfBreachLogPath(o.stateRoot, sup);
  let rows: CoverRow[];
  try { rows = readCoverRows(p); } catch (e) { out.incident = `${(e instanceof Error ? e.message : String(e)).slice(0, 200)} — cover 0 until the line is repaired`; return out; }
  const subs = o.ports.subs(sup).map(s => s.toUpperCase()).filter(s => s !== sup && s !== rule.runner);
  // ① evidence this tick (unmeasured = nothing: no case opens, no case closes on it)
  const ev = new Map<string, Evidence>(); const judged = new Set<string>();
  const owed = rule.kinds.includes('breach') ? o.ports.owedBy(sup) : [];
  if (owed === null) out.unmeasured.push(`owed:${sup}`);
  for (const sub of subs) {
    if (rule.kinds.includes('stalled')) {
      const s = o.ports.stalled(sub);
      if (s === null) out.unmeasured.push(`tick:${sub}`);
      else { judged.add(`stalled:${sub}`); if (s) ev.set(`stalled:${sub}`, { key: `stalled:${sub}`, kind: 'stalled', sub, why: `${sub} loop silent (loop-liveness)`, rows: [] }); }
    }
    if (rule.kinds.includes('breach')) {
      if (ev.has(`stalled:${sub}`)) continue; // a silent sub is the stalled case (its breach rows join it — one case per sub)
      let esc: string | null = null; let torn = false;
      try { esc = o.ports.escalatedAt(sub, nowMs); } catch { torn = true; out.unmeasured.push(`self-breach:${sub}`); }
      const mine = owed?.filter(r => subjectOf(r, [sub]) === sub) ?? [];
      if (!torn && owed !== null) judged.add(`breach:${sub}`);
      if (esc || mine.length) ev.set(`breach:${sub}`, { key: `breach:${sub}`, kind: 'breach', sub, why: [esc ? `${sub} own-breach escalated ${esc.slice(11, 16)}Z` : '', mine.length ? `${mine.length} row(s) owed by ${sup} (${mine[0]!.id})` : ''].filter(Boolean).join(' · '), ...(mine[0] ? { rx: mine[0] } : {}), rows: mine.map(rx => ({ rx, at: organAt(rx) })) });
    }
  }
  // stalled rows the super owes join the stalled case (the row is evidence, not a second case)
  for (const r of owed ?? []) { const s = subjectOf(r, subs); const e = s ? ev.get(`stalled:${s}`) : undefined; if (e) ev.set(e.key, { ...e, rx: e.rx ?? r, rows: [...e.rows, { rx: r, at: organAt(r) }] }); }
  if (rule.kinds.includes('delegated')) {
    for (const [d, dr] of Object.entries(rule.delegated)) {
      const list = o.ports.delegateRows(dr.family, d);
      if (list === null) { out.unmeasured.push(`delegated:${d}`); continue; }
      for (const r of list) {
        if (Date.parse(r.due) < nowMs) ev.set(`delegated:${r.id}`, { key: `delegated:${r.id}`, kind: 'delegated', sub: d, why: `${d} owes ${r.id} past due ${r.due.slice(11, 16)}Z`, rx: r, dueMs: Date.parse(r.due), rows: [{ rx: r, at: { family: dr.family, vars: {} } }] });
      }
      // a delegated case is judged on its ledger: the row left the delegate's owed list = closed
      for (const r of rows) if (r.kind === 'delegated' && r.sub === d) judged.add(r.case);
    }
  }
  // ② the open cases (latest state per case)
  const cases = new Map<string, CoverRow[]>();
  for (const r of rows) { const l = cases.get(r.case) ?? []; l.push(r); cases.set(r.case, l); }
  const isOpen = (l: readonly CoverRow[]) => l.length > 0 && l.at(-1)!.result !== 'cover-closed';
  // close: an open case whose evidence cleared on a measured read. OP 12-18 (r1b must 1): «carded» is NOT resolved — a row the card
  // closed for the sweep leaves the owed list by the card itself, so its absence is never recovery evidence: while any of the case's
  // carded rows has no card outcome the case stays open (a pending card · counted open by «did the owner close it»). Only a joined
  // outcome (resolveCardedRx — a person / OP decision) or independent evidence on a row-free case closes it.
  const pendingCards = (l: readonly CoverRow[]): number => l.filter(r => r.result === 'cover-card').flatMap(r => r.carded ?? [])
    .filter(c => { try { return o.ports.cardPending(c.id, { family: c.family, vars: c.vars }) !== false; } catch { return true; } }).length;
  for (const [key, l] of cases) {
    if (!isOpen(l) || ev.has(key)) continue;
    const carded = l.some(r => r.result === 'cover-card' && r.carded?.length);
    // r1c must 1: a tick that could not read the case's evidence (judged false) never closes it — not even «by card» after a decision
    if (!judged.has(key) || (carded && pendingCards(l) > 0)) { if (carded) out.open.push(key); continue; }
    const by = carded ? 'card' : l.some(r => r.result === 'cover-pulled') ? 'super' : 'sub';
    const row: CoverRow = { at, actor: sup, kpi: `cover:${l[0]!.kind}`, result: 'cover-closed', case: key, sub: l[0]!.sub, kind: l[0]!.kind, by, why: by === 'card' ? 'every carded row has its card outcome (a person / OP decision)' : `evidence cleared — closed by ${by === 'super' ? `${sup} (after its pull)` : l[0]!.sub}` };
    append(p, row); l.push(row); out.closed.push({ case: key, by });
  }
  // open: new evidence
  for (const e of ev.values()) {
    const l = cases.get(e.key);
    if (l && isOpen(l)) continue;
    const due = new Date(e.kind === 'delegated' && e.dueMs !== undefined ? e.dueMs : nowMs + o.policy.coverAfterMin * MIN_MS).toISOString();
    const row: CoverRow = { at, actor: sup, kpi: `cover:${e.kind}`, result: 'cover-open', case: e.key, sub: e.sub, kind: e.kind, why: `delegated to ${e.sub} · ${e.why}`, due, ...(e.rx ? { rx: e.rx.id } : {}) };
    append(p, row); cases.set(e.key, [row]);
  }
  // ③ act: past the case's due, one step per verify window, in the kind's order
  let budget = o.policy.perTickMax;
  for (const e of ev.values()) {
    const l = cases.get(e.key)!; out.open.push(e.key);
    const opened = l.filter(r => r.result === 'cover-open').at(-1)!;
    if (nowMs < Date.parse(opened.due ?? at)) continue;
    const since = Date.parse(opened.at);
    const tried = l.filter(r => Date.parse(r.at) >= since);
    if (tried.some(r => r.result === 'cover-card')) continue; // carded — the case waits for its evidence to clear (one card per case)
    const lastAct = tried.filter(r => r.result === 'cover-pulled').at(-1);
    if (lastAct && nowMs - Date.parse(lastAct.at) < o.policy.coverAfterMin * MIN_MS) continue; // verify window of the last pull
    if (budget <= 0) { out.deferred += 1; continue; }
    budget -= 1;
    const done = new Set(tried.filter(r => r.lever && (r.result === 'cover-pulled' || r.result === 'cover-failed' || r.result === 'cover-skipped')).map(r => r.lever!));
    const reasons = tried.filter(r => (r.result === 'cover-failed' || r.result === 'cover-skipped') && r.lever).map(r => `${r.lever}: ${r.why ?? ''}`);
    const log = (result: CoverResult, step: CoverStep, lever: string, why: string, undo?: string): void => {
      append(p, { at, actor: sup, kpi: `cover:${e.kind}`, result, case: e.key, sub: e.sub, kind: e.kind, step, lever, why: why.slice(0, 600), ...(undo ? { undo } : {}) });
      if (result !== 'cover-skipped') out.acted.push({ case: e.key, step, lever, ok: result === 'cover-pulled', why });
      if (result !== 'cover-pulled') reasons.push(`${lever}: ${why}`);
    };
    let acted = false;
    for (const step of o.policy.order[e.kind]) {
      if (acted) break;
      if (step === 'card') {
        const to = (rule.cardTo ?? o.ports.upOf(sup) ?? 'OP').toUpperCase();
        // Carry the delegated prescription to the decision inbox: a row ID alone loses the observed state and the human's next action.
        const symptom = e.kind === 'delegated' && e.rx?.symptom ? ` · Prescription: ${e.rx.symptom.slice(0, 1000)}` : '';
        const body = `[${sup} · 슈퍼 커버 · 일급] ${e.sub} 의 일을 ${sup} 가 덮지 못했다 — 케이스 ${e.key} (${e.why})${symptom} · 슈퍼가 할 수 없는 것: ${reasons.length ? reasons.join(' · ') : 'no lever declared for this kind'} · 원장 ${p} · ${at}`.slice(0, 1800);
        let ok = false;
        try { ok = o.ports.card(to, sup, `super-cover:${sup}:${e.key}:${opened.at}`, body); } catch { ok = false; }
        if (ok) {
          // OP 12-18: the evidence rows go «carded» (closed for the sweep) — the card is the one escalation, never a second via COS
          const key = `super-cover:${sup}:${e.key}:${opened.at}`; const carded: Array<{ id: string } & RxAt> = [];
          for (const x of e.rows) {
            try { if (o.ports.cardRow(x.rx, x.at, { by: sup, card: key, to, why: `cover case ${e.key}`, seen: { actor: x.rx.actor, step: x.rx.step } })) carded.push({ id: x.rx.id, ...x.at }); } catch { /* left open: the sweep keeps it — a duplicate at worst, never a lost row */ }
          }
          append(p, { at, actor: sup, kpi: `cover:${e.kind}`, result: 'cover-card', case: e.key, sub: e.sub, kind: e.kind, step, to, why: reasons.join(' · ').slice(0, 900) || 'no lever', ...(carded.length ? { carded } : {}) });
          out.carded.push(e.key);
        }
        else out.deferred += 1; // the card port did not take it — next tick again (never a silent end)
        acted = true; break;
      }
      if (step === 'relaunch') {
        const id = 'relaunch';
        if (done.has(id)) continue;
        let r: { ok: boolean; why: string };
        try { r = o.ports.relaunch(e.sub, `${sup} cover ${e.key}`, o.now); } catch (x) { r = { ok: false, why: `relaunch threw: ${(x instanceof Error ? x.message : String(x)).slice(0, 160)}` }; }
        log(r.ok ? 'cover-pulled' : 'cover-failed', step, id, r.why);
        if (r.ok) acted = true;
        continue;
      }
      if (step === 'direct') {
        const dr = rule.delegated[e.sub];
        for (const id of dr?.direct ?? []) {
          if (done.has(id)) continue;
          const a = o.ports.authority(dr!.authority, id);
          if (!a || a.owner !== sup) { log('cover-skipped', step, id, `no authority (coordinator-authority ${dr!.authority}.${id} owner ${a?.owner ?? 'undeclared'})`); continue; }
          const fn = o.ports.direct(id);
          if (!fn || !e.rx) { log('cover-skipped', step, id, fn ? 'no delegated row to act on' : `not wired in ${sup}'s body`); continue; }
          let r: { ok: boolean; why: string };
          try { r = fn(e.rx, o.now); } catch (x) { r = { ok: false, why: `lever threw: ${(x instanceof Error ? x.message : String(x)).slice(0, 160)}` }; }
          log(r.ok ? 'cover-pulled' : 'cover-failed', step, id, r.why);
          if (r.ok) { acted = true; break; }
        }
        continue;
      }
      // sub-levers: the sub's own doors under the super's authority (liaison up = this super) — never blind, never past the sub's cap,
      // never a lever the sub was refused this hour (the refusal memory is the sub's)
      const flow = o.ports.flow(e.sub);
      if (!flow || flow.value === null) { log('cover-skipped', step, 'sub-levers', `${e.sub} flow KPI unmeasured — never pulled blind`); continue; }
      for (const sl of o.ports.subLevers(e.sub)) {
        if (done.has(sl.id)) continue;
        if (!sl.authority || sl.authority.owner !== e.sub) { log('cover-skipped', step, sl.id, `no authority (owner ${sl.authority?.owner ?? 'undeclared'} ≠ ${e.sub})`); continue; }
        if (!sl.lever) { log('cover-skipped', step, sl.id, `not wired in ${e.sub}'s body`); continue; }
        const h = o.ports.subLeverHour(e.sub, sl.id, nowMs);
        if (h.refused) { log('cover-skipped', step, sl.id, `${e.sub} was refused this hour: ${h.refused.slice(0, 160)}`); continue; }
        const budget = sl.authority.guards && (demand ??= judgeDemand(o.stateRoot))(sl.decision ?? sl.id, sl.authority.guards, h.pulls);
        const cap = budget?.cap ?? sl.authority.perHourMax;
        if (cap !== null && h.pulls >= cap) { log('cover-skipped', step, sl.id, `cap ${cap}/h reached`); continue; }
        // r1b must 2 (OP 12-18): the pull is written into the sub's shared usage BEFORE it happens — a usage write that fails = act 0
        // (a pull the shared cap cannot see is never made) · a pull that then fails stays counted (conservative: never a free cap)
        try { o.ports.notePull(e.sub, sl.id, { budget, at, by: sup, ref: `cover:${sup}:${e.key}`, ok: true, why: 'reserved by the super cover before the pull' }); }
        catch (x) { log('cover-failed', step, sl.id, `shared usage write failed — not pulled: ${(x instanceof Error ? x.message : String(x)).slice(0, 160)}`); continue; }
        let undo: string | undefined;
        try {
          const snap = sl.lever.snapshot ? sl.lever.snapshot() : null;
          undo = join(dirname(p), 'undo', `${sup}-cover-${e.sub}-${sl.id}-${at.replace(/[:.]/gu, '')}-${process.pid}-${randomBytes(3).toString('hex')}.json`);
          mkdirSync(dirname(undo), { recursive: true });
          writeFileSync(undo, JSON.stringify({ at, actor: sup, for: e.sub, lever: sl.id, undo: sl.authority.undo, snapshot: snap }), { flag: 'wx' });
        } catch (x) { log('cover-failed', step, sl.id, `undo snapshot failed — not pulled: ${(x instanceof Error ? x.message : String(x)).slice(0, 160)}`); continue; }
        let r: { ok: boolean; why: string };
        try { r = sl.lever.pull({ now: o.now, flow, actor: e.sub }); } catch (x) { r = { ok: false, why: `lever threw: ${(x instanceof Error ? x.message : String(x)).slice(0, 160)}` }; }
        log(r.ok ? 'cover-pulled' : 'cover-failed', step, sl.id, r.why, undo);
        // a failed pull is the sub's refusal memory too (its doors and the next cover read it) — best effort: the reserved row above
        // already counts the attempt, so a lost failure note frees nothing
        if (!r.ok) { try { o.ports.notePull(e.sub, sl.id, { budget, at, by: sup, ref: `cover:${sup}:${e.key}`, ok: false, why: r.why }); } catch { /* counted already */ } }
        if (r.ok) { acted = true; break; }
      }
    }
  }
  return out;
}

/** Direct (super-owned) lever bodies by lever id — a delegate table names them (super-cover.yaml supers.<S>.delegated). Absent = «not
 *  wired» (skipped with the reason → the card). HOST-SELF-HEAL-ACT registers host-tailnet-reup · host-route-away here. */
type HealLeverOptions = import('../host-liveness/host-heal-act.js').HealLeverOptions;
export const DIRECT_LEVER_BODIES: Record<string, (stateRoot: string, options?: HealLeverOptions) => ((rx: OwedRx, now: Date) => { ok: boolean; why: string }) | null> = {};
// HOST-SELF-HEAL-ACT: the guardian's direct levers past a RES due (bodies = kit/host-liveness/host-heal-act.ts · lazy · same shared gate)
for (const id of ['host-tailnet-reup', 'host-route-away']) DIRECT_LEVER_BODIES[id] = (sr, options) => (rx, now) => (require('../host-liveness/host-heal-act.js') as typeof import('../host-liveness/host-heal-act.js')).liveHostHealLeverBodies(options)[id]!(sr, rx, now);

/** The live ports of one super over a state root. */
export function liveCoverPorts(stateRoot: string, now: Date, options?: HealLeverOptions): CoverPorts {
  const { loadLiaisonMap, readLoopAgentFacts } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const map = loadLiaisonMap();
  const facts = readLoopAgentFacts();
  const idOf = (a: string) => facts.find(x => x.address?.toUpperCase() === a.toUpperCase())?.id ?? null;
  const sb = require('./self-breach-act.js') as typeof import('./self-breach-act.js');
  return {
    subs: (s) => [...(map?.actors.entries() ?? [])].filter(([, a]) => a.up?.toUpperCase() === s.toUpperCase()).map(([k]) => k),
    stalled: (sub) => {
      if (!idOf(sub)) return null; // not a loop body (a service · a seat) — nothing to judge
      const sw = require('./subcoord-watch.js') as typeof import('./subcoord-watch.js');
      const { loopBodyLive } = require('../mail-door/loop-liveness.js') as typeof import('../mail-door/loop-liveness.js');
      const sj = require('./stage-jam.js') as typeof import('./stage-jam.js');
      const t = sw.liveSubTick(stateRoot, sub, now, loopBodyLive({ stateRoot, now: () => now }));
      if (!t) return null;
      const pol = sj.loadStageJamPolicy('tc');
      const j = sw.judgeSub(sub, t, {}, pol?.ownerStalledMaxMin ?? Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER, pol?.subcoords?.eventGraceMin ?? 0);
      return j.findings.some(f => f.kind === 'stalled');
    },
    escalatedAt: (sub, nowMs) => {
      const f = selfBreachLogPath(stateRoot, sub);
      if (!existsSync(f)) return null;
      let last: string | null = null;
      for (const [i, l] of readFileSync(f, 'utf8').split('\n').entries()) {
        if (!l.trim()) continue;
        let r: { at?: string; result?: string };
        try { r = JSON.parse(l) as typeof r; } catch { throw new Error(`${f} line ${i + 1} is torn`); }
        if (r.result === 'escalated' && r.at && nowMs - Date.parse(r.at) < HOUR_MS && (!last || r.at > last)) last = r.at;
      }
      return last;
    },
    owedBy: (addr) => {
      const { owedRx } = require('./rx-actor.js') as typeof import('./rx-actor.js');
      const r = owedRx(stateRoot, addr);
      return r.unreadable.length ? null : r.rows;
    },
    delegateRows: (family, delegate) => {
      const { readRxStrict } = require('./rx-actor.js') as typeof import('./rx-actor.js');
      const { rxPath, loadElanLedgerPolicy } = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
      const r = readRxStrict(rxPath(stateRoot, family, {}, loadElanLedgerPolicy()));
      if (r.why) return null;
      const { runnableRx } = require('../council-acts/index.js') as typeof import('../council-acts/index.js');
      return runnableRx(stateRoot, r.rows).filter(x => x.actor.toUpperCase() === delegate.toUpperCase() && ['open', 'assigned', 'handoff'].includes(x.status)).map(x => ({ ...x, organ: family }));
    },
    flow: (sub) => { const id = idOf(sub); return id ? sb.liveFlowRead(id, sub, stateRoot, now) : null; },
    subLevers: (sub) => {
      const self = (() => { try { return sb.loadSelfBreachPolicy().actors[sub.toUpperCase()]?.levers ?? []; } catch { return []; } })();
      const rx = (() => { try { const { loadRxLeverPolicy } = require('./rx-sub-hook.js') as typeof import('./rx-sub-hook.js'); return Object.values(loadRxLeverPolicy().levers[sub.toUpperCase()] ?? {}); } catch { return []; } })();
      const ids: Array<{ id: string; authority: string }> = [];
      for (const l of self) if (!ids.some(x => x.id === l.lever)) ids.push({ id: l.lever, authority: l.authority });
      for (const l of rx) if (l.lever && !ids.some(x => x.id === l.lever)) ids.push({ id: l.lever, authority: l.authority! });
      const rxBodies = (() => { try { return (require('./rx-levers-live.js') as typeof import('./rx-levers-live.js')).liveLevers(sub, stateRoot); } catch { return {}; } })();
      return ids.map(({ id, authority }) => {
        let lever: SelfLever | null = null;
        try { lever = sb.SELF_LEVER_BODIES[id]?.(stateRoot, sub.toUpperCase()) ?? (rxBodies[id] ? sb.fromRxLever(rxBodies[id]!) : null); } catch { lever = null; }
        return { id, decision: authority, authority: sb.loadSelfAuthority('tc', authority), lever };
      });
    },
    subLeverHour: liveSubLeverHour(stateRoot),
    notePull: liveNotePull(stateRoot),
    relaunch: (sub, reason, at) => {
      const b = require('./rx-levers-bodies.js') as typeof import('./rx-levers-bodies.js');
      const ports = b.liveRelaunchPorts(stateRoot);
      const id = ports.loopIdOf(sub);
      if (!id) return { ok: false, why: `${sub} is not a loop agent here — nothing to relaunch` };
      const r = ports.fire(`${id}-agent`, reason, at);
      return r.ok ? { ok: true, why: `${id}-agent re-fired (${r.line})` } : { ok: false, why: `${id}-agent re-fire refused: ${r.line}` };
    },
    direct: (lever) => DIRECT_LEVER_BODIES[lever]?.(stateRoot, options) ?? null,
    authority: (organ, id) => sb.loadSelfAuthority(organ, id),
    card: (to, from, key, body) => {
      // OP-ELAN-DECIDES-FIRST (대표 12-18 02:2x): a card to OP is the OP Elan's to decide first — the decide inbox (kit/op-decide), never
      // the Director's box directly · OP executes the non-critical part and cards only the critical part · the case key rides as `key`
      // #47649 r1 must 1: the inbox is the first door, never the only one — a policy load / write failure falls back to the card mail
      // below (the Director's OP box · the pre-splice path), so a card is never lost and the cover tick never stops on it
      if (to === 'OP') {
        try {
          const { postToDecideInbox, coverCaseKey } = require('../op-decide/live.js') as typeof import('../op-decide/live.js');
          postToDecideInbox(stateRoot, { from, key: coverCaseKey(key, from), body, ref: key });
          return true;
        } catch (x) { body = `[결정 큐 쓰기 실패 · 우편 폴백] ${(x instanceof Error ? x.message : String(x)).slice(0, 160)} · ${body}`; } // the mail below is the result
      }
      const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const { appendOnce } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
      const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
      const store = m.openMsgStore(defaultMsgStorePath(stateRoot)); // the store of THIS state root (a temp root never mails the live one)
      try { appendOnce(store, key, () => ({ from, to, kind: 'request', intent: 'request', refs: [key], body })); return true; } finally { store.close(); }
    },
    upOf: (a) => map?.actors.get(a.toUpperCase())?.up ?? null,
    cardRow: (rx, where, c) => {
      const { cardRx } = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
      return cardRx(stateRoot, where.family, where.vars, { rx: rx.id, ...c }, now) !== null;
    },
    cardPending: (id, where) => {
      const { cardedRxState } = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
      const st = cardedRxState(stateRoot, where.family, where.vars, id);
      return st ? st.pending : null;
    },
  };
}

/** #47630 r1 must 1 ⊕ 2 (live): the sub's ONE usage of a lever in the hour = every pull logged on the shared lever log (TC-row hook ⊕ a
 *  super's cover — notePull writes there) ⊕ its own-breach ledger (lever-pulls.ts · the count the sub's own doors read) · refused = the
 *  newest failed pull of the lever in the hour on EITHER log (own-breach door · TC-row hook · a super's cover). */
export function liveSubLeverHour(stateRoot: string): CoverPorts['subLeverHour'] {
  return (sub, lever, nowMs) => {
    const { leverPullsInHour, leverLogPath } = require('./lever-pulls.js') as typeof import('./lever-pulls.js');
    const c = leverPullsInHour(stateRoot, sub, lever, nowMs);
    let refused: { at: string; why: string } | null = null;
    for (const f of [selfBreachLogPath(stateRoot, sub), leverLogPath(stateRoot, sub)]) {
      if (!existsSync(f)) continue;
      for (const l of readFileSync(f, 'utf8').split('\n')) {
        if (!l.trim()) continue;
        try {
          const r = JSON.parse(l) as { at?: string; lever?: string; result?: string; why?: string };
          if (r.lever === lever && r.result === 'failed' && r.at && nowMs - Date.parse(r.at) < HOUR_MS && Date.parse(r.at) <= nowMs && (!refused || r.at > refused.at)) refused = { at: r.at, why: r.why ?? '' };
        } catch { /* torn: lever-pulls counts it as a pull (never frees room) · the sub's own door reports it */ }
      }
    }
    return { refused: refused ? `${refused.at.slice(11, 16)}Z ${refused.why}` : null, pulls: c.rx + c.self };
  };
}
/** #47630 r1 must 1 (live): a super's pull of a sub lever, on the sub's shared lever log (<state>/elan/rx-levers/<SUB>.jsonl — the
 *  TC-row hook's log, which the own-breach door reads as `otherPulls`) · rx = cover:<SUPER>:<case> (never a TC row id). */
export function liveNotePull(stateRoot: string): CoverPorts['notePull'] {
  return (sub, lever, row) => {
    const { leverLogPath } = require('./lever-pulls.js') as typeof import('./lever-pulls.js');
    const f = leverLogPath(stateRoot, sub);
    mkdirSync(dirname(f), { recursive: true });
    appendFileSync(f, `${JSON.stringify({ at: row.at, rx: row.ref, lever, budget: row.budget, result: row.ok ? 'pulled' : 'failed', why: row.why.slice(0, 400), by: row.by })}\n`);
  };
}

/** The shared tick door's call (fail-open · never throws): the supers this loop body runs the cover step for — itself, and any super
 *  whose `runner` it is (OP on COS's tick). */
export function liveSuperCoverTick(stateRoot: string, agentId: string, now = new Date()): { results: CoverTickResult[]; why: string | null } {
  try {
    const policy = loadSuperCoverPolicy();
    const { readLoopAgentFacts } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const address = readLoopAgentFacts().find(x => x.id === agentId)?.address?.toUpperCase() ?? null;
    if (!address) return { results: [], why: null };
    const supers = Object.entries(policy.supers).filter(([s, r]) => (s === address && !r.runner) || r.runner === address).map(([s]) => s);
    if (!supers.length) return { results: [], why: null };
    const ports = liveCoverPorts(stateRoot, now);
    return { results: supers.map(s => superCoverTick({ stateRoot, super: s, now, ports, policy })), why: null };
  } catch (e) { return { results: [], why: `super-cover door failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
}

/** One text line for the tick door (empty = nothing to say). */
export function superCoverLine(r: { results: readonly CoverTickResult[]; why: string | null } | undefined): string {
  if (!r) return '';
  if (r.why) return `  슈퍼 커버 문 오류: ${r.why}`;
  return r.results.filter(x => x.acted.length || x.carded.length || x.closed.length || x.incident)
    .map(x => `  슈퍼 커버(${x.super}): 열림 ${x.open.length} · 집행 ${x.acted.map(a => `${a.lever ?? a.step}:${a.ok ? 'ok' : 'fail'}`).join(', ') || 0} · 카드 ${x.carded.length} · 닫힘 ${x.closed.map(c => `${c.case}(${c.by})`).join(', ') || 0}${x.incident ? ` · 사건 ${x.incident}` : ''}`)
    .join('\n');
}
