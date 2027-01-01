import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resetOpsValuesMemo, setOpsValue } from '../kit/ops-values/live.js';
import {
  formatRetryBudgetExhaustedCard,
  loadOfficeRolloutPolicy,
  officeRolloutLockPath,
  readOfficeRollout,
  retryOfficeRollout,
  runOfficeRollout,
  saveOfficeRolloutState,
  type OfficeRolloutStage,
  type StageOutcome,
  type OfficeRolloutRunner,
} from './office-rollout.js';

let root: string;
let clockMs = Date.parse('2026-12-22T01:00:00Z');
const tickNow = () => new Date((clockMs += 1000));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'office-rollout-'));
  clockMs = Date.parse('2026-12-22T01:00:00Z');
  resetOpsValuesMemo();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  resetOpsValuesMemo();
});

describe('OFFICE-ROLLOUT-RETRY-FROM-STAGE', () => {
  test('an unknown device response cannot become a completed stage', async () => {
    const result = await runOfficeRollout({ rolloutId: 'unknown-device', pcIds: ['pc-1'], stateRoot: root,
      runner: { runStage: () => ({ ok: 'unknown' } as unknown as StageOutcome) } });
    expect(result.ledger?.pcs['pc-1']?.status).toBe('failed');
    expect(result.ledger?.pcs['pc-1']?.receipts.install).toBeUndefined();
    expect(result.ledger?.pcs['pc-1']?.lastReason).toBe('Invalid device stage outcome');
  });
  test('C1 + C2: retrying two failed PCs resumes both from their failed stages, skips succeeded PC/stages, and emits one retry-budget-exhausted card', async () => {
    const calls: string[] = [];
    let doctorPassForPc2 = false;
    let codePassForPc3 = false;

    const runner = {
      runStage(pcId: string, stage: OfficeRolloutStage): StageOutcome {
        calls.push(`${pcId}:${stage}`);
        if (pcId === 'pc-01') return { ok: true, detail: `${stage} ok` };
        if (pcId === 'pc-02') {
          if (stage === 'doctor' && !doctorPassForPc2) return { ok: false, reason: 'doctor runtime missing' };
          return { ok: true, detail: `${stage} ok` };
        }
        if (pcId === 'pc-03') {
          if (stage === 'code' && !codePassForPc3) return { ok: false, reason: 'relay 503 unreachable' };
          return { ok: true, detail: `${stage} ok` };
        }
        return { ok: true };
      },
    };

    const initial = await runOfficeRollout({
      rolloutId: 'rollout-1',
      pcIds: ['pc-01', 'pc-02', 'pc-03'],
      runner,
      stateRoot: root,
      runId: 'run-initial',
      now: tickNow,
    });

    expect(initial.ok).toBe(true);
    expect(calls).toEqual([
      'pc-01:install', 'pc-01:doctor', 'pc-01:code',
      'pc-02:install', 'pc-02:doctor',
      'pc-03:install', 'pc-03:doctor', 'pc-03:code',
    ]);

    // First retry leaves pc-03 failing once (retriesUsed=1 of policy budget 2), while pc-02 is still at doctor if we fix pc-02 only on retry 2.
    calls.length = 0;
    const retry1 = await retryOfficeRollout({ rolloutId: 'rollout-1', runner, stateRoot: root, runId: 'run-retry-1', now: tickNow });
    expect(retry1.ok).toBe(true);
    expect(retry1.targetedPcs).toEqual(['pc-02', 'pc-03']);
    expect(retry1.skippedSucceededPcs).toEqual(['pc-01']);
    expect(retry1.successfulStagesRerun).toBe(0);
    expect(retry1.exhaustedCards).toEqual([]);
    expect(calls).toEqual(['pc-02:doctor', 'pc-03:code']);

    // Second retry: pc-02 recovers from doctor -> code; pc-03 retries from code, fails again, and exhausts budget (2/2).
    calls.length = 0;
    doctorPassForPc2 = true;
    const retry2 = await retryOfficeRollout({ rolloutId: 'rollout-1', runner, stateRoot: root, runId: 'run-retry-2', now: tickNow });
    expect(retry2.ok).toBe(true);
    expect(retry2.targetedPcs).toEqual(['pc-02', 'pc-03']);
    expect(retry2.skippedSucceededPcs).toEqual(['pc-01']);
    expect(retry2.successfulStagesRerun).toBe(0);
    expect(retry2.resumedFromStage).toEqual([
      { pcId: 'pc-02', stage: 'doctor', halfDone: false, outcome: 'succeeded' },
      { pcId: 'pc-03', stage: 'code', halfDone: false, outcome: 'needs-human' },
    ]);
    expect(calls).toEqual(['pc-02:doctor', 'pc-02:code', 'pc-03:code']);
    expect(retry2.exhaustedCards).toHaveLength(1);
    expect(retry2.exhaustedCards[0]).toMatchObject({
      kind: 'retry-budget-exhausted',
      status: 'needs-human',
      pcId: 'pc-03',
      failedStage: 'code',
      retriesUsed: 2,
      retryBudget: 2,
      lastReason: 'relay 503 unreachable',
    });
    expect(formatRetryBudgetExhaustedCard(retry2.exhaustedCards[0]!)).toContain('Last reason: relay 503 unreachable');

    // Subsequent retry does not re-run pc-01, pc-02, or exhausted pc-03, and still shows exactly 1 card.
    calls.length = 0;
    codePassForPc3 = true;
    const retry3 = await retryOfficeRollout({ rolloutId: 'rollout-1', runner, stateRoot: root, runId: 'run-retry-3', now: tickNow });
    expect(retry3.ok).toBe(true);
    expect(calls).toEqual([]);
    expect(retry3.exhaustedCards).toHaveLength(1);
    expect(retry3.newlyExhaustedCards).toEqual([]);
  });

  test('C2: retry budget per PC comes from policy overlaid by ops-values ledger', async () => {
    expect(loadOfficeRolloutPolicy({ stateRoot: root }).retryBudgetPerPc).toBe(2);

    const setRes = await setOpsValue(
      { key: 'office-rollout.yaml#retry_budget_per_pc', value: '1', by: 'OP', why: 'tighten retry cap for office batch' },
      { stateRoot: root },
    );
    expect(setRes.ok).toBe(true);
    expect(loadOfficeRolloutPolicy({ stateRoot: root }).retryBudgetPerPc).toBe(1);

    const calls: string[] = [];
    const runner = {
      runStage(pcId: string, stage: OfficeRolloutStage): StageOutcome {
        calls.push(`${pcId}:${stage}`);
        if (stage === 'doctor') return { ok: false, reason: 'uac prompt timed out' };
        return { ok: true };
      },
    };
    await runOfficeRollout({ rolloutId: 'rollout-policy', pcIds: ['pc-a'], runner, stateRoot: root, runId: 'init', now: tickNow });
    calls.length = 0;
    const retry = await retryOfficeRollout({ rolloutId: 'rollout-policy', runner, stateRoot: root, runId: 'retry-1', now: tickNow });
    expect(retry.ok).toBe(true);
    expect(calls).toEqual(['pc-a:doctor']);
    expect(retry.exhaustedCards).toHaveLength(1);
    expect(retry.exhaustedCards[0]).toMatchObject({
      pcId: 'pc-a',
      failedStage: 'doctor',
      retriesUsed: 1,
      retryBudget: 1,
      lastReason: 'uac prompt timed out',
    });
  });

  test('E1: PC rebooted mid-install detects half-done and re-runs install, not doctor', async () => {
    const calls: string[] = [];
    const stamp = tickNow().toISOString();
    saveOfficeRolloutState({
      schemaVersion: 1,
      rolloutId: 'rollout-reboot',
      lastRunId: 'crashed-run',
      pcs: {
        'pc-reboot': {
          pcId: 'pc-reboot',
          status: 'failed',
          retriesUsed: 0,
          failedStage: null,
          inProgressStage: 'install',
          lastReason: 'connection lost during reboot',
          receipts: {},
          updatedAt: stamp,
        },
      },
      cards: {},
      createdAt: stamp,
      updatedAt: stamp,
    }, root);

    const retry = await retryOfficeRollout({
      rolloutId: 'rollout-reboot',
      stateRoot: root,
      runId: 'resume-after-reboot',
      now: tickNow,
      runner: {
        probeStage: (_pcId, stage) => (stage === 'install' ? 'half-done' : 'pending'),
        runStage: (pcId, stage) => {
          calls.push(`${pcId}:${stage}`);
          return { ok: true };
        },
      },
    });

    expect(retry.ok).toBe(true);
    expect(retry.resumedFromStage).toEqual([{ pcId: 'pc-reboot', stage: 'install', halfDone: true, outcome: 'succeeded' }]);
    expect(calls).toEqual(['pc-reboot:install', 'pc-reboot:doctor', 'pc-reboot:code']);
    expect(retry.exhaustedCards).toEqual([]);
  });

  test('E2: code already redeemed skips apply stage as idempotent success, not failure', async () => {
    const calls: string[] = [];
    const stamp = tickNow().toISOString();
    saveOfficeRolloutState({
      schemaVersion: 1,
      rolloutId: 'rollout-redeem',
      lastRunId: 'init',
      pcs: {
        'pc-redeemed-probe': {
          pcId: 'pc-redeemed-probe',
          status: 'failed',
          retriesUsed: 0,
          failedStage: 'code',
          inProgressStage: null,
          lastReason: 'stale timeout',
          receipts: {
            install: { stage: 'install', status: 'completed', completedAt: stamp, runId: 'init' },
            doctor: { stage: 'doctor', status: 'completed', completedAt: stamp, runId: 'init' },
          },
          updatedAt: stamp,
        },
        'pc-redeemed-err': {
          pcId: 'pc-redeemed-err',
          status: 'failed',
          retriesUsed: 0,
          failedStage: 'code',
          inProgressStage: null,
          lastReason: 'stale timeout',
          receipts: {
            install: { stage: 'install', status: 'completed', completedAt: stamp, runId: 'init' },
            doctor: { stage: 'doctor', status: 'completed', completedAt: stamp, runId: 'init' },
          },
          updatedAt: stamp,
        },
      },
      cards: {},
      createdAt: stamp,
      updatedAt: stamp,
    }, root);

    const retry = await retryOfficeRollout({
      rolloutId: 'rollout-redeem',
      stateRoot: root,
      runId: 'retry-redeem',
      now: tickNow,
      runner: {
        probeStage: (pcId, stage) => (pcId === 'pc-redeemed-probe' && stage === 'code' ? 'already-redeemed' : 'pending'),
        runStage: (pcId, stage) => {
          calls.push(`${pcId}:${stage}`);
          if (pcId === 'pc-redeemed-err' && stage === 'code') {
            return { ok: false, alreadyRedeemed: true, reason: 'code already redeemed on device' };
          }
          return { ok: true };
        },
      },
    });

    expect(retry.ok).toBe(true);
    expect(retry.successfulStagesRerun).toBe(0);
    // probe skipped running runStage for pc-redeemed-probe, while pc-redeemed-err's already-redeemed result also succeeded cleanly
    expect(calls).toEqual(['pc-redeemed-err:code']);
    const saved = readOfficeRollout('rollout-redeem', root)!;
    expect(saved.pcs['pc-redeemed-probe']?.status).toBe('succeeded');
    expect(saved.pcs['pc-redeemed-probe']?.receipts.code?.status).toBe('skipped-already-redeemed');
    expect(saved.pcs['pc-redeemed-err']?.status).toBe('succeeded');
    expect(saved.pcs['pc-redeemed-err']?.receipts.code?.status).toBe('skipped-already-redeemed');
    expect(retry.exhaustedCards).toEqual([]);
  });

  test('E3: retry while first run is still live is refused, leaving one run', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let startedFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => { startedFirst = resolve; });

    const calls: string[] = [];
    const firstPromise = runOfficeRollout({
      rolloutId: 'rollout-live',
      pcIds: ['pc-1'],
      stateRoot: root,
      runId: 'run-live-1',
      now: tickNow,
      runner: {
        async runStage(pcId, stage) {
          calls.push(`first:${pcId}:${stage}`);
          if (stage === 'install') {
            startedFirst();
            await firstGate;
          }
          return { ok: true };
        },
      },
    });

    await firstStarted;
    const concurrentRetry = await retryOfficeRollout({
      rolloutId: 'rollout-live',
      stateRoot: root,
      runId: 'retry-while-live',
      now: tickNow,
      runner: {
        runStage(pcId, stage) {
          calls.push(`second:${pcId}:${stage}`);
          return { ok: true };
        },
      },
    });

    expect(concurrentRetry.ok).toBe(false);
    expect(concurrentRetry.refused).toBe('run-already-live');
    expect(concurrentRetry.activeRunId).toBe('run-live-1');
    expect(concurrentRetry.stagesExecuted).toEqual([]);

    releaseFirst();
    const firstResult = await firstPromise;
    expect(firstResult.ok).toBe(true);
    expect(calls).toEqual(['first:pc-1:install', 'first:pc-1:doctor', 'first:pc-1:code']);
  });

  test('failed device probe does not turn a failed PC into success', async () => {
    const runner: OfficeRolloutRunner = { runStage: () => ({ ok: false, reason: 'offline' }) };
    await runOfficeRollout({ rolloutId: 'probe-offline', pcIds: ['pc-1'], stateRoot: root, runner });
    const result = await retryOfficeRollout({ rolloutId: 'probe-offline', stateRoot: root,
      runner: { probeStage: () => { throw new Error('device offline'); }, runStage: () => ({ ok: true }) } });
    expect(result.ledger?.pcs['pc-1']?.status).not.toBe('succeeded');
  });

  test('initial probe failure records failure without executing the stage', async () => {
    const calls: string[] = [];
    const result = await runOfficeRollout({ rolloutId: 'initial-probe-failed', pcIds: ['pc-1'], stateRoot: root,
      runner: { probeStage: () => { throw new Error('offline'); }, runStage: (_pc, stage) => { calls.push(stage); return { ok: true }; } } });
    expect(calls).toEqual([]);
    expect(result.ledger?.pcs['pc-1']?.status).toBe('failed');
    expect(result.ledger?.pcs['pc-1']?.receipts.install).toBeUndefined();
    expect(readOfficeRollout('initial-probe-failed', root)?.pcs['pc-1']?.lastReason).toBe('device probe failed');
  });

  test('unknown device probe does not run a fresh stage', async () => {
    const calls: string[] = [];
    const result = await runOfficeRollout({ rolloutId: 'unknown-probe', pcIds: ['pc-1'], stateRoot: root,
      runner: { probeStage: () => 'unknown' as never, runStage: (_pc, stage) => { calls.push(stage); return { ok: true }; } } });
    expect(calls).toEqual([]);
    expect(result.ledger?.pcs['pc-1']?.status).toBe('failed');
    expect(result.ledger?.pcs['pc-1']?.receipts.install).toBeUndefined();
  });

  test('unknown interrupted stage is not executed again', async () => {
    const stamp = tickNow().toISOString();
    saveOfficeRolloutState({ schemaVersion: 1, rolloutId: 'interrupted-unknown', lastRunId: 'interrupted',
      pcs: { 'pc-1': { pcId: 'pc-1', status: 'failed', retriesUsed: 0, failedStage: null,
        inProgressStage: 'install', lastReason: 'connection lost', receipts: {}, updatedAt: stamp } },
      cards: {}, createdAt: stamp, updatedAt: stamp }, root);
    const calls: string[] = [];
    const result = await retryOfficeRollout({ rolloutId: 'interrupted-unknown', stateRoot: root,
      runner: { probeStage: () => 'unknown' as never, runStage: (_pc, stage) => { calls.push(stage); return { ok: true }; } } });
    expect(calls).toEqual([]);
    expect(result.ledger?.pcs['pc-1']?.status).not.toBe('succeeded');
    const repeated = await retryOfficeRollout({ rolloutId: 'interrupted-unknown', stateRoot: root,
      runner: { probeStage: () => null, runStage: (_pc, stage) => { calls.push(stage); return { ok: true }; } } });
    expect(calls).toEqual([]);
    expect(repeated.ledger?.pcs['pc-1']?.status).not.toBe('succeeded');
  });

  test('a device that could not be asked uses up no retry and is finished when it answers again', async () => {
    const fail: OfficeRolloutRunner = { runStage: () => ({ ok: false, reason: 'offline' }) };
    await runOfficeRollout({ rolloutId: 'unknown-then-back', pcIds: ['pc-1'], stateRoot: root, runner: fail });
    const calls: string[] = [];
    for (let i = 0; i < 5; i++) {
      const blind = await retryOfficeRollout({ rolloutId: 'unknown-then-back', stateRoot: root,
        runner: { probeStage: () => 'unknown' as never, runStage: (_pc, stage) => { calls.push(stage); return { ok: true }; } } });
      expect(blind.ledger?.pcs['pc-1']).toMatchObject({ status: 'failed', retriesUsed: 0 });
      expect(blind.newlyExhaustedCards).toEqual([]);
    }
    expect(calls).toEqual([]);
    const back = await retryOfficeRollout({ rolloutId: 'unknown-then-back', stateRoot: root,
      runner: { probeStage: () => 'pending', runStage: (_pc, stage) => { calls.push(stage); return { ok: true }; } } });
    expect(back.ledger?.pcs['pc-1']).toMatchObject({ status: 'succeeded', retriesUsed: 1 });
    expect(calls).toEqual(['install', 'doctor', 'code']);
  });

  test('interrupted stage already completed on device is not executed twice', async () => {
    const stamp = tickNow().toISOString();
    saveOfficeRolloutState({
      schemaVersion: 1, rolloutId: 'interrupted-completed', lastRunId: 'interrupted',
      pcs: { 'pc-1': { pcId: 'pc-1', status: 'failed', retriesUsed: 0,
        failedStage: null, inProgressStage: 'install', lastReason: 'connection lost', receipts: {}, updatedAt: stamp } },
      cards: {}, createdAt: stamp, updatedAt: stamp,
    }, root);
    const calls: string[] = [];
    const result = await retryOfficeRollout({ rolloutId: 'interrupted-completed', stateRoot: root, runId: 'recovered',
      runner: {
        probeStage: (_pc, stage) => stage === 'install' ? 'completed' : 'pending',
        runStage: (_pc, stage) => { calls.push(stage); return { ok: true }; },
      },
    });
    expect(calls).toEqual(['doctor', 'code']);
    expect(result.ledger?.pcs['pc-1']?.receipts.install?.runId).toBe('recovered');
    expect(result.ledger?.pcs['pc-1']?.status).toBe('succeeded');
  });

  test('malformed adapter success is not recorded as a completed stage', async () => {
    const result = await runOfficeRollout({
      rolloutId: 'malformed-response', pcIds: ['pc-1'], stateRoot: root,
      runner: { runStage: () => ({ ok: 'yes' } as unknown as StageOutcome) },
    });
    expect(result.ledger?.pcs['pc-1']?.status).toBe('failed');
    expect(result.ledger?.pcs['pc-1']?.receipts.install).toBeUndefined();
    expect(result.stagesExecuted).toEqual([{ pcId: 'pc-1', stage: 'install', outcome: 'failed' }]);
  });

  test('concurrent retry in another process is refused without losing the winning record', async () => {
    const initial = await runOfficeRollout({
      rolloutId: 'cross-process', pcIds: ['pc-1'], stateRoot: root, runId: 'initial',
      runner: { runStage: () => ({ ok: false, reason: 'offline' }) },
    });
    expect(initial.ok).toBe(true);
    const ready = join(root, 'ready');
    const release = join(root, 'release');
    const moduleUrl = new URL('./office-rollout.ts', import.meta.url).href;
    const script = `import { existsSync, writeFileSync } from 'node:fs';
      import { retryOfficeRollout } from ${JSON.stringify(moduleUrl)};
      const result = await retryOfficeRollout({ rolloutId: 'cross-process', stateRoot: process.argv[1], runId: 'winner', runner: {
        async runStage(_pc, stage) {
          if (stage === 'install') {
            writeFileSync(process.argv[2], 'ready');
            const until = Date.now() + 5000;
            while (!existsSync(process.argv[3]) && Date.now() < until) await Bun.sleep(10);
            if (!existsSync(process.argv[3])) return { ok: false, reason: 'test timeout' };
          }
          return { ok: true };
        }
      } });
      if (!result.ok) process.exit(1);`;
    const child = Bun.spawn([process.execPath, '--eval', script, root, ready, release], { stdout: 'ignore', stderr: 'ignore' });
    try {
      const deadline = Date.now() + 5000;
      while (!existsSync(ready) && Date.now() < deadline) await Bun.sleep(10);
      expect(existsSync(ready)).toBe(true);
      let calls = 0;
      const loser = await retryOfficeRollout({
        rolloutId: 'cross-process', stateRoot: root, runId: 'loser',
        runner: { runStage: () => { calls++; return { ok: true }; } },
      });
      expect(loser.refused).toBe('run-already-live');
      expect(loser.activeRunId).toBe('winner');
      expect(calls).toBe(0);
      writeFileSync(release, 'release');
      expect(await child.exited).toBe(0);
      const saved = readOfficeRollout('cross-process', root);
      expect(saved?.lastRunId).toBe('winner');
      expect(saved?.pcs['pc-1']?.status).toBe('succeeded');
      expect(saved?.pcs['pc-1']?.retriesUsed).toBe(1);
    } finally {
      child.kill();
      await child.exited;
    }
  }, 15000);

  test('initial rollout refuses a ledger created after its first read and before the run lock', async () => {
    const stamp = '2026-12-22T01:00:00.000Z';
    let calls = 0;
    let inserted = false;
    const result = await runOfficeRollout({
      rolloutId: 'rollout-race', pcIds: ['pc-1'], stateRoot: root, runId: 'loser',
      now: () => {
        if (!inserted) {
          inserted = true;
          const moduleUrl = new URL('./office-rollout.ts', import.meta.url).href;
          const script = `import { runOfficeRollout } from ${JSON.stringify(moduleUrl)};
            const result = await runOfficeRollout({ rolloutId: 'rollout-race', pcIds: ['pc-2'], stateRoot: process.argv[1], runId: 'winner', runner: { runStage: () => ({ ok: true }) } });
            if (!result.ok) process.exit(1);`;
          const child = spawnSync(process.execPath, ['--eval', script, root], { encoding: 'utf8', timeout: 30000 });
          expect(child.status).toBe(0);
        }
        return new Date(stamp);
      },
      runner: { runStage: () => { calls++; return { ok: true }; } },
    });
    expect(result.refused).toBe('rollout-already-exists');
    expect(calls).toBe(0);
    const winner = readOfficeRollout('rollout-race', root);
    expect(winner?.lastRunId).toBe('winner');
    expect(Object.keys(winner?.pcs ?? {})).toEqual(['pc-2']);
    expect(winner?.pcs['pc-2']?.status).toBe('succeeded');
  });

  test('loadOfficeRolloutPolicy fails closed on malformed policy', () => {
    const badRepo = mkdtempSync(join(tmpdir(), 'bad-policy-'));
    try {
      mkdirSync(join(badRepo, 'graphs', 'policies'), { recursive: true });
      writeFileSync(join(badRepo, 'graphs', 'policies', 'office-rollout.yaml'), 'version: 1\nstages: [install]\nretry_budget_per_pc: 0\n');
      expect(() => loadOfficeRolloutPolicy({ repoRoot: badRepo, stateRoot: root })).toThrow('office-rollout.yaml.stages');
    } finally {
      rmSync(badRepo, { recursive: true, force: true });
    }
  });

  test('reclaims a stale lock from a dead pid', async () => {
    const stamp = tickNow().toISOString();
    saveOfficeRolloutState({
      schemaVersion: 1,
      rolloutId: 'rollout-stale',
      lastRunId: 'dead-run',
      pcs: {
        'pc-1': {
          pcId: 'pc-1',
          status: 'failed',
          retriesUsed: 0,
          failedStage: 'doctor',
          inProgressStage: null,
          lastReason: 'crashed',
          receipts: { install: { stage: 'install', status: 'completed', completedAt: stamp, runId: 'dead-run' } },
          updatedAt: stamp,
        },
      },
      cards: {},
      createdAt: stamp,
      updatedAt: stamp,
    }, root);
    writeFileSync(officeRolloutLockPath('rollout-stale', root), JSON.stringify({ runId: 'dead-run', pid: 999_999_999, startedAt: stamp }));

    const retry = await retryOfficeRollout({
      rolloutId: 'rollout-stale',
      stateRoot: root,
      runId: 'recover-stale',
      now: tickNow,
      runner: { runStage: () => ({ ok: true }) },
    });
    expect(retry.ok).toBe(true);
    expect(readOfficeRollout('rollout-stale', root)?.pcs['pc-1']?.status).toBe('succeeded');
  });
});
