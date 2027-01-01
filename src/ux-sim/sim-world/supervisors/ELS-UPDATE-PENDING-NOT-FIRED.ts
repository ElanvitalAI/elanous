import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runUpdateAllStep, type UpdateAllGraphPorts, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo, newWave } from '../../../els/update-all-wave.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const graph = join(repo, 'graphs/triggers/els-update-all.yaml');
const latest = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-UPDATE-PENDING-NOT-FIRED',
  title: 'Pending updates start or explain waiting, preserve human tabs, and identify failures',
  async run(ctx) {
    const root = ctx.universeRoot;
    const stateRoot = join(root, 'state');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(join(root, 'seat'), { recursive: true });
    const wave = fileWaveIo(stateRoot);
    const db = openTriggerRegistry(join(root, 'registry.db'));
    let clock = new Date('2026-12-22T16:08:00.000Z');
    let held = true, broken = false;
    const migrated: string[] = [], runs: string[] = [], cards: string[] = [];
    const pending = () => JSON.parse(readFileSync(join(stateRoot, 'els/update-all/pending.json'), 'utf8'));
    const probes: ConditionProbes = {
      now: () => clock, watch: async () => null,
      mtimeMs: path => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null,
      readJson: path => { try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined; } catch { return undefined; } },
      readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
      handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
    };
    const execute = async (runId: string) => {
      const ports: UpdateAllGraphPorts = {
        wave, now: () => clock, runId, input: { launch: 'tick', actor: 'OP' },
        liveActor: () => ({ actor: 'OP', basis: 'env' }),
        rail: { open: () => ({ ok: true, id: `rail-${runId}` }), close: () => {} }, incidents: null,
        hold: () => held ? { reason: 'human demo', owner: 'OP', setAt: clock.toISOString(), until: '2026-12-22T16:20:00.000Z' } : null,
        deps: sender => ({ sender, target: () => ({ desired: latest, installed: latest }),
          prepare: async () => { if (broken) throw new Error('install-failed'); },
          list: async () => ({ hosts: [{ name: 'local', reach: 'local' }], panes: [
            { address: 'local:human', host: 'local', reach: 'local', kind: 'codex', seat: 'DIRECTOR', state: 'idle', cwd: '/seats/DIRECTOR', pid: 10 },
            { address: 'local:eln1', host: 'local', reach: 'local', kind: 'eln', seat: 'TR1', state: 'idle', cwd: '/seats/TR1', pid: 20 },
          ] }),
          seats: () => [migrated.includes('TR1')
            ? { id: 'tui:21', ownerPid: 21, alive: true, kind: 'tui', seat: 'TR1', workdir: '/seats/TR1', sessionId: 's-TR1', startedAt: 2, build: { sha: latest, source: 'installed' } }
            : { id: 'tui:20', ownerPid: 20, alive: true, kind: 'tui', seat: 'TR1', workdir: '/seats/TR1', sessionId: 's-TR1', startedAt: 1, build: { sha: '0'.repeat(40), source: 'installed' } }],
          processTree: () => new Map([[21, 20]]),
          migrate: async (seat: string) => { migrated.push(seat); return { status: 'success', reason: 'waiting' }; },
          sleep: async () => {}, now: () => clock.getTime(),
        }) as never,
      };
      return runGraph(graph, { runId, quiet: true, deps: { root, runBash: async body => {
        const step = /update-all-graph-node\.ts["']?\s+(\w+)/.exec(body)?.[1] as UpdateAllStep | undefined;
        if (!step) throw new Error(`unrecognized graph command: ${body}`);
        return { stdout: `${JSON.stringify({ step, ...(await runUpdateAllStep(step, ports)) })}\n`, stderr: '', exitCode: 0 };
      } } });
    };
    try {
      registerTrigger(db, readTriggerDecl('graphs/triggers/els-update-all.yaml', repo), { now: new Date('2026-12-22T16:00:00.000Z') });
      db.query("UPDATE graph_trigger_registry SET stage = 'live' WHERE graph_id = 'els-update-all'").run();
      const deps: TriggerTickDeps = { now: () => clock, probes, vars: { seatState: join(root, 'seat'), stateRoot },
        runGraph: async (_decl, _input, runId) => { runs.push(runId); const result = await execute(runId); return result.status === 'done' ? { status: 'done', runId } : { status: 'failed', runId, error: result.reason ?? 'failed' }; },
        postCard: async (_owner, body) => { cards.push(body); return 'sent'; }, scheduleAction: async () => {},
      };
      // The incident followed a prior completed wave; keep the empty-ledger case
      // visible in the separate main failure rather than claiming it is covered here.
      const previous = newWave(clock, 'tick');
      previous.phase = 'done';
      wave.write(previous);
      wave.enqueue('OP', '1'.repeat(40));
      const firstTick = await tickTriggers(db, deps, { only: 'els-update-all' });
      ctx.recorder.event('pending.first-tick', { events: firstTick, runs: runs.length });
      const waiting = pending();
      assert.equal(runs.length, 1);
      assert.equal(waiting.pending, 'yes');
      assert.match(waiting.waitReason, /^waiting: [^\r\n]*human demo[^\r\n]*$/);
      assert.deepEqual(migrated, []);
      ctx.recorder.event('pending.wait', { pending: waiting.pending, reason: waiting.waitReason, runs: runs.length });
      held = false;
      clock = new Date('2026-12-22T16:10:01.000Z');
      await tickTriggers(db, deps, { only: 'els-update-all' });
      assert.equal(runs.length, 2);
      assert.equal(pending().pending, 'no');
      assert.equal(wave.read()?.desired, latest);
      assert.equal(wave.read()?.rc, 0);
      assert.deepEqual(migrated, ['TR1']);
      await tickTriggers(db, deps, { only: 'els-update-all' });
      assert.equal(runs.length, 2);
      ctx.recorder.event('pending.completed', { pending: pending().pending, desired: wave.read()?.desired, migrated, runs: runs.length });
      await Bun.sleep(10);
      clock = new Date('2026-12-22T16:13:00.000Z');
      broken = true;
      wave.enqueue('OP', latest);
      const events = await tickTriggers(db, deps, { only: 'els-update-all' });
      assert.equal(events.some(e => e.event === 'exception'), true);
      assert.equal(pending().pending, 'no');
      assert.equal(pending().closedReason, 'install-failed');
      assert.equal(wave.read()?.rc, 1);
      const failures = cards.filter(body => body.startsWith('[graph-trigger exception]'));
      assert.equal(failures.length, 1);
      assert.ok(failures[0]!.includes(`Run: ${runs[2]} at 2026-12-22T16:13:00.000Z`));
      assert.ok(failures[0]!.includes('install-failed'));
      ctx.recorder.event('pending.failure', { run: runs[2], mail: failures[0], rc: wave.read()?.rc });
      return { ok: true };
    } finally { db.close(); }
  },
}];
