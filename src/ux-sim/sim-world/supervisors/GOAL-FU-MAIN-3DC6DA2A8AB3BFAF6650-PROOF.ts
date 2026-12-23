import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-3DC6DA2A8AB3BFAF6650';
const incident = '7BA8B0EF95CC8D4AA570-2605';

// FU-MAIN-3DC6DA2A8AB3BFAF6650 · RECOVERY test failure 7BA8B0EF95CC8D4AA570-2605 · P0.
// Real ledger rows (HQ failure-inbox, captured 2026-12-22): kind test, ref
// src/hq/fence-audit.test.ts > CLI fence-audit warns when the installed hq-fence wrapper cd targets a worktree,
// by pregate:pregate-light-cb153ccde3609493, verdict STRUCTURAL P0 long fleet repair, status routed (HAND-01 claimed).
// Cause (reproduced on origin/main 9d3da43079 in the isolated worktree fu-main-2605): (1) readCrontab's
// isolation-file short-circuit skipped the installed operational crontab under ELANOUS_STATE_DIR/--test stamps, so
// fence-audit answered 0 unfenced wrappers; (2) test 4's default bun timeout SIGTERMed the 7-13 s CLI spawn.
// Fix commit e27b741c3829c (+18/-7) — readOperationalCrontab() on the exec axis · test timeout 60 s — verified
// 5 pass/0 fail; the same 3 failures reproduce on the base head (a pre-existing defect, not caused by the fix).
// The watch row and this repair row share the fingerprint. The hand's capsule ran once more than the host could
// start: the first capsule died aborted (terminal aborted — a retry class), the cell was re-placed carrying the
// same goal text (E1 — the evidence is preserved, never rewritten), the second capsule delivered PR #51279, and
// the fleet conductor harvested the recovery with its PR open (U1). That is the C1/E1/U1 contract of this scene.
export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-21T10:50:00Z');
  const head = 'e27b741c3829cea430a0aa34de190ffab19f116b';
  const pr = 51279;
  const report = { id: incident, kind: 'test',
    ref: 'src/hq/fence-audit.test.ts > CLI fence-audit warns when the installed hq-fence wrapper cd targets a worktree',
    line: 'test failure', by: 'pregate:pregate-light-cb153ccde3609493',
    evidence: 'pregate-light-cb153ccde3609493: 3 pass / 2 fail', status: 'routed', cell: id, goalId: id, count: 3, submitted: 1797850409826 };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  // The goal was authored once with the recovery brief embedded (nodeWrite's recovery.get path) before its first
  // placement — a retry re-queue re-places the SAME text without rewriting, so the original failure evidence
  // must survive the re-placement (that preservation is the E1 contract of this scene).
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
  const goal: GoalRow = {
    id, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY test failure ' + incident,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal', external: true, why: 'failure-inbox ' + incident, status: 'placed', host: 'first', batch: 'first',
    goal: 'Reproduce first. Failure inbox row: ' + brief, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'],
    files: ['src/hq/fence-audit.test.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
      ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
      : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }] }),
    prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  // The first capsule died aborted (a retry class — the attempt is counted, the text is kept, never rewritten)
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);   // the write node rewrites only 'routed' — the retry re-queue must keep the same goal text
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [['src/hq/fence-audit.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  // The brief is JSON.stringify output embedded raw in the goal text — its inner quotes serialize as \" (backslash-escaped),
  // so the evidence-preservation assertion must match the escaped form, not bare quotes.
  assert.match(sent[0]!.goal, /\"line\":\"test failure\",\"ref\":\"src\/hq\/fence-audit\.test\.ts > CLI fence-audit warns when the installed hq-fence wrapper cd targets a worktree\",\"evidence\":\"pregate-light-cb153ccde3609493: 3 pass \/ 2 fail\",\"id\":\"7BA8B0EF95CC8D4AA570-2605\",\"count\":3/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-3DC6DA2A8AB3BFAF6650-PROOF',
  title: 'A pregate test failure is re-placed after its first capsule aborted and harvested with its PR open',
  async run(ctx) {
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
