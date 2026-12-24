// ELS-UPDATE-PENDING-NOT-FIRED: 12-22 16:08 install failed (approved-desired-changed), 16:10 pending.json (3af8f83c)
// never fired for >2h with no wait reason, and the 16:08 failure mail arrived at 18:12 without run ID or timestamp.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runUpdateAllStep, type UpdateAllGraphPorts, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo, type PendingMigration } from '../../../els/update-all-wave.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const GRAPH_PATH = join(ROOT, 'graphs/triggers/els-update-all.yaml');

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function mkRoot(prefix: string): string {
  const dir = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function fileProbes(now: () => Date): ConditionProbes {
  return {
    now,
    watch: async () => null,
    mtimeMs: (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null,
    readJson: (path) => { try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined; } catch { return undefined; } },
    readLines: () => [],
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };
}

function readPendingRaw(stateRoot: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(stateRoot, 'els', 'update-all', 'pending.json'), 'utf8')) as Record<string, unknown>;
}

test('pending requests fire after cooldown and follow the current build instead of their stale target', async () => {
  const root = mkRoot('els-pending-fire-');
  const stateRoot = join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(join(root, 'seat'), { recursive: true });
  const db = openTriggerRegistry(join(root, 'reg.db'));
  try {
    let clock = new Date('2026-12-22T16:08:00.000Z');
    const decl = readTriggerDecl('graphs/triggers/els-update-all.yaml', ROOT);
    registerTrigger(db, decl, { now: new Date('2026-12-22T16:00:00.000Z') });
    db.query("UPDATE graph_trigger_registry SET stage = 'live' WHERE graph_id = 'els-update-all'").run();
    const oldTarget1 = '1'.repeat(40);
    const oldTarget2 = '3af8f83c' + '0'.repeat(32);
    const currentDesired = 'b'.repeat(40);
    const waveIo = fileWaveIo(stateRoot);
    const cards: Array<{ owner: string; body: string }> = [];
    const dispatchedRunIds: string[] = [];
    let broken = false;

    const runOneGraph = async (runId: string) => {
      const ports: UpdateAllGraphPorts = {
        wave: waveIo,
        now: () => clock,
        runId,
        input: { launch: 'tick', actor: 'OP' },
        liveActor: () => ({ actor: 'OP', basis: 'env' }),
        rail: { open: () => ({ ok: true, id: `rail-${runId}` }), close: () => {} },
        incidents: null,
        deps: (sender) => ({
          sender,
          target: () => ({ desired: currentDesired, installed: currentDesired }),
          prepare: async () => { if (broken) throw new Error('install-failed'); },
          list: async () => ({ panes: [{ address: 'local:human', host: 'local', reach: 'local', kind: 'codex', seat: 'DIRECTOR', state: 'idle', cwd: '/seats/DIRECTOR', pid: 10 }], hosts: [{ name: 'local', reach: 'local' }] }),
          seats: () => [],
          now: () => clock.getTime(),
          sleep: async () => {},
        }) as never,
      };
      return runGraph(GRAPH_PATH, {
        runId,
        quiet: true,
        deps: {
          root,
          runBash: async (body) => {
            const step = /update-all-graph-node\.ts" (\w+)/.exec(body)?.[1] as UpdateAllStep;
            return { stdout: `${JSON.stringify({ step, ...(await runUpdateAllStep(step, ports)) })}\n`, stderr: '', exitCode: 0 };
          },
        },
      });
    };

    const deps: TriggerTickDeps = {
      now: () => clock,
      probes: fileProbes(() => clock),
      vars: { seatState: join(root, 'seat'), stateRoot },
      runGraph: async (_decl, _input, runId) => {
        dispatchedRunIds.push(runId);
        const run = await runOneGraph(runId);
        return run.status === 'done'
          ? { status: 'done', runId }
          : { status: 'failed', runId, error: run.reason ?? 'failed' };
      },
      postCard: async (owner, body) => { cards.push({ owner, body }); return `card-${cards.length}`; },
      scheduleAction: async () => {},
    };

    // Both queued standing approvals must fire and use the current desired build.
    waveIo.enqueue('OP', oldTarget1);
    const tick1 = await tickTriggers(db, deps, { only: 'els-update-all' });
    expect(tick1.filter(e => e.event === 'exception')).toEqual([]);
    expect(dispatchedRunIds).toHaveLength(1);
    expect(readPendingRaw(stateRoot)).toMatchObject({ pending: 'no' });
    expect(waveIo.read()?.desired).toBe(currentDesired);
    expect(waveIo.read()?.rc).toBe(0);

    await Bun.sleep(10);
    clock = new Date('2026-12-22T16:10:01.000Z');
    waveIo.enqueue('OP', oldTarget2);
    const tick2 = await tickTriggers(db, deps, { only: 'els-update-all' });
    expect(dispatchedRunIds).toHaveLength(2);
    expect(tick2.some(e => e.event === 'exception')).toBe(false);
    expect(readPendingRaw(stateRoot)).toMatchObject({ pending: 'no' });
    expect(waveIo.read()?.desired).toBe(currentDesired);
    expect(waveIo.read()?.rc).toBe(0);
    expect(cards.filter(c => c.body.startsWith('[graph-trigger exception]'))).toHaveLength(0);

    // A wave that really fails still says which run, when and why.
    await Bun.sleep(10);
    clock = new Date('2026-12-22T16:13:00.000Z');
    broken = true;
    waveIo.enqueue('OP', currentDesired);
    const tick3 = await tickTriggers(db, deps, { only: 'els-update-all' });
    expect(tick3.some(e => e.event === 'exception')).toBe(true);
    expect(readPendingRaw(stateRoot)).toMatchObject({ pending: 'no', closedReason: 'install-failed' });
    const failed = cards.filter(c => c.body.startsWith('[graph-trigger exception]'));
    expect(failed).toHaveLength(1);
    expect(failed[0]!.body).toContain(`Run: ${dispatchedRunIds[2]} at 2026-12-22T16:13:00.000Z`);
    expect(failed[0]!.body).toContain('install-failed');
  } finally {
    db.close();
  }
});

