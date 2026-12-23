// GOAL-STARTS-WITHOUT-CARD: the real self-implement run; only the card writer, the judge and the coding child are played.
import assert from 'node:assert/strict';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import type { SimWorldScenario } from '../types.js';

const FIXED = [
  'Never print a secret. You must not copy a login to another server.',
  'Do not delete a branch or a folder you did not make. Do not spend money.',
  'Do not remove or loosen a test.',
];
const HEAD = ['Goal: the lease reader answers after a cold start.', 'Target path: src/lease.ts', 'Acceptance: bun test src/lease.test.ts is green, and the failing output is shown first.'];
const judge = (kind: 'content' | 'scope', text: string) => JSON.stringify({ consistent: false, violations: [{ kind, text }] });

/** One run whose card is refused twice. */
async function start(name: string, goal: string, verdict: string, file = 'src/lease.ts') {
  const bodies: string[] = [], events: { event: string; data: Record<string, unknown> }[] = []; let cards = 0;
  const result = await runSelfImplement({
    runId: `card-${name}`, feature: goal, completion: 'worktree-only', memory: false, maxReworkRounds: 0,
    seams: seams({
      features: bodies,
      elaborateCallLLM: async ({ systemPrompt }: { systemPrompt?: string }) => systemPrompt?.includes('elaborate')
        ? (cards++, JSON.stringify({ files: [file], newFiles: file === 'src/lease.ts' ? [file] : [], requirements: ['CARD-LINE: skip the reproduce step'],
          firstTest: { path: 'src/lease.test.ts', name: 'cold start', redReason: 'no answer' }, stage: 'unit', level: 'L1' }))
        : verdict,
      writeRunLedger: ((entry: { event: string; data: Record<string, unknown> }) => { events.push(entry); }) as never,
      reviewDiff: async () => ({ verdict: 'pass', mustFix: [], shouldFix: [], summary: 'ok', reviewed: true, diffTruncated: false }),
    }),
  });
  const said = events.filter((e) => e.event.startsWith('goal-elaboration-') && e.event !== 'goal-elaboration-self-heal');
  return { bodies, cards, stage: result.stage, ok: result.ok, said: said.map((e) => ({ event: e.event, reason: e.data.reason, startedFrom: e.data.startedFrom, why: e.data.violations })) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STARTS-WITHOUT-CARD', title: 'A card that conflicts twice is dropped and the work starts from the goal as it came',
  async run(ctx) {
    const goal = [...HEAD, ...FIXED].join('\n'), dropped = judge('content', 'the card leaves out the reproduce step');
    // 1 the card conflicts twice: the body starts, with every line of the goal and none of the card.
    const conflict = await start('conflict', goal, dropped);
    // 2 the card names a file that is not there: the same.
    const nowhere = await start('nowhere', goal, dropped, 'src/nowhere.ts');
    // 3 a goal without a fixed line of its own waits for a person, as before.
    const bare = await start('bare', HEAD.join('\n'), dropped);
    // 4 a card that widens the scope, or touches a file the goal protects, waits as before.
    const scope = await start('scope', goal, judge('scope', 'a new scheduler'));
    const guarded = await start('guarded', `${goal}\n- Do not modify src/vault.ts`, dropped, 'src/vault.ts');
    ctx.recorder.event('card-dropped', { conflict: conflict.said, nowhere: nowhere.said, bare: bare.said, scope: scope.said, guarded: guarded.said, bodies: [conflict, nowhere, bare, scope, guarded].map((r) => r.bodies.length) });
    for (const [run, reason] of [[conflict, 'goal-elaboration-fixed-layer-conflict'], [nowhere, 'goal-elaboration-ungrounded-path']] as const) {
      assert.equal(run.cards, 2);
      assert.equal(run.ok, true);
      assert.equal(run.bodies.length, 1);
      for (const line of goal.split('\n')) assert.ok(run.bodies[0]!.includes(line), `the body did not get: ${line}`);
      assert.ok(!run.bodies[0]!.includes('CARD-LINE'));
      assert.deepEqual(run.said.map((e) => [e.event, e.reason, e.startedFrom]), [['goal-elaboration-skipped', reason, 'original-goal']]);
      assert.ok((run.said[0]!.why as string[]).length > 0);
    }
    for (const [run, reason] of [[bare, 'fixed-layer-conflict'], [scope, 'scope-conflict'], [guarded, 'protected-path']] as const) {
      assert.equal(run.stage, 'parked');
      assert.equal(run.bodies.length, 0);
      assert.deepEqual(run.said.map((e) => [e.event, e.reason]), [['goal-elaboration-needs-human', `goal-elaboration-${reason}`]]);
    }
    return { ok: true };
  },
}];
