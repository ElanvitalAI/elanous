// JUDGE-RECEIPT-HEAD-FETCH (0.4.18 P0) — a bundle cell's scenes are judged and requested at the PR head that carries them.
//
// S: 12-17 judge-butler cases: WIN-NATIVE-EDGES-1215 refused 17× «Scene WIN-NATIVE-EDGES-1215-BUNDLE: … at receipt head
//    e98755681e91 (PR #46701) is unreadable — fetch the PR head and judge again». The head WAS in repo.git; its tree had no
//    BUNDLE/CLI/RUNNERS module — those landed in #46700 (head 60a1e1af656b). The butler had requested the three scenes at #46701
//    (the cell's first PR head · rc 1 · nothing measured) and read their source there, forever.
// C: sim-evidence-assessment bound every named scene to `first` (the first cited PR with a head) for its run request and its
//    source-check fallback, and counted any receipt bound to any cited PR.
// Q: does a cell citing several PRs get each scene judged at the PR whose own change carries it — and does a head that cannot be
//    fetched stay infrastructure, not a refusal?
// A: this scene drives the REAL kit function the butler calls (assessSimEvidence ⊕ sceneInjectedResultWhy · registered desktop
//    scenes WIN-NATIVE-EDGES-1215-BUNDLE / -UPDATE · shipped judging.yaml policy):
//    C1 replay — PR A (own files: the BUNDLE module) ⊕ PR B (own files: the UPDATE module) · BUNDLE runs bound to B's head (rc 1)
//       · the source reader has no BUNDLE module at B's head → no «unreadable» refusal · the off-home receipts set aside (named) ·
//       the run request goes to A's head with BUNDLE only.
//    C2 the requested runs pass at A's head → the scene is met (the cell's sim gap closes).
//    C3 (r1 m1) B's head inherits the BUNDLE module and B's runs fail → a regression gap (A's pass never hides it) · C4 no reader
//       → nothing set aside · C5 (r1c m1) B's reader fails (read error ≠ confirmed absence) → B kept → not met.
//    E1 A's head cannot be fetched (SceneHeadUnavailable) → `infra` (measured nothing) · never the cell's refusal.
//
// 세 얼굴: 관측 = the refusal line names set-aside receipts («장면 없는 head 영수 N 제외 (#B · 장면은 #A)») ⊕ `runs.pr` / 판단 근거 =
//          PrFacts.files ∋ the scene's registered module / 수복과 인계 = the run request at the homing head (the butler's own sim
//          run) · a head fetch failure → the existing infra retry / card. No shadow mode.
import { assessSimEvidence, loadSimEvidencePolicy, SceneHeadUnavailable, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const SCENE = 'JUDGE-RECEIPT-HEAD-FETCH';
const BUNDLE = 'WIN-NATIVE-EDGES-1215-BUNDLE';
const UPDATE = 'WIN-NATIVE-EDGES-1215-UPDATE';
const MOD = { [BUNDLE]: 'src/ux-sim/sim-world/desktop/win-native-edges-1215-bundle.ts', [UPDATE]: 'src/ux-sim/sim-world/desktop/win-native-edges-1215-update.ts' } as const;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const head = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'judge-butler: a bundle cell\'s scene is judged and requested at the cited PR whose own change carries it (no «unreadable» refusal at a head without the scene) · an unfetchable head is infra, not a refusal',
  async run(ctx) {
    const policy = loadSimEvidencePolicy();
    const prA = 46700 + ctx.seed * 10; const prB = prA + 1;
    const hA = head(ctx.seed * 2 + 1); const hB = head(ctx.seed * 2 + 2);
    const seeds = Array.from({ length: policy.minSeeds }, (_, i) => i + 1);
    const runs = (pr: number, h: string, scene: string, verdict: string): SimSummaryIn[] => seeds.map(seed => ({
      runId: `${pr}-${h.slice(0, 12)}-s${seed}-${scene}`,
      summary: { scenarios: policy.engines.map(engine => ({ world: 'desktop', scenario: scene, engine, seed, expected: 'green', actual: verdict === 'pass' ? 'pass' : 'fail', verdict, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) },
    })) as never;
    const input = {
      cellId: `WIN-NATIVE-EDGES-SIM-${ctx.seed}`, criterion: `장면 ${BUNDLE} · ${UPDATE} seed 1~${policy.minSeeds} × legacy/graph`, e4Line: null,
      prs: [
        // the live order: the PR cited first in the evidence is B (#46701) — `first` used to pick it for every scene
        { pr: prB, head: hB, files: [MOD[UPDATE], `${MOD[UPDATE].replace('.ts', '.sim.test.ts')}`] },
        { pr: prA, head: hA, files: [MOD[BUNDLE], `${MOD[BUNDLE].replace('.ts', '.sim.test.ts')}`] },
      ],
    };
    const tree = new Map<string, string>([[`${hA}:${MOD[BUNDLE]}`, 'export const scene = 1;'], [`${hB}:${MOD[UPDATE]}`, 'export const scene = 2;']]);
    const sourceAt = (h: string, path: string): string | null => tree.get(`${h}:${path}`) ?? null;

    // C1 — BUNDLE ran (rc 1) at B's head · UPDATE passed at B's head
    let summaries: SimSummaryIn[] = [...runs(prB, hB, BUNDLE, 'fail'), ...runs(prB, hB, UPDATE, 'pass')];
    const c1 = assessSimEvidence(input, { summaries, sourceAt });
    const c1Obs = c1.need === 'missing'
      ? { need: c1.need, unreadable: c1.why.includes('unreadable'), setAside: c1.why.includes(`장면 없는 head 영수 ${policy.minSeeds * policy.engines.length} 제외(#${prB}`), runsPr: c1.runs?.pr ?? null, runsScenes: (c1.runs?.scenes ?? []).map(s => s.scene), infra: !!c1.infra }
      : { need: c1.need };
    ctx.recorder.event('judge-receipt-head.c1', c1Obs);
    if (JSON.stringify(c1Obs) !== JSON.stringify({ need: 'missing', unreadable: false, setAside: true, runsPr: prA, runsScenes: [BUNDLE], infra: false })) return fail('c1-scene-homed-at-its-pr', JSON.stringify({ c1Obs, why: c1.need === 'missing' ? c1.why : '' }));

    // C2 — the requested runs pass at A's head → met
    summaries = [...summaries, ...runs(prA, hA, BUNDLE, 'pass')];
    const c2 = assessSimEvidence(input, { summaries, sourceAt });
    ctx.recorder.event('judge-receipt-head.c2', { need: c2.need });
    if (c2.need !== 'met') return fail('c2-met-at-home-head', JSON.stringify(c2));

    // C3 (r1 m1) — B's head INHERITS the BUNDLE module and B's BUNDLE runs fail → a regression gap, never hidden by A's pass
    const inherit = (h: string, path: string): string | null => (h === hB && path === MOD[BUNDLE] ? 'export const scene = 1;' : sourceAt(h, path));
    const c3 = assessSimEvidence(input, { summaries, sourceAt: inherit });
    const c3Obs = c3.need === 'missing' ? { need: c3.need, regression: c3.why.includes(`장면 ${BUNDLE} regression`), setAside: c3.why.includes('장면 없는 head 영수') } : { need: c3.need };
    ctx.recorder.event('judge-receipt-head.c3-inherited-red', c3Obs);
    if (JSON.stringify(c3Obs) !== JSON.stringify({ need: 'missing', regression: true, setAside: false })) return fail('c3-inherited-red-stays-gap', JSON.stringify({ c3Obs, why: c3.need === 'missing' ? c3.why : '' }));
    // C4 — no source reader → nothing is set aside (B's red stays a gap)
    const c4 = assessSimEvidence(input, { summaries });
    ctx.recorder.event('judge-receipt-head.c4-no-reader', { need: c4.need });
    if (c4.need === 'met') return fail('c4-no-reader-sets-nothing-aside', JSON.stringify(c4));

    // C5 (r1c m1) — B's reader FAILS (a read error, not a confirmed absence) while A passes → B's receipts are kept → not met
    const c5 = assessSimEvidence(input, { summaries, sourceAt: (h, path) => { if (h === hB) throw new Error('git cat-file timeout'); return sourceAt(h, path); } });
    const c5Obs = c5.need === 'missing' ? { need: c5.need, setAside: c5.why.includes('장면 없는 head 영수') } : { need: c5.need };
    ctx.recorder.event('judge-receipt-head.c5-read-error-not-absent', c5Obs);
    if (JSON.stringify(c5Obs) !== JSON.stringify({ need: 'missing', setAside: false })) return fail('c5-read-error-is-not-absence', JSON.stringify({ c5Obs, why: c5.need === 'missing' ? c5.why : '' }));

    // E1 — A's head cannot be fetched → infra, not a refusal
    const e1 = assessSimEvidence(input, { summaries, sourceAt: (h, path, pr) => { if (h === hA) throw new SceneHeadUnavailable(h, pr, 'fetch rc 128'); return sourceAt(h, path); } });
    const e1Obs = e1.need === 'missing' ? { need: e1.need, infra: e1.infra?.scenes ?? null, unreadable: e1.why.includes('unreadable') } : { need: e1.need };
    ctx.recorder.event('judge-receipt-head.e1', e1Obs);
    if (JSON.stringify(e1Obs) !== JSON.stringify({ need: 'missing', infra: [BUNDLE], unreadable: false })) return fail('e1-fetch-failure-is-infra', JSON.stringify({ e1Obs, why: e1.need === 'missing' ? e1.why : '' }));
    return { ok: true };
  },
}];
