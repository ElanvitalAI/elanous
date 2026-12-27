// JUDGE-DOOR-BLOCK-REPEAT (0.4.18 P0) — the judge butler's door holds an unchanged refusal; only a real input change re-judges.
//
// S: 12-17 live (judge-butler cases.jsonl · 6 h): 605 `door-block` cases on 77 cells · greens 0/h. WIN-NATIVE-EDGES-1215 was
//    blocked 14× for the same «시뮬 영수 미충족» under 11 different fingerprints. The refusal-cache rows of the same ticks name the
//    moving part: 392 of 629 re-blocks changed only the `contract` part = the butler's install commit (`view.build` · every rail
//    update), the rest a re-written evidence text or a fact read flagged `carried`. And an unchanged door held only 60 min
//    (e4_retry_min), so even a still cell was judged again 6× per 6 h.
// C: the door fingerprint (src/kit/judge-door doorFingerprint) and the refusal-cache key hashed the build and the raw evidence
//    text; the hold was the self-run retry window.
// Q: does a cell whose judgment inputs stand still stay at the door across rail updates, re-read facts and re-written evidence —
//    and does a real new input still re-judge at once?
// A: this scene replays the live shape through the REAL runTick under the SHIPPED agent.yaml policies:
//    C1 replay — 14 ticks · 25 min apart (≈ 5.8 h · the WIN-NATIVE-EDGES-1215 run): every tick a new butler build (rail update),
//       facts alternately `carried`, the evidence lines re-written in another order / duplicated → 2 door-blocks under ONE
//       fingerprint (was 14 under 14): the first judgment ⊕ the one ceiling re-judgment (door_hold_min = refusal age 180).
//    E1 real change — a new receipt line in the evidence → judged again at once (a 2nd door-block · a new fingerprint).
//    E2 build only — the next tick with only a new build → held at the door (doorHeld · no new case).
//
// 세 얼굴: 관측 = door-block cases per cell (the KPI «door-block per cell per 6 h ≤ 2») ⊕ TickReport.doorHeld / 판단 근거 = the
//          fingerprint over judgment inputs only (status · title · evidence line set · criterion · contract · PR facts without
//          read bookkeeping · rules version) / 수복과 인계 = the hold ceiling (agent.yaml door_hold_min) still re-judges a fix
//          outside the tracked inputs · the refusal's owner request was sent once on the first judgment. No shadow mode.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { PrCellBinding } from '../../../land-graph/cell-link.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const shippedPolicies = (): Readonly<Record<string, number>> =>
  lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
