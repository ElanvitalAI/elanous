// kit/stall-elan — the hand-stall ladder as a resident Elan's facet (RUN-DOCTOR-FULL-ELAN · 대표 12-03 16:2x «런닥터 풀 엘란으로»).
//
// S: 12-03 RUN-DOCTOR owned the hand-stall ladder (대표 12-01 R&R: hand stall = RUN-DOCTOR is A) but HAND-36 sat on a TUI
//    approval prompt unseen, an agy hand repeated «Could not process the request», stale-build hands («⟳ 재기동 필요») waited for
//    the next hand-tab-health pass, and a hand whose host went away kept its WIP lease. Each rule was right; the sum was quiet.
// C: the ladder (kit/hand-stall stallStep) is per-wait and marks a step done once it ran — a card sent is «handled» even while
//    the hand keeps waiting. Nothing compared «the rules have nothing left to do» with «hands are still stalled».
// Q: what does the run-doctor body report so the shared resident organs (kit/elan-resident) can see that contradiction and
//    let a budgeted brain pick from a closed, fenced table — without new detection code and without touching the classifier?
// A: pure functions over the classifier's verdicts (kit/hand-stall classifyHand) ⊕ two screen classes the tab-health kit
//    already names (stale-build · llm-error-stopped / quota-exhausted) ⊕ hosts the shared discovery could not list:
//    {@link elanHandRows} (one row per stalled hand: kind · minutes · handled · held WIP) · {@link handChoices} (the closed
//    table — fences: safe-approve only when the destructive classifier passed · never type into an approval prompt · release
//    only a hand that is errored or unreachable) · {@link stallElanFacet} (demand = world view · KPI = the rules' view) ·
//    {@link trackResolve} (stall → resolve minutes · p50 over a window) · {@link stallKpis} (the three KPIs 대표 named).
// 세 얼굴: 관측 = run-doctor facts «엘란 손 사다리 …» ⊕ hand-stall-kpi.json (the KPI files agent.yaml reads) / 판단 근거 =
//   agent.yaml policies (numbers) ⊕ graphs/policies/hand-stall.yaml (fences) / 수복과 인계 = the body's own actions (receipt door ·
//   els do · same-session restart · release ritual ⊕ DSP card · deadline card · escalate) each one ledger row.
import type { PlannedAction } from '../../loop-agent/runtime.js';
import type { ElanFacet } from '../elan-resident/index.js';

/** The classifier's kinds (kit/hand-stall) ⊕ the three this facet adds from screen / host facts. */
export type ElanHandKind = 'approval' | 'pregate' | 'landing' | 'judge' | 'decision' | 'dependency' | 'silent' | 'idle'
  | 'zombie-working' | 'stale-build' | 'provider-error' | 'host-down';
export const ELAN_HAND_KINDS: readonly ElanHandKind[] = ['approval', 'pregate', 'landing', 'judge', 'decision', 'dependency', 'silent', 'idle', 'zombie-working', 'stale-build', 'provider-error', 'host-down'];

/** The body's action ids (agent.yaml `actions:`) — the table names only these. */
export const STALL_ACTIONS = {
  approve: 'safe-approve', retarget: 'retarget-hand', card: 'deadline-card', escalate: 'escalate-stall',
  restart: 'restart-hand', repair: 'provider-repair', release: 'release-lease',
  probeZombie: 'probe-zombie', quarantineZombie: 'quarantine-zombie',
} as const;

export interface StallElanPolicy {
  /** a hand waiting this long counts in the demand (= the stalled_hands_over_10m KPI's threshold) */
  readonly demandMin: number;
  /** an errored / unreachable hand holding WIP this long → release its lease (the cell goes back to DSP) */
  readonly releaseAfterMin: number;
  /** the provider error seen on this many looks in a row → the repair choice becomes a brain-switch proposal */
  readonly providerRepeat: number;
  /** the brain's table: stalled hands considered (oldest first) */
  readonly choiceHandsMax: number;
}

