// kit/elan-ledger/owner-liveness — OWNER-LIVENESS-GATE (B4 · 내부 문서 `TC-SUPER-ELAN` §3 · crown 12-17 03:0x): a prescription's
// accountable owner is a LIVE Elan. A loop owner whose body is silent hands the responsibility — not the execution — to its deputy
// (liaison-map `deputy`), then `up`, in the same tick (CELL-OWNERSHIP-SPLIT E2 pair).
//
// S: 12-17 the TC loop body had no tick for hours (last-tick 02:28) while rows kept naming TC / dead owners — «stale-target» evaporation.
// A: one pure resolver over ONE liveness rule. «Live» = kit/mail-door/loop-liveness `loopBodyLive` (#47064 · mail-readers.yaml
//    deputy_liveness — the same rule the mail store's deputy_when_silent uses; no second copy of the window here). resolveLiveOwner
//    walks owner → [deputy, up] (the first candidate not yet seen — a mutual deputy pair both silent climbs to `up`) · an address with
//    no loop body (a person seat) is kept · a chain with nobody live keeps the original owner with `dead: true` (the caller raises
//    one red line ⊕ one COS card — never a silent row).
//
// 세 얼굴: 관측 = the Rx row `[책임 승계]` line · organ-observe.json `ownerless` · the COS card / 판단 근거 = loop-liveness
//   (mail-readers.yaml deputy_liveness) ⊕ liaison-map deputy · up / 수복과 인계 = the deputy holds the row until the owner ticks again ·
//   a dead chain → COS decides.

export interface OwnerLiveness {
  /** 'not-a-loop' = no loop body owns the address (kept) · true / false = the shared loop-liveness verdict */
  live(address: string): boolean | 'not-a-loop';
  deputy(address: string): string | null;
  up(address: string): string | null;
}

export function resolveLiveOwner(owner: string, l: OwnerLiveness, o: { readonly exclude?: readonly string[] } = {}): { owner: string; why: string | null; dead?: true } {
  // `exclude` = addresses the row may never name (the organ itself · self_owned_rx). r1e: kept apart from `seen` — the walk still
  // passes THROUGH an excluded node (reads its deputy / up) and only never returns it.
  const excluded = new Set<string>((o.exclude ?? []).map(a => a.toUpperCase()));
  const seen = new Set<string>();
  const notes: string[] = [];
  let cur = owner.toUpperCase();
  for (let i = 0; i < 8; i++) { // not-policy: a chain bound (owner → deputy → up … is a handful of addresses)
    seen.add(cur);
    const v = l.live(cur);
    const ex = excluded.has(cur);
    if (!ex && (v === 'not-a-loop' || v === true)) return { owner: cur, why: notes.length ? notes.join(' · ') : null };
    const next = [l.deputy(cur), l.up(cur)].find((a): a is string => !!a && !seen.has(a.toUpperCase())) ?? null;
    notes.push(`owner ${cur} ${ex ? 'excluded (the organ itself)' : 'silent'} → ${next ?? 'no candidate'}`);
    if (!next) break;
    cur = next.toUpperCase();
  }
  return { owner: owner.toUpperCase(), why: `${notes.join(' · ')} · no live owner on the chain — kept ${owner.toUpperCase()}`, dead: true };
}

/** Live reader: the shared loop-liveness probe ⊕ liaison-map deputy / up. */
export function liveOwnerLiveness(stateRoot: string, now: Date): OwnerLiveness {
  const { loopBodyLive } = require('../mail-door/loop-liveness.js') as typeof import('../mail-door/loop-liveness.js');
  const { loopAgentIdOf } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
  const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const probe = loopBodyLive({ stateRoot, now: () => now });
  const map = loadLiaisonMap();
  return {
    live: a => (loopAgentIdOf(a) ? probe(a) : 'not-a-loop'),
    deputy: a => map?.actors.get(a)?.deputy ?? null,
    up: a => map?.actors.get(a)?.up ?? null,
  };
}
