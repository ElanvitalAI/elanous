import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { createScreenChatGate, type ScreenChatEvent } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-40E3E3EC0F3BF6EECE35';
const incident = 'C1462E1DBC862C166B7D-2029';

// Simulated incident and PR: this scenario does not claim that a real PR exists.
export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-21T10:50:00Z');
  const head = '56db5752f2c4cc04abab7850c1e31df0bedd7f38';
  const pr = 51279;
  const report = { id: incident, kind: 'test',
    ref: 'apps/pwa/src/components/chat/ChatInput.test.tsx > RTCU-CHAT-VOICE-SCREEN-REPAIR · ChatInput gatekeeper edges > Esc twice while awaiting consent or confirmation results in zero executions and leaves a stopped card',
    line: 'test failure', by: 'pregate:fixture',
    evidence: 'fixture: reported failure', status: 'routed', cell: id, goalId: id, count: 1, submitted: 1797850409826 };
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
    files: ['apps/pwa/src/components/chat/ChatInput.test.tsx'],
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
  assert.deepEqual(sent.map(g => g.files), [['apps/pwa/src/components/chat/ChatInput.test.tsx']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.ok(sent[0]!.goal.startsWith(goal.goal!));
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-40E3E3EC0F3BF6EECE35-PROOF',
  title: 'A screen gate repair retries its failed capsule and harvests a simulated open PR',
  async run(ctx) {
    for (const phase of ['consent', 'confirmation'] as const) {
      let resolve!: (value: boolean) => void;
      const pending = new Promise<boolean>(r => { resolve = r; });
      const events: ScreenChatEvent[] = [];
      let runs = 0;
      const gate = createScreenChatGate({
        providers: { screen: 'fixture', voice: 'fixture' },
        consent: { granted: () => phase === 'confirmation', grant: () => {} },
        ask: () => pending, confirm: () => pending, emit: event => events.push(event),
        run: async () => { runs++; throw new Error('unexpected execution'); },
      });
      const result = gate.submit({ text: phase === 'consent' ? ':screen Notes: write hello' : ':screen Notes: delete note', via: 'text' });
      assert.equal(gate.escape(), 'armed');
      assert.equal(gate.escape(), 'stopping');
      const stopped = await Promise.race([result, Bun.sleep(1000).then(() => 'timeout' as const)]);
      assert.notEqual(stopped, 'timeout');
      assert.equal(typeof stopped === 'string' ? stopped : stopped.state, 'stopped');
      resolve(true);
      await Bun.sleep(0);
      assert.equal(runs, 0);
      const cards = events.filter(event => event.type === 'card');
      assert.equal(cards.length, 1);
      assert.equal(cards[0]?.card.stopped, true);
    }
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