/** One hand as the classifier saw it ⊕ the facts this facet adds (screen class · host listed or not). */
export interface HandInput {
  readonly seat: string; readonly address: string; readonly host: string;
  readonly personKeyAt?: number;
  readonly viewerCount?: number;
  /** the classifier's kind (kit/hand-stall) — 'working' = the screen/host facts alone can make it a stall */
  readonly kind: string;
  readonly minutes: number; readonly sinceMs: number;
  readonly owner?: string;
  readonly hasWork?: boolean;
  readonly heldCells?: readonly string[];
  /** the approval prompt's command passed the shared destructive classifier (kit/hand-stall approvalVerdict) · undefined = no prompt */
  readonly approvalSafe?: boolean;
  /** kit/tab-health screenClass of the pane (stale-build · llm-error-stopped · quota-exhausted · …) · null = none / not read */
  readonly screenClass?: string | null;
  /** consecutive looks the provider error was on the screen (the body keeps the count in its marks) */
  readonly providerSeen?: number;
  /** the hand's host listed no pane at all (kit/elan-resident discovery «unobserved») — its pane cannot be reached */
  readonly hostDown?: boolean;
  /** the rules' ladder has a step for this wait now (kit/hand-stall stallStep non-null) */
  readonly ruleStep?: string | null;
  /** the deadline card for this wait was already sent (escalation is the next rung) */
  readonly carded?: boolean;
}

export interface ElanHandRow extends HandInput { readonly elanKind: ElanHandKind; readonly stalled: boolean }

const PROVIDER_CLASSES = new Set(['llm-error-stopped', 'quota-exhausted']);

/** Pure: the facet's kind for one hand — host-down first (nothing reaches the pane) · then the screen (stale build · provider
 *  error) · then the classifier's own kind. `working` with no screen/host fact = not a stall. */
export function elanKindOf(h: HandInput): ElanHandKind | null {
  if (h.kind === 'zombie-working') return 'zombie-working';
  if (h.hostDown) return 'host-down';
  if (h.kind === 'approval') return 'approval';   // a prompt outranks the screen: it is what blocks the hand
  if (h.screenClass === 'stale-build') return 'stale-build';
  if (h.screenClass && PROVIDER_CLASSES.has(h.screenClass)) return 'provider-error';
  if (h.kind === 'working') return null;
  if (h.kind === 'idle' && h.hasWork !== true) return null;   // no work = supply's (BRD), not a stall
  return (ELAN_HAND_KINDS as readonly string[]).includes(h.kind) ? h.kind as ElanHandKind : null;
}

/** Pure: one row per hand that is stalled in the facet's sense (oldest first). */
export function elanHandRows(hands: readonly HandInput[]): ElanHandRow[] {
  const rows: ElanHandRow[] = [];
  for (const h of hands) {
    const k = elanKindOf(h);
    if (k) rows.push({ ...h, elanKind: k, stalled: true });
  }
  return rows.sort((a, b) => b.minutes - a.minutes || a.seat.localeCompare(b.seat));
}

const tgt = (seat: string): string => `stall:${seat}`;

/** Pure: the closed table for one stalled hand — every entry is one of the body's own actions, inside the fences:
 *  · safe-approve only when the destructive classifier passed (a mail answer never unblocks a prompt — only the receipt door)
 *  · never retarget (type into) a hand on an approval prompt
 *  · restart only a stale build (the supported same-session path) · provider repair only on a provider-error screen
 *  · release a lease only from an errored / unreachable hand that holds WIP past releaseAfterMin
 *  · the deadline card always (owner ⊕ deadline) · escalation only after the card. */
export function handChoices(r: ElanHandRow, p: StallElanPolicy): PlannedAction[] {
  const t = tgt(r.seat); const out: PlannedAction[] = [];
  const add = (action: string, why: string): void => { out.push({ action, target: t, why: `${r.seat} ${r.elanKind} ${r.minutes}분 — ${why}` }); };
  const held = (r.heldCells ?? []).length > 0;
  if (r.elanKind === 'zombie-working') {
    if (r.ruleStep) {
      add(r.ruleStep, `좀비 무진행 ${r.minutes}분 — 규칙 단계 ${r.ruleStep}`);
    } else {
      add(STALL_ACTIONS.probeZombie, '좀비 무진행 점검(1회 확인)');
      if (held && r.minutes >= p.releaseAfterMin) add(STALL_ACTIONS.release, `${(r.heldCells ?? []).join(',')} 임대 반납 → DSP 재배정`);
      add(STALL_ACTIONS.quarantineZombie, '좀비 격리');
    }
    return out;
  }
  switch (r.elanKind) {
    case 'approval':
      if (r.approvalSafe === true) add(STALL_ACTIONS.approve, '안전 명령(파괴 분류기 통과) — OP 영수 문');
      break;
    case 'stale-build': add(STALL_ACTIONS.restart, '옛 판 — 같은 세션으로 다시 띄움(맥락 유지)'); break;
    case 'provider-error':
      add(STALL_ACTIONS.repair, (r.providerSeen ?? 0) >= p.providerRepeat ? `공급자 오류 ${r.providerSeen}회 — 두뇌 전환 제안` : '공급자 오류 — 이어가기 한 줄');
      break;
    case 'host-down': break;
    default:
      add(STALL_ACTIONS.retarget, r.kind === 'idle' ? '유휴인데 일감 있음 — work next' : '다른 자리를 기다림 — 같은 손에 다른 일');
  }
  const errored = r.elanKind === 'host-down' || r.elanKind === 'provider-error' || r.elanKind === 'silent';
  if (errored && held && r.minutes >= p.releaseAfterMin) add(STALL_ACTIONS.release, `${(r.heldCells ?? []).join(',')} 임대 반납 → DSP 재배정`);
  if (!r.carded) add(STALL_ACTIONS.card, `주인 ${r.owner ?? '?'} 에 기한 카드`);
  else add(STALL_ACTIONS.escalate, '기한 카드 뒤에도 그대로 — 사람에게');
  return out;
}

