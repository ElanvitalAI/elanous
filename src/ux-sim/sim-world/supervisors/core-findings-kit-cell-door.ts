// Partial CORE-FINDINGS-KIT-CELL-DOOR: exercise the real receipt-reuse and worker paths.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as desktopScenarios } from '../release/DESKTOP-FEED-SIGNING-KEY-WIRING.js';

function assertWorkerCommand(command: string[]) {
  assert.deepEqual(command.slice(-6), ['bin/elanous.mjs', 'work', 'cell', 'contract-scenes', '--run', 'CGC-ABSENT·supervisors/GOAL-CGC-NEVER-WRITTEN']);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-KIT-CELL-DOOR',
  title: 'Unmeasured contract receipts cannot be reused',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const results = [
      ['reuse', ['-m', 'unittest', 'discover', '-s', 'seat-state/RES/tools', '-p', 'test_pregate_unmeasured_reuse.py', '-v']],
      ['worker', ['seat-state/RES/tools/test_pregate_contract_scenes_worker.py']],
    ] as const;
    for (const [name, args] of results) {
      const r = spawnSync('python3', [...args], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot, ELANOUS_CAPSULE_PROD_DISPATCH: '0' }, encoding: 'utf8', timeout: 30000 });
      ctx.recorder.event('pregate-test', { name, status: r.status, stderr: r.stderr });
      if (r.status !== 0) { console.error(r.stderr); return simWorldFailure(`${name}: exit ${r.status}: ${r.stderr}`, 'pregate regression failed'); }
    }
    // The helper isolates host boundaries but enters the real worker and runs the real contract-scenes CLI.
    const probe = spawnSync('python3', ['seat-state/RES/tools/test_pregate_contract_scenes_worker.py', repo, 'CGC-ABSENT·supervisors/GOAL-CGC-NEVER-WRITTEN'], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot, ELANOUS_CAPSULE_PROD_DISPATCH: '0' }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(probe.status, 0, `worker probe failed: ${probe.stderr}`);
    const receipt = JSON.parse(probe.stdout.trim());
    assert.deepEqual([receipt.rc, receipt.status, receipt.failure, receipt.contractScenes, receipt.lastStep.name, receipt.lastStep.exit], [1, 'RED', 'CONTRACT_SCENES_UNMEASURED', 'unmeasured', 'contract-scenes', 2]);
    assert.match(receipt.raw, /contract-scene-unmeasured: CGC-ABSENT·supervisors\/GOAL-CGC-NEVER-WRITTEN setup: simkit:/);
    assertWorkerCommand(receipt.lastStep.command);
    assert.equal(receipt.stepNames.at(-1), 'contract-scenes');
    const desktop = desktopScenarios[0];
    if (!desktop) return simWorldFailure('Desktop feed scenario is missing', 'publish verification unavailable');
    const result = await desktop.run(ctx);
    if (!result.ok) return result;
    return { ok: true };
  },
}];
