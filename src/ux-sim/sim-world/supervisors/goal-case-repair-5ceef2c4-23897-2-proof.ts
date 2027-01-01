// L2b repair completion and the HQ ticket reader, with only the agent and host faked.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { loadFleetConductorPolicy, takeShipTicketsFromLedger, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseRepair(root: string) {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src/part.py'), 'one\n');
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['update-ref', 'refs/remotes/origin/main', base]);
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const store = new WorkerRegistryStore(':memory:');
  try {
    let step = 0;
    const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true, async *chat() {}, async *streamChat() {
      if (step++ === 0) yield { type: 'tool_call', id: 'c1', name: 'Write', args: {} } as LLMStreamEvent;
      else yield { type: 'text', delta: 'Finished.' } as LLMStreamEvent;
    } };
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => ({
      definition: { name: 'repair', tools: ['Write'], systemPrompt: 'Edit.', omitInheritedContext: true }, provider,
      tools: [{ name: 'Write', description: 'Write', parameters: { type: 'object', properties: {} } }],
      dispatchTool: async () => { writeFileSync(join(body.cwd, 'src/part.py'), 'two\n'); return 'written'; },
    }), { git, start() { throw new Error('unexpected'); }, rssBytes: () => null },
    { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: { env: 'SIM_SHIP', value: '1', from: 'a', runtime: 'b', branchPrefix: 'capsule/' }, spotCheckpointPolicy: null, salvagePushPolicy: null, env: { ...process.env, SIM_SHIP: '1', ELANOUS_REPAIR_HEAD: 'f'.repeat(40) } }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'repair', repo }), universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    // The batch polls asynchronously until the fake agent completes; its polling interval matches the focused worker test.
    // source: 내부 문서 `SIMKIT`
    const result = await runFleetBatch({ goals: [{ id: 'LAND-REPAIR-42', goal: 'Edit one file', base, isolationTags: ['verb:make', 'path:src'], files: ['src/part.py'] }], kind: 'subagent', params: { repo, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 10 }, sleep: () => Bun.sleep(10) });
    const envelope = result.envelopes[0]!;
    assert.equal(envelope.state, 'done');
    const match = /CAPSULE_SHIP LAND-REPAIR-42 branch=(\S+) head=([a-f0-9]{40})/.exec(envelope.summary);
    assert.ok(match, envelope.summary);
    const branch = match[1]!, head = git(repo, ['rev-parse', `refs/heads/${branch}`]).trim();
    const now = '2026-12-31T04:00:00.000Z', id = 'LAND-REPAIR-42';
    const ledger = { pregates: {}, goals: { [id]: { id, title: 'Repair', version: '0.4.33', kind: 'land-repair', world: 'fleet', priority: 'P0', done: 'fixed', route: 'goal', why: '', status: 'ship', attempts: 0, at: now, triedHosts: [], batch: 'b', summary: envelope.summary, ship: { host: 'host', branch, tries: 0 } } }, batches: { b: { id: 'b', host: 'host', goals: [id], at: now, state: 'harvested', account: null, gatewayRepair: { pr: 42, branch, head: base, start: base }, repairHeads: { [id]: base } } } } as unknown as Ledger;
    const deps = { dir: join(root, 'hq'), now: new Date(now), runId: 'sim', policy: loadFleetConductorPolicy(), ports: {} } as ConductorDeps;
    mkdirSync(deps.dir, { recursive: true });
    const good = takeShipTicketsFromLedger(deps, structuredClone(ledger))[0]!;
    ledger.batches.b!.gatewayRepair!.start = 'f'.repeat(40);
    const wrong = takeShipTicketsFromLedger(deps, structuredClone(ledger))[0]!;
    ledger.batches.b!.gatewayRepair!.start = base;
    ledger.goals[id]!.summary = envelope.summary.replace(/ original=[a-f0-9]{40}/, '');
    const missing = takeShipTicketsFromLedger(deps, ledger)[0]!;
    return { base, head, receiptHead: match[2], summary: envelope.summary, good, wrong, missing };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

export function checkRepair(r: Awaited<ReturnType<typeof exerciseRepair>>) {
  assert.equal(r.receiptHead, r.head);
  assert.ok(r.summary.endsWith(` head=${r.head} original=${r.base}`), 'receipt must pin actual base immediately after head');
  assert.equal(r.good.invalid, false);
  assert.equal(r.good.pinTip, r.head);
  assert.equal(r.wrong.invalid, true);
  assert.match(r.wrong.invalidReason!, /starting pin differs/);
  assert.equal(r.missing.invalid, true);
  assert.match(r.missing.invalidReason!, /starting pin differs \(pin=missing/);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-5CEEF2C4-23897-2-PROOF', title: 'L2b repair receipt preserves its starting commit',
  async run(ctx) { checkRepair(await exerciseRepair(join(ctx.universeRoot, 'repair-proof'))); ctx.recorder.event('repair-receipt-verified', {}); return { ok: true }; },
}];
