import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-AA905C03C00B52C5BFC4-82';
const incident = 'AA905C03C00B52C5BFC4-82';

// FU-RECOVERY-AA905C03C00B52C5BFC4-82 · body: "Host environment suspected" · P0 · by FED-AUDITOR.
// Real ledger row (HQ failure-inbox, captured 2026-12-22): kind loop, ref 49168@33e35e30…/tsc,
// evidence train.jsonl [["msb1","green"],["spot-aws-12211826-e8413691","red"]], status fixing→routed→
// escalated (STRUCTURAL P0 long fleet repair). Cause (train.jsonl originals): one spot host ran tsc
// red at ~10:50Z on 2026-12-21 while msb1 and other spot hosts ran the same head green minutes
// later — a single-host environment window, not a code defect. The watch row (FED-AUDITOR) and the
// repair row (this cell) have the same fingerprint; the RECOVERY conductor re-places the cell after
// its first capsule failed on the host-env host and harvests the recovery with its PR open,
// preserving the original failure evidence. That is the C1/E1/U1 contract of this scene.
export async function hostEnvRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-21T10:50:00Z');
  const head = 'abcdef0123456789abcdef0123456789abcdef01';
  const report = { id: incident, kind: 'loop', ref: '49168@33e35e307ae8ddd3348905ae79b37be092dbba4d/tsc',
    line: 'Host environment suspected', by: 'FED-AUDITOR',
    evidence: 'land-graph/train.jsonl [["msb1","green"],["spot-aws-12211826-e8413691","red"]]',
    status: 'fixing', cell: id, goalId: id, count: 4, submitted: 1797850409826 };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  // The goal was authored once with the recovery brief embedded (nodeWrite's recovery.get path) before its first
  // placement — an infra re-queue re-places the SAME text without rewriting, so the original failure evidence
  // must survive the re-placement (that preservation is the E1 contract of this scene).
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
  const goal: GoalRow = {
    id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'RECOVERY loop failure ' + incident,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
    route: 'goal', external: true, why: 'failure-inbox ' + incident, status: 'placed', host: 'first', batch: 'first',
    goal: 'Investigate the reported failure. Failure inbox row: ' + brief, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'],
    files: ['src/fixture-host-env.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Investigate the reported failure.', hosts: () => ['second'], preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
      ? { id, state: 'failed', summary: 'Host environment suspected — ssh: connect to host spot-aws-12211826-e8413691 port 22: connection refused' }
      : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=49168 head=${head}` }] }),
    prView: pr => pr === 49168 ? { state: 'OPEN', isDraft: true, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host fault re-places (verified · not rewritten · attempts not counted)
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'infra');
  assert.equal(readLedger(d).goals[id]?.attempts, 0);
  await nodeWrite(d);   // the write node rewrites only 'routed' — the infra re-queue must keep the same goal text
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [['src/fixture-host-env.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [49168]);
  assert.equal(readLedger(d).goals[id]?.pr, 49168);
  // The brief is JSON.stringify output embedded raw in the goal text — its inner quotes serialize as \" (backslash-escaped),
  // so the evidence-preservation assertion must match the escaped form, not bare quotes (228's evidence had no inner quotes).
  assert.match(sent[0]!.goal, /"line":"Host environment suspected","ref":"49168@33e35e307ae8ddd3348905ae79b37be092dbba4d\/tsc","evidence":"land-graph\/train\.jsonl \[\[\\"msb1\\",\\"green\\"\],\[\\"spot-aws-12211826-e8413691\\",\\"red\\"\]\]"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AA905C03C00B52C5BFC4-82-PROOF',
  title: 'A host-env red/green split failure is re-placed and harvested with its PR open',
  async run(ctx) {
    ctx.recorder.event('recovery.host-env', await hostEnvRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
