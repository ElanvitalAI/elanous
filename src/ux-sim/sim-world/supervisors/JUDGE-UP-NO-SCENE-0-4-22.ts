// #48613 — replay the missing-reader refusal and judge the same receipts through the default checkout reader.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { refusalCode } from '../../../kit/judge-standards/sign-orders.js';
import { assessSimEvidence, loadSimEvidencePolicy, readSimSummaries, sceneInjectedResultWhy } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-NO-SCENE-0-4-22',
  title: 'A passing receipt for CELL-CORE-PROOF-AT-READY survives an omitted source reader',
  async run(ctx) {
    const head = 'ab'.repeat(20);
    const input = {
      cellId: 'CELL-CORE-PROOF-AT-READY', criterion: 'JB-CRIT-EMPTY green', e4Line: null,
      prs: [{ pr: 40700, head, scenes: [] }],
    };
    const policy = { ...loadSimEvidencePolicy(), roots: [ctx.universeRoot] };
    // A genuinely absent receipt is no-scene. Keep this control independent of the checkout fallback.
    const empty = assessSimEvidence(input, {
      summaries: readSimSummaries(policy),
      sourceAt: () => readFileSync(new URL('./judge-criterion.ts', import.meta.url), 'utf8'),
    });
    const code = empty.need === 'missing' && refusalCode(loadJudgeStandards().signRefusal, empty.why);
    ctx.recorder.event('judge.empty', { code, empty });
    if (code !== 'no-scene') return simWorldFailure(JSON.stringify(empty), 'Expected no-scene before receipt delivery');

    for (const seed of [1, 2, 3, 4, 5]) {
      const runId = `40700-abababababab-s${seed}-JB-CRIT-EMPTY`;
      const dir = join(ctx.universeRoot, 'sim-world', runId);
      mkdirSync(dir, { recursive: true });
      const scenarios = ['legacy', 'graph'].map(engine => ({
        world: 'supervisors', scenario: 'JB-CRIT-EMPTY', engine, seed, expected: 'green', actual: 'pass', verdict: 'pass',
        diffFirstLine: null, observedReason: null, dir, wallMs: 1,
      }));
      writeFileSync(join(dir, 'summary.json'), JSON.stringify({ runId, sourceHead: head, seed, scenarios }));
    }
    const summaries = readSimSummaries(policy);

    // Before #48613 the kit forwarded the receipt binding without a reader to the real source check.
    const before = assessSimEvidence(input, {
      summaries, injectedWhy: (world, scene, at) => sceneInjectedResultWhy(world, scene, undefined, at),
    });
    ctx.recorder.event('judge.no-reader', { before });
    if (before.need !== 'missing' || !before.why.includes('has no source reader')) {
      return simWorldFailure(JSON.stringify(before), 'Expected the original missing-reader refusal');
    }

    const fixed = assessSimEvidence(input, { summaries });
    ctx.recorder.event('judge.checkout', { fixed });
    if (fixed.need !== 'met' || fixed.note !== 'sim JB-CRIT-EMPTY 시드 5·graph+legacy·regression 0') {
      return simWorldFailure(JSON.stringify(fixed), 'Expected the checkout reader to accept five passing seeds');
    }

    const unreadable = assessSimEvidence(input, { summaries, sourceAt: () => null });
    ctx.recorder.event('judge.unreadable', { unreadable });
    if (unreadable.need !== 'missing' || !unreadable.why.includes('at receipt head abababababab (PR #40700) is unreadable')) {
      return simWorldFailure(JSON.stringify(unreadable), 'Expected an explicit unreadable head to block signing');
    }
    return { ok: true };
  },
}];
