import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import type { HqDeps } from '../hq/hq.js';
import { fileLeaseStore, serializeLease } from '../hq/lease.js';
import { addItem, listChecklist } from '../release-loop/checklist.js';
import { registerReleaseChecklistSetCommand } from './release-checklist-set-cli.js';
import { mayWriteReleaseChecklist } from './release-checklist-write.js';

const dirs: string[] = [];
const previousExitCode = process.exitCode;
const previousTrack = process.env.ELANOUS_TRACK;

afterEach(() => {
  process.exitCode = previousExitCode ?? 0;
  if (previousTrack === undefined) delete process.env.ELANOUS_TRACK;
  else process.env.ELANOUS_TRACK = previousTrack;
  resetElanousConfigDir();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeRoot(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `checklist-hq-guard-${label}-`));
  dirs.push(dir);
  return dir;
}

function makeHqDeps(dir: string, localHost: string): { hq: HqDeps; store: ReturnType<typeof fileLeaseStore> } {
  const store = fileLeaseStore(join(dir, 'hq', 'lease.json'), () => 100);
  const hq: HqDeps = {
    store,
    config: { hostName: localHost, standby: '' },
    hostPath: join(dir, 'missing-host'),
    localPath: join(dir, 'hq', 'local.json'),
    seenPath: join(dir, 'hq', 'seen-generation'),
    now: () => 100,
    log: (() => {}) as unknown as NonNullable<HqDeps['log']>,
  };
  return { hq, store };
}

describe('OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-2: checklist set HQ write guard', () => {
  test('rejects non-HQ writes with nonzero exit and send-to-headquarters message, and succeeds on HQ', async () => {
    const dir = makeRoot('cli');
    setElanousConfigDir(dir);
    process.env.ELANOUS_TRACK = 'OP';
    addItem('9.9.9', { id: 'CELL-1', title: 'Checklist guard target', owner: 'OP' });

    const { hq: nonHqDeps, store: nonHqStore } = makeHqDeps(dir, 'worker-1');
    expect(nonHqStore.cas(null, serializeLease({
      holder: 'hq-1',
      generation: 2,
      acquiredAt: 100,
      renewedAt: 100,
      ttlSeconds: 1500,
    }))).toBe(true);

    const stdout: string[] = [];
    const stderr: string[] = [];
    const logSpy = spyOn(console, 'log').mockImplementation((line: unknown) => { stdout.push(String(line)); });
    const errSpy = spyOn(console, 'error').mockImplementation((line: unknown) => { stderr.push(String(line)); });

    try {
      process.exitCode = 0;
      const workerCli = new Command().exitOverride();
      registerReleaseChecklistSetCommand(workerCli, { hq: nonHqDeps });
      await workerCli.parseAsync(['release', 'checklist', 'set', 'CELL-1', '--status', 'red', '--version', '9.9.9'], { from: 'user' });

      expect(process.exitCode).toBe(4);
      expect(stdout).toEqual([]);
      expect(stderr.some((line) => line.includes('원장 쓰기는 지금 본부로 보내라'))).toBe(true);
      expect(stderr.some((line) => line.includes('Ledger writes require headquarters; send the request to headquarters.'))).toBe(true);
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'CELL-1')?.status).toBe('yellow');

      // Also fail closed when WRITE-FREEZE is active even on the HQ host.
      mkdirSync(join(dir, 'hq'), { recursive: true });
      writeFileSync(join(dir, 'hq', 'WRITE-FREEZE'), 'drill\n');
      const { hq: frozenHqDeps } = makeHqDeps(dir, 'hq-1');
      stderr.length = 0;
      process.exitCode = 0;
      const frozenCli = new Command().exitOverride();
      registerReleaseChecklistSetCommand(frozenCli, { hq: frozenHqDeps });
      await frozenCli.parseAsync(['release', 'checklist', 'set', 'CELL-1', '--status', 'red', '--version', '9.9.9'], { from: 'user' });
      expect(process.exitCode).toBe(4);
      expect(stderr.some((line) => line.includes('send the request to headquarters'))).toBe(true);
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'CELL-1')?.status).toBe('yellow');

      // Remove freeze and run on HQ lease holder -> succeeds and persists.
      rmSync(join(dir, 'hq', 'WRITE-FREEZE'), { force: true });
      const { hq: activeHqDeps } = makeHqDeps(dir, 'hq-1');
      stderr.length = 0;
      stdout.length = 0;
      process.exitCode = 0;
      const hqCli = new Command().exitOverride();
      registerReleaseChecklistSetCommand(hqCli, { hq: activeHqDeps });
      await hqCli.parseAsync(['release', 'checklist', 'set', 'CELL-1', '--status', 'red', '--version', '9.9.9'], { from: 'user' });

      expect(process.exitCode).toBe(0);
      expect(stderr).toEqual([]);
      expect(stdout).toEqual(['✅ CELL-1 갱신']);
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'CELL-1')?.status).toBe('red');
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test('bypasses HQ check in isolated test universes when explicit hq deps are omitted', () => {
    const dir = makeRoot('isolated');
    setElanousConfigDir(dir);
    const cmd = new Command('set');
    process.exitCode = 0;
    expect(mayWriteReleaseChecklist(cmd)).toBe(true);
    expect(process.exitCode).toBe(0);
  });
});

test('light checklist set persists proof options', async () => {
  const dir = makeRoot('proof');
  setElanousConfigDir(dir);
  const version = '9.9.9';
  const id = 'PROOF-CELL';
  const command = 'bun test src/cli/release-checklist-set-cli.test.ts';
  addItem(version, { id, title: 'Proof target' });
  const cli = new Command().exitOverride();
  registerReleaseChecklistSetCommand(cli);
  await cli.parseAsync([
    'release', 'checklist', 'set', id, '--version', version,
    '--proof-universe=test', '--proof-command', command,
  ], { from: 'user' });
  expect(listChecklist(version).items[0]?.doneProof).toEqual({ universe: 'test', command });
});
