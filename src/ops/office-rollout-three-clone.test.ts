import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOfficeRollout, retryOfficeRollout, runOfficeRollout, type OfficeRolloutPcAdapter, type OfficeRolloutStage } from './office-rollout.js';

test('three devices resume after the second disconnects during doctor without repeating completed stages', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rollout-three-'));
  try {
    const calls: string[] = [];
    let powered = true;
    let interrupted = false;
    const device: OfficeRolloutPcAdapter = {
      runStage(pc, stage: OfficeRolloutStage) {
        calls.push(`${pc}:${stage}`);
        if (pc === 'pc-2' && stage === 'doctor' && !interrupted) {
          powered = false;
          interrupted = true;
          return { ok: false, reason: 'device powered off' };
        }
        if (pc === 'pc-2' && !powered) return { ok: false, reason: 'device powered off' };
        return { ok: true };
      },
    };
    const first = await runOfficeRollout({ rolloutId: 'three', pcIds: ['pc-1', 'pc-2', 'pc-3'], stateRoot: root, device, runId: 'first' });
    expect(first.ledger?.pcs['pc-2']?.status).toBe('failed');
    expect(first.ledger?.pcs['pc-2']?.failedStage).toBe('doctor');
    expect(powered).toBe(false);
    powered = true;
    const retry = await retryOfficeRollout({ rolloutId: 'three', stateRoot: root, device, runId: 'retry' });
    expect(retry.ok).toBe(true);
    expect(retry.targetedPcs).toEqual(['pc-2']);
    expect(retry.successfulStagesRerun).toBe(0);
    expect(calls).toEqual([
      'pc-1:install', 'pc-1:doctor', 'pc-1:code',
      'pc-2:install', 'pc-2:doctor',
      'pc-3:install', 'pc-3:doctor', 'pc-3:code',
      'pc-2:doctor', 'pc-2:code',
    ]);
    const saved = readOfficeRollout('three', root);
    for (const pc of ['pc-1', 'pc-2', 'pc-3']) {
      expect(saved?.pcs[pc]?.status).toBe('succeeded');
      expect(Object.keys(saved!.pcs[pc]!.receipts).sort()).toEqual(['code', 'doctor', 'install']);
      for (const stage of ['install', 'doctor', 'code'] as const) {
        expect(saved!.pcs[pc]!.receipts[stage]).toMatchObject({ stage, status: 'completed' });
      }
    }
    expect(saved?.pcs['pc-2']?.receipts.install?.runId).toBe('first');
    expect(saved?.pcs['pc-2']?.receipts.doctor?.runId).toBe('retry');
    await retryOfficeRollout({ rolloutId: 'three', stateRoot: root, device, runId: 'again' });
    expect(calls).toHaveLength(10);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a concurrent retry is refused while the first retry holds the rollout lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rollout-lock-'));
  try {
    await runOfficeRollout({ rolloutId: 'lock', pcIds: ['pc-1'], stateRoot: root, device: {
      runStage: (_pc, stage) => stage === 'doctor' ? { ok: false, reason: 'powered off' } : { ok: true },
    } });
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    let doctors = 0;
    const device: OfficeRolloutPcAdapter = { async runStage(_pc, stage) {
      if (stage === 'doctor') { doctors++; markStarted(); await gate; }
      return { ok: true };
    } };
    const first = retryOfficeRollout({ rolloutId: 'lock', stateRoot: root, device, runId: 'first-retry' });
    await started;
    try {
      const second = await retryOfficeRollout({ rolloutId: 'lock', stateRoot: root, device, runId: 'second-retry' });
      expect(second.refused).toBe('run-already-live');
      expect(second.ok).toBe(false);
    } finally { release(); }
    expect((await first).ok).toBe(true);
    expect(doctors).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a retry in another process is refused while a retry is live', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rollout-process-lock-'));
  const marker = join(root, 'started');
  const release = join(root, 'release');
  let first: ReturnType<typeof Bun.spawn> | undefined;
  try {
    await runOfficeRollout({ rolloutId: 'process', pcIds: ['pc-1'], stateRoot: root, device: {
      runStage: (_pc, stage) => stage === 'doctor' ? { ok: false, reason: 'powered off' } : { ok: true },
    } });
    const moduleUrl = pathToFileURL(join(import.meta.dir, 'office-rollout.ts')).href;
    const script = `
      import { retryOfficeRollout } from ${JSON.stringify(moduleUrl)};
      import { existsSync, writeFileSync } from 'node:fs';
      const [root, marker, release, mode] = process.argv.slice(1);
      const device = { async runStage(_pc, stage) {
        if (stage === 'doctor' && mode === 'first') {
          writeFileSync(marker, 'started');
          while (!existsSync(release)) await Bun.sleep(10);
        }
        return { ok: true };
      } };
      const result = await retryOfficeRollout({ rolloutId: 'process', stateRoot: root, device, runId: mode });
      console.log(JSON.stringify({ ok: result.ok, refused: result.refused, rerun: result.successfulStagesRerun }));
    `;
    const spawn = (mode: string) => Bun.spawn([process.execPath, '-e', script, root, marker, release, mode], { stdout: 'pipe', stderr: 'pipe' });
    first = spawn('first');
    const deadline = Date.now() + 10_000;
    while (!existsSync(marker) && Date.now() < deadline && first.exitCode === null) await Bun.sleep(10);
    expect(existsSync(marker)).toBe(true);
    const second = spawn('second');
    const secondOutput = await new Response(second.stdout).text();
    expect(await second.exited).toBe(0);
    expect(JSON.parse(secondOutput)).toMatchObject({ ok: false, refused: 'run-already-live' });
    writeFileSync(release, 'continue');
    const firstOutput = await new Response(first.stdout as ReadableStream<Uint8Array>).text();
    expect(await first.exited).toBe(0);
    expect(JSON.parse(firstOutput)).toMatchObject({ ok: true, rerun: 0 });
    expect(readOfficeRollout('process', root)?.pcs['pc-1']?.status).toBe('succeeded');
  } finally {
    writeFileSync(release, 'continue');
    if (first) await first.exited;
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test.each([
  ['install', 'connection lost while installer writes'],
  ['doctor', 'administrator approval required'],
] as const)('%s failure does not create a completion receipt', async (stage, reason) => {
  const root = mkdtempSync(join(tmpdir(), 'rollout-failure-'));
  try {
    const calls: string[] = [];
    let reconnected = false;
    const device: OfficeRolloutPcAdapter = {
      runStage(pc, current) {
        calls.push(`${pc}:${current}`);
        return current === stage && !reconnected ? { ok: false, reason, halfDone: stage === 'install' } : { ok: true };
      },
      probeStage: (_pc, current) => current === 'install' && reconnected ? 'half-done' : 'pending',
    };
    const result = await runOfficeRollout({ rolloutId: 'failure', pcIds: ['pc-1'], stateRoot: root, device, runId: 'first' });
    const pc = result.ledger!.pcs['pc-1']!;
    expect(pc.status).toBe('failed');
    expect(pc.failedStage).toBe(stage);
    expect(pc.lastReason).toBe(reason);
    expect(pc.receipts[stage]).toBeUndefined();
    expect(calls).toEqual(stage === 'install' ? ['pc-1:install'] : ['pc-1:install', 'pc-1:doctor']);
    if (stage === 'install') {
      reconnected = true;
      const retry = await retryOfficeRollout({ rolloutId: 'failure', stateRoot: root, device, runId: 'retry' });
      expect(retry.ok).toBe(true);
      expect(retry.successfulStagesRerun).toBe(0);
      expect(calls).toEqual(['pc-1:install', 'pc-1:install', 'pc-1:doctor', 'pc-1:code']);
      expect(readOfficeRollout('failure', root)?.pcs['pc-1']?.receipts.install?.runId).toBe('retry');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