test('held pending request leaves a one-line wait reason, does not touch human tabs, and runs once hold lifts', async () => {
  const root = mkRoot('els-pending-hold-');
  const stateRoot = join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const waveIo = fileWaveIo(stateRoot);
  const desired = 'c'.repeat(40);
  const clock = new Date('2026-12-22T16:12:00.000Z');
  let held = true;
  const migratedTabs: string[] = [];

  waveIo.enqueue('OP', desired);
  const pendingBefore = waveIo.pending!() as PendingMigration;
  expect(pendingBefore.target).toBe(desired);

  const runWithPorts = async (runId: string) => {
    const ports: UpdateAllGraphPorts = {
      wave: waveIo,
      now: () => clock,
      runId,
      input: { launch: 'tick', actor: 'OP' },
      liveActor: () => ({ actor: 'OP', basis: 'env' }),
      rail: { open: () => ({ ok: true, id: `rail-${runId}` }), close: () => {} },
      incidents: null,
      // main b51f61ffb8 defines the hold ledger owner field.
      hold: () => (held ? { reason: 'human demo', owner: 'OP', setAt: clock.toISOString(), until: '2026-12-22T16:20:00.000Z' } : null),
      deps: (sender) => ({
        sender,
        target: () => ({ desired, installed: desired }),
        prepare: async () => {},
        list: async () => ({
          hosts: [{ name: 'local', reach: 'local' }],
          panes: [
            { address: 'local:human', host: 'local', reach: 'local', kind: 'codex', seat: 'DIRECTOR', state: 'idle', cwd: '/seats/DIRECTOR', pid: 10 },
            { address: 'local:eln1', host: 'local', reach: 'local', kind: 'eln', seat: 'TR1', state: 'idle', cwd: '/seats/TR1', pid: 20 },
          ],
        }),
        seats: () => [migratedTabs.includes('TR1')
          ? { id: 'tui:21', ownerPid: 21, alive: true, kind: 'tui', seat: 'TR1', workdir: '/seats/TR1', sessionId: 's-TR1', startedAt: 2, build: { sha: desired, source: 'installed' } }
          : { id: 'tui:20', ownerPid: 20, alive: true, kind: 'tui', seat: 'TR1', workdir: '/seats/TR1', sessionId: 's-TR1', startedAt: 1, build: { sha: '0'.repeat(40), source: 'installed' } }],
        processTree: () => new Map([[21, 20]]),
        migrate: async (seat: string) => {
          migratedTabs.push(seat);
          return { status: 'success', reason: 'waiting' };
        },
        sleep: async () => {},
        now: () => clock.getTime(),
      }) as never,
    };
    return runGraph(GRAPH_PATH, {
      runId,
      quiet: true,
      deps: {
        root,
        runBash: async (body) => {
          const step = /update-all-graph-node\.ts" (\w+)/.exec(body)?.[1] as UpdateAllStep;
          return { stdout: `${JSON.stringify({ step, ...(await runUpdateAllStep(step, ports)) })}\n`, stderr: '', exitCode: 0 };
        },
      },
    });
  };

  // While held: actor records a one-line waitReason on pending.json and keeps pending=yes; restart/re-tick neither loses nor duplicates it.
  const heldRun1 = await runWithPorts('held-1');
  expect(heldRun1.path).toEqual(['actor', 'done']);
  const duringHold = readPendingRaw(stateRoot);
  expect(duringHold.pending).toBe('yes');
  expect(typeof duringHold.waitReason).toBe('string');
  expect(String(duringHold.waitReason)).toContain('human demo');
  expect(migratedTabs).toEqual([]);

  const heldRun2 = await runWithPorts('held-2');
  expect(heldRun2.path).toEqual(['actor', 'done']);
  expect(waveIo.pending!()?.id).toBe(pendingBefore.id);

  // Lift hold: pending request starts, skips human (codex) tab, migrates eln tab, and closes pending.json.
  held = false;
  const liveRun = await runWithPorts('live-1');
  expect(liveRun.status).toBe('done');
  expect(migratedTabs).toEqual(['TR1']);
  expect(migratedTabs).not.toContain('DIRECTOR');
  expect(readPendingRaw(stateRoot)).toMatchObject({ pending: 'no' });
  expect(waveIo.pending!()).toBeNull();
});

