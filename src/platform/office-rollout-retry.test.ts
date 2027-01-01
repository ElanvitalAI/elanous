import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { officeRolloutEntry } from '../../scripts/office-rollout.js';
import type { RolloutPorts } from './office-rollout.js';
import { exerciseRepair64725 } from '../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-64725-PROOF.js';

test('shipped rollout resumes doctor after an initial doctor failure', exerciseRepair64725);

test('unknown install remains blocked when the device cannot be inspected', async () => {
  const root = mkdtempSync(join('/tmp', 'office-rollout-test-'));
  try {
    mkdirSync(join(root, 'office-rollout'));
    writeFileSync(join(root, 'office-rollout', 'targets.json'), JSON.stringify({ version: '1.2.3', publisher: 'Test', configurationName: 'Test', targets: [{ id: 'one', host: 'one' }] }));
    let installs = 0, probes = 0;
    const ports: RolloutPorts = {
      artifact: async version => ({ version, url: 'https://example.invalid', sha512: 'fake' }),
      install: async () => { installs++; throw new Error('disconnected'); },
      probeInstall: async () => { probes++; return null; },
      screen: async () => { throw new Error('must not check screen'); },
    };
    await officeRolloutEntry([], { root, ports });
    const receipt = await officeRolloutEntry(['--retry'], { root, ports });
    expect(installs).toBe(1); expect(probes).toBe(1);
    expect(receipt.rows[0]?.reason).toBe('remote-outcome-unknown');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
