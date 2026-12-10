import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

const HEAD_OID = 'abcdef0123456789abcdef0123456789abcdef01';
const dirs: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setupUniverse(opts: { fault?: { target: 'organ' | 'judge'; reason: string } | null; withGreenReceipt?: boolean }) {
  const stateDir = tempDir('elan-repair-state-');
  const cfgDir = tempDir('elan-repair-cfg-');
  const greenDir = join(stateDir, 'PREGATE-GREEN');
  if (opts.withGreenReceipt !== false) {
    const lane = join(greenDir, `1234-${HEAD_OID.slice(0, 12)}-sim-host`);
    mkdirSync(lane, { recursive: true });
    writeFileSync(join(lane, 'receipt.json'), JSON.stringify({ pr: 1234, head: HEAD_OID, steps: [{ name: 'focused', exit: 0 }] }));
  }
  writeFileSync(join(cfgDir, 'elan-test-sim.json'), JSON.stringify({
    locations: { train: join(stateDir, 'train.json'), gate: 'pregate@sim-host' },
    host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
    prReady: { '1234': { state: 'OPEN', isDraft: false, headRefOid: HEAD_OID } },
    greenDir,
    ...(opts.fault ? { fault: opts.fault } : {}),
  }));
  return { stateDir, cfgDir };
}

describe('ELAN-APPLICATIONS-IN-RELEASE-1: eln elan run land-repair-task', () => {
  test('produces a PASS receipt in the test universe via simCli with temporary --config-dir', async () => {
    const { stateDir, cfgDir } = setupUniverse({ withGreenReceipt: true });
    const res = await simCli(
      ['--test', stateDir, '--config-dir', cfgDir, 'elan', 'run', 'land-repair-task',
        '--goal', 'PR 1234 refused: stale-base — repair to ready',
        '--done-when', 'probe:pr-ready', '--item', '1234', '--json'],
      { allowPaths: [['elan', 'run']], stateRoot: stateDir, configRoot: cfgDir },
    );
    expect(res.exitCode).toBe(0);
    const receipt = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}') as {
      verdict?: string;
      template?: string;
      weight?: string;
      steps?: number;
      cleanse?: { residue: unknown[] };
    };
    expect(receipt.verdict).toBe('done');
    expect(receipt.template).toBe('land-repair-task');
    expect(receipt.weight).toBe('normal');
    expect((receipt.steps ?? 0) >= 1).toBe(true);
    expect(receipt.cleanse?.residue).toEqual([]);
  });

  test('produces a FAIL receipt with a reason field when an organ fault is injected via simCli', async () => {
    const { stateDir, cfgDir } = setupUniverse({
      fault: { target: 'organ', reason: 'injected fault: pregate check red on PR 1234' },
    });
    const res = await simCli(
      ['--test', stateDir, '--config-dir', cfgDir, 'elan', 'run', 'land-repair-task',
        '--goal', 'PR 1234 refused: stale-base — repair to ready',
        '--done-when', 'probe:pr-ready', '--item', '1234', '--json'],
      { allowPaths: [['elan', 'run']], stateRoot: stateDir, configRoot: cfgDir },
    );
    expect(res.exitCode).toBe(1);
    const receipt = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}') as {
      verdict?: string;
      template?: string;
      reason?: string;
    };
    expect(receipt.verdict).toBe('failed');
    expect(receipt.template).toBe('land-repair-task');
    expect(typeof receipt.reason).toBe('string');
    expect(receipt.reason!.length > 0).toBe(true);
  });

  test('produces a FAIL receipt with a reason field when green pregate receipt is missing', async () => {
    const { stateDir, cfgDir } = setupUniverse({ withGreenReceipt: false });
    const res = await simCli(
      ['--test', stateDir, '--config-dir', cfgDir, 'elan', 'run', 'land-repair-task',
        '--goal', 'PR 1234 refused: stale-base — repair to ready',
        '--done-when', 'probe:pr-ready', '--item', '1234', '--json'],
      { allowPaths: [['elan', 'run']], stateRoot: stateDir, configRoot: cfgDir },
    );
    expect(res.exitCode).toBe(1);
    const receipt = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}') as {
      verdict?: string;
      reason?: string;
    };
    expect(receipt.verdict).toBe('failed');
    expect(typeof receipt.reason).toBe('string');
    expect(receipt.reason!.length > 0).toBe(true);
  });
});
