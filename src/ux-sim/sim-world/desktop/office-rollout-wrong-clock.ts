import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rolloutSummary } from '../../../../scripts/office-rollout.js';
import { decodeInstallResult, runOfficeRollout, type RolloutPorts } from '../../../platform/office-rollout.js';
import { rolloutFixture } from '../supervisors/GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

async function skewedRemoteInstall(): Promise<string> {
  const script = resolve(import.meta.dir, '../../../../scripts/office-rollout.ps1');
  const command = `function Invoke-Command { param($ComputerName,[switch]$UseSSL,$Authentication,$ConfigurationName,$ArgumentList,$ScriptBlock) & $ScriptBlock $ArgumentList[0] ([DateTime]::UtcNow.AddHours(-2).ToString('o')) }; & '${script.replaceAll("'", "''")}'`;
  return await new Promise((resolveOutput, reject) => {
    const child = execFile(process.platform === 'win32' ? 'powershell.exe' : 'pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 15000 }, (error, stdout) => {
      if (error) reject(error); else resolveOutput(stdout);
    });
    child.stdin?.on('error', reject);
    child.stdin?.end(JSON.stringify({ target: { host: 'synthetic.invalid' }, configurationName: 'Fake' }));
  });
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'OFFICE-ROLLOUT-EDGE-WRONG-CLOCK',
  title: 'A PC with a wrong clock is not verified',
  async run({ recorder }) {
    const { root, dir, targets, plan, artifact } = rolloutFixture(2);
    const screened: string[] = [];
    const ports: RolloutPorts = {
      artifact,
      install: async target => target.id === targets[0]!.id
        ? decodeInstallResult(await skewedRemoteInstall())
        : { status: 'installed', reason: 'installed' },
      screen: async target => { screened.push(target.id); return { opened: true, version: plan.version }; },
    };
    try {
      const receipt = await runOfficeRollout({ root, ports });
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')), receipt);
      assert.deepEqual(receipt.rows[0], { id: targets[0]!.id, status: 'needs-human', reason: 'clock-skew', version: null });
      assert.equal(receipt.rows[1]!.status, 'verified');
      assert.deepEqual(screened, [targets[1]!.id]);
      const summary = rolloutSummary(receipt);
      assert.equal(summary.verified, 1);
      assert.ok(JSON.stringify(summary.card).includes('clock-skew'));
      recorder.event('office.rollout.wrong-clock', { status: receipt.rows[0]!.status, reason: receipt.rows[0]!.reason });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'wrong-clock rollout mismatch', diff: String(error) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
