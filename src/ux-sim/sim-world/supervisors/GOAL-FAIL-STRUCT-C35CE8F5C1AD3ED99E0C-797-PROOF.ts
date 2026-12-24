import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { failures, promoteRepeatFailures, recordHealResult, requestFleetHeal } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FAIL-STRUCT-C35CE8F5C1AD3ED99E0C-797-PROOF';
const routes = { 'gate-pregate': 'pregate', 'test-shard': 'tsc', 'fleet-goal': 'ta-launch' } as const;

export function proveBinding(root: string) {
  const now = Date.now(), at = new Date(now).toISOString();
  const policy = loadReadinessPolicy();
  const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
  // Spots substitute data_disk with root_disk: fail the root-space probe while keeping ordinary work-disk capacity.
  const host = (index: number, scratch: boolean): HostFact => {
    const free = 120;
    const judged = judgeReadiness({ epoch: '1', tailnet: 'ok', bun: '1', node: 'v99.0.0', git: 'git', repo: '/source',
      modules: '/source', native: 'ok', root_free_kb: String((scratch ? free : 0) * 1048576), disk_free_kb: String(free * 1048576),
      mem_total_kb: String(128 * 1048576), root_scratch: scratch ? 'ok' : 'failed', data_disk: 'failed',
      gate_mirror: 'ok', gate_runtime: 'ok', pty_spawn: 'ok', work_tree: 'true', origin_url: 'https://example.invalid/repo.git',
      eln_version: '1.2.3', git_name: 'worker', git_email: 'worker@example.invalid',
      worker_identity: 'ok', impl_role: 'ok', gate_role: 'ok', relay_status: 'ok', unheld: 'ok', tailnet_name: 'ok',
    }, policy, 0, null, { hqVersion: '1.2.3', maxPatchLag: 0 });
    const readiness = { ...judged, at, repoLagH: 0 };
    return { host: `worker-${index}`, roles: ['hand', 'gate', 'test-shard'], paid: true, paidApproved: true,
      tags: ['billing:spot', 'role:hand', 'role:gate', 'role:test-shard'],
      source: 'ledger', hq: false, health: 'healthy', registryHealth: 'ready', priority: 0, note: null,
      ncpu: 32, memAvailGb: 128, loadAt: at, load1: 0.1, diskFreeMb: free * 1024,
      readiness, capability: healMeasurements(readiness, null) };
  };
  const run = (action: keyof typeof routes, facts: HostFact[]) => {
    const events: Record<string, unknown>[] = [];
    const place = gatePlacement(now, { event: e => events.push(e) }, root, { facts, slots: null, evidence: facts });
    const order = place({ action, kind: action, purpose: routes[action], candidates: facts.map(({ host }) => ({ host })) });
    return { order, alarm: events.find(e => e.ev === 'bundle-binding-canary') };
  };
  const lost = host(0, false), restored = host(0, true);
  for (const action of Object.keys(routes) as (keyof typeof routes)[]) {
    assert.deepEqual(run(action, []), { order: [], alarm: undefined });
    assert.deepEqual(run(action, [restored]), { order: [restored.host], alarm: undefined });
    for (let i = 0; i <= min; i++) {
      const { order, alarm } = run(action, [lost]);
      assert.deepEqual(order, [lost.host]);
      assert.ok(alarm);
      assert.equal(alarm.mode, 'informational');
      assert.equal(alarm.before, 1);
      assert.equal(alarm.after, 0);
      assert.deepEqual(alarm.dropped, [lost.host]);
    }
    const rows = failures(root).filter(r => JSON.parse(r.evidence!).action === action);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.owner, 'HEAL');
    assert.equal(rows[0]!.count, 1, action + ' observations inflated the failure count');
    assert.match(JSON.parse(rows[0]!.evidence!).reasons[lost.host], /data_disk/);
    // Losing the healthy peer activates the fallback again. At the limit enforcement still applies.
    const healthy = host(1, true);
    assert.deepEqual(run(action, [lost, healthy]), { order: [healthy.host], alarm: undefined });
    assert.deepEqual(run(action, [lost]).order, [lost.host]);
  }
  // A changed cohort invalidates outstanding repair proof. Candidate order alone does not.
  const original = failures(root)[0]!;
  const peer = host(1, false);
  run('gate-pregate', [lost, peer]);
  run('gate-pregate', [peer, lost]);
  const changed = failures(root).find(row => row.id === original.id)!;
  assert.equal(changed.count, original.count + 1);
  assert.deepEqual(JSON.parse(changed.evidence!).dropped, [lost.host, peer.host]);
  assert.equal(recordHealResult(root, original.id, now, 'prior cohort ready', '', original.count), false);
  // Clear then recur (review 50407 core): the same alarm after a clean measurement is a new observation,
  // so a HEAL proof taken before the recurrence is refused.
  const before = failures(root).find(row => row.id === original.id)!;
  run('gate-pregate', [restored]);
  assert.equal(failures(root).find(row => row.id === original.id)!.count, before.count, 'a clear alone is not an observation');
  run('gate-pregate', [lost, peer]);
  const recurred = failures(root).find(row => row.id === original.id)!;
  assert.equal(recurred.count, before.count + 1, 'the alarm after a clear did not advance the revision');
  assert.equal(recurred.bindingClearedAt, undefined);
  assert.equal(recordHealResult(root, original.id, now, 'proof from before the recurrence', '', before.count), false);
  run('gate-pregate', [lost, peer]);
  assert.equal(failures(root).find(row => row.id === original.id)!.count, before.count + 1, 'an identical repeat without a clear stays one observation');
  // Review 50632: a clean canary whose inbox clear really fails still places, unchanged (without the catch in
  // gatePlacement both calls below throw and this scene goes red).
  const placeIn = (r: string, facts: HostFact[]) => {
    const place = gatePlacement(now, { event: () => {} }, r, { facts, slots: null, evidence: facts });
    return place({ action: 'gate-pregate', kind: 'gate-pregate', purpose: routes['gate-pregate'], candidates: facts.map(({ host }) => ({ host })) });
  };
  // ① a real read failure: the inbox path is a directory (EISDIR on read).
  const unreadable = join(root, 'unreadable-inbox');
  mkdirSync(join(unreadable, 'failure-inbox.jsonl'), { recursive: true });
  assert.deepEqual(placeIn(unreadable, [restored]), [restored.host], 'an unreadable inbox stopped placement');
  // ② a real held lock: a live other process owns failure-inbox.jsonl.lock while an open row needs the clear mark.
  const locked = join(root, 'locked-inbox');
  placeIn(locked, [lost]);
  const open = failures(locked).find(row => JSON.parse(row.evidence!).action === 'gate-pregate')!;
  assert.ok(open && open.bindingClearedAt === undefined);
  const holder = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    writeFileSync(join(locked, 'failure-inbox.jsonl.lock'), `${holder.pid}\n`);
    assert.deepEqual(placeIn(locked, [restored]), [restored.host], 'a held inbox lock stopped placement');
    assert.equal(failures(locked).find(row => row.id === open.id)!.bindingClearedAt, undefined, 'the clear landed through a held lock');
  } finally {
    holder.kill();
    rmSync(join(locked, 'failure-inbox.jsonl.lock'), { force: true });
  }
  // Replay a pre-fix ledger revision, which lacks per-host diagnostics.
  const old = failures(root)[1]!;
  const evidence = JSON.parse(old.evidence!);
  delete evidence.reasons;
  appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...old, evidence: JSON.stringify(evidence), count: min }) + '\n');
  let real = '';
  for (let i = 0; i < min; i++) real = requestFleetHeal(root, now, 'Capacity exhausted', '{"mode":"informational"}');
  const cells: string[] = [];
  promoteRepeatFailures(root, now, (_, cell) => { cells.push(cell.id); });
  assert.deepEqual(cells, ['FAIL-STRUCT-' + real]);
  return { actions: Object.keys(routes), identicalObservations: min + 1, cells };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Bundle canary measurements keep one HEAL handoff without repeat escalation',
  async run({ universeRoot, recorder }) {
    try { recorder.event('binding.proof', proveBinding(universeRoot)); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
