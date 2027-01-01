import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { recordFailure, submitFailure, type Failure } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

function readInboxRows(root: string): Failure[] {
  const byId = new Map<string, Failure>();
  for (const line of readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').trim().split('\n')) {
    if (!line) continue;
    const row = JSON.parse(line) as Failure;
    byId.set(row.id, row);
  }
  return [...byId.values()];
}

export async function proveHealTickObservationFence(root: string, round = 1) {
  let nowMs = Date.parse('2026-12-22T01:00:00Z') + round * 3_600_000;
  const now = () => new Date(nowMs);
  const host = 'synthetic-worker';
  const ledger = resourceLedgerPath(root);
  recordWorldEvents([{
    event: 'world-actor',
    at: now().toISOString(),
    by: 'SIM',
    actor: {
      id: 'host:' + host,
      kind: 'host',
      host,
      registered: true,
      mode: 'owner',
      meta: { tags: ['role:gate', 'billing:fixed'], registryHealth: 'ready', paidApproved: true },
    },
  }], ledger);

  const facts = () => resolveFacts({
    actors: foldWorld(readResourceLedger(ledger), now()).actors,
    ledger: null,
    policy: null,
    now: now(),
  }).hosts;

  const { id } = await submitFailure(
    'Host runtime missing',
    { kind: 'host', ref: host, by: 'WATCH', evidence: `gap-initial-${round}` },
    root,
    nowMs,
  );

  let repaired = false;
  let mutateDuringRepair = true;
  const steps: string[] = [];

  const deps = (): SweepDeps => ({
    policy: { ...loadReadinessPolicy(), roleChecks: { gate: ['gate_runtime'] } },
    done: null,
    hosts: facts(),
    now,
    tipEpoch: null,
    ssh: async () => {
      steps.push('probe');
      return {
        status: 0,
        stderr: '',
        startMs: nowMs,
        endMs: nowMs,
        stdout: [
          'tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0',
          'repo=/synthetic', 'modules=/synthetic', 'native=ok',
          // source: #61925 — Linux readiness measures the root disk separately from the work disk.
          'disk_free_kb=209715200', 'root_free_kb=209715200', 'mem_total_kb=33554432', 'brain_auth=ok',
          'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'pty_spawn=ok', 'git_name=sim', 'git_email=sim@example.invalid',
          'epoch=' + (nowMs / 1000),
          'gate_runtime=' + (repaired ? 'ok' : 'missing'),
        ].join('\n'),
      };
    },
    apply: async action => {
      steps.push(action);
      if (mutateDuringRepair) {
        mutateDuringRepair = false;
        nowMs += 1000;
        const observedId = recordFailure(
          'Host runtime missing',
          { kind: 'host', ref: host, by: 'WATCH', evidence: `gap-mutated-${round}` },
          root,
          nowMs,
          'observe',
        );
        assert.equal(observedId, id);
      }
      repaired = true;
      return true;
    },
    writeRows: rows => {
      steps.push('write');
      return liveWriteRows(rows, ledger, now());
    },
  });

  const actionsFor = () => readFileSync(join(root, 'loop-agents/heal/heal-actions.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as { failure?: string; ready?: boolean; proof?: string; detail?: string })
    .filter(entry => entry.failure === id);

  // Tick 1: observation mutates mid-flight during healTick; stale proof must not close failure-inbox.jsonl.
  const firstTick = await healTick(root, deps(), facts);
  assert.deepEqual(steps, ['probe', 'fixed-kit', 'probe', 'write']);
  assert.equal(firstTick.resolved, 0);

  const afterFirst = readInboxRows(root).find(r => r.id === id);
  assert.ok(afterFirst, 'incident row must exist in failure-inbox.jsonl');
  assert.equal(afterFirst.closed, undefined, 'stale proof must not close failure-inbox.jsonl');
  assert.equal(afterFirst.proof, undefined);
  assert.equal(afterFirst.status, 'routed');
  assert.equal(afterFirst.count, 1);
  assert.equal(afterFirst.observationRevision, 1);
  assert.match(afterFirst.error ?? '', /fresh verification required/);

  const firstActions = actionsFor();
  assert.equal(firstActions.length, 1);
  assert.equal(firstActions[0]?.ready, false);
  assert.equal(firstActions[0]?.proof, undefined);
  assert.match(firstActions[0]?.detail ?? '', /Inbox changed during repair/);

  const mail = openMsgStore(join(root, 'msg/messages.db'));
  try {
    assert.ok(mail.list('GUARDIAN', 0, 100).some(m => m.refs?.includes('failure:' + id)));
  } finally {
    mail.close();
  }

  // Tick 2: no observation change during healTick; healTick must pass observationRevision=1 and close the row.
  nowMs += 60_000;
  const secondTick = await healTick(root, deps(), facts);
  assert.equal(secondTick.resolved, 1);

  const afterSecond = readInboxRows(root).find(r => r.id === id);
  assert.ok(afterSecond);
  assert.equal(afterSecond.status, 'closed');
  assert.notEqual(afterSecond.closed, undefined);
  assert.equal(afterSecond.closureSource, 'automatic');
  assert.equal(afterSecond.observationRevision, 1);
  assert.equal(afterSecond.count, 1);
  assert.ok(afterSecond.proof?.startsWith('host ready ' + host));

  // Tick 3: already closed row is not processed again (other capability gaps may have their own intake).
  nowMs += 60_000;
  await healTick(root, deps(), facts);
  assert.equal(actionsFor().length, 2, 'Closed intake must not be repaired again');

  return { id, round, observationRevision: afterSecond.observationRevision, proof: afterSecond.proof };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-542',
  title: 'healTick rejects stale closure when observation changes mid-repair and closes on current revision',
  async run({ universeRoot, recorder }) {
    try {
      recorder.event('heal-tick-fence-1', await proveHealTickObservationFence(universeRoot, 1));
      recorder.event('heal-tick-fence-2', await proveHealTickObservationFence(universeRoot, 2));
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
