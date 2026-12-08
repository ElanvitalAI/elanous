// CONTRACT-SIM-EDGE-UNIVERSE — goal-contract@1 requires a sim device, an edges scene and a universe+synthetic-event scene
// (GOAL-CONTRACT §3a). The lint refuses a goal missing any of the three with a drafted fix, drafts core C0 device build
// for a missing sim block, lets a docs-only goal pass on one link/map check scene, and judges the #43788 fake-actor and
// #43785 stub scenes invalid.
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintGoalDocument } from '../../../kit/goal-contract/sim-edge-lint.js';
import type { SimWorldScenario } from '../types.js';

const COMPLETE_CONTRACT = [
  'contract: goal-contract@1',
  'sim:',
  '  device: land',
  '  status: exists',
  'edges:',
  '  - id: E1',
  '    case: child stuck in a synchronous/native call past 2x budget',
  '    expect: pinned',
  '    proof: { kind: sim, ref: land/X-EDGE, status: new }',
  'universe:',
  '  - id: U1',
  '    universe: test',
  '    event: train.landed for the predecessor cell',
  '    proof: { kind: synthetic, ref: land/X-UNIVERSE, status: new }',
].join('\n');

const goalDoc = (contract: string): string => `# Goal\n\n## PROBLEM\nA goal.\n\n## CONTRACT\n\n\`\`\`yaml\n${contract}\n\`\`\`\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONTRACT-SIM-EDGE-UNIVERSE',
  title: 'goal-contract@1 requires a sim device, an edges scene and a universe+synthetic-event scene',
  async run(ctx) {
    // Fake goal documents live in this run's own universe; the lint path reads them back from disk.
    const goals = join(ctx.universeRoot, 'goals');
    mkdirSync(goals, { recursive: true });
    const writeGoal = (name: string, doc: string): string => {
      const file = join(goals, name);
      writeFileSync(file, doc);
      return readFileSync(file, 'utf8');
    };

    // ① A goal missing sim, edges and universe is refused with a drafted fix per block — the missing-sim fix drafts core C0 device build.
    const stripped = writeGoal('no-blocks.md', goalDoc('contract: goal-contract@1\ncore:\n  - id: C1\n    claim: a claim\n'));
    const refused = lintGoalDocument(stripped, ['src/worker/kill.ts']);
    strictEqual(refused.length, 3);
    deepStrictEqual(refused.map((f) => f.block).sort(), ['edges', 'sim', 'universe']);
    ok(refused.every((f) => f.level === 'refuse' && f.fix.length > 0));
    const simFinding = refused.find((f) => f.block === 'sim')!;
    ok(simFinding.draft.includes('C0'), 'missing sim must draft core C0');
    ok(simFinding.draft.includes('build the sim device'), 'missing sim must draft the device-build fix');
    ok(refused.every((f) => f.draft.length > 0), 'every refusal drafts its fix');

    // ② A complete contract (sim device · ≥ 1 edges scene · ≥ 1 universe scene covering a universe ⊕ a synthetic event) passes.
    const complete = writeGoal('complete.md', goalDoc(COMPLETE_CONTRACT));
    deepStrictEqual(lintGoalDocument(complete, ['src/worker/kill.ts']), []);

    // ③ A docs-only goal passes with exactly one link/map check scene standing in for the three blocks.
    const docsOnly = writeGoal('docs-only.md', goalDoc('docs_only:\n  scene: ops/LINK-MAP-CHECK\n'));
    deepStrictEqual(lintGoalDocument(docsOnly, ['docs/conductor/GOAL-CONTRACT.md']), []);
    // …and a docs-only goal without that scene is refused with a drafted fix.
    const docsOnlyBare = writeGoal('docs-only-bare.md', goalDoc('contract: goal-contract@1\n'));
    const docsRefused = lintGoalDocument(docsOnlyBare, ['docs/manual/x.md']);
    strictEqual(docsRefused.length, 1);
    strictEqual(docsRefused[0]!.block, 'docs-only');

    // ④ The #43788 fake-actor scene and the #43785 stub scene are judged invalid.
    const fakeActor = writeGoal('fake-actor.md', goalDoc(COMPLETE_CONTRACT.replace('ref: land/X-EDGE', 'ref: land/X-EDGE, driver: fake-actor')));
    const fakeFindings = lintGoalDocument(fakeActor, ['src/worker/kill.ts']);
    strictEqual(fakeFindings.length, 1);
    strictEqual(fakeFindings[0]!.rule, 'invalid-scene');
    strictEqual(fakeFindings[0]!.scene, 'land/X-EDGE');
    ok(fakeFindings[0]!.message.includes('fake actor'), '#43788 fake-actor scene is judged invalid');
    const stub = writeGoal('stub.md', goalDoc(COMPLETE_CONTRACT.replace('ref: land/X-UNIVERSE', 'ref: land/X-UNIVERSE, driver: stub')));
    const stubFindings = lintGoalDocument(stub, ['src/worker/kill.ts']);
    strictEqual(stubFindings.length, 1);
    strictEqual(stubFindings[0]!.rule, 'invalid-scene');
    strictEqual(stubFindings[0]!.scene, 'land/X-UNIVERSE');
    ok(stubFindings[0]!.message.includes('stubs'), '#43785 stub scene is judged invalid');

    ctx.recorder.event('goal-contract-mandatory-blocks', {
      refusedBlocks: refused.map((f) => f.block).sort(),
      completePass: true,
      docsOnlyPass: true,
      invalidScenes: [fakeFindings[0]!.scene, stubFindings[0]!.scene],
    });
    return { ok: true };
  },
}];
