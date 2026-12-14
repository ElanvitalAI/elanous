import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

async function run(organs: string[]) {
  const state = mkdtempSync(join(tmpdir(), 'mission-state-'));
  const config = mkdtempSync(join(tmpdir(), 'mission-config-'));
  dirs.push(state, config);
  writeFileSync(join(config, 'elan-test-sim.json'), JSON.stringify({
    organs, locations: { shell: 'sim-shell', window: 'sim-window' },
    host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 },
    summary: 'evidence: README summary · attach: none',
  }));
  const result = await simCli(['--test', state, '--config-dir', config, 'elan', 'run', 'mission',
    '--goal', 'README 요약 한 줄', '--done-when', 'probe:evidence-row', '--json'],
    { allowPaths: [['elan', 'run']], stateRoot: state, configRoot: config });
  return { result, receipt: JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}') };
}

test('mission produces a PASS receipt in the test universe', async () => {
  const { result, receipt } = await run(['subagent', 'hand']);
  expect(result.exitCode).toBe(0);
  expect(receipt.verdict).toBe('done');
  expect(receipt.template).toBe('mission');
  expect(receipt.cleanse.residue).toEqual([]);
}, 30000);

test('mission refuses an unmet ladder with a world guide reason', async () => {
  const { result, receipt } = await run(['child-harness']);
  expect(result.exitCode).toBe(1);
  expect(receipt.verdict).toBe('failed');
  expect(receipt.template).toBe('mission');
  expect(receipt.reason).toContain('no world guide bound');
  expect(receipt.reason).toContain('ladder');
}, 30000);
