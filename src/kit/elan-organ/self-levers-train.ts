// kit/elan-organ/self-levers-train — TRAIN-MANAGER-ACT-BODY (대표 12-17 15:5x «트레인? … 몸을 만들어주세요» · COORD-ACT-BODY-COMMON).
// S: 12-17 13–15시 KST lands 9–14/h under the phase target 30 · 115 «decide budget 180 s spent» verdicts in 2 h (the same PRs 3× each)
//    · one PR took the land slot 3× on one head without landing · TRAIN-MANAGER acted 0 (its body pins only on hot-file churn).
// C: its door to change the land ORDER already exists — the runtime lane pin (kit/lane-pins · TTL · the land graph walks it next tick).
//    Nothing pulled it on a flow breach.
// A: one lever `land-order-pin` the shared self-breach door pulls (self-breach-levers.yaml · authority land-order-pin · act L2):
//      slot hog   — a PR whose same head took the land slot ≥ 2× in the hour with no `landed` → on each file it shares with an eligible
//                   waiting PR, the waiting PRs go first and the hog last (it is deferred, not dropped)
//      decide-budget victims — PRs parked «decide budget … spent» ≥ 2× in the hour go first in those lanes
//      churn lane — a PR refused for same-file churn (stale-base-revert · merge-conflict · main-moved-overlap) in the hour on its
//                   current head goes first on a file it shares with another eligible PR (the next car rebases on it, not the reverse)
//    A file the pack or a live runtime pin already orders is never re-pinned · pins_active_max · pin_ttl_min = the body's own agent.yaml.
//    NEVER revived (r1 must of #47344): a PR whose base is not main · a draft · a PR whose newest verdict on its head is a hold (draft ·
//    queue drop · [hold] · review/security) or a security-finding refusal · [hold] in the title · a hold/security label — it is left out
//    of every pin (never put ahead) and a lane with fewer than two eligible PRs is not pinned.
//    The second lever is the repair lane re-wake (#47344 land-repair-lane · the same body).
// 세 얼굴: 관측 = runtime-pins.json (by TRAIN-MANAGER · until) ⊕ the self-breach ledger row (which lanes · why) / 판단 근거 = the land
//   ledger of the hour (landing · decision · refused) ⊕ open PRs (base · draft · files) ⊕ the pack / live pins / 수복과 인계 = TTL ⊕ the
//   undo file (the runtime pins before the pull → put back) ⊕ settle verify on lands/h · nothing to pin → the next lever / escalate.
import type { LedgerRow, PrInfo } from '../../land-graph/land-graph.js';
import type { RuntimePin } from '../lane-pins/index.js';
import { SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { fromRxLever, type SelfLever } from './self-breach-act.js';
import { landRepairLaneLever, landRepairPlan, type LandRepairPorts } from './rx-levers-bodies.js';

const HOUR_MS = 3_600_000; // not-policy: «the hour» = the breach's own window (lands_per_hour)
const REPEAT_MIN = 2; // not-policy: «again» = the second time in the hour (one slot take / one budget park is the normal path)
const CHURN = new Set(['stale-base-revert', 'merge-conflict', 'main-moved-overlap']); // = land-graph CHURN_REFUSALS (lane-order.ts)
const HOLD_LABEL = /\bhold\b|security/iu;

export interface OrderPinPlanIn {
  readonly ledger: readonly Pick<LedgerRow, 'at' | 'pr' | 'head' | 'event' | 'action' | 'cls' | 'why' | 'synthetic' | 'persist'>[];
  readonly prs: readonly Pick<PrInfo, 'number' | 'head' | 'base' | 'draft' | 'state' | 'title' | 'files' | 'labels'>[];
  /** files already ordered (the pack ⊕ live runtime pins) */
  readonly pinned: ReadonlySet<string>;
  readonly room: number;
}
export interface PlannedPin { readonly file: string; readonly prs: readonly number[]; readonly why: string }

/** Why a PR may never be put ahead (null = eligible). Pure. */
export function ineligible(p: Pick<PrInfo, 'head' | 'base' | 'draft' | 'state' | 'title' | 'labels'>, verdict: OrderPinPlanIn['ledger'][number] | undefined): string | null {
  if (p.state !== 'OPEN') return 'not open';
  if (p.base !== 'main') return `base ${p.base}`;
  if (p.draft) return 'draft';
  if (/\[hold\]/iu.test(p.title)) return '[hold]';
  if ((p.labels ?? []).some(l => HOLD_LABEL.test(l))) return 'hold label';
  if (verdict && verdict.head === p.head && (verdict.action === 'hold' || verdict.cls === 'held' || verdict.cls === 'security-finding')) return `held (${verdict.cls ?? verdict.action})`;
  return null;
}

/** The lanes to pin now · pure. #47380 r1: per FILE (every slot hog on a file stays behind the waiting cars · m4) · a decide-budget
 *  victim makes its own lane (m2) · a hog that is not eligible is never put in a pin (m1) · the «newest verdict» is the latest by time
 *  on the PR's CURRENT head (m3). Lane order: hog lanes · victim lanes · churn lanes (cap = room). */
export function orderPinPlan(i: OrderPinPlanIn, nowMs: number, prIds?: readonly number[]): { pins: PlannedPin[]; hogs: number[]; victims: number[]; churn: number[]; left: Array<[number, string]> } {
  const rows = i.ledger.filter(r => !r.synthetic && !r.persist && Date.parse(r.at) <= nowMs);
  const open = new Map(i.prs.filter(p => p.state === 'OPEN').map(p => [p.number, p] as const));
  const verdict = new Map<number, OrderPinPlanIn['ledger'][number]>();
  for (const r of rows) {
    if (r.event !== 'decision' && r.event !== 'refused') continue;
    if (open.get(r.pr)?.head !== r.head) continue; // an old head's verdict never speaks for the current head
    const cur = verdict.get(r.pr);
    if (!cur || Date.parse(r.at) >= Date.parse(cur.at)) verdict.set(r.pr, r);
  }
  const hour = rows.filter(r => nowMs - Date.parse(r.at) < HOUR_MS);
  const left: Array<[number, string]> = [];
  const eligible = new Set<number>();
  for (const p of open.values()) { const why = ineligible(p, verdict.get(p.number)); if (why) left.push([p.number, why]); else eligible.add(p.number); }
  const landed = new Set(hour.filter(r => r.event === 'landed').map(r => `${r.pr}@${r.head}`));
  const count = (pred: (r: (typeof hour)[number]) => boolean): Map<number, number> => {
    const m = new Map<number, number>();
    for (const r of hour) if (pred(r) && open.get(r.pr)?.head === r.head) m.set(r.pr, (m.get(r.pr) ?? 0) + 1);
    return m;
  };
  const hogs = [...count(r => r.event === 'landing')].filter(([pr, n]) => n >= REPEAT_MIN && eligible.has(pr) && !landed.has(`${pr}@${open.get(pr)!.head}`)).map(([pr]) => pr).sort((a, b) => a - b);
  const victims = [...count(r => (r.event === 'decision' || r.event === 'not-seen') && /decide budget/iu.test(r.why ?? ''))].filter(([, n]) => n >= REPEAT_MIN).map(([pr]) => pr).filter(pr => eligible.has(pr) && !hogs.includes(pr)).sort((a, b) => a - b);
  const churn = [...count(r => r.event === 'refused' && CHURN.has(r.cls ?? ''))].map(([pr]) => pr).filter(pr => eligible.has(pr) && !hogs.includes(pr)).sort((a, b) => a - b);
  const firstRank = (pr: number): number => (victims.includes(pr) ? 0 : churn.includes(pr) ? 1 : 2);
  const on = (f: string) => [...eligible].filter(n => open.get(n)!.files.includes(f));
  const filesOf = (prs: readonly number[]) => [...new Set(prs.flatMap(n => open.get(n)!.files))].sort();
  const pins: PlannedPin[] = []; const taken = new Set(i.pinned);
  const lane = (f: string, kind: 'hog' | 'victim' | 'churn' | 'refusal') => {
    if (pins.length >= i.room || taken.has(f)) return;
    const all = on(f); const hogsOn = all.filter(n => hogs.includes(n)); const cars = all.filter(n => !hogs.includes(n)).sort((a, b) => firstRank(a) - firstRank(b) || a - b);
    if (!cars.length || all.length < 2) return;
    if (prIds) {
      if (!cars.some(n => prIds.includes(n))) return;
      cars.sort((a, b) => Number(prIds.includes(b)) - Number(prIds.includes(a)));
    }
    if (kind === 'hog' && !hogsOn.length) return;
    if (kind === 'victim' && !cars.some(n => victims.includes(n))) return;
    if (kind === 'churn' && !cars.some(n => churn.includes(n))) return;
    const why = kind === 'refusal' ? `refused #${cars[0]} first on ${f}`
      : kind === 'hog' ? `${hogsOn.map(n => `#${n}`).join(', ')} took the land slot ≥${REPEAT_MIN}× this hour on one head without landing — ${cars.map(n => `#${n}`).join(', ')} first`
      : kind === 'victim' ? `decide budget spent ≥${REPEAT_MIN}× on ${cars.filter(n => victims.includes(n)).map(n => `#${n}`).join(', ')} — first on ${f}`
      : `${cars.filter(n => churn.includes(n)).map(n => `#${n}`).join(', ')} refused for same-file churn this hour — first on ${f}, the rest rebase on it`;
    pins.push({ file: f, prs: [...cars, ...hogsOn], why }); taken.add(f);
  };
  if (prIds) {
    for (const f of filesOf(prIds.filter(n => eligible.has(n)))) lane(f, 'refusal');
    return { pins, hogs, victims, churn, left };
  }
  for (const f of filesOf(hogs)) lane(f, 'hog');
  for (const f of filesOf(victims)) lane(f, 'victim');
  for (const f of filesOf(churn)) lane(f, 'churn');
  return { pins, hogs, victims, churn, left };
}

export interface OrderPinPorts {
  ledger(): OrderPinPlanIn['ledger'];
  prs(): OrderPinPlanIn['prs'] | null;
  /** files the pack orders · null = the pack is unreadable (#47380 r1 m5: the lever fails closed — never re-pins a pack file) */
  pack(): ReadonlySet<string> | null;
  runtimePins(nowMs: number): readonly RuntimePin[];
  putPin(pin: RuntimePin, nowMs: number): void;
  /** the body's own agent.yaml limits */
  limits(nowMs: number): { readonly ttlMin: number; readonly activeMax: number } | null;
}

export function landOrderPinLever(ports: OrderPinPorts, by = 'TRAIN-MANAGER'): SelfLever {
  return {
    snapshot: () => ({ runtimePins: ports.runtimePins(Date.now()) }),
    // SELF-BREACH-SILENCE-AND-RETRY: the limits in force are this lever's inputs — a phase move (pins 4 → 6) lifts «refused this hour»
    inputKey: (now) => { const lim = ports.limits(now.getTime()); return lim ? `pins ${lim.activeMax} · ttl ${lim.ttlMin}` : 'limits ?'; },
    pull: ({ now, prIds }) => {
      const nowMs = now.getTime();
      const lim = ports.limits(nowMs);
      if (!lim) return { ok: false, why: 'train-manager agent.yaml pin_ttl_min / pins_active_max unreadable' };
      const prs = ports.prs();
      if (!prs) return { ok: false, why: 'open PR snapshot unreadable — no lanes to order' };
      const live = ports.runtimePins(nowMs);
      const room = Math.max(0, lim.activeMax - live.length);
      if (!room) return { ok: false, why: `runtime pins at pins_active_max ${lim.activeMax} — nothing more to pin` };
      const pack = ports.pack();
      if (!pack) return { ok: false, why: 'land-steward policy pack unreadable — a lane it orders could be re-pinned (fail closed)' };
      const plan = orderPinPlan({ ledger: ports.ledger(), prs, pinned: new Set([...pack, ...live.map(p => p.file)]), room }, nowMs, prIds);
      if (!plan.pins.length) return { ok: false, why: `no lane to order — slot hogs ${plan.hogs.map(n => `#${n}`).join(', ') || 0} · decide-budget victims ${plan.victims.length} · churn ${plan.churn.length} · left out (never put ahead) ${plan.left.length}` };
      const at = now.toISOString(); const until = new Date(nowMs + lim.ttlMin * 60_000).toISOString(); // not-policy: unit conversion
      for (const p of plan.pins) ports.putPin({ file: p.file, prs: [...p.prs], by, at, until }, nowMs);
      return { ok: true, why: `${plan.pins.length} lane pin(s) until ${until.slice(11, 16)}Z: ${plan.pins.map(p => `${p.file} [${p.prs.map(n => `#${n}`).join(' → ')}] (${p.why})`).join(' · ')}`.slice(0, 900) };
    },
  };
}

/** ORDER-PIN-PHASE-LIMIT (QW-2 · 12-18 TRAIN-MANAGER 진단): the order-pin lever's limits are the body's agent.yaml policies OVERLAID by the
 *  OP phase ledger in force (graphs/loop-agents/train-manager/phase.yaml knobs · the same overlay the body's own tick runs with) — 12-18
 *  under ACCEL (pins_active_max 6 · pin_ttl_min 90) the lever read the raw base 4 while the body held 5–6 runtime pins, so every pull
 *  failed «runtime pins at pins_active_max 4 — nothing more to pin» (self-breach 05:52 · 08:18Z). `overlay` = the phase read (tests pass
 *  their own) · a failing overlay keeps the base (fail-open — the base is still a limit) · null = the base itself is unreadable. */
export function liveOrderPinLimits(stateRoot: string, nowMs = Date.now(),
  overlay: (base: Record<string, number>) => Record<string, number> = (base) => (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).phasePolicies('TRAIN-MANAGER', base, stateRoot, nowMs)): { ttlMin: number; activeMax: number } | null {
  let base: Record<string, number>;
  try {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const { parse } = require('yaml') as typeof import('yaml');
    const p = (parse(readFileSync(join(import.meta.dir, '../../../graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> }).policies ?? {};
    if (typeof p.pin_ttl_min !== 'number' || typeof p.pins_active_max !== 'number') return null;
    base = { pin_ttl_min: p.pin_ttl_min, pins_active_max: p.pins_active_max };
  } catch { return null; }
  let eff = base;
  try { eff = overlay(base); } catch { /* fail-open: the base */ }
  const ttl = typeof eff.pin_ttl_min === 'number' && eff.pin_ttl_min > 0 ? eff.pin_ttl_min : base.pin_ttl_min!;
  const max = typeof eff.pins_active_max === 'number' && eff.pins_active_max >= 0 ? eff.pins_active_max : base.pins_active_max!;
  return { ttlMin: ttl, activeMax: max };
}

export function liveOrderPinPorts(stateRoot: string): OrderPinPorts {
  const lp = require('../lane-pins/index.js') as typeof import('../lane-pins/index.js');
  return {
    ledger: () => (require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js')).readLedger(stateRoot),
    prs: () => { try { return (require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js')).readLandTickSnapshot(stateRoot).prs; } catch { return null; } },
    pack: () => {
      try {
        const lo = require('../../land-graph/lane-order.js') as typeof import('../../land-graph/lane-order.js');
        const { existsSync } = require('node:fs') as typeof import('node:fs');
        const pol = lo.loadLandPolicy();
        if (!pol) return existsSync(lo.landPolicyPath()) ? null : new Set<string>(); // no pack file = nothing ordered · a pack that does not parse = unreadable
        return new Set(pol.laneOrder.pins.map(p => p.file));
      } catch { return null; }
    },
    runtimePins: (nowMs) => lp.readRuntimePins(stateRoot, nowMs),
    putPin: (pin, nowMs) => { lp.putRuntimePin(stateRoot, pin, nowMs); },
    limits: nowMs => liveOrderPinLimits(stateRoot, nowMs),
  };
}

/** TRAIN-MANAGER's levers for its own breach: the order pin ⊕ the repair lane re-wake (#47344) — the repair lane's exclusion set gets
 *  every base≠main · draft · [hold] · hold-labelled open PR (never woken by the lane either). */
export function trainSelfLevers(order: OrderPinPorts, repair: LandRepairPorts, actor = 'TRAIN-MANAGER'): Record<string, SelfLever> {
  const ports: LandRepairPorts = { ...repair, excluded: () => {
    const m = new Map(repair.excluded());
    for (const p of order.prs() ?? []) { const why = ineligible(p, undefined); if (why) m.set(`${p.number}@${p.head}`, why); }
    return m;
  } };
  const lane: SelfLever = {
    holdEmptyWhileUnchanged: true,
    inputKey: (now) => JSON.stringify(landRepairPlan({ churnClasses: ports.churnClasses, ledger: ports.ledger(), train: ports.train?.(), repairs: ports.repairRows(), excluded: ports.excluded(), wake: ports.wake() }, now.getTime())),
    snapshot: () => ({ repairWake: repair.wake() }),
    pull(ctx) {
      if (!ctx.refusalCode) return fromRxLever(landRepairLaneLever(ports, ctx.prIds)).pull(ctx);
      if (ctx.refusalCode !== 'train.conflict') return { ok: false, why: `repair lane cannot supply ${ctx.refusalCode}` };
      const open = new Map((order.prs() ?? []).map(p => [p.number, p.head]));
      const conflicts = [...(ctx.trainHistory ?? []), ...ports.ledger()].flatMap(r =>
        r.event === 'train.conflict' && typeof r.pr === 'number' && typeof r.head === 'string' && typeof r.at === 'string'
        && open.get(r.pr) === r.head && !r.synthetic && !r.persist ? [{ pr: r.pr, head: r.head, at: r.at }] : []);
      return fromRxLever(landRepairLaneLever(ports, ctx.prIds, conflicts)).pull(ctx);
    },
  };
  return { 'land-order-pin': landOrderPinLever(order, actor), 'land-repair-lane': lane };
}

// ── land-stack-rebind (TRAIN-MANAGER-STACK-REBIND-LEVER · 대표 12-17 20:0x «착지 30/h 향해 파이프라인별 용량 확장») ──────────────────────────
// S: 12-17 20:2x KST — «waits-on-base #N» was the hour's top land verdict (29 PRs): stacked PRs waiting on 12-0x~12-1x base PRs that
//    are closed unmerged (#46440 ← #46115) or stalled (base head unchanged 38–94 h · merge-conflict / needs-rebuild · #46521 ← #46519 ·
//    #46136 ← #46069 …). Both TRAIN-MANAGER levers leave a base≠main PR out on purpose → «nothing for the repair lane» → escalated.
//    Evidence: seat-state/OP/evidence/20261217/stack-waits-on-base.md.
// C: the land graph re-targets a child only when its base MERGES (STACK-AUTO-RETARGET). A child over a closed / stalled base waits
//    forever, and smart-merge's rebuild already drops a parent's commits (`rev-list head ^main ^<parent head>`) without a force push.
// A: the third lever — for each child whose newest verdict on its CURRENT head is waits-on-base:
//      merged base  (retarget not done) → rebind: own commits onto main (smart-merge rebuild · parentHeads = the merged head) → base main
//      closed base  → solo: the same rebuild with the closed base's last head as the parent → base main
//      stalled base (open · on main · not held · its current head first seen ≥ stack_stall_h ago · no landing in that window) → solo
//      chain (the base itself is stacked) · held / draft base · base PR or head unknown · child draft / held / cross-repo → left (fail closed)
//    Each move: a DRY rebuild first (push off) — it must be a `rebuilt` with the base head among the parents (a plain main merge would
//    carry the parent's commits onto main) → the same rebuild pushed (a fast-forward merge commit · never forced) → base set to main.
//    A dry/live rebuild that is not a clean rebuild = a rebuild goal (named in the result · nothing pushed) · per pull ≤ stack_rebind_per_pull.
//    #47532 r1: before any rebuild the base PR as GitHub has it must match the plan (its head branch = the child's base · the kind's state
//    · on main · not draft / held) (m2) · the push guard (stackPushGuard) runs inside the smart-merge right before the push — the base
//    head re-read from the remote · no base-only file may differ from main in the result (m1·m3) · the pull's own verify reads each
//    rebound PR's next land verdict (m4) · a rebuild goal is handed on for stack_stall_h so the next candidates get the turn.
// 세 얼굴: 관측 = the self-breach ledger row (rebound · rebuild goals · left with why) / 판단 근거 = the land ledger (the child's newest
//   verdict · the base's first row on its head · landing rows) ⊕ the open PR snapshot (base · headRef · draft · labels) / 수복과 인계 =
//   the undo file (every stacked PR's base ⊕ head before the pull → gh pr edit <pr> --base <old base>; the rebuilt head is a fast-forward
//   of the old one) ⊕ settle verify (the rebound PRs' next verdict is no longer waits-on-base · lands/h) · nothing to rebind → escalate.
const BASE_PR = /waits-on-base #(\d+)/u;

export interface StackRebindIn {
  readonly ledger: OrderPinPlanIn['ledger'];
  readonly prs: readonly Pick<PrInfo, 'number' | 'head' | 'base' | 'draft' | 'state' | 'title' | 'labels' | 'headRef' | 'crossRepo'>[];
  readonly stallH: number;
  readonly max: number;
  /** #47532 r1 should: children named a rebuild goal within stall_h — handed on, the next candidates get the turn */
  readonly handedOn?: ReadonlySet<number>;
  /** #47532 r1b m2: PRs under a land hold (land-graph holds.json) — a held base is never bypassed */
  readonly holds?: ReadonlySet<number>;
}
export type StackKind = 'merged' | 'closed' | 'stalled';
export interface StackMove { readonly pr: number; readonly head: string; readonly branch: string; readonly base: string; readonly basePr: number; readonly baseHead: string; readonly kind: StackKind; readonly why: string }

/** Which stacked PRs to rebind now · pure. Everything not provably merged / closed / stalled stays where it is (left · with why). */
export function stackRebindPlan(i: StackRebindIn, nowMs: number, prIds?: readonly number[]): { moves: StackMove[]; left: Array<[number, string]> } {
  const rows = i.ledger.filter(r => !r.synthetic && !r.persist && Date.parse(r.at) <= nowMs);
  const open = new Map(i.prs.filter(p => p.state === 'OPEN').map(p => [p.number, p] as const));
  const byRef = new Map<string, (typeof i.prs)[number]>();
  for (const p of open.values()) if (p.headRef && !p.crossRepo) byRef.set(p.headRef, p);
  const verdict = new Map<number, (typeof rows)[number]>();
  const anyVerdict = new Map<number, (typeof rows)[number]>(); // newest decision / refused on ANY head (a merged / closed base)
  const lastHead = new Map<number, (typeof rows)[number]>();
  const firstSeen = new Map<string, number>();
  const landingAt = new Map<number, number>();
  for (const r of rows) {
    const t = Date.parse(r.at);
    const lh = lastHead.get(r.pr); if (!lh || t >= Date.parse(lh.at)) lastHead.set(r.pr, r);
    const k = `${r.pr}@${r.head}`; if (!firstSeen.has(k) || t < firstSeen.get(k)!) firstSeen.set(k, t);
    if (r.event === 'landing' || r.event === 'landed') landingAt.set(r.pr, Math.max(landingAt.get(r.pr) ?? 0, t));
    if (r.event !== 'decision' && r.event !== 'refused') continue;
    const av = anyVerdict.get(r.pr); if (!av || t >= Date.parse(av.at)) anyVerdict.set(r.pr, r);
    if (open.get(r.pr)?.head !== r.head) continue;
    const cur = verdict.get(r.pr); if (!cur || t >= Date.parse(cur.at)) verdict.set(r.pr, r);
  }
  const heldVerdict = (r: (typeof rows)[number] | undefined) => !!r && (r.action === 'hold' || r.cls === 'held' || r.cls === 'security-finding');
  const moves: StackMove[] = []; const left: Array<[number, string]> = [];
  const stallMs = i.stallH * HOUR_MS;
  for (const p of [...open.values()].sort((a, b) => a.number - b.number)) {
    if (p.base === 'main' || (prIds && !prIds.includes(p.number))) continue;
    const v = verdict.get(p.number);
    if (v?.cls !== 'waits-on-base') { left.push([p.number, `newest verdict on its head is ${v?.cls ?? v?.action ?? 'none'}, not waits-on-base`]); continue; }
    if (p.draft) { left.push([p.number, 'draft']); continue; }
    if (/\[hold\]/iu.test(p.title)) { left.push([p.number, '[hold]']); continue; }
    if ((p.labels ?? []).some(l => HOLD_LABEL.test(l))) { left.push([p.number, 'hold label']); continue; }
    if (p.crossRepo || !p.headRef) { left.push([p.number, 'cross-repo / no head branch — never pushed to']); continue; }
    if (i.handedOn?.has(p.number)) { left.push([p.number, `a rebuild goal within ${i.stallH} h — handed on`]); continue; }
    const m = BASE_PR.exec(v.why ?? '');
    if (!m) { left.push([p.number, `base PR unknown («${(v.why ?? '').slice(0, 60)}») — fail closed`]); continue; }
    const basePr = Number(m[1]);
    if (i.holds?.has(basePr)) { left.push([p.number, `base #${basePr} under a land hold — its owner decides, never bypassed`]); continue; }
    const move = (kind: StackKind, baseHead: string, why: string) => moves.push({ pr: p.number, head: p.head, branch: p.headRef!, base: p.base, basePr, baseHead, kind, why });
    if (/\bmerged\b/u.test(v.why ?? '') || /\bclosed\b/u.test(v.why ?? '')) {
      const kind: StackKind = /\bmerged\b/u.test(v.why ?? '') ? 'merged' : 'closed';
      const bv = anyVerdict.get(basePr);
      if (heldVerdict(bv)) { left.push([p.number, `${kind} base #${basePr} last verdict ${bv!.cls ?? bv!.action} — its owner decides, never bypassed`]); continue; }
      const bh = lastHead.get(basePr)?.head;
      if (!bh || !/^[0-9a-f]{40}$/iu.test(bh)) { left.push([p.number, `${kind} base #${basePr}: its last head is not in the land ledger — fail closed`]); continue; }
      move(kind, bh, `base #${basePr} ${kind}${kind === 'merged' ? ' (retarget not done)' : ' unmerged'}`);
      continue;
    }
    const bp = byRef.get(p.base);
    if (!bp || bp.number !== basePr) { left.push([p.number, `base #${basePr} is not the open PR of ${p.base} — fail closed`]); continue; }
    if (bp.base !== 'main') { left.push([p.number, `chain: base #${basePr} waits on its own base ${bp.base} — the lowest link first`]); continue; }
    const held = ineligible(bp, verdict.get(bp.number));
    if (held) { left.push([p.number, `base #${basePr} ${held} — its owner decides, never bypassed`]); continue; }
    const seen = firstSeen.get(`${bp.number}@${bp.head}`);
    if (seen === undefined) { left.push([p.number, `base #${basePr} head never in the land ledger — fail closed`]); continue; }
    if (nowMs - seen < stallMs) { left.push([p.number, `base #${basePr} head is ${((nowMs - seen) / HOUR_MS).toFixed(1)} h old (< ${i.stallH} h · being worked)`]); continue; }
    if (nowMs - (landingAt.get(bp.number) ?? 0) < stallMs) { left.push([p.number, `base #${basePr} took the land slot within ${i.stallH} h`]); continue; }
    move('stalled', bp.head, `base #${basePr} stalled ${((nowMs - seen) / HOUR_MS).toFixed(0)} h on one head (≥ ${i.stallH} h · ${verdict.get(bp.number)?.cls ?? 'no verdict'})`);
  }
  const rank = (k: StackKind) => (k === 'merged' ? 0 : k === 'closed' ? 1 : 2);
  moves.sort((a, b) => rank(a.kind) - rank(b.kind) || a.pr - b.pr);
  return { moves: moves.slice(0, Math.max(0, i.max)), left };
}

export interface StackRebindPorts {
  ledger(): OrderPinPlanIn['ledger'];
  prs(): StackRebindIn['prs'] | null;
  /** the body's own agent.yaml limits (stack_stall_h · stack_rebind_per_pull) · null = unreadable (fail closed) */
  limits(): { readonly stallH: number; readonly perPull: number } | null;
  /** smart-merge on the child: push=false computes only · `rebuilt` + parents = a clean own-commit rebuild */
  rebuild(m: StackMove, push: boolean): { readonly result: string; readonly parents?: readonly string[]; readonly newHead?: string; readonly why?: string };
  setBase(pr: number, base: string): { readonly ok: boolean; readonly why?: string };
  /** the base PR as GitHub has it now · null = unreadable (fail closed) */
  baseMeta(n: number): { readonly state: string; readonly headRef: string; readonly base: string; readonly draft: boolean; readonly title: string; readonly labels: readonly string[] } | null;
  /** children named a rebuild goal by this lever within the window (its own self-breach rows) */
  handedOn(nowMs: number, windowH: number): ReadonlySet<number>;
  /** PRs under a land hold · null = unreadable (fail closed) */
  holds(): ReadonlySet<number> | null;
}

const REBOUND = /#(\d+) \S+ → main @([0-9a-f]{12})/gu;
/** #47532 r1 m4: the pull's own verify — every rebound PR's newest land verdict after the pull is not waits-on-base (none yet = not yet). */
export function stackRebindVerify(ledger: OrderPinPlanIn['ledger'], pulled: { readonly at: string; readonly why: string }): { ok: boolean; why: string } {
  const prs = [...pulled.why.split(' — verify')[0]!.matchAll(REBOUND)].map(m => ({ n: Number(m[1]), head: m[2]! }));
  if (!prs.length) return { ok: false, why: 'no rebound PR named in the pull row' };
  const t0 = Date.parse(pulled.at);
  const bad: string[] = [];
  for (const { n, head } of prs) {
    // #47532 r1b m3: only a verdict on the REBUILT head counts (an old head's late verdict never verifies the pull)
    const v = ledger.filter(r => r.pr === n && !r.synthetic && (r.event === 'decision' || r.event === 'refused' || r.event === 'landed') && Date.parse(r.at) > t0 && r.head.toLowerCase().startsWith(head))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
    if (!v) bad.push(`#${n} no verdict on ${head} yet`); else if (v.cls === 'waits-on-base') bad.push(`#${n} still waits-on-base`);
  }
  return bad.length ? { ok: false, why: `rebound ${prs.length} · ${bad.join(' · ')}` } : { ok: true, why: `rebound ${prs.length} · none waits on its base any more` };
}

export function landStackRebindLever(ports: StackRebindPorts): SelfLever {
  return {
    snapshot: () => ({ stacked: (ports.prs() ?? []).filter(p => p.state === 'OPEN' && p.base !== 'main').map(p => ({ pr: p.number, base: p.base, head: p.head })) }),
    verify: (pulled) => stackRebindVerify(ports.ledger(), pulled),
    pull: ({ now, prIds, refusalCode }) => {
      // A waits-on-base decision alone cannot establish why a receipt is missing.
      if (refusalCode && refusalCode !== 'waits-on-base') return { ok: false, why: `stack rebind requires waits-on-base, got ${refusalCode}` };
      const lim = ports.limits();
      if (!lim) return { ok: false, why: 'train-manager agent.yaml stack_stall_h / stack_rebind_per_pull unreadable — fail closed' };
      const prs = ports.prs();
      if (!prs) return { ok: false, why: 'open PR snapshot unreadable — no stack to read' };
      const holds = ports.holds();
      if (!holds) return { ok: false, why: 'land holds unreadable — a held base could be bypassed (fail closed)' };
      const plan = stackRebindPlan({ ledger: ports.ledger(), prs, stallH: lim.stallH, max: lim.perPull, handedOn: ports.handedOn(now.getTime(), lim.stallH), holds }, now.getTime(), prIds);
      const leftNote = `left ${plan.left.length}${plan.left.length ? ` (${plan.left.slice(0, 4).map(([n, w]) => `#${n} ${w}`).join(' · ')}${plan.left.length > 4 ? ' …' : ''})` : ''}`;
      if (!plan.moves.length) return { ok: false, why: `no stack to rebind — ${leftNote}`.slice(0, 900) };
      const done: string[] = []; const goals: string[] = []; const stuck: string[] = []; const left: string[] = [];
      const clean = (r: ReturnType<StackRebindPorts['rebuild']>, m: StackMove) => r.result === 'rebuilt' && (r.parents ?? []).map(x => x.toLowerCase()).includes(m.baseHead.toLowerCase());
      const want = { merged: 'MERGED', closed: 'CLOSED', stalled: 'OPEN' } as const;
      for (const m of plan.moves) {
        // #47532 r1 m2: the base PR as GitHub has it must be exactly what the ledger said — its head branch is the child's base · the
        // state of the kind · on main (no chain) · not draft / [hold] / hold label. Anything else = left as it is (fail closed).
        const meta = ports.baseMeta(m.basePr);
        const off = !meta ? 'unreadable' : meta.headRef !== m.base ? `head branch ${meta.headRef} ≠ ${m.base}` : meta.state !== want[m.kind] ? `state ${meta.state} ≠ ${want[m.kind]}`
          : meta.base !== 'main' ? `chain (its base ${meta.base})` : meta.draft ? 'draft' : /\[hold\]/iu.test(meta.title) ? '[hold]' : meta.labels.some(l => HOLD_LABEL.test(l)) ? 'hold label' : null;
        if (off) { left.push(`#${m.pr} (base #${m.basePr} ${off})`); continue; }
        const dry = ports.rebuild(m, false);
        if (!clean(dry, m)) { goals.push(`#${m.pr} (${m.kind} #${m.basePr} · dry ${dry.result}${dry.why ? `: ${dry.why.slice(0, 80)}` : ''})`); continue; }
        const live = ports.rebuild(m, true);
        if (!clean(live, m)) { goals.push(`#${m.pr} (${m.kind} #${m.basePr} · ${live.result}${live.why ? `: ${live.why.slice(0, 80)}` : ''})`); continue; }
        const sb = ports.setBase(m.pr, 'main');
        if (!sb.ok) { stuck.push(`#${m.pr} rebuilt ${live.newHead?.slice(0, 12) ?? '?'} but base still ${m.base} (${sb.why ?? 'gh refused'}) — gh pr edit ${m.pr} --base main`); continue; }
        done.push(`#${m.pr} ${m.base} → main @${live.newHead?.slice(0, 12) ?? '?'} (${m.why})`);
      }
      const tail = `${goals.length ? ` · rebuild goal ${goals.join(', ')}` : ''}${stuck.length ? ` · STUCK ${stuck.join(' · ')}` : ''}${left.length ? ` · base check refused ${left.join(', ')}` : ''} · ${leftNote}`;
      if (!done.length) return { ok: false, why: `nothing rebound${tail}`.slice(0, 900) };
      return { ok: true, why: `rebound ${done.length}: ${done.join(' · ')} — verify: their next verdict is not waits-on-base${tail}`.slice(0, 900) };
    },
  };
}

export function liveStackRebindPorts(stateRoot: string): StackRebindPorts {
  const order = liveOrderPinPorts(stateRoot);
  let doors: ReturnType<typeof import('../../cli/land-graph-cli.js').stackRebindDoors> | null = null;
  const d = () => (doors ??= (require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js')).stackRebindDoors(stateRoot));
  return {
    ledger: order.ledger,
    prs: () => { try { return (require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js')).readLandTickSnapshot(stateRoot).prs; } catch { return null; } },
    limits: () => {
      try {
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        const { join } = require('node:path') as typeof import('node:path');
        const { parse } = require('yaml') as typeof import('yaml');
        const p = (parse(readFileSync(join(import.meta.dir, '../../../graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> }).policies ?? {};
        return typeof p.stack_stall_h === 'number' && p.stack_stall_h > 0 && typeof p.stack_rebind_per_pull === 'number' && p.stack_rebind_per_pull >= 0
          ? { stallH: p.stack_stall_h, perPull: p.stack_rebind_per_pull } : null;
      } catch { return null; }
    },
    rebuild: (m, push) => { try { return d().rebuild(m, push); } catch (e) { return { result: 'error', why: (e instanceof Error ? e.message : String(e)).slice(0, 160) }; } },
    setBase: (pr, base) => { try { return d().setBase(pr, base); } catch (e) { return { ok: false, why: (e instanceof Error ? e.message : String(e)).slice(0, 160) }; } },
    baseMeta: (n) => { try { return d().baseMeta(n); } catch { return null; } },
    holds: () => {
      try {
        const { existsSync, readFileSync } = require('node:fs') as typeof import('node:fs');
        const lg = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
        if (!existsSync(lg.holdsPath(stateRoot))) return new Set<number>(); // no hold file = no hold
        const h = JSON.parse(readFileSync(lg.holdsPath(stateRoot), 'utf8')) as Record<string, unknown>;
        return new Set(Object.keys(h).map(Number).filter(n => Number.isInteger(n) && n > 0));
      } catch { return null; }
    },
    handedOn: (nowMs, windowH) => {
      // its own self-breach rows (lever land-stack-rebind) · «rebuild goal #N (…)» within the window · an unreadable log hands nothing on
      const out = new Set<number>();
      try {
        const { existsSync, readFileSync } = require('node:fs') as typeof import('node:fs');
        const { selfBreachLogPath } = require('./lever-pulls.js') as typeof import('./lever-pulls.js');
        const path = selfBreachLogPath(stateRoot, 'TRAIN-MANAGER');
        if (!existsSync(path)) return out;
        for (const l of readFileSync(path, 'utf8').split('\n')) {
          if (!l.includes('land-stack-rebind') || !l.includes('rebuild goal')) continue;
          try {
            const r = JSON.parse(l) as { at?: string; lever?: string; why?: string };
            if (r.lever !== 'land-stack-rebind' || !r.at || nowMs - Date.parse(r.at) >= windowH * HOUR_MS) continue;
            const seg = ((r.why ?? '').split(' · rebuild goal ')[1] ?? '').split(/ · (?:STUCK|base check refused|left) /u)[0] ?? '';
            for (const m of seg.matchAll(/#(\d+) \((?:merged|closed|stalled) #/gu)) out.add(Number(m[1]));
          } catch { /* a torn line hands nothing on */ }
        }
      } catch { /* unreadable → nothing handed on */ }
      return out;
    },
  };
}

/** #47532 r1 m1·m3: the smart-merge beforePush guard of a stack rebind — runs right before the push (dry and live alike):
 *  the base PR's head is read again from the remote (`pull/<n>/head` → `ref`) and must still be the planned one · every file ONLY the
 *  base changed (merge-base(main, base)..base minus the child's own commits' files) must read as main's in the result — a plain main
 *  merge that carries the parent's commits fails here whatever main did in between · anything unreadable = refused (nothing pushed). */
export function stackPushGuard(m: Pick<StackMove, 'basePr' | 'baseHead'>, ref = `refs/op-stack-rebind/${m.basePr}`) {
  return (w: GitRun, _wt: string, o: { head: string; main: string; newHead: string }): { ok: true; newHead: string } | { ok: false; why: string } => {
    if (w(['fetch', '-q', 'origin', `+pull/${m.basePr}/head:${ref}`]).status !== 0) return { ok: false, why: `base #${m.basePr} head unreadable right before the push` };
    const now = w(['rev-parse', '--verify', `${ref}^{commit}`]).stdout.trim().toLowerCase();
    if (now !== m.baseHead.toLowerCase()) return { ok: false, why: `base #${m.basePr} moved to ${now.slice(0, 12) || '?'} during the rebuild — nothing pushed` };
    // #47532 r1b m1: the smart-merge of this very run (same head · main · parent) took the REBUILD method — the same two reads it
    // makes (relevantParents ⊕ no evil merge in the own range). Anything else (a plain main merge) is refused, whatever the files.
    const { relevantParents } = require('../smart-merge/smart-refresh.js') as typeof import('../smart-merge/smart-refresh.js');
    if (!relevantParents(w, o.head, o.main, [m.baseHead]).length) return { ok: false, why: `base #${m.basePr} head is not a relevant parent — the smart-merge would merge main (not an own-commit rebuild) · nothing pushed` };
    const merges = w(['rev-list', '--merges', o.head, `^${o.main}`, `^${m.baseHead}`]);
    if (merges.status !== 0) return { ok: false, why: 'own merge list unreadable — fail closed' };
    for (const mc of merges.stdout.split('\n').filter(Boolean)) {
      const rd = w(['show', '--remerge-diff', '--format=', '--no-color', mc]);
      if (rd.status !== 0 || rd.stdout.trim()) return { ok: false, why: `own merge ${mc.slice(0, 12)} carries its own content — the smart-merge would merge main (not an own-commit rebuild) · nothing pushed` };
    }
    // #47532 r1b m1: the result TREE must be main + the child's own commits and nothing else — rebuilt here independently in the object
    // store (each own commit 3-way onto the running tip · merge-tree · no worktree) and compared. A merge that carries the parent's
    // edits (even inside a file the child also edits) or any extra hunk differs → refused · an own commit that does not apply cleanly
    // → refused (a rebuild goal, never a guess).
    const own0 = w(['rev-list', '--no-merges', '--reverse', o.head, `^${o.main}`, `^${m.baseHead}`]);
    const ownList = own0.stdout.split('\n').filter(Boolean);
    if (own0.status !== 0 || !ownList.length) return { ok: false, why: 'no own commit readable — fail closed' };
    let tip = o.main;
    for (const c of ownList) {
      const mt = w(['merge-tree', '--write-tree', `--merge-base=${c}^`, tip, c]);
      const tree = mt.status === 0 ? mt.stdout.split('\n')[0]!.trim() : '';
      if (!/^[0-9a-f]{40}$/u.test(tree)) return { ok: false, why: `own commit ${c.slice(0, 12)} does not apply cleanly onto main — a rebuild goal · nothing pushed` };
      const next = w([...SMART_MERGE_IDENTITY, 'commit-tree', tree, '-p', tip, '-m', `stack-rebind expected ${c.slice(0, 12)}`]).stdout.trim();
      if (!/^[0-9a-f]{40}$/u.test(next)) return { ok: false, why: 'expected tree unreadable — fail closed' };
      tip = next;
    }
    const want = w(['rev-parse', `${tip}^{tree}`]).stdout.trim(); const got = w(['rev-parse', `${o.newHead}^{tree}`]).stdout.trim();
    if (!want || want !== got) return { ok: false, why: `the result is not main + the child's own commits (tree ${got.slice(0, 12) || '?'} ≠ ${want.slice(0, 12) || '?'}) — not an own-commit rebuild · nothing pushed` };
    const mb = w(['merge-base', o.main, m.baseHead]).stdout.trim();
    const baseFiles = w(['diff', '--name-only', mb, m.baseHead]);
    const own = w(['rev-list', '--no-merges', o.head, `^${o.main}`, `^${m.baseHead}`]);
    if (!mb || baseFiles.status !== 0 || own.status !== 0) return { ok: false, why: 'base / own change unreadable — fail closed' };
    const ownFiles = new Set<string>();
    for (const c of own.stdout.split('\n').filter(Boolean)) {
      const t = w(['diff-tree', '--no-commit-id', '--name-only', '-r', c]);
      if (t.status !== 0) return { ok: false, why: `own commit ${c.slice(0, 12)} unreadable — fail closed` };
      for (const f of t.stdout.split('\n').filter(Boolean)) ownFiles.add(f);
    }
    const baseOnly = baseFiles.stdout.split('\n').filter(f => f && !ownFiles.has(f));
    if (baseOnly.length && w(['diff', '--quiet', o.main, o.newHead, '--', ...baseOnly]).status !== 0)
      return { ok: false, why: `the result carries base #${m.basePr}'s change (${baseOnly.slice(0, 3).join(', ')}${baseOnly.length > 3 ? ' …' : ''}) — not an own-commit rebuild · nothing pushed` };
    return { ok: true, newHead: o.newHead };
  };
}
