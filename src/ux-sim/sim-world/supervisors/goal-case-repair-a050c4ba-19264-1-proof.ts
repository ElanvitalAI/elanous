import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { endAfterShip } from '../../../worker/capsule-ship-to-hq.js';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-A050C4BA-19264-1-PROOF',
  title: 'A budget abort keeps its diagnostic and no-change receipt',
  async run(ctx) {
    const policy = parseYaml(readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8')) as { autopsy: { no_change_answer_max_chars: number } };
    const limit = policy.autopsy.no_change_answer_max_chars;
    assert.ok(Number.isSafeInteger(limit) && limit > 0);
    const goal = 'CASE-REPAIR-A050C4BA-19264-1';
    const base = 'a'.repeat(40);
    const end = { state: 'blocked' as const, reason: 'terminal aborted (failed)', turns: 1, sessionId: 'run-b313a0bf-ed66-47c2-becc-4a711d02d302', reply: '' };
    const abort = 'implement-abort=tool-budget-no-change';
    const detail = `${abort} · distinctive graph diagnostic sk-abcdefghijklmnopqrstuvwxyz1234567890 ${'x'.repeat(limit + 1)}`;
    const result = withImplementAbort(end, detail, goal);
    const shipped = endAfterShip(result, { branch: null, head: null, line: 'nothing to ship', noChange: { goal, base } });
    const summary = childHarnessIncompleteSummary(shipped);
    assert.match(summary, /distinctive graph diagnostic/);
    assert.match(summary, /implement-abort=tool-budget-no-change/);
    assert.match(summary, /terminal aborted \(failed\) · turns 1 · session run-b313a0bf-ed66-47c2-becc-4a711d02d302/);
    assert.ok(summary.includes(`CAPSULE_NO_CHANGE CASE-REPAIR-A050C4BA-19264-1 base=${'a'.repeat(40)}`));
    assert.ok(!summary.includes('sk-abcdefghijklmnopqrstuvwxyz1234567890'));
    const diagnostic = result.reply.split('\n').find(line => line.startsWith('Implementation detail: '));
    assert.ok(diagnostic);
    assert.ok([...diagnostic.slice('Implementation detail: '.length)].length <= limit);
    const silent = endAfterShip(withImplementAbort(end, abort, goal), { branch: null, head: null, line: 'nothing to ship', noChange: { goal, base } });
    assert.match(childHarnessIncompleteSummary(silent), /no body answer\nCAPSULE_NO_CHANGE/);
    ctx.recorder.event('budget-abort-diagnostic', { classPreserved: true, receiptPreserved: true, redacted: true });
    return { ok: true };
  },
}];