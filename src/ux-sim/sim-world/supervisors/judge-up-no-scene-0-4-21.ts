// The producer is the real mail pack and kernel; the judge still checks its source and receipts.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { refusalCode } from '../../../kit/judge-standards/sign-orders.js';
import { assessSimEvidence, loadSimEvidencePolicy, readSimSummaries } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scene = 'RX-SUB-NO-DOOR-STRUCT-CARD';
const worlds = resolve(import.meta.dir, '../../worlds');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-NO-SCENE-0-4-21',
  title: 'Doorless RX receipts prevent a no-scene refusal',
  async run(ctx) {
    const head = 'ab'.repeat(20);
    const input = { cellId: scene, criterion: `${scene} sim`, e4Line: null,
      requiredScenes: ['mail/RX-SUB-NO-DOOR-STRUCT-CARD'], prs: [{ pr: 40721, head }] };
    const policy = { ...loadSimEvidencePolicy(), roots: [ctx.universeRoot] };
    // The historical missing scene is a missing source at the cited head, not a passing receipt.
    const before = assessSimEvidence(input, { summaries: [], policy, sourceAt: () => null });
    if (before.need !== 'missing' || refusalCode(loadJudgeStandards().signRefusal, before.why) !== 'no-scene')
      return simWorldFailure(JSON.stringify(before), 'Expected the no-scene refusal for absent RX scene');

    for (let seed = 1; seed <= 5; seed++) {
      const result = await runSimWorlds({ worldId: 'mail', stateRoot: ctx.universeRoot,
        runId: `40721-abababababab-s${seed}-${scene}`, seed, engine: 'both', only: scene,
        isolate: 'inline', packRoot: worlds, expectFile: join(worlds, 'sim-world-expect.json'), expectBaseFile: null });
      if (result.scenarios.length !== 2 || result.scenarios.some(r => r.actual !== 'pass' || r.verdict !== 'pass'))
        return simWorldFailure(JSON.stringify(result.scenarios), 'RX producer must emit passing receipts for both engines');
    }
    const summaries = readSimSummaries(policy);
    const sourceAt = (_head: string, path: string) => {
      try { return readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'); } catch { return null; }
    };
    const after = assessSimEvidence(input, { summaries, policy, sourceAt });
    if (after.need !== 'met' || after.note !== 'sim RX-SUB-NO-DOOR-STRUCT-CARD 시드 5·graph+legacy·regression 0')
      return simWorldFailure(JSON.stringify(after), 'Judge must accept the real producer receipts');
    const unreadable = assessSimEvidence(input, { summaries, policy, sourceAt: () => null });
    if (unreadable.need !== 'missing') return simWorldFailure(JSON.stringify(unreadable), 'Missing source must still prevent signing');
    ctx.recorder.event('rx-judge', { before, after, unreadable });
    return { ok: true };
  },
}];
