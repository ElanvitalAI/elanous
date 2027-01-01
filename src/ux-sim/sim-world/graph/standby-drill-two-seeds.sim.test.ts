import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { pickStandbyPeers, type StandbyPeerSources } from '../../../hq/standby-readiness-live.js';

test('standby drill SimKit scene runs on this server with seeds 1 and 2', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'standby-two-seeds-'));
  try {
    const result = await simCli(['sim', 'run',
      'graph/STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR', '--seeds', '1..2', '--engine', 'both', '--json'],
    { mode: 'spawn', stateRoot: scratch, allowPaths: [['sim', 'run']], env: { TMPDIR: scratch } });
    expect({ exit: result.exitCode, stderr: result.exitCode === 0 ? '' : result.stderr }).toEqual({ exit: 0, stderr: '' });
    const receipt = JSON.parse(result.stdout);
    expect(receipt.ref).toBe('graph/STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR');
    expect(receipt.seeds).toEqual([1, 2]);
    expect(receipt.runs.map((row: { seed: number; status: string; verdicts: unknown }) => ({ seed: row.seed, status: row.status, verdicts: row.verdicts })).sort((a: { seed: number }, b: { seed: number }) => a.seed - b.seed)).toEqual([
      { seed: 1, status: 'pass', verdicts: { legacy: 'pass', graph: 'pass' } },
      { seed: 2, status: 'pass', verdicts: { legacy: 'pass', graph: 'pass' } },
    ]);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 120_000);

test('standby mirror scene runs both seeds through SimKit', async () => {
  const home = mkdtempSync(join(tmpdir(), 'standby-two-seeds-'));
  try {
    const result = await simCli(['sim', 'run', 'graph/STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR', '--cell', 'STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR', '--seeds', '1..2'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 60_000, env: { HOME: home } });
    const output = result.stdout + result.stderr;
    expect(result.exitCode, output).toBe(0);
    expect(output).toContain('1 scene × 2 seed (both) · pass 2/2');
    expect(output).toContain('PASS STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR seed 1');
    expect(output).toContain('PASS STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR seed 2');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);

test('standby source seam accepts an isolated empty environment', () => {
  const sources: StandbyPeerSources = { configDir: '/tmp/standby-source-test', env: {}, userConfigStandby: () => undefined };
  expect(pickStandbyPeers(sources.env?.HQ_BACKUP_PEER, sources.userConfigStandby?.(), ['first'])).toEqual(['first']);
});
