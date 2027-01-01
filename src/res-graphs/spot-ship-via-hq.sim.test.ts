// SIM pack runner — SPOT-SHIP-VIA-HQ (src/ux-sim/sim-world/fleet/spot-ship-via-hq.ts) over the REAL fleet-conductor place / harvest
// nodes and the REAL capsule ship step against real git repos · pack/expect registration · the pure ship rules. Literal expectations.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes';
import { shipBranchOf, shipGoalText } from '../kit/fleet-conductor/index';
import { simWorldScenarios } from '../ux-sim/sim-world/fleet/spot-ship-via-hq';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types';
import { endAfterShip, isShipMode, loadShipToHqPolicy, parseShipToHqPolicy } from '../worker/capsule-ship-to-hq';
import { workerFleetPolicyPath } from '../worker/fleet';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

for (const s of simWorldScenarios) {
  test(`${s.id} → green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'spot-ship-sim-')); dirs.push(universeRoot);
    const ctx = { world: 'fleet', scenarioId: s.id, seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {}, step: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await s.run(ctx)).toEqual({ ok: true });
  }, 60_000);
}

test('pack yaml ⊕ expect fragment list the scenes green', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/fleet/spot-ship-via-hq.yaml', 'utf8')) as { world: string; scenarios: { id: string; module: string }[] };
  expect([pack.world, pack.scenarios.map(r => r.id)]).toEqual(['fleet', ['SPOT-SHIP-VIA-HQ', 'RUN-RECORDS-STAY-WITH-THE-BODY']]);
  const exp = JSON.parse(readFileSync('src/ux-sim/worlds/expect/fleet/spot-ship-via-hq.json', 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(Object.entries(exp.entries).map(([k, v]) => `${k}=${v.expect}`)).toEqual(['fleet/SPOT-SHIP-VIA-HQ=green', 'fleet/RUN-RECORDS-STAY-WITH-THE-BODY=green']);
});

test('policies: the conductor ship env ⊕ the capsule ship mode name the same env · no-PR runtime', () => {
  const p = loadFleetConductorPolicy();
  const c = loadShipToHqPolicy(workerFleetPolicyPath());
  expect(p.ship.env).toEqual({ ELANOUS_CAPSULE_SHIP: 'hq' });
  expect(c).toEqual({ env: 'ELANOUS_CAPSULE_SHIP', value: 'hq', from: 'graph', runtime: 'graph-ship', branchPrefix: 'capsule/' });
  const wf = parse(readFileSync(workerFleetPolicyPath(), 'utf8')) as { drivers: { 'child-harness': { runtimes: Record<string, string[]>; engines: Record<string, string> } } };
  expect(wf.drivers['child-harness'].runtimes['graph-ship']).toEqual(['eln', 'self', 'implement', '--no-open-pr', '--json', '--base', 'elanous:default-branch', '--feature-file', '{goal_file}']);
  expect(wf.drivers['child-harness'].engines['graph-ship']).toBe('graph');
  expect([isShipMode(c, { ELANOUS_CAPSULE_SHIP: 'hq' }), isShipMode(c, {}), isShipMode(null, { ELANOUS_CAPSULE_SHIP: 'hq' })]).toEqual([true, false, false]);
  expect(parseShipToHqPolicy({ env: 'X', value: 'v', from: 'graph', runtime: 'graph-ship', branch_prefix: 'a b' }).errors).toEqual(['drivers.child-harness.ship_to_hq.branch_prefix: letters · digits · . _ / - only']);
});

test('ship branch: own line · the open-pr «branch kept» line · nothing else · unsafe refs refused', () => {
  const p = loadFleetConductorPolicy();
  expect(shipBranchOf('done\nCAPSULE_SHIP A branch=capsule/abc123 head=0123456789ab', p)).toBe('capsule/abc123');
  expect(shipBranchOf('kinds agent 1 · draft PR 생성 실패(worktree·branch 보존 · self-impl/x-r1 · /home/u/w)', p)).toBe('self-impl/x-r1');
  expect(shipBranchOf('blocked · CAPSULE_KEPT A branch=capsule/abc head=0123', p)).toBe(null);
  expect(shipBranchOf('중단 산출물의 draft PR 생성 실패(worktree·branch 보존 · 판정 본문 보존: /tmp/x)', p)).toBe(null);
  expect(shipBranchOf('CAPSULE_SHIP A branch=../../etc head=0123456789ab', p)).toBe(null);
  expect(shipBranchOf('CAPSULE_SHIP A branch=fleet/cut\nhead=0123456789ab', p)).toBe(null);
  expect(shipBranchOf('CAPSULE_SHIP A branch=fleet/cut', p)).toBe(null);
  expect(shipBranchOf('CAPSULE_SHIP A branch=fleet/cut head=unknown', p)).toBe(null);
  expect(shipBranchOf('XCAPSULE_SHIP A branch=fleet/cut head=0123456789ab', p)).toBe(null);
});

test('goal rewrite: the push / gh step and «commit+push» become commit-only', () => {
  const p = loadFleetConductorPolicy();
  const g = 'Commit `x`; push `git push -u origin fleet/a`; `gh pr create --draft --base main --head fleet/a --label elanous:keep` (body: y).\n- If your tool calls run out: commit+push what is verified and end.';
  expect(shipGoalText(g, p)).toBe('Commit `x` — commit only: this host has no GitHub access, so never `git push` and never run `gh`; the HQ conductor pushes your commit and opens the draft PR (body: y).\n- If your tool calls run out: commit what is verified (HQ ships it) and end.');
});

test('endAfterShip: done carries CAPSULE_SHIP in the reply · a non-done end names the kept branch · nothing = unchanged', () => {
  const done = { state: 'done' as const, turns: 1, sessionId: null, reply: 'r', reason: 'done' };
  const blocked = { state: 'blocked' as const, turns: 1, sessionId: null, reply: 'r', reason: 'gate red' };
  expect(endAfterShip(done, { branch: 'capsule/a', head: 'f'.repeat(40), line: 'CAPSULE_SHIP G branch=capsule/a head=ffffffffffff' }).reply).toBe('r\nCAPSULE_SHIP G branch=capsule/a head=ffffffffffff');
  expect(endAfterShip(blocked, { branch: 'capsule/a', head: 'f'.repeat(40), line: 'CAPSULE_KEPT G branch=capsule/a head=ffffffffffff' })).toEqual({ ...blocked, reason: 'gate red · CAPSULE_KEPT G branch=capsule/a head=ffffffffffff' });
  expect(endAfterShip(done, { branch: null, head: null, line: 'nothing to ship' })).toEqual(done);
});