/** Pure: the resident facet. demand = stalled hands past demandMin (the world) · KPI value = those the rules still have a
 *  step for (a hand whose rungs all ran and still waits drops out of the rules' view — that gap is the contradiction). */
export function stallElanFacet(rows: readonly ElanHandRow[], p: StallElanPolicy, kpi: { readonly name: string; readonly target: number; readonly dir: 'at_most' | 'at_least' }): ElanFacet {
  const over = rows.filter(r => r.minutes >= p.demandMin);
  const ruled = over.filter(r => !!r.ruleStep);
  const byKind = ELAN_HAND_KINDS.map(k => [k, over.filter(r => r.elanKind === k).length] as const).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(' · ');
  const choices = rows.slice(0, p.choiceHandsMax).flatMap(r => handChoices(r, p));
  return {
    demand: over.length,
    demandLine: `${p.demandMin}분 넘게 멈춘 손 ${over.length}${byKind ? ` (${byKind})` : ''} · 규칙 단계 남음 ${ruled.length}`,
    choices,
    kpi: { name: kpi.name, value: ruled.length, target: kpi.target, dir: kpi.dir },
  };
}

// ── stall → resolve (minutes · p50) ─────────────────────────────────────────────────────────────────────────────────

/** Open waits (key = seat:kind:sinceMs → sinceMs) ⊕ resolved minutes (newest last · at = resolve time). */
export interface ResolveState { readonly open: Readonly<Record<string, number>>; readonly resolved: readonly { readonly at: number; readonly min: number }[] }
export const EMPTY_RESOLVE: ResolveState = { open: {}, resolved: [] };

const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]!;
};

/** Pure: a wait open last look and gone now = resolved (its minutes). p50 = the median of resolved in the window · none
 *  resolved yet = the oldest open wait (a real lower bound, never «?») · nothing open and nothing resolved = 0. */
export function trackResolve(prev: ResolveState, live: readonly { readonly key: string; readonly sinceMs: number }[], nowMs: number, windowH: number): { next: ResolveState; p50: number; resolvedNow: number } {
  const liveKeys = new Set(live.map(l => l.key));
  const from = nowMs - windowH * 3_600_000;
  const resolved = prev.resolved.filter(r => r.at >= from).slice();
  let resolvedNow = 0;
  for (const [k, since] of Object.entries(prev.open)) if (!liveKeys.has(k)) { resolved.push({ at: nowMs, min: Math.max(0, Math.round((nowMs - since) / 60_000)) }); resolvedNow += 1; }
  const open: Record<string, number> = {};
  for (const l of live) open[l.key] = prev.open[l.key] ?? l.sinceMs;
  const m = median(resolved.map(r => r.min));
  const oldest = Object.values(open).length ? Math.max(...Object.values(open).map(s => Math.round((nowMs - s) / 60_000))) : 0;
  return { next: { open, resolved }, p50: m ?? oldest, resolvedNow };
}

/** Pure: the three KPIs 대표 named (12-03 16:2x) — hands_stalled_min = the longest current stall (minutes) · stall_to_resolve_p50 ·
 *  hands_idle_with_work. */
export function stallKpis(rows: readonly ElanHandRow[], p50: number): { handsStalledMin: number; stallToResolveP50: number; handsIdleWithWork: number } {
  return {
    handsStalledMin: rows.length ? Math.max(...rows.map(r => r.minutes)) : 0,
    stallToResolveP50: p50,
    handsIdleWithWork: rows.filter(r => r.elanKind === 'idle').length,
  };
}
