import assert from 'node:assert/strict';
import { submitFailure, failures, sweepFailures, closeFailure } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';

// Process lifecycle: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are
// n/a: this scene changes durable intake identity, not process creation or ownership.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-FAILURE-INBOX-ONE-DOOR-PROOF',
  title: 'Three PR-head reports converge on one durable recovery incident',
  async run({ universeRoot: root }) {
    const now = Date.parse('2026-12-21T12:00:00Z'), head = 'a'.repeat(40);
    const reports = [
      { line: 'Typecheck failed', ref: '#17', by: 'TRAIN' },
      { line: 'Focused regression failed', ref: '17', by: 'RECOVERY' },
      { line: 'Review gate failed', ref: '#17', by: 'WATCH' },
    ];
    const ids: string[] = [];
    for (const [i, report] of reports.entries()) {
      const row = await submitFailure(report.line, { ...report, kind: 'pr', head,
        evidence: 'synthetic receipt ' + i }, root, now + i);
      ids.push(row.id);
    }
    assert.equal(new Set(ids).size, 1, 'three submissions must return the same incident receipt');
    assert.equal(failures(root).length, 1);
    assert.equal(failures(root)[0]!.count, 3);
    assert.equal(failures(root)[0]!.evidence, 'synthetic receipt 2');
    const registered: string[] = [];
    const helpers = { brain: async () => 'P1 medium STRUCTURAL',
      register: (_: string, cell: { id: string }) => { registered.push(cell.id); } };
    await sweepFailures(root, now + 3, helpers);
    await sweepFailures(root, now + 4, helpers);
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const goals = Object.values(readLedger({ dir }).goals);
    assert.equal(goals.length, 1, 'one repair ledger entry');
    assert.equal(registered.length, 1, 'repeat sweep must not dispatch twice');
    assert.equal(failures(root)[0]!.goalId, goals[0]!.id);
    assert.equal(failures(root)[0]!.owner, 'RECOVERY');

    // A different head/PR and a fresh occurrence after evidence-backed closure stay distinct.
    const next = await submitFailure(reports[0]!.line, { kind: 'pr', ref: '17', head: 'b'.repeat(40) }, root, now + 5);
    const other = await submitFailure(reports[0]!.line, { kind: 'pr', ref: '18', head }, root, now + 6);
    assert.notEqual(next.id, ids[0]); assert.notEqual(other.id, ids[0]);
    await closeFailure(ids[0]!, 'PR merged #17', root, now + 7);
    const recurrence = await submitFailure(reports[0]!.line, { kind: 'pr', ref: '17', head }, root, now + 8);
    assert.notEqual(recurrence.id, ids[0]);
    assert.equal(recurrence.count, 1);
    return { ok: true };
  },
}];