const SCENE = 'JUDGE-DOOR-BLOCK-REPEAT';
const SM = 'SM-GH-MIRROR-STALE-FALLBACK';
const T0 = Date.parse('2026-12-16T21:14:21.000Z'); // the first WIN-NATIVE-EDGES-1215 door-block of 12-17 (06:14 KST)
const TICK_MIN = 25;
const TICKS = 14;
const head = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function world(root: string, seed: number) {
  mkdirSync(root, { recursive: true });
  const id = `WIN-NATIVE-EDGES-SIM-${seed}`;
  const pr = 46700 + seed;
  const h = head(seed + 7);
  const receipt = `PR #${pr} MERGED head=${h.slice(0, 12)} PREGATE-GREEN/${pr}-${h.slice(0, 12)}-msb1`;
  const note = `[OP win-native 12-15 23:06] 장면 묶음 착지 #${pr}`;
  const cells = new Map<string, CellIn>([[id, {
    id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `${note}\n${receipt}`,
    doneCriterion: `장면 ${SM} seed 1~5 × legacy/graph`, updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01',
  }]]);
  const fact: PrFacts = { pr, merged: true, landedHead: h, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: declares(id),
    receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-msb1`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } };
  let facts = new Map<number, PrFacts>([[pr, fact]]);
  const memory = fileMemory(root);
  let nowMs = T0; let build = 'rail-0';
  const ports = (): ButlerPorts => ({
    memory, merged: new Set([pr]),
    sign(cid, evidence, expected, attribution) {
      const c = cells.get(cid)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(cid, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: cid => cells.get(cid) ?? null,
    freshFacts: c => new Map([...facts].filter(([n]) => (c.evidence ?? '').includes(`#${n}`))),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    simSummaries: () => [],
    simSourceAt: (_head, path) => readFileSync(resolve(REPO, path), 'utf8'),
  });
  const view = (): ButlerView => ({ now: new Date(nowMs), version: '0.4.18', build, cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] });
  const blocks = (): Array<{ at: string; fp: string }> =>
    (existsSync(join(memory.root, 'cases.jsonl')) ? readFileSync(join(memory.root, 'cases.jsonl'), 'utf8') : '').split('\n').filter(Boolean)
      .map(l => JSON.parse(l) as { kind: string; subject: string; at: string; refs?: string[] })
      .filter(c => c.kind === 'door-block' && c.subject === id)
      .map(c => ({ at: c.at, fp: (c.refs ?? []).find(r => r.startsWith('fp:')) ?? '' }));
  return {
    id, blocks,
    tick: (policies: Readonly<Record<string, number>>): Promise<TickReport> => withPolicies(policies, () => runTick(view(), ports())),
    /** The noise between two ticks of the live run: a rail update (new build) · a fact re-read (`carried` flips) · the evidence
     *  re-written with the same lines (order / a duplicate line) — none of it is a judgment input. */
    churn(t: number) {
      nowMs += TICK_MIN * 60_000; build = `rail-${t + 1}`;
      facts = new Map([[pr, t % 2 === 0 ? { ...fact, carried: true as const } : fact]]);
      const c = cells.get(id)!;
      cells.set(id, { ...c, evidence: t % 3 === 0 ? `${receipt}\n${note}` : t % 3 === 1 ? `${note}\n${receipt}\n${receipt}` : `${note}\n${receipt}`, updatedBy: 'JUDGE-BUTLER' });
    },
    /** A real input: a new receipt line (the butler's own sim receipt for another scene of the PR). */
    newReceipt() {
      nowMs += TICK_MIN * 60_000; build = `rail-new-${nowMs}`;
      const c = cells.get(id)!;
      cells.set(id, { ...c, evidence: `${c.evidence}\nE4 sim receipt — sim-scene-${seed}/1 · 칸 ${id} · pr=${pr} · head=${h} · desktop/${id}-UPDATE · rc 0`, updatedBy: 'JUDGE-BUTLER' });
    },
    buildOnly() { nowMs += TICK_MIN * 60_000; build = `rail-only-${nowMs}`; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'judge-butler: a refusal whose judgment inputs stand still stays at the door across rail updates / re-read facts / re-written evidence (14 ticks → 2 door-blocks, one fingerprint · was 14) · a new receipt re-judges at once · a build-only change does not',
  async run(ctx) {
    const policies = shippedPolicies();
    const holdMin = policies.door_hold_min;
    const ageMin = policies.refusal_cache_max_age_min;
    if (!(typeof holdMin === 'number' && holdMin >= 180 && holdMin === ageMin)) {
      return fail('door-hold-policy', `agent.yaml door_hold_min must be ≥ 180 (≤ 2 judgments / 6 h) and equal refusal_cache_max_age_min: ${String(holdMin)} / ${String(ageMin)}`);
    }
    const want = Math.ceil((TICKS * TICK_MIN) / holdMin); // the ceiling re-judges once per hold window — nothing else
    const w = world(join(ctx.universeRoot, `door-repeat-s${ctx.seed}`), ctx.seed);
    // C1 — the replay
    const reports: TickReport[] = [];
    for (let t = 0; t < TICKS; t++) { reports.push(await w.tick(policies)); w.churn(t); }
    const replay = w.blocks();
    ctx.recorder.event('judge-door-block-repeat.replay', { ticks: TICKS, tickMin: TICK_MIN, doorBlocks: replay.length, fingerprints: new Set(replay.map(b => b.fp)).size });
    if (replay.length !== want || want > 2 || new Set(replay.map(b => b.fp)).size !== 1) return fail('replay-door-blocks', JSON.stringify({ want, got: replay.length, fps: replay.map(b => b.fp) }));
    // E1 — a real new receipt line → judged again at once, under a new fingerprint
    w.newReceipt();
    const e1 = await w.tick(policies);
    const afterE1 = w.blocks();
    const e1Obs = { doorBlocked: (e1.doorBlocked ?? []).map(d => d.cell), blocks: afterE1.length - replay.length, newFp: afterE1.at(-1)!.fp !== replay[0]!.fp };
    ctx.recorder.event('judge-door-block-repeat.e1-new-receipt', e1Obs);
    if (JSON.stringify(e1Obs) !== JSON.stringify({ doorBlocked: [w.id], blocks: 1, newFp: true })) return fail('e1-real-change-rejudge', JSON.stringify(e1Obs));
    // E2 — a build-only change (rail update) → held at the door, no new case
    w.buildOnly();
    const e2 = await w.tick(policies);
    const e2Obs = { doorBlocked: (e2.doorBlocked ?? []).map(d => d.cell), blocks: w.blocks().length - afterE1.length,
      heldOrCarried: (e2.doorHeld ?? []).some(d => d.cell === w.id) || e2.signRefused.some(s => s.cell === w.id) };
    ctx.recorder.event('judge-door-block-repeat.e2-build-only', e2Obs);
    if (JSON.stringify(e2Obs) !== JSON.stringify({ doorBlocked: [], blocks: 0, heldOrCarried: true })) return fail('e2-build-only-held', JSON.stringify(e2Obs));
    return { ok: true };
  },
}];
