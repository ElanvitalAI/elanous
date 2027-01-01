import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { submitFailure } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { packGoals } from '../../../kit/fleet-conductor/goal-text-store.js';
import { contractDocumentBlock, contractFromDocument } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-REOPENED-GOAL-NEW-CONTRACT',
  title: 'A reopened main repair receives its new contract',
  async run(ctx) {
    try {
      const run = async (name: string, kind: 'test' | 'loop', status: 'verified' | 'done') => {
        const root = join(ctx.universeRoot, name), dir = join(root, 'loop-agents', 'fleet-conductor');
        const id = kind === 'test' ? 'FU-MAIN-SIM-' + name : 'FU-RECOVERY-SIM-' + name;
        const line = kind === 'test' ? 'src/example.test.ts > new failure' : 'worker reports a new failure';
        const report = { kind, ref: line, goalId: id, by: 'SIM', done: 'New promise for this failure' };
        const first = await submitFailure(line, report, root, Date.parse('2026-12-30T00:00:00Z'), true);
        const ledger = readLedger({ dir }), goal = ledger.goals[id];
        assert.ok(goal?.contract, 'first dispatch writes a contract');
        goal.contract.core[0]!.claim = 'Old promise';
        goal.goal = goal.goal!.replace(/^## CONTRACT\s*\n\s*```ya?ml[^\n]*\n[\s\S]*?^```[ \t]*\r?$/mu, () => contractDocumentBlock(goal.contract!));
        goal.status = status;
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ ...ledger, goals: packGoals(dir, ledger.goals) }));
        // A prior green receipt is external history; the next report enters through the real inbox.
        if (status === 'done') appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...first, status: 'closed', closed: Date.parse('2026-12-30T00:00:30Z'), proof: 'test green receipt.jsonl' }) + '\n');
        const row = await submitFailure(line, report, root, Date.parse('2026-12-30T00:01:00Z'), true);
        assert.equal(row.error, undefined, 'dispatch has no error');
        if (status === 'done') assert.notEqual(row.id, first.id, 'a new failure follows the closed record');
        const saved = readLedger({ dir }).goals[id]!;
        const embedded = contractFromDocument(saved.goal!);
        assert.ok(embedded && 'value' in embedded, 'saved goal has a contract');
        assert.equal(embedded.value.core[0]?.claim, saved.contract?.core[0]?.claim, 'document and ledger agree');
        return saved.contract?.core[0]?.claim;
      };
      const prRun = async (name: string, head?: string) => {
        const root = join(ctx.universeRoot, name), dir = join(root, 'loop-agents', 'fleet-conductor');
        const report = { kind: 'pr' as const, ref: '42', goalId: 'LAND-REPAIR-42', cls: 'review-must-fix', by: 'SIM', head, evidence: 'review failed on this PR' };
        const first = await submitFailure('PR review failed', report, root, Date.parse('2026-12-30T00:00:00Z'), true);
        const ledger = readLedger({ dir }), goal = ledger.goals['LAND-REPAIR-42'];
        assert.ok(goal?.contract, 'first PR dispatch writes a contract');
        goal.contract.core[0]!.claim = 'Old PR promise';
        goal.goal = goal.goal!.replace(/^## CONTRACT\s*\n\s*```ya?ml[^\n]*\n[\s\S]*?^```[ \t]*\r?$/mu, () => contractDocumentBlock(goal.contract!));
        goal.status = 'verified';
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ ...ledger, goals: packGoals(dir, ledger.goals) }));
        appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...first, status: 'closed', closed: Date.parse('2026-12-30T00:00:30Z'), proof: 'review receipt.jsonl' }) + '\n');
        const row = await submitFailure('PR review failed', report, root, Date.parse('2026-12-30T00:01:00Z'));
        assert.equal(row.error, undefined, 'PR dispatch has no error');
        assert.notEqual(row.id, first.id, 'PR failure is reported again');
        const saved = readLedger({ dir }).goals['LAND-REPAIR-42']!;
        const embedded = contractFromDocument(saved.goal!);
        assert.ok(embedded && 'value' in embedded, 'PR goal has a contract');
        assert.equal(saved.status, 'verified', 'live repair is not relaunched');
        assert.equal(embedded.value.core[0]?.claim, saved.contract?.core[0]?.claim, 'PR document and ledger agree');
        return saved.contract?.core[0]?.claim;
      };
      const prHead = await prRun('pr-head', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
      const prNoHead = await prRun('pr-no-head');
      const expectedPr = "What #42 changes works together with main's newer code, and #42 is no longer refused for review-must-fix · proved by running the repaired behaviour, never by a commit or a merge of the branch";
      assert.equal(prHead, expectedPr, 'same-head PR takes the new contract');
      assert.equal(prNoHead, expectedPr, 'headless PR takes the new contract');
      const open = await run('open', 'test', 'verified');
      const other = await run('other', 'loop', 'done');
      const otherOpen = await run('other-open', 'loop', 'verified');
      const reopened = await run('reopened', 'test', 'done');
      ctx.recorder.event('contracts', { open, other, otherOpen, reopened });
      assert.equal(open, 'Old promise', 'open main-red keeps the old contract');
      assert.equal(other, 'New promise for this failure', 'other goals receive a new contract');
      assert.equal(otherOpen, 'New promise for this failure', 'open non-main goals receive a new contract');
      assert.equal(reopened, 'New promise for this failure', 'ended main-red receives a new contract');
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
}];