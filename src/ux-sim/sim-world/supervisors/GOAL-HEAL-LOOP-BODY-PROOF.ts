import { readGraphFile } from '../../../graph-v2/graph-document.js';
import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, recordFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { readReaderRegistry } from '../../../kit/mail-door/readers.js';
import { readAgents, loopMembership } from '../../../kit/supervisor-index/owners.js';
import { DEFAULT_ORG } from '../../../org/org-map.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { reconcileLoopTabs } from '../../../loops/trigger-cli.js';
import { recordWorldEvents, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';

const repo = resolve(import.meta.dir, '../../../..');
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd):
// n/a: no new process lifecycle implementation; the existing readiness transport is reused.
async function tabAndMail() {
  assert.deepEqual(lintAgentDir(join(repo, 'graphs/loop-agents/heal'), { triggersDir: join(repo, 'graphs/triggers') }).errors, []);
  assert.equal(loopMembership(readAgents(repo), DEFAULT_ORG).find(a => a.id === 'heal')?.space, 'GRD');
  const root = mkdtempSync(join(tmpdir(), 'heal-tab-'));
  const store = new MsgStore(':memory:', { readers: readReaderRegistry(), readerProbe: () => false });
  try {
    store.post({ from: 'WATCH', to: 'HEAL', body: 'Repair the synthetic host', kind: 'request' });
    assert.equal(store.list('HEAL', 0, 100).length, 1);
    assert.equal(store.list('GUARDIAN', 0, 100).length, 0);
    const opened: string[][] = [];
    await reconcileLoopTabs(repo, root, { hqHere: true, organViewPolicyPath: null, els(args) {
      if (args[0] === 'new' && args.includes('heal')) opened.push([...args]);
      return { status: 0, stderr: '', stdout: args[0] === 'ls' ? JSON.stringify({ workspaces: [{ id: 'grd', name: 'GRD' }], panes: [] }) : '' };
    } });
    assert.equal(opened.length, 1);
    assert(['GRD', 'HEAL', 'heal'].every(s => opened[0]!.includes(s)));
    const graph = readGraphFile(join(repo, 'graphs/triggers/heal-agent.yaml'));
    assert(['cmd:heal-tick', 'cmd:heal-servers'].every(s => graph.nodes.some((n: { recipe: string }) => n.recipe === s)));
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

async function intake(repairWorks: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'heal-intake-'));
  try {
    const now = new Date(), host = 'synthetic-worker', ledger = resourceLedgerPath(root);
    recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
      id: 'host:' + host, kind: 'host', host, registered: true, mode: 'owner',
      meta: { tags: ['role:gate', 'billing:fixed'], registryHealth: 'ready', paidApproved: true },
    } }], ledger);
    const facts = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, ledger: null, policy: null, now }).hosts;
    const { id } = await submitFailure('Host runtime missing', { kind: 'host', ref: host, by: 'WATCH' }, root, +now - 60000);
    recordFailure('Software regression', { kind: 'test', ref: 'synthetic' }, root, +now);
    let repaired = false, probes = 0;
    const actions: string[] = [];
    const policy = { ...loadReadinessPolicy(), roleChecks: { gate: ['gate_runtime'] } };
    const tick = await healTick(root, { policy, done: null, hosts: facts(), now: () => now, tipEpoch: null,
      ssh: async () => { probes++; return { status: 0, stderr: '', startMs: +now, endMs: +now,
        stdout: ['tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'repo=/synthetic', 'modules=/synthetic', 'native=ok',
          'disk_free_kb=209715200', 'root_free_kb=314572800', 'mem_total_kb=33554432', 'brain_auth=ok', 'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'pty_spawn=ok', 'git_name=sim', 'git_email=sim@example.invalid', 'epoch=' + (+now / 1000),
          'gate_runtime=' + (repaired ? 'ok' : 'missing')].join('\n') }; },
      apply: async action => { actions.push(action); repaired = repairWorks; return repairWorks; },
      writeRows: rows => liveWriteRows(rows, ledger, now),
    }, facts);
    assert.equal(probes, 2);
    assert.deepEqual(actions, ['fixed-kit']);
    assert.equal(tick.processed, 1);
    assert('immune_self_heal_rate' in tick);
    assert.equal(tick.immune_self_heal_rate, repairWorks ? 1 : null);
    assert.equal(tick.immune_self_healed_incidents, repairWorks ? 1 : 0);
    assert.equal(tick.resolved, repairWorks ? 1 : 0, readFileSync(join(root, 'loop-agents/heal/heal-actions.jsonl'), 'utf8'));
    assert.equal(failures(root).find(r => r.id === id)?.status, repairWorks ? 'closed' : 'routed');
    assert.equal((facts()[0]?.capability as Record<string, { ok: boolean }>)?.gate_runtime?.ok, repairWorks);
    assert(readFileSync(join(root, 'loop-agents/heal/heal-actions.jsonl'), 'utf8').includes('fixed-kit'));
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HEAL-LOOP-BODY-PROOF', title: 'HEAL owns its GRD tab, inbox and verified capability restores',
  async run() {
    await tabAndMail(); await intake(true); await intake(false);
    return { ok: true };
  },
}];