test('self-check 3: failed wave result is preserved when remote or install fails (never unknown-as-fine)', async () => {
  const root = mkRoot('els-pending-fail-kept-');
  const stateRoot = join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const waveIo = fileWaveIo(stateRoot);
  const clock = new Date('2026-12-22T16:15:00.000Z');
  const desired = 'd'.repeat(40);
  const stale = 'e'.repeat(40);
  waveIo.enqueue('OP', stale);

  const ports: UpdateAllGraphPorts = {
    wave: waveIo,
    now: () => clock,
    runId: 'fail-kept-1',
    input: { launch: 'tick', actor: 'OP' },
    liveActor: () => ({ actor: 'OP', basis: 'env' }),
    rail: { open: () => ({ ok: true, id: 'rail-fail-1' }), close: () => {} },
    incidents: null,
    deps: (sender) => ({
      sender,
      target: () => ({ desired, installed: desired }),
      prepare: async () => { throw new Error('install-failed'); },
    }) as never,
  };
  const run = await runGraph(GRAPH_PATH, {
    runId: 'fail-kept-1',
    quiet: true,
    deps: {
      root,
      runBash: async (body) => {
        const step = /update-all-graph-node\.ts" (\w+)/.exec(body)?.[1] as UpdateAllStep;
        return { stdout: `${JSON.stringify({ step, ...(await runUpdateAllStep(step, ports)) })}\n`, stderr: '', exitCode: 0 };
      },
    },
  });
  expect(run.status).toBe('failed');
  expect(waveIo.read()?.rc).toBe(1);
  expect(waveIo.read()?.reason).toBe('install-failed');
  expect(readPendingRaw(stateRoot)).toMatchObject({ pending: 'no', closedReason: 'install-failed' });
});
