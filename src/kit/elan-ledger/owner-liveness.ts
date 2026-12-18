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
  return resolveLiveOwnerBody(owner, l, o).legacy;
}

/** OWNER-BODY-RESOLVE: the Rx owner walk through THE canonical resolver (kit/owner-body resolveOwnerBody · breadth-first deputy ⊕ up —
 *  an acting `up` is found even when the `deputy` branch is dead). `exclude` = addresses the row may never name (the organ itself ·
 *  self_owned_rx) — r1e: the walk passes THROUGH an excluded node and only never returns it. `legacy` = the Rx row's owner ⊕ the
 *  «[책임 승계]» line (a dead chain keeps the original owner, dead: true) · `resolved` = the body that receives it (the stand-in
 *  when dead) — the row's resolved_body. */
export function resolveLiveOwnerBody(owner: string, l: OwnerLiveness, o: { readonly exclude?: readonly string[] } = {}):
  { legacy: { owner: string; why: string | null; dead?: true }; resolved: import('../owner-body/index.js').ResolvedOwnerBody } {
  const ob = require('../owner-body/index.js') as typeof import('../owner-body/index.js');
  const policy = ob.loadOwnerBodyPolicy();
  const excluded = new Set<string>((o.exclude ?? []).map(a => a.toUpperCase()));
  const start = owner.toUpperCase();
  // the reader already applied the canonical verdict (liveOwnerLiveness) — a seat is kept, a bodiless seat reads false
  const resolved = ob.resolveOwnerBody(start, ob.factsFromLiveness(l), { seatsWithoutBody: [], proxy: policy.proxy }, { exclude: [...excluded] });
  if (resolved.via === 'self') return { legacy: { owner: start, why: null }, resolved };
  // the notes read in visit order: «owner X silent → Y» where Y is the next address the walk visited
  const visited = resolved.path;
  const note = (a: string) => `owner ${a} ${excluded.has(a) ? 'excluded (the organ itself)' : 'silent'}`;
  const notes = visited.slice(0, -1).map((a, i) => `${note(a)} → ${visited[i + 1]}`);
  if (!resolved.proxy) return { legacy: { owner: resolved.resolved_body, why: notes.join(' · ') }, resolved };
  notes.push(`${note(visited.at(-1)!)} → no candidate`);
  return { legacy: { owner: start, why: `${notes.join(' · ')} · no live owner on the chain — kept ${start}`, dead: true }, resolved };
}

/** Live reader — OWNER-BODY-RESOLVE (0.4.20): «live» = the ONE body verdict of kit/owner-body (a loop whose body ACTS and ticked inside
 *  the shared loop-liveness window · or a seat) — an observe-only body (12-18 TC = tc-super-agent · elan-organ.observe: it ticks, it
 *  never acts on an Rx) is not live, so the row walks on to its deputy / up. 'not-a-loop' = a seat (kept) · a bodiless seat
 *  (owner-body.yaml seats_without_body) reads silent. `facts` may be injected (scenes) — the verdict is the canonical one. */
export function liveOwnerLiveness(stateRoot: string, now: Date, facts?: import('../owner-body/index.js').OwnerBodyFacts): OwnerLiveness {
  const ob = require('../owner-body/index.js') as typeof import('../owner-body/index.js');
  const policy = ob.loadOwnerBodyPolicy();
  const f = facts ?? ob.liveOwnerBodyFacts(stateRoot, now, policy);
  return {
    live: a => {
      if (f.act(a.toUpperCase()) === 'not-a-loop' && !policy.seatsWithoutBody.includes(a.toUpperCase())) return 'not-a-loop';
      return ob.bodyVerdictOf(a, f, policy).verdict === 'acting';
    },
    deputy: a => f.deputy(a),
    up: a => f.up(a),
  };
}
