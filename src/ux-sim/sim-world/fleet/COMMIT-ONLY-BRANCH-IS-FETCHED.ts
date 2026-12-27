import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { runMission } from './fleet-relay-mission-yield.js';
import { liveShipToHq, loadFleetConductorPolicy, nodeHarvest, readLedger, sendShipHere, takeShipTicketsFromLedger, writeShipResultToLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COMMIT-ONLY-BRANCH-IS-FETCHED',
  title: 'Commit-only relay work reaches HQ without a pull request',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'co-branch-'));
    try {
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    const hq = join(root, 'hq'), bare = join(root, 'origin.git');
    mkdirSync(hq, { recursive: true });
    git(root, 'init', '-q', '--bare', bare);
    git(hq, 'init', '-q'); git(hq, 'remote', 'add', 'origin', bare);
    // The git transport is real; the fake SSH only connects the named host to the local server repository.
    const ssh = join(root, 'ssh');
    writeFileSync(ssh, '#!/bin/sh\nfor arg do last=$arg; done\nexec sh -c "$last"\n'); chmodSync(ssh, 0o755);
    const original = loadFleetConductorPolicy();
    const policy = { ...original, ship: { ...original.ship, gitSsh: ssh, remote: 'origin' } };
    let prRequests = 0;
    const fixedShip = async (body: Record<string, unknown>) => {
      prRequests++;
      const repo = String(body.repo), branch = String(body.branch), head = String(body.expectedHead);
      git(hq, 'fetch', '-q', repo, `refs/heads/${branch}`);
      assert.equal(git(hq, 'rev-parse', 'FETCH_HEAD'), head);
      return Response.json({ head, url: 'https://hq.invalid/pull/17' });
    };
    let spotDenials = 0;
    const refused = await runMission(join(root, 'refused'), 'ship-refused', undefined, async () => {
      spotDenials++; return Response.json({ error: { code: 'spot-scope', detail: 'spot key cannot ship' } }, { status: 403 });
    });
    assert.ok(spotDenials > 0);
    assert.equal(refused.status, 'failed');
    assert.match(String(refused.error), /head=[a-f0-9]{40}/);
    const fixed = await runMission(join(root, 'fixed'), 'dirty', undefined, fixedShip, true);
    const delayed = await runMission(join(root, 'delayed'), 'dirty', undefined, fixedShip, true);
    const wrong = await runMission(join(root, 'wrong'), 'dirty', undefined, fixedShip, true);
    assert.equal(prRequests, 0, 'commit-only missions must not request shipping');
    const ordinary = await runMission(join(root, 'ordinary'), 'dirty', undefined, fixedShip);
    assert.equal(prRequests, 1); assert.match(ordinary.receipt, /pull\/17/);

    for (const [name, mission] of Object.entries({ refused, fixed, delayed, wrong })) {
      const summary = name === 'refused' ? String(mission.error) : mission.receipt;
      const named = /head=([a-f0-9]{40})/.exec(summary)?.[1];
      const branch = /branch[= ]([^\s]+)/.exec(summary)?.[1];
      assert.ok(named && branch, `${name}: ${summary}`);
      if (name === 'wrong') {
        git(join(root, name, 'work'), '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'moved', '--allow-empty');
        git(join(root, name, 'work'), 'branch', '-f', branch, 'HEAD');
      }
      const dir = join(root, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const at = '2026-12-22T03:00:00.000Z';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {},
        goals: { [name]: { id: name, title: name, version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at, triedHosts: [], batch: name, terms: { commitOnly: true } } },
        batches: { [name]: { id: name, host: 'sim-spot', goals: [name], at, state: 'placed', account: null, executionPath: 'mission', hostClass: 'spot' } } }));
      let reads = 0;
      const ports = { hosts: () => ['sim-spot'], mail: () => true,
        readMission: () => ({ status: name === 'refused' ? 'failed' : 'done', summary }),
        shipToHq: (input: Parameters<typeof liveShipToHq>[0]) => {
          reads++;
          if (name === 'delayed' && reads < 3) return { ok: false as const, unreached: true as const, detail: 'server offline' };
          return liveShipToHq(input, policy, hq);
        } } as unknown as ConductorPorts;
      const deps = { dir, now: new Date(Date.parse(at) + 60_000), runId: `sim-${name}`, policy, ports };
      nodeHarvest(deps);
      const l = readLedger({ dir });
      assert.equal(l.goals[name]!.status, 'ship', `${name}: ${l.goals[name]!.why}`);
      assert.equal(l.goals[name]!.ship!.expectedHead, named);
      while (l.goals[name]!.status === 'ship' && reads < 4) {
        const job = takeShipTicketsFromLedger(deps, l)[0]!;
        const result = await sendShipHere(deps, job);
        writeShipResultToLedger(deps, l, job, result, []);
        if (name === 'delayed' && reads < 3) assert.equal(l.goals[name]!.status, 'ship');
      }
      const g = l.goals[name]!;
      if (name === 'wrong') {
        assert.equal(g.status, 'failed'); assert.match(g.why, new RegExp(named));
        assert.match(g.why, new RegExp(git(join(root, name, 'work'), 'rev-parse', branch)));
      } else {
        assert.equal(g.status, 'done', `${name}: ${g.ship?.why}`); assert.equal(g.commit?.head, named);
        assert.equal(g.commit?.ref, `refs/heads/${branch}`);
        assert.equal(git(hq, 'rev-parse', `refs/remotes/origin/${branch}`), named);
      }
      ctx.recorder.event('commit-only.end', { name, status: g.status, server: 'sim-spot', head: g.commit?.head ?? null, ref: g.commit?.ref ?? null, expected: named, why: g.why, reads });
    }
    assert.equal(prRequests, 1);
    return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
