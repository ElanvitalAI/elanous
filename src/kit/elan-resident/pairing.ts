// kit/elan-resident pairing facet — the resident Elan facet of any body that pairs idle workers with ready items through a hint
// (DSP today · a hand-pool or a queue steward next). Shared, so a body adds no TS of its own for its facet.
//
// demand = idle workers ↔ ready items WITHOUT the rule gates (a hint the worker never took is still an idle worker next to a ready
// item) · choices = the brain's closed table, all of them the body's own actions (each still passes its checks): claim an untaken
// hint for the worker · release a hint whose worker still idles · hint a ready unhinted item to ANY fitting idle worker (not only
// the one the rules pick — a pair in cooldown has another worker).
import type { PlannedAction } from '../../loop-agent/runtime.js';
import type { ElanFacet } from './index.js';

export interface PairingFacetInput<W extends { readonly seat: string }, I extends { readonly id: string; readonly priority?: string }> {
  readonly idle: readonly W[];
  readonly ready: readonly I[];
  /** item id → the worker it is hinted to */
  readonly hints: Readonly<Record<string, { readonly seat: string }>>;
  /** hints past the body's claim grace (the rules claim these themselves) */
  readonly stale: ReadonlyArray<{ readonly item: I; readonly worker: W }>;
  fits?(seat: string, item: I): boolean;
  target(item: string, seat: string): string;
  /** the body's action ids: claim (for the worker) · release (a hint) · hint (assign) · optional spawn (when idle = 0 & ready > 0) */
  readonly actions: { readonly claim: string; readonly release: string; readonly hint: string; readonly spawn?: string };
  /** table size: items considered · workers per item (the agent's $policies) */
  readonly itemsMax: number; readonly workersPerItemMax: number;
}

export function pairingFacet<W extends { readonly seat: string }, I extends { readonly id: string; readonly priority?: string }>(p: PairingFacetInput<W, I>): ElanFacet {
  const up = (x: string): string => x.toUpperCase();
  const fits = (seat: string, item: I): boolean => { try { return p.fits ? p.fits(seat, item) : true; } catch { return true; } };
  const idleSeats = new Set(p.idle.map(w => up(w.seat)));
  const hintedSeats = new Set(Object.values(p.hints).map(h => up(h.seat)));
  const hintedIdle = Object.entries(p.hints).filter(([, h]) => idleSeats.has(up(h.seat)));
  const choices: PlannedAction[] = [
    ...p.stale.map(x => ({ action: p.actions.claim, target: p.target(x.item.id, x.worker.seat), why: `${x.worker.seat} 가 ${x.item.id} 힌트를 안 잡음 — 대신 잡기` })),
    ...hintedIdle.filter(([id, h]) => !p.stale.some(x => x.item.id === id && up(x.worker.seat) === up(h.seat)))
      .map(([id, h]) => ({ action: p.actions.release, target: p.target(id, h.seat), why: `${h.seat} 힌트(${id})가 닿지 않음(여전히 쉼) — 거두고 다른 손에` })),
  ];
  const free = p.idle.filter(w => !hintedSeats.has(up(w.seat)));
  for (const item of p.ready.filter(x => !p.hints[x.id]).slice(0, p.itemsMax))
    for (const w of free.filter(x => fits(x.seat, item)).slice(0, p.workersPerItemMax))
      choices.push({ action: p.actions.hint, target: p.target(item.id, w.seat), why: `${w.seat} 쉼 · ${item.id} ${item.priority ?? '-'} 준비` });
  if (p.idle.length === 0 && p.ready.length > 0 && p.actions.spawn) {
    choices.push({
      action: p.actions.spawn,
      target: `pool:${p.ready.length}`,
      why: `준비 칸 ${p.ready.length}개 대비 쉬는 손 0개 — 새 일꾼을 띄워 투입한다`,
    });
  }
  // DSP-KPI-NOT-GREEN-WHEN-EMPTY: an empty side must not bury the other side's backlog — min(0, N) = 0 painted a starving
  // pool green. Supply starvation (idle 0 · ready N) reports the full backlog as demand; a worker surplus (idle N · ready 0)
  // is still 0 — nothing waits.
  const demand = p.idle.length === 0 && p.ready.length > 0 ? p.ready.length : Math.min(p.idle.length, p.ready.length);
  const demandLine = p.idle.length === 0 && p.ready.length > 0
    ? `쉬는 일꾼 0 — 일꾼 부족(공급 요청) · 준비 ${p.ready.length} 전부 수요`
    : `쉬는 일꾼 ${p.idle.length}(힌트 받고 쉼 ${hintedIdle.length}) · 준비 ${p.ready.length}`;
  return { demand, demandLine, choices };
}
