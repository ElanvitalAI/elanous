import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { capabilityGaps, loadGapPolicy } from '../../../kit/host-readiness/gap-loop.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'spot-aws-12211508-a420c34b';
const BUNDLE = 'B-FLEET';
const OTHER_BUNDLE = 'B-CHEAP-CHECK'; // also granted by role:hand, so the same host owes both
const BASE_BUNDLE = 'B-HAND'; // needs only base: the native repair alone restores it

export async function proveFailStruct801(root: string, repairEnabled = true) {
  const now = new Date('2026-12-22T08:00:00Z');
  const ledger = resourceLedgerPath(root);
  const inboxRoot = root;

  recordWorldEvents([{
    event: 'world-actor',
    at: now.toISOString(),
    by: 'SIM',
    actor: {
      id: 'host:' + HOST,
      kind: 'host',
      host: HOST,
      registered: true,
      mode: 'owner',
      meta: {
        tags: ['role:hand', 'billing:ondemand', 'cloud:aws'],
        registryHealth: 'ready',
        paid: true,
        paidApproved: true,
        preemptible: false,
      },
    },
  }], ledger);

  const facts = () => resolveFacts({
    actors: foldWorld(readResourceLedger(ledger), now).actors,
    ledger: null,
    policy: null,
    now,
  }).hosts;

  // The fake host. Only the SSH boundary is replaced: a repair changes it only through the command liveApply really sends.
  const box = { native: 'fail:node-pty', dataDisk: false, repairAnswer: 'ok' as 'ok' | 'exit' | 'timeout' };
  const repairs: string[] = [];
  const probe = (): SshResult => ({
    status: 0,
    stderr: '',
    startMs: +now,
    endMs: +now,
    stdout: [
      'tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0',
      'repo=/synthetic', 'modules=/synthetic', 'native=' + box.native,
      'disk_free_kb=209715200', 'root_free_kb=314572800', 'mem_total_kb=33554432',
      'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'git_name=sim', 'git_email=sim@example.invalid',
      'remote_peer=ok', 'brain_login=ok', 'brain_auth=ok', 'gh=ok', 'codex=ok', 'eln_version=0.4.24', 'gate_runtime=ok',
      'gate_mirror=ok', 'gate_mirror_main=' + 'a'.repeat(40), 'gate_mirror_main_epoch=' + (+now / 1000),
      'gate_mirror_now=' + (+now / 1000), 'pty_spawn=ok', ...(box.dataDisk ? ['data_disk=ok'] : []),
      'epoch=' + (+now / 1000),
    ].join('\n'),
  });
  const ssh = async (_host: string, script: string): Promise<SshResult> => {
    if (!script.startsWith('set -e\n')) return probe();
    // The disk repair (#56109) mounts a named volume. This server has none, so it changes nothing here.
    if (!script.includes('bun install')) return { status: 1, stdout: '', stderr: 'no volume', startMs: +now, endMs: +now };
    repairs.push(script);
    if (box.repairAnswer === 'timeout') throw Error('ssh timed out');
    if (box.repairAnswer === 'exit') return { status: 1, stdout: '', stderr: 'bun install failed', startMs: +now, endMs: +now };
    // `bun install` inside the checkout the probe selected rebuilds the native modules. Nothing here mounts a data disk.
    if (script.includes('cd "$R"') && script.includes('bun install --frozen-lockfile')) box.native = 'ok';
    return { status: 0, stdout: '', stderr: '', startMs: +now, endMs: +now };
  };

  const policy = loadReadinessPolicy();
  const role = { hqVersion: '0.4.24', maxPatchLag: 1, mirrorMaxMainAgeS: loadReadinessContract().mirrorMaxMainAgeS };
  const toolsHome = mkdtempSync(join(root, 'tools-'));
  const apply = liveApply(policy, ssh, toolsHome); // the production repair, as heal-loop.ts wires it
  const writeRows = (rows: readonly { host: string; row: import('../../../kit/host-readiness/index.js').ReadinessRow }[]) =>
    liveWriteRows(rows, ledger, now);
  const deps = () => ({ policy, role, done: null, hosts: facts(), now: () => now, inboxRoot, ssh, writeRows });
  const gapRows = (bundle: string) => failures(inboxRoot).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity' && r.line.includes(`/${bundle}:`));

  await sweepReadiness(deps());

  // Each bundle of the host keeps its own row and its own evidence (two gaps on one route ref never fold into one row).
  const initialRows = gapRows(BUNDLE);
  assert.equal(initialRows.length, 1);
  assert.equal(initialRows[0]!.line, `Capability gap ${HOST}/${BUNDLE}: restore granted abilities and remeasure.`);
  const initialEvidence = JSON.parse(initialRows[0]!.evidence!);
  assert.equal(initialEvidence.host, HOST);
  assert.equal(initialEvidence.tier, 'fixed');
  assert.equal(initialEvidence.bundle, BUNDLE);
  assert.deepEqual(initialEvidence.grants, ['hand']);
  assert.deepEqual(initialEvidence.missing, ['base', 'data_disk']);
  const otherRows = gapRows(OTHER_BUNDLE);
  assert.equal(otherRows.length, 1, 'a second bundle of the same host needs its own row');
  assert.notEqual(otherRows[0]!.id, initialRows[0]!.id);
  assert.equal(JSON.parse(otherRows[0]!.evidence!).bundle, OTHER_BUNDLE);
  const baseRows = gapRows(BASE_BUNDLE);
  assert.equal(baseRows.length, 1);
  assert.deepEqual(JSON.parse(baseRows[0]!.evidence!).missing, ['base']);
  const gapIds = [initialRows[0]!.id, otherRows[0]!.id];
  const open = () => gapIds.map(id => failures(inboxRoot).find(r => r.id === id)!);
  const baseRow = () => failures(inboxRoot).find(r => r.id === baseRows[0]!.id)!;

  // 2. Edge E1: the repair command fails (exit status, then a timeout). Neither becomes a restore.
  for (const answer of ['exit', 'timeout'] as const) {
    box.repairAnswer = answer;
    const before = repairs.length;
    const tick = await healTick(inboxRoot, { ...deps(), apply }, facts);
    assert.equal(repairs.length, before + 1, `liveApply must send the fixed-kit repair (${answer})`);
    assert.equal(tick.resolved, 0, `a ${answer} repair is not a restore`);
    assert.equal(box.native, 'fail:node-pty');
    for (const row of [...open(), baseRow()]) assert.equal(row.closed, undefined);
  }
  box.repairAnswer = repairEnabled ? 'ok' : 'exit';

  // Repeated sweep observations do not inflate count while the gap remains open.
  await sweepReadiness(deps());
  const openAfterRepeat = failures(inboxRoot).find(r => r.id === initialRows[0]!.id)!;
  assert.equal(openAfterRepeat.closed, undefined);
  assert.equal(openAfterRepeat.count, 1);
  const promoted: string[] = [];
  promoteRepeatFailures(inboxRoot, +now, (_, cell) => promoted.push(cell.id));
  assert.equal(promoted.length, 0);

  // 3. The real repair: liveApply sends `bun install` into the probed checkout, the fake host loads node-pty, healTick remeasures.
  const repairedTick = await healTick(inboxRoot, { ...deps(), apply }, facts);
  const repairScript = repairs.at(-1)!;
  assert(repairScript.includes('cd "$R"') && repairScript.includes('bun install --frozen-lockfile'), 'fixed-kit must reinstall the probed checkout');
  assert.equal(box.native, 'ok', 'the remeasure must see the repaired native modules');
  // The base-only bundle closes on that remeasure. The server has no volume to mount: those gaps stay open with only data_disk left.
  assert.equal(repairedTick.resolved, 1, 'only the base-only gap closes');
  assert.equal(baseRow().status, 'closed');
  assert(baseRow().proof?.startsWith(`host ready ${HOST}/${BASE_BUNDLE}`), `proof names its own bundle: ${baseRow().proof}`);
  for (const row of open()) {
    assert.equal(row.closed, undefined);
    assert.deepEqual(JSON.parse(row.evidence!).missing, ['data_disk']);
  }

  // 4. The data disk is mounted outside HEAL (operator step). The next healTick remeasures and closes both gaps.
  box.dataDisk = true;
  const closingTick = await healTick(inboxRoot, { ...deps(), apply }, facts);
  assert.equal(closingTick.resolved, gapIds.length);
  for (const [i, row] of open().entries()) {
    assert.equal(row.status, 'closed');
    assert(row.proof?.startsWith(`host ready ${HOST}/${[BUNDLE, OTHER_BUNDLE][i]}`), `proof names its own bundle: ${row.proof}`);
  }

  // Fresh capability measurement confirms B-FLEET retains hand grant and has 0 gaps.
  const currentHost = facts().find(h => h.host === HOST)!;
  const view = capabilityView(currentHost, +now);
  assert(view.bundles.includes(BUNDLE), 'B-FLEET must be active after repair');
  assert(view.roles.includes('hand'), 'B-FLEET must retain hand grant');
  assert.deepEqual(capabilityGaps(currentHost, +now, loadGapPolicy(inboxRoot)), []);

  // 5. Subsequent sweep + healTick, twice, does not recur and sends no repair.
  const sent = repairs.length;
  for (let i = 0; i < 2; i++) {
    await sweepReadiness(deps());
    const steadyTick = await healTick(inboxRoot, { ...deps(), apply }, facts);
    assert.equal(steadyTick.processed, 0);
  }
  assert.equal(repairs.length, sent);
  for (const bundle of [BUNDLE, OTHER_BUNDLE, BASE_BUNDLE]) {
    const rows = gapRows(bundle);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, 'closed');
  }

  return { repairs: repairs.length, resolved: closingTick.resolved, bundles: view.bundles, roles: view.roles };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-D52C0999DDAD6AF350C1-801',
    title: 'Resolve B-FLEET capability gap on fixed host through HEAL intake and fresh remeasurement',
    async run(ctx) {
      try {
        const result = await proveFailStruct801(ctx.universeRoot);
        ctx.recorder.event('fail-struct-801', result);
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        const msg = error instanceof Error ? `${error.message} :: ${error.stack?.split('\n').find(l => l.includes('fail-struct-d52c0999ddad6af350c1-801'))?.trim() ?? ''}` : String(error);
        return simWorldFailure(msg.replace(/\s+/g, ' '));
      }
    },
  },
];
