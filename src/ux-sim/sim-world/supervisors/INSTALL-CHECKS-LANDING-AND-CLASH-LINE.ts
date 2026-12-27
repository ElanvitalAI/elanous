import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beginInstallChecks, lastInstallChecks, measureInstallEvidence, settleInstallChecks } from '../../../kit/stage-ledger/rail-install-checks.js';
import { closeRequest, loadRailPolicy, openRequest, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const sha = 'a'.repeat(40);
const at = (minute: number) => new Date(Date.parse('2026-12-26T00:00:00Z') + minute * 60_000);
// 출처: graphs/policies/rail-install.yaml.
const duration = 30;

function scene(root: string, kind: 'drop' | 'empty' | 'unknown' | 'landed') {
  const notices: string[] = [], policy = loadRailPolicy().policy!;
  const io = { stateRoot: root, policy, host: 'fixture', incident: (i: { detail: string }) => { notices.push(i.detail); } };
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const stamp = at(0).toISOString();
  writeFileSync(join(root, 'land-graph/head-moves-tick.json'), JSON.stringify({ at: stamp, workedAt: stamp, listAt: stamp, waiting: 379 }));
  const request = { kind: 'rail', door: 'rail run', actor: { actor: 'FLEET-LEAD', basis: 'sim' }, target: sha };
  const open = openRequest(io, request, at(0)); assert(open.ok);
  assert(beginInstallChecks(root, open.id, sha, at(0)));
  closeRequest(io, { id: open.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 0, target: sha }, at(0));
  const decisions = ['2026-12-25T23:59:00Z', '2026-12-26T00:10:00Z', '2026-12-26T00:20:00Z', '2026-12-26T00:30:00Z'].map(time => ({ at: time, event: 'decision', pr: 17, head: sha, mode: 'live', action: kind === 'empty' ? 'wait' : 'land', why: kind === 'empty' ? 'red' : '' }));
  writeFileSync(join(root, 'land-graph/ledger.jsonl'), decisions.map(r => JSON.stringify(r)).join('\n') + '\n');
  const train = [{ at: at(5).toISOString(), event: 'train.run-header', rev: sha },
    { at: at(10).toISOString(), event: 'train.land-refused', rev: sha, detail: 'the gate refused the car' },
    ...(kind === 'landed' ? [{ at: at(20).toISOString(), event: 'train.landed', rev: sha, pr: 17, head: sha, mergeSha: sha }] : [])];
  if (kind !== 'unknown') writeFileSync(join(root, 'land-graph/train.jsonl'), train.map(r => JSON.stringify(r)).join('\n') + '\n');
  if (kind === 'unknown') unlinkSync(join(root, 'land-graph/head-moves-tick.json'));
  else {
    const end = at(duration).toISOString();
    writeFileSync(join(root, 'land-graph/head-moves-tick.json'), JSON.stringify({ at: end, workedAt: end, listAt: end, waiting: kind === 'drop' ? 1 : 379 }));
  }
  const read: typeof measureInstallEvidence = (state, build, from, to) => measureInstallEvidence(state, build, from, to, () => 0, () => kind === 'landed' ? 1 : 0);
  assert.deepEqual(settleInstallChecks(io, at(duration - 1), read), []);
  const [row] = settleInstallChecks(io, at(duration), read);
  assert(row);
  if (kind === 'drop') {
    assert.equal(row.before, 379); assert.equal(row.after, 1);
    assert.equal(row.landing, 'bad'); assert.equal(row.clash, 'bad');
    assert.match(notices[0]!, /the gate refused the car/); assert.equal(notices.length, 1);
  } else if (kind === 'empty') { assert.equal(row.landing, 'nothing-ready'); assert.equal(notices.length, 0); }
  else if (kind === 'unknown') { assert.equal(row.landing, 'not-measured'); assert.equal(row.clash, 'not-measured'); assert.equal(notices.length, 0); }
  else { assert.equal(row.landing, 'good'); assert.equal(notices.length, 0); }
  assert.deepEqual(settleInstallChecks(io, at(duration + 1), read), []);
  assert.equal(notices.length, kind === 'drop' ? 1 : 0);
}

function replacement(root: string, same: boolean) {
  const notices: string[] = [], policy = loadRailPolicy().policy!;
  const io = { stateRoot: root, policy, host: 'fixture', incident: (i: { detail: string }) => { notices.push(i.detail); } };
  const request = { kind: 'rail', door: 'rail run', actor: { actor: 'FLEET-LEAD', basis: 'sim' }, target: sha };
  const first = openRequest(io, request, at(0)); assert(first.ok);
  assert(beginInstallChecks(root, first.id, sha, at(0)));
  closeRequest(io, { id: first.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 0, target: sha }, at(0));
  const target = same ? sha : 'b'.repeat(40);
  const second = openRequest(io, { ...request, target }, at(1)); assert(second.ok);
  closeRequest(io, { id: second.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 0, target }, at(2));
  let measuredFrom: number | undefined;
  const read: typeof measureInstallEvidence = (_root, _sha, from) => { measuredFrom = from; return { after: null, landed: 1, allLanded: null, closed: null, ready: null, refusal: null }; };
  assert.deepEqual(settleInstallChecks(io, at(2), read).map(r => r.landing), same ? [] : ['replaced']);
  if (same) {
    const [row] = settleInstallChecks(io, at(duration), read);
    assert.equal(row?.landing, 'good'); assert.equal(measuredFrom, +at(0));
  }
  assert.equal(notices.length, 0);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-CHECKS-LANDING-AND-CLASH-LINE', title: 'Install checks landings and the clash line',
  async run(ctx) {
    for (const kind of ['drop', 'empty', 'unknown', 'landed'] as const) scene(join(ctx.universeRoot, kind), kind);
    replacement(join(ctx.universeRoot, 'replacement'), false);
    replacement(join(ctx.universeRoot, 'same'), true);
    const root = join(ctx.universeRoot, 'fleet'), policy = loadRailPolicy().policy!;
    const io = { stateRoot: root, policy, host: 'fixture' };
    const request = { kind: 'rail', door: 'rail run', actor: { actor: 'FLEET-LEAD', basis: 'sim' }, target: sha };
    const install = openRequest(io, request, at(0)); assert(install.ok);
    assert(beginInstallChecks(root, install.id, sha, at(0)));
    closeRequest(io, { id: install.id, kind: 'rail', door: 'rail run', actor: 'FLEET-LEAD' }, { rc: 1, target: sha }, at(0));
    const notices: string[] = [];
    const checkIo = { ...io, incident: (i: { detail: string }) => { notices.push(i.detail); } };
    assert.deepEqual(settleInstallChecks(checkIo, at(duration - 1)), []);
    const fleet = rig(join(root, 'loop-agents', 'fleet-conductor'), 'CHECK-INSTALL', () => false);
    await runConductorNode('place', fleet.d(at(duration)));
    const rows = lastInstallChecks(readRailRows(root));
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0]?.landing, rows[0]?.clash, rows[0]?.landingReason], ['not-measured', 'not-measured', 'install failed']);
    await runConductorNode('place', fleet.d(at(duration + 1)));
    assert.deepEqual(settleInstallChecks(checkIo, at(duration + 1)), []);
    assert.equal(lastInstallChecks(readRailRows(root)).length, 1);
    assert.deepEqual(notices, []);
    return { ok: true };
  },
}];
