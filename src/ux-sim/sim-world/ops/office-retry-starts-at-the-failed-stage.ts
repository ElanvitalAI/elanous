import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officeRolloutEntry } from '../../../../scripts/office-rollout.js';
import type { RolloutPorts } from '../../../platform/office-rollout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-RETRY-STARTS-AT-THE-FAILED-STAGE', title: 'The shipped rollout retries at the failed stage',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'office-retry-scene-'));
    try {
      const dir = join(root, 'office-rollout'); mkdirSync(dir);
      writeFileSync(join(dir, 'targets.json'), JSON.stringify({ version: '1.2.3', publisher: 'Example', configurationName: 'Test', targets: ['done', 'later', 'unknown'].map(id => ({ id, host: id })) }));
      const calls: string[] = []; let retry = false;
      const ports: RolloutPorts = {
        artifact: async version => ({ version, url: 'https://example.invalid/setup.exe', sha512: 'fake' }),
        install: async target => { calls.push(`${target.id}:install`); return target.id === 'unknown' && !retry ? { status: 'needs-human', reason: 'remote-outcome-unknown' } : { status: 'installed', reason: 'installed' }; },
        doctor: async target => { calls.push(`${target.id}:doctor`); return target.id === 'later' && !retry ? { status: 'failed', reason: 'doctor-failed' } : { status: 'installed', reason: 'installed' }; },
        screen: async target => { calls.push(`${target.id}:screen`); return { opened: true, version: '1.2.3' }; },
        probeInstall: async target => { calls.push(`${target.id}:probe`); return 'installed'; },
      };
      const first = await officeRolloutEntry([], { root, ports });
      const done = first.rows.find(r => r.id === 'done');
      if (done?.status !== 'verified' || first.rows.find(r => r.id === 'later')?.reason !== 'doctor-failed' || first.rows.find(r => r.id === 'unknown')?.reason !== 'remote-outcome-unknown') throw new Error('first run did not reach the intended outcomes');
      calls.length = 0; retry = true;
      const second = await officeRolloutEntry(['--retry'], { root, ports });
      const disk = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
      if (JSON.stringify(done) !== JSON.stringify(second.rows.find(r => r.id === 'done')) || JSON.stringify(done) !== JSON.stringify(disk.rows.find((r: { id: string }) => r.id === 'done'))) throw new Error('finished receipt changed');
      if (calls.some(c => c.startsWith('done:') || c.endsWith(':install')) || calls.filter(c => c === 'later:doctor').length !== 1 || calls.indexOf('unknown:probe') < 0 || calls.indexOf('unknown:probe') > calls.indexOf('unknown:doctor') || second.rows.some(r => r.status !== 'verified')) throw new Error(`bad retry calls: ${calls.join(', ')}`);
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
