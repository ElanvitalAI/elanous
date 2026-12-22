import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { createScreenLedger, screenLedgerPolicy } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const goal = 'GOAL-RTCU-SCREEN-RECORD-STORAGE-RETENTION-PROOF';
const cases = [
  ['', 'A new recipe retires a prior recording once and preserves its thumbnail'],
  ['-WRITER', 'Fresh and uncommitted frames survive alongside an expired frame'],
  ['-DAMAGED', 'A damaged run and an invalid frame reference cannot redirect or block cleanup'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([suffix, title]) => ({
  id: goal + suffix, title,
  async run(ctx) {
    const ledgerRoot = join(ctx.universeRoot, 'screen-ledger');
    const dir = join(ledgerRoot, 'previous');
    const { retentionMs } = screenLedgerPolicy;
    let clock = Date.now() - retentionMs;
    const ledger = createScreenLedger({ dir, now: () => clock });
    const input = { frame: { app: 'Fixture', width: 1, height: 1, regions: [], pixels: new Uint8Array(4) },
      line: 'click', reason: 'record', result: 'done' } as const;
    const expired = ledger.append(input);
    const fresh = join(dir, 'frames/000002.rgba');
    const pending = join(dir, 'frames/000003.rgba');
    const sentinel = join(ledgerRoot, 'keep');
    if (suffix === '-WRITER') {
      clock = Date.now();
      ledger.append(input);
      writeFileSync(pending, 'in progress');
    }
    if (suffix === '-DAMAGED') {
      mkdirSync(join(ledgerRoot, 'broken/frames'), { recursive: true });
      writeFileSync(join(ledgerRoot, 'broken/frames/000001.rgba'), 'unverified');
      writeFileSync(join(ledgerRoot, 'broken/ledger.jsonl'), '{');
      writeFileSync(sentinel, 'private');
      appendFileSync(join(dir, 'ledger.jsonl'), JSON.stringify({ ...expired, seq: 2, frameFile: '../keep' }) + '\n');
    }
    const before = ledger.rows();
    const run = (runId: string) => browserBridgeAction({ async agentAction(_action, { selector }) { return { clicked: selector }; } },
      'recipe', { runId, recipe: JSON.stringify({ name: 'inspect', questions: { ready: { type: 'noul' } },
        steps: [{ layer: 'dom', target: { 'data-el': 'open' } }] }) }, { ledgerRoot });
    const result = await run('next');
    assert.equal(result.outcome, 'done');
    if (existsSync(join(dir, expired.frameFile!))) return simWorldFailure('Expired raw frame survived recipe startup');
    assert(existsSync(join(dir, expired.thumb!)));
    assert.deepEqual(ledger.rows(), before);
    const failedRuns = suffix === '-DAMAGED' ? 1 : 0;
    assert.deepEqual(result.retention, { retentionMs, deleted: 1, failedRuns });
    assert.deepEqual((await run('again')).retention, { retentionMs, deleted: 0, failedRuns });
    if (suffix === '-WRITER') {
      assert(existsSync(fresh));
      assert.equal(readFileSync(pending, 'utf8'), 'in progress');
    }
    if (suffix === '-DAMAGED') {
      assert.equal(readFileSync(sentinel, 'utf8'), 'private');
      assert(existsSync(join(ledgerRoot, 'broken/frames/000001.rgba')));
    }
    ctx.recorder.event('screen.retention', { deleted: 1, failedRuns });
    return { ok: true };
  },
}));
