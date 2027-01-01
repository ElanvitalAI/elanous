import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runMission } from '../fleet/fleet-relay-mission-yield.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAYED-MISSION-TYPES-ARE-CHECKED',
  title: 'Relay publication follows the mission server’s check of the exact commit',
  async run(ctx) {
    ctx.recorder.step('Ship finished commits through the relay with a stand-in worker');
    const file = 'src/ux-sim/sim-world/supervisors/RELAYED-MISSION-TYPES-ARE-CHECKED.sim.test.ts';
    const result = spawnSync(process.execPath, ['test', file], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000 });
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.status !== 0 || !/1 pass/.test(output) || !/0 fail/.test(output)) return simWorldFailure(output.slice(-4000), 'Relay typecheck scene failed');
    ctx.recorder.step('A retryable shipment failure keeps finished work queued');
    const root = mkdtempSync(join(tmpdir(), 'relay-check-wait-'));
    try {
      const waiting = await runMission(root, 'ship-wait');
      if (waiting.status !== 'running' || waiting.pending?.state !== 'waiting' || waiting.shipments.length !== 0 || waiting.pending?.repo !== waiting.gitDir || waiting.shipRepos.length < 2)
        return simWorldFailure(JSON.stringify({ status: waiting.status, pending: waiting.pending, shipments: waiting.shipments, attempts: waiting.shipRepos.length }), 'Finished work was not kept for retry');
      ctx.recorder.event('relay.types.checked', { scene: file, attempts: waiting.shipRepos.length, state: waiting.pending.state });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
