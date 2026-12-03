// MARKET-CORE-MY-MACHINES (0.4.9 P1): unit tests for consumer host admission
// (sanitize -> 1 real trial task -> admit) with zero internal seat names or HQ path assumptions.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import {
  connectMyMachine,
  disconnectMyMachine,
  formatConnectMyMachineReport,
  listMyMachines,
} from './my-machines.js';

const temps: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MARKET-CORE-MY-MACHINES ("Connect My Machine" consumer host admission)', () => {
  test('default ledger and workspace follow the isolated config root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'my-machines-config-'));
    temps.push(root);
    setElanousConfigDir(root);
    const result = await connectMyMachine({ id: 'personal-box' });
    expect(result.ok).toBe(true);
    expect(result.ledgerPath).toBe(join(root, 'my-machines.json'));
    expect(result.record?.workspaceDir).toBe(join(root, 'workspaces', 'personal-box'));
    expect(listMyMachines()).toHaveLength(1);
    expect(disconnectMyMachine('personal-box').removed).toBe(true);
  });

  test('runs sanitize -> 1 real trial task -> admit, persists clean ledger with zero internal seat/HQ assumptions, and disconnects cleanly', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'my-machines-state-'));
    const workspaceDir = join(stateRoot, 'work', 'studio-laptop');
    temps.push(stateRoot);

    const res = await connectMyMachine({
      id: 'studio-laptop',
      platform: 'macos',
      workspaceDir,
      stateRoot,
    });

    expect(res.ok).toBe(true);
    expect(res.stage).toBe('admitted');
    expect(res.sanitize.ok).toBe(true);
    expect(res.trial?.ok).toBe(true);
    expect(res.trial?.exitCode).toBe(0);
    expect(res.record?.status).toBe('ready');

    const rawLedger = readFileSync(res.ledgerPath, 'utf8');
    const forbiddenStateSeg = ['seat', 'state'].join('-');
    const forbiddenHqSeg = ['elanous', 'hq'].join('-');
    expect(rawLedger).not.toContain(forbiddenStateSeg);
    expect(rawLedger).not.toContain(forbiddenHqSeg);
    expect(rawLedger).not.toContain('HAND-');

    const listed = listMyMachines(stateRoot);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe('studio-laptop');

    const report = formatConnectMyMachineReport(res);
    expect(report).toContain('1. Sanitize: PASS');
    expect(report).toContain('2. Trial task: PASS');
    expect(report).toContain('3. Admitted: ready');
    expect(report).not.toContain('OP only');

    const removed = disconnectMyMachine('studio-laptop', stateRoot);
    expect(removed.removed).toBe(true);
    expect(listMyMachines(stateRoot)).toHaveLength(0);
  });

  test('fails closed and admits 0 machines when sanitize fails or trial task fails', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'my-machines-fail-'));
    temps.push(stateRoot);

    const badSanitize = await connectMyMachine(
      { id: 'dirty-box', platform: 'linux', workspaceDir: join(stateRoot, 'w1'), stateRoot },
      { sanitizeProbe: () => ({ ok: false, checks: [], reason: 'insufficient disk headroom' }) },
    );
    expect(badSanitize.ok).toBe(false);
    expect(badSanitize.stage).toBe('sanitize');
    expect(listMyMachines(stateRoot)).toHaveLength(0);

    const badTrial = await connectMyMachine(
      { id: 'flaky-box', platform: 'linux', workspaceDir: join(stateRoot, 'w2'), stateRoot },
      {
        runTrialTask: () => ({
          ok: false,
          taskId: 'trial-flaky',
          durationMs: 12,
          exitCode: 1,
          summary: 'failed',
          reason: 'sandbox command returned exit 1',
        }),
      },
    );
    expect(badTrial.ok).toBe(false);
    expect(badTrial.stage).toBe('trial');
    expect(listMyMachines(stateRoot)).toHaveLength(0);
  });

  test('rejects internal seat names and internal HQ workspace paths', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'my-machines-reject-'));
    temps.push(stateRoot);

    const seatName = await connectMyMachine({ id: 'HAND-01', stateRoot });
    expect(seatName.ok).toBe(false);
    expect(seatName.stage).toBe('sanitize');
    expect(seatName.error).toContain('internal seat name');

    const hqPath = await connectMyMachine({
      id: 'home-pc',
      workspaceDir: join(stateRoot, ['elanous', 'hq'].join('-'), 'seats'),
      stateRoot,
    });
    expect(hqPath.ok).toBe(false);
    expect(hqPath.stage).toBe('sanitize');
    expect(hqPath.error).toContain('internal path segment');
    expect(listMyMachines(stateRoot)).toHaveLength(0);
  });
});
