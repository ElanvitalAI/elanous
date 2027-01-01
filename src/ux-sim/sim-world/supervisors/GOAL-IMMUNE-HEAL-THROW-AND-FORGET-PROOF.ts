import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { recordWorldEvents, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

// Process lifecycle edges: setsid, double-fork, sync-busy, reaper, Windows, inherited-fd
// are n/a: this changes closure accounting, not the existing readiness transport.
async function restore(first: 'repeat' | 'failed-repair' | 'refused-write') {
  const root = mkdtempSync(join(tmpdir(), 'immune-heal-'));
  try {
    let now = new Date('2026-12-21T00:00:00Z');
    const host = 'synthetic-worker', ledger = resourceLedgerPath(root);
    recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
      id: 'host:' + host, kind: 'host', host, registered: true, mode: 'owner',
      meta: { tags: ['role:gate', 'billing:fixed'], registryHealth: 'ready', paidApproved: true },
    } }], ledger);
    const facts = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, ledger: null, policy: null, now }).hosts;
    const submit = () => submitFailure('Host runtime missing', { kind: 'host', ref: host, by: 'WATCH' }, root, +now);
    const { id } = await submit(); // Caller can leave after this durable receipt.
    let repaired = false, retry = false;
    const steps: string[] = [];
    const deps = (): SweepDeps => ({
      policy: { ...loadReadinessPolicy(), roleChecks: { gate: ['gate_runtime'] } },
      done: null, hosts: facts(), now: () => now, tipEpoch: null,
      ssh: async () => {
        steps.push('probe');
        return { status: 0, stderr: '', startMs: +now, endMs: +now,
          stdout: ['tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'repo=/synthetic', 'modules=/synthetic', 'native=ok', 'pty_spawn=ok',
            'disk_free_kb=209715200', 'root_free_kb=209715200', 'mem_total_kb=33554432', 'brain_auth=ok', 'work_tree=true', 'origin_url=https://example.invalid/repo.git', 'git_name=sim',
            'git_email=sim@example.invalid', 'epoch=' + (+now / 1000), 'gate_runtime=' + (repaired ? 'ok' : 'missing')].join('\n') };
      },
      apply: async action => {
        steps.push(action);
        if (!retry && first === 'repeat') assert.equal((await submit()).id, id);
        repaired = retry || first !== 'failed-repair';
        return repaired;
      },
      writeRows: rows => {
        steps.push('write');
        return !retry && first === 'refused-write' ? 0 : liveWriteRows(rows, ledger, now);
      },
    });
    const actions = () => readFileSync(join(root, 'loop-agents/heal/heal-actions.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)).filter(a => a.failure === id);
    const pending = await healTick(root, deps(), facts);
    assert.deepEqual(steps, ['probe', 'fixed-kit', 'probe', 'write']);
    assert.equal(failures(root).find(r => r.id === id)?.closed, undefined);
    assert.equal(pending.resolved, 0, 'An unaccepted repair must not count as returned');
    assert.equal(actions()[0].ready, false, 'The action log must agree with the durable inbox');
    assert.equal(actions()[0].proof, undefined);
    if (first === 'repeat') {
      assert.match(actions()[0].detail, /Inbox changed during repair/);
      assert.match(failures(root).find(r => r.id === id)!.error!, /Failure repeated during repair/);
    }
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    try { assert(mail.list('GUARDIAN', 0, 100).some(m => m.refs?.includes('failure:' + id)), 'Unresolved repair needs a handoff'); }
    finally { mail.close(); }

    retry = true;
    now = new Date(+now + 60_000);
    const restored = await healTick(root, deps(), facts); // No resubmission or manual close.
    assert.equal(restored.resolved, 1);
    const row = failures(root).find(r => r.id === id)!;
    assert.equal(row.status, 'closed');
    assert.equal(row.count, first === 'repeat' ? 2 : 1);
    assert(row.proof?.startsWith('host ready ' + host));
    assert.equal((facts()[0]?.capability as Record<string, { ok: boolean }>)?.gate_runtime?.ok, true);
    assert.equal(actions().filter(a => a.ready).length, 1);
    await healTick(root, deps(), facts); // Other capability gaps may have their own intake.
    assert.equal(actions().length, 2, 'Closed intake must not be repaired again');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-HEAL-THROW-AND-FORGET-PROOF',
  title: 'HEAL retains unresolved intake and returns a verified host exactly once',
  async run() {
    await restore('repeat');
    await restore('failed-repair');
    await restore('refused-write');
    return { ok: true };
  },
}];
