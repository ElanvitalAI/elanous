// GOAL-ELAN-TRAIN-MANAGER-CLEAR-48894-8BF8744FF7C8-PROOF — the BRD split scenario pins its three scene IDs, and the train takes only the
// repaired head of the open PR once, even when the mission is placed again after its first capsule failed on head 8bf8744ff7c8.
// Real doors: the HOT-FILE-SPLIT scenario (runElanSimFile over the brd card scenes) and createGreenIntake over a file queue.
// Fakes: PR facts (open, not draft) · synthetic pregate receipts inside this run's universe. No ssh · no gh · no live LLM.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { defaultScenes } from '../../elan-sim/run.js';
import { brdSplitScene, simWorldScenarios as brd } from './HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76.js';
import type { SimWorldScenario } from '../types.js';

const PR = 48894;
const FAILED_HEAD = '8bf8744ff7c8a194f79cc39e4cbde5299cf5615d';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-48894-8BF8744FF7C8-PROOF',
  title: 'BRD split scenes are pinned by ID and the train takes the repaired open PR head once, never the failed 8bf8744ff7c8 head',
  async run(ctx) {
    // C1 · the repaired scenario is green on the shipped card.
    const result = await brd[0]!.run(ctx);
    if (!result.ok) return result;

    // The review finding: a substitute scene that passes and asserts its own row must turn the scenario red.
    const files = defaultScenes('brd');
    const target = files.findIndex((f) => f.endsWith('/BRD-DENY-LIST-CARD.yaml'));
    assert.ok(target >= 0, 'the brd card must declare BRD-DENY-LIST-CARD');
    const subDir = join(ctx.universeRoot, 'substitute'); mkdirSync(subDir, { recursive: true });
    const swapped = join(subDir, 'BRD-DENY-LIST-CARD-ALT.yaml');
    writeFileSync(swapped, readFileSync(files[target]!, 'utf8').replace(/^id: BRD-DENY-LIST-CARD$/mu, 'id: BRD-DENY-LIST-CARD-ALT'));
    const sub = await brdSplitScene(() => files.map((f, i) => (i === target ? swapped : f)))({ ...ctx, universeRoot: subDir });
    if (sub.ok) return { ok: false, reason: 'a substituted BRD scene must turn the split scenario red', diff: swapped };
    ctx.recorder.event('brd-substitute-red', { reason: sub.reason });

    // U1 / E1 · the PR is open; the first capsule's receipt on the failed head never boards, the repaired head boards exactly once.
    const head = 'd'.repeat(40);
    const current = { head, state: 'OPEN' as const, draft: false, roundCap: false };
    const dir = join(ctx.universeRoot, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(ctx.universeRoot, 'queue'));
    const admissions: unknown[] = [];
    const intake = createGreenIntake({
      dir, queue, ledgerFile: join(ctx.universeRoot, 'train.jsonl'),
      ledger: ({ event, why, receipt }) => {
        if (event === 'train.green-intake') admissions.push(receipt);
        ctx.recorder.event('train.intake', { event, why, receipt });
      },
      facts: async () => new Map([[PR, current]]), readCurrent: () => current,
    }, { cap: 2, windowMs: 60_000, tickMs: 1000 });

    writePregateReceipt(join(dir, `${PR}-${FAILED_HEAD.slice(0, 12)}-first`), { pr: PR, head: FAILED_HEAD, status: 'GATES_PASS_REVIEW_REQUIRED' });
    await intake.sweep();
    assert.deepEqual(admissions, [], 'the failed first-capsule head must not board');
    assert.equal(queue.snapshot().trim(), '');

    const receipt = `${PR}-${head.slice(0, 12)}-repaired`;
    writePregateReceipt(join(dir, receipt), { pr: PR, head, status: 'GATES_PASS_REVIEW_REQUIRED' });
    await intake.sweep();
    // placed again: the same green receipt is swept twice more — the queue stays pinned to one entry.
    await intake.sweep();
    await intake.sweep();
    assert.deepEqual(admissions, [receipt]);
    const lines = queue.snapshot().trim().split('\n').filter(Boolean);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, new RegExp(`^${PR}\\|.*head=${head.slice(0, 12)} receipt=${receipt} green=\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\dZ$`));   // greenMark: when the check ended
    return { ok: true };
  },
}];
