import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sshProbeFailure } from '../../../../scripts/win/remote-federation-probe.js';
import { createRemoteElnSshExec } from '../../../cli/remote-eln-pty.js';
import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './win-native-remote-federation.js';

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'win-native-remote-federation-'));
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: scenario.id, engine: 'legacy', seed: 1 });
    try {
      expect(await scenario.run({
        world: 'desktop', scenarioId: scenario.id, seed: 1, engine: 'legacy', universeRoot, random: () => 0,
        device: () => { throw new Error('no device'); }, recorder,
        readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
      })).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}

test('probe masks both fingerprints in the failure reason', () => {
  const error = new Error('fingerprints SHA256:Ab+/cD= MD5:01:ab:CD:ef');
  expect(sshProbeFailure(error).reason).toBe('fingerprints [redacted-host-key] [redacted-host-key]');
});

test.each(['', ' ', '-V'])('remote PTY refuses host %j before exec', async (host) => {
  const exec = createRemoteElnSshExec({ platform: 'linux' }, (() => { throw new Error('unexpected exec'); }) as never);
  await expect(exec(host, 'true')).rejects.toThrow('invalid ssh target');
});

test.each(['', ' ', '-V'])('probe refuses host %j before ssh lookup', (host) => {
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../../../scripts/win/remote-federation-probe.ts'), '--host', host], {
    env: { PATH: '', SystemRoot: '', WINDIR: '', ELANOUS_PROBE_HOST: 'fallback' },
  });
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toContain('Usage:');
});
