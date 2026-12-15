// JUDGE-RULE-NO-INJECTED-RESULT (OP 12-11 21:3x · HAND-30 #361470 · ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03 / #44729):
// a proof scene that assigns its measured KPI through a fake brain / port is no proof. The butler's sim-evidence gate
// (assessSimEvidence) reads each named scene's registered source under judging.yaml `sim_evidence.injected_result`.
//   C1  a registered scene that injects (`greens = 11` inside a door) is refused even with 5 green seeds × both engines;
//       a registered scene that computes its KPI from inputs, with the same receipts, is met.
//   U1  synthetic sources varied by seed: the injected one hits, the computed one does not.
//   E1  outside input (empty source · unknown scene · no policy tokens) → null with a reason line · state change 0.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assessSimEvidence, loadSimEvidencePolicy, sceneInjectedResultWhy, simSceneIndex, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { EMPTY_INJECTED_RESULT_POLICY, injectedResultHits, loadInjectedResultPolicy } from '../../../kit/requirement-judge/injected-result.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ID = 'JUDGE-RULE-NO-INJECTED-RESULT';
const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_FILE = join(REPO, 'graphs/policies/judging.yaml');
const INJECTING = { world: 'supervisors', scene: 'GOAL-ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-elan-gap-judge-butler-34a0288ccdc72b03-proof.ts' };
const COMPUTING = { world: 'judge', scene: 'JUDGE-EVIDENCE-CMD-MISSING-GATE' };
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff).slice(0, 2000) });
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

function greenReceipts(pr: number, head: string, world: string, scene: string, seeds: number, engines: readonly string[]): SimSummaryIn[] {
  return Array.from({ length: seeds }, (_, i) => i + 1).map(seed => ({
    runId: `${pr}-${head.slice(0, 12)}-s${seed}-${scene}`,
    summary: { scenarios: engines.map(engine => ({ world, scenario: scene, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) },
  })) as never;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Judge refuses a proof scene that injects its measured KPI through a fake port; a computed scene with the same receipts is met',
  async run(ctx) {
    const policyBefore = sha(POLICY_FILE);
    const simPolicy = loadSimEvidencePolicy();
    const rule = loadInjectedResultPolicy();
    if (!rule.kpiTokens.length) return fail('policy-missing', 'judging.yaml sim_evidence.injected_result.kpi_tokens is empty');
    const index = simSceneIndex();
    if (index.get(INJECTING.scene) !== INJECTING.world || index.get(COMPUTING.scene) !== COMPUTING.world) return fail('scenes-not-registered', [...index.entries()].length);

    // C1 — the real butler gate over real registered scene sources, each with full green receipts on the same PR head.
    const pr = 44_000 + ctx.seed;
    const head = createHash('sha1').update(`${ID}-${ctx.seed}`).digest('hex');
    const judge = (ref: { world: string; scene: string }, requiredScenes?: string[]) => assessSimEvidence(
      { cellId: ID, criterion: '', e4Line: null, prs: [{ pr, head, scenes: [ref.scene] }], requiredScenes },
      // the scene module at the receipt head = this checkout's file (the fixture head stands for it) · the gate reads only through this port
      { summaries: greenReceipts(pr, head, ref.world, ref.scene, simPolicy.minSeeds, simPolicy.engines), index, policy: simPolicy,
        sourceAt: (at, path) => (at === head ? readFileSync(join(REPO, path), 'utf8') : null) },
    );
    const injected = judge(INJECTING);
    const computed = judge(COMPUTING);
    ctx.recorder.event('judge:assessed', { injected, computed });
    if (injected.need !== 'missing') return fail('injected-scene-accepted', injected);
    if (!injected.why.includes(ID) || !injected.why.includes(`${INJECTING.module}:`)) return fail('injected-why-unnamed', injected.why);
    if (computed.need !== 'met') return fail('computed-scene-refused', computed);
    const contractInjected = judge(INJECTING, [`${INJECTING.world}/${INJECTING.scene}`]);
    const contractComputed = judge(COMPUTING, [`${COMPUTING.world}/${COMPUTING.scene}`]);
    if (contractInjected.need !== 'missing' || !contractInjected.why.includes('JUDGE-RULE-NO-INJECTED-RESULT')) {
      return fail('contract-injected-scene-accepted', contractInjected);
    }
    if (contractComputed.need !== 'met') return fail('contract-computed-scene-refused', contractComputed);
    const hits = injectedResultHits(readFileSync(join(REPO, INJECTING.module), 'utf8'), rule);
    if (!hits.length || !hits.slice(0, rule.maxHits ?? hits.length).every(h => injected.why.includes(`:${h.line} `))) return fail('hits-not-in-why', { hits, why: injected.why });
    // this scene's own source computes everything it measures
    if (injectedResultHits(readFileSync(join(REPO, 'src/ux-sim/sim-world/judge/judge-rule-no-injected-result.ts'), 'utf8'), rule).length) return fail('self-injects', ID);

    // U1 — synthetic scene sources varied by seed through the same detector.
    const token = rule.kpiTokens[ctx.seed % rule.kpiTokens.length]!;
    const start = ctx.seed; const injectedValue = ctx.seed + 10;
    const injectedSrc = [`let ${token} = ${start};`, `const doors = { lift: () => { ${token} = ${injectedValue}; return true; } };`, `if (${token} === ${injectedValue}) ok();`].join('\n');
    const computedSrc = [`let ${token} = ${start};`, `const doors = { lift: () => { ${token} = signed.filter(s => s.ok).length; return true; } };`, `if (${token} >= ${injectedValue}) ok();`, `const note = '${token} = ${injectedValue}';`].join('\n');
    const u1Hit = injectedResultHits(injectedSrc, rule);
    const u1Clean = injectedResultHits(computedSrc, rule);
    ctx.recorder.event('detector:synthetic', { token, u1Hit, u1Clean });
    if (u1Hit.length !== 1 || u1Hit[0]!.line !== 2 || u1Hit[0]!.token !== token) return fail('u1-injected-missed', u1Hit);
    if (u1Clean.length) return fail('u1-computed-flagged', u1Clean);

    // E1 — outside input: refusal reason line, no state change.
    const e1 = {
      emptySource: injectedResultHits('', rule).length,
      noPolicy: injectedResultHits(injectedSrc, EMPTY_INJECTED_RESULT_POLICY).length,
      unknownScene: sceneInjectedResultWhy(INJECTING.world, `NO-SUCH-SCENE-${ctx.seed}`, rule),
      noWorld: sceneInjectedResultWhy(undefined, INJECTING.scene, rule),
    };
    ctx.recorder.event('edge:outside', e1);
    if (e1.emptySource || e1.noPolicy || e1.unknownScene !== null || e1.noWorld !== null) return fail('e1-not-pinned', e1);
    if (sha(POLICY_FILE) !== policyBefore) return fail('e1-state-changed', 'judging.yaml mutated');
    return { ok: true };
  },
}];
