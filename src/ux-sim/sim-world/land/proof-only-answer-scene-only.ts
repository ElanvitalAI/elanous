// ELAN-ASK-RUN-4CF45BB7-E910-4A2E-ABCE-8A49F89CFA23-1 — scene-only proof answer lands without a GitHub login
// The scene enters through the real proof-only gate and landing door. GitHub is outside this proof: the land callback is
// the only external seam, while the proof facts and both decisions are fixed literals.
import { readFileSync } from 'node:fs';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const CELL = 'ELAN-ASK-RUN-4CF45BB7-E910-4A2E-ABCE-8A49F89CFA23-1';
const PR = 4101;
const HEAD = '4101proofonlyanswer'.padEnd(40, 'a');
const FILES = [
  { path: 'src/ux-sim/worlds/packs/land/proof-only-answer-scene-only.yaml', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/land/proof-only-answer-scene-only.json', removed: '0' },
  { path: 'src/ux-sim/sim-world/land/proof-only-answer-scene-only.ts', removed: '0' },
] as const;
const EXPECTED_REFUSAL = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
const ANSWER = 'Changes: tests only — the scene is the proof answer and changes no product line.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROOF-ONLY-ANSWER-SCENE-ONLY',
  title: 'scene-only proof answer lands without a GitHub login',
  async run(ctx) {
    const facts: Omit<ProofFacts, 'body'> = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      names: [CELL],
      cells: [{ id: CELL, kind: 'code', owner: 'HQ' }],
    };
    const refused = proofOnly(FILES, { ...facts, body: `Cell: ${CELL}` });
    if (!refused || refused.reason !== EXPECTED_REFUSAL || refused.cell !== CELL) {
      return simWorldFailure(JSON.stringify(refused), 'the proof-only refusal must name this cell and the tests-only answer');
    }

    // Headquarters writes the supported tests-only declaration. No GitHub login or API is used by this scene.
    const accepted = proofOnly(FILES, { ...facts, body: `${CELL}\n${ANSWER}` });
    if (accepted !== null) return simWorldFailure(JSON.stringify(accepted), 'the headquarters tests-only answer must clear proofOnly');

    const calls: string[] = [];
    const land = (proof: ReturnType<typeof proofOnly>) => landOwned({
      ledger: () => {},
      systemSharePct: () => 100,
      unnamedKinds: () => [],
      landsLeft: () => 1,
      headVerdict: () => 'green',
      proofOnly: () => proof,
      land: async () => { calls.push('land'); return { landed: true, detail: 'merged' }; },
    }, { pr: PR, head: HEAD } as never, { checks: 'sim', head: HEAD } as never);

    const before = await land(refused);
    const after = await land(accepted);
    const expected = {
      before: { landed: false, detail: EXPECTED_REFUSAL },
      after: { landed: true, detail: 'merged' },
      calls: ['land'],
    };
    const actual = {
      before: { landed: before.landed, detail: before.detail },
      after: { landed: after.landed, detail: after.detail },
      calls,
    };
    ctx.recorder.event('proof-only-answer.landing', actual);
    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true }
      : simWorldFailure(JSON.stringify(actual), `expected ${JSON.stringify(expected)}`);
  },
}];
