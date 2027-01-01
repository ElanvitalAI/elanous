import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { archiveRehearsal, registerReleaseGraphCommands } from './release-graph-cli.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { createRun, listRuns, loadRun, saveRun, stepsFor, type Mode } from '../release-loop/release-graph-exec.js';
import { stageSlotsSnapshotPath } from '../kit/stage-slots/live.js';

let root: string;
let lines: string[];
const origWrite = process.stdout.write.bind(process.stdout);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-graph-cli-'));
  lines = [];
  process.stdout.write = ((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.exitCode = 0;
});
afterEach(() => { process.stdout.write = origWrite; rmSync(root, { recursive: true, force: true }); process.exitCode = 0; });

async function cli(args: string[], mode: Mode = 'shadow') {
  const program = new Command().exitOverride();
  registerReleaseGraphCommands(program.command('release'), {
    stateRoot: root,
    exec: () => ({ mode: () => mode, detect: async () => null, post: () => 'msg#0', start: () => { throw new Error('must not start'); } }),
  });
  await program.parseAsync(['node', 'elanous', 'release', 'graph', ...args]);
  return lines.map(l => JSON.parse(l) as Record<string, unknown>);
}

test('plan --json gives the quick DAG and its critical path', async () => {
  const [out] = await cli(['plan', '0.3.36', '--rehearsal-at', '2026-11-25T13:00:00Z', '--cut-at', '2026-11-25T19:00:00Z', '--publish-at', '2026-11-25T21:00:00Z', '--json']);
  expect((out!.steps as unknown[]).length).toBe(23); // 21 golden + board-flip (CURRENT-RELEASE-ONE-SOURCE) + notes-land (RELEASE-DOCS-ZERO-CHANGE)
  expect((out!.criticalPath as { minutes: number }).minutes).toBe(42); // notes-land's wait for main is the long pole after publish (RELEASE-DOCS-ZERO-CHANGE)
});

test('first run without clock times is refused', async () => {
  const [out] = await cli(['run', '0.3.36', '--json']);
  expect(out!.ok).toBe(false);
  expect(out!.error).toBe('first run needs --cut-at and --publish-at (and --rehearsal-at)');
});

test('--at (virtual clock) is refused for a live version', async () => {
  const [out] = await cli(['run', '0.3.37', '--cut-at', '2026-11-26T07:00:00Z', '--publish-at', '2026-11-26T09:00:00Z', '--at', '2026-11-26T07:00:00Z', '--json'], 'live');
  expect(out!.error).toBe('--at is shadow-only; this version is configured live');
});

test('shadow run at cut time records would-run cut and starts nothing', async () => {
  const [out] = await cli(['run', '0.3.36', '--rehearsal-at', '2026-11-25T13:00:00Z', '--cut-at', '2026-11-25T19:00:00Z', '--publish-at', '2026-11-25T21:00:00Z', '--at', '2026-11-25T19:00:00Z', '--json']);
  expect(out!.mode).toBe('shadow');
  const kinds = (out!.events as Array<{ kind: string; step?: string }>).filter(e => e.kind === 'would-run').map(e => e.step);
  // #46315 moved notes after cut (needs: ['cut']) — at cut time it is not due yet
  expect(kinds).toEqual(['roster', 'schedule', 'cut']);
});

test('RELEASE-GRAPH-PREGATEHOST-FALLBACK passes in the release SimKit world', async () => {
  const summary = await runSimWorlds({
    worldId: 'release',
    only: 'RELEASE-GRAPH-PREGATEHOST-FALLBACK',
    runId: 'test-release-graph-pregatehost-fallback',
    seed: 1,
    engine: 'graph',
    stateRoot: root,
    isolate: 'inline',
    expectBaseFile: null,
  });
  expect(summary.scenarios.map(row => row.verdict)).toEqual(['pass']);
});

test('run with --rehearsal-at also creates the rehearsal run the tick fires', async () => {
  await cli(['run', '0.3.36', '--rehearsal-at', '2026-11-25T13:00:00Z', '--cut-at', '2026-11-25T19:00:00Z', '--publish-at', '2026-11-25T21:00:00Z', '--at', '2026-11-25T12:00:00Z', '--json']);
  expect(listRuns(root)).toEqual(['0.3.36', '0.3.36-rehearsal']);
});

test('rehearse --json reports the rehearsal key and receipt path', async () => {
  const [out] = await cli(['rehearse', '0.3.36', '--rehearsal-at', '2026-11-25T13:00:00Z', '--json']);
  expect(out!.version).toBe('0.3.36-rehearsal');
  expect(String(out!.receipt).endsWith('/release/0.3.36/rehearsal-receipt.json')).toBe(true);
});

test('archiveRehearsal moves only the rehearsal run aside; the release run stays', () => {
  const { mkdirSync, writeFileSync, existsSync } = require('node:fs') as typeof import('node:fs');
  const rel = join(root, 'release-graph', '0.3.36');
  const reh = join(root, 'release-graph', '0.3.36-rehearsal');
  mkdirSync(rel, { recursive: true }); mkdirSync(reh, { recursive: true });
  writeFileSync(join(rel, 'state.json'), '{}'); writeFileSync(join(reh, 'state.json'), '{}');
  const to = archiveRehearsal(root, '0.3.36');
  expect(to).toBe(join(root, 'release-graph', '0.3.36-rehearsal#1'));
  expect(existsSync(reh)).toBe(false);
  expect(existsSync(join(rel, 'state.json'))).toBe(true);
  expect(archiveRehearsal(root, '0.3.36')).toBe(null);
  mkdirSync(reh); expect(archiveRehearsal(root, '0.3.36')).toBe(join(root, 'release-graph', '0.3.36-rehearsal#2'));
});

test('STAGE-SLOTS-BY-PRESSURE (release stage): partitionReleaseRuns enforces cap and recordReleaseStageSignal emits release rows', () => {
  const { createRun, ledger, partitionReleaseRuns } = require('../release-loop/release-graph-exec.js') as typeof import('../release-loop/release-graph-exec.js');
  const { recordReleaseStageSignal } = require('./release-graph-cli.js') as typeof import('./release-graph-cli.js');
  const { readStageSignals, stageSignalsPath } = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js');
  const { stageSignals } = require('../kit/stage-slots/index.js') as typeof import('../kit/stage-slots/index.js');

  const t0 = new Date('2026-12-02T01:00:00.000Z');
  const r1 = createRun(root, { version: '0.4.5', quick: true, clock: { rehearsalAt: '2026-12-02T00:00:00.000Z', cutAt: '2026-12-02T04:00:00.000Z', publishAt: '2026-12-02T06:00:00.000Z' } }, t0);
  const r2 = createRun(root, { version: '0.4.6', quick: true, clock: { rehearsalAt: '2026-12-02T00:30:00.000Z', cutAt: '2026-12-02T05:00:00.000Z', publishAt: '2026-12-02T07:00:00.000Z' } }, new Date(t0.getTime() + 60_000));
  const r3 = createRun(root, { version: '0.4.7', quick: true, clock: { rehearsalAt: '2026-12-02T10:00:00.000Z', cutAt: '2026-12-02T12:00:00.000Z', publishAt: '2026-12-02T14:00:00.000Z' } }, new Date(t0.getTime() + 120_000));

  // At t0 (01:00Z), 0.4.5 and 0.4.6 have runnable L-0 steps; 0.4.7 is not due yet. At cap 1, 0.4.5 admits, 0.4.6 waits, 0.4.7 alwaysTicks.
  const relCap = 1; // 출처: graphs/policies/stage-slots.yaml stages.release.start
  const part = partitionReleaseRuns([{ version: '0.4.5', state: r1 }, { version: '0.4.6', state: r2 }, { version: '0.4.7', state: r3 }], relCap, t0.getTime());
  expect(part.admitted).toEqual(['0.4.5']);
  expect(part.waiting).toEqual(['0.4.6']);
  expect(part.alwaysTick).toEqual(['0.4.7']);

  // Record finished and rehearsal-red / rollback events, then emit release signal.
  ledger(root, '0.4.5', { kind: 'finished', hardStop: null }, new Date(t0.getTime() + 180_000));
  ledger(root, '0.4.6', { kind: 'hard-stop', step: 'cut', reason: 'test' }, new Date(t0.getTime() + 200_000));
  const ok = recordReleaseStageSignal(root, [{ version: '0.4.5', state: r1 }, { version: '0.4.6', state: r2 }], part.waiting.length, relCap, t0.getTime() + 240_000);
  expect(ok).toBe(true);
  expect(readStageSignals(stageSignalsPath(root))[0]).toMatchObject({ inflight: 0 });
  const sigs = stageSignals(readStageSignals(stageSignalsPath(root)), 'release');
  expect(sigs.length).toBe(1);
  expect(sigs[0]).toEqual({ at: t0.getTime() + 240_000, stage: 'release', waiting: part.waiting.length, cap: relCap, done: 1, refused: { rollback: 1 } });

  // Live rehearsal hard-stop + rehearsal-receipt(ok: false) counts rehearsal-red once (not twice), and rail closeRequest(path='rollback') counts as rollback.
  // Also verify splitLiveReleaseRuns keeps `<v>-rehearsal` in liveEntries based on `state.version`.
  const { loadRailPolicy, openRequest, closeRequest } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const { splitLiveReleaseRuns } = require('./release-graph-cli.js') as typeof import('./release-graph-cli.js');
  const reh = { ...createRun(root, { version: '0.4.8', quick: true, clock: { rehearsalAt: '2026-12-02T00:00:00.000Z', cutAt: '2026-12-02T04:00:00.000Z', publishAt: '2026-12-02T06:00:00.000Z' } }, t0), kind: 'rehearsal' as const };
  const split = splitLiveReleaseRuns(
    [{ version: '0.4.8-rehearsal', state: reh }, { version: '0.4.9', state: r3 }],
    (v) => (v === '0.4.8' ? 'live' : 'shadow'),
  );
  expect(split.liveEntries.map((e) => e.version)).toEqual(['0.4.8-rehearsal']);
  expect(split.shadowVersions).toEqual(['0.4.9']);
  ledger(root, '0.4.8-rehearsal', { kind: 'hard-stop', step: 'cut', reason: 'rehearsal fail' }, new Date(t0.getTime() + 260_000));
  ledger(root, '0.4.8-rehearsal', { kind: 'rehearsal-receipt', path: '/tmp/receipt.json', ok: false }, new Date(t0.getTime() + 270_000));
  const railPol = loadRailPolicy().policy!;
  const io = { stateRoot: root, policy: railPol, host: 'hq0' };
  const opened = openRequest(io, { kind: 'rollback', door: 'rail-cli', actor: { actor: 'REL', basis: 'env:ELANOUS_TRACK' }, why: 'revert' }, new Date(t0.getTime() + 250_000));
  expect(opened.ok).toBe(true);
  if (opened.ok) {
    closeRequest(io, { id: opened.id, kind: 'rollback', door: 'rail-cli', actor: 'REL' }, { rc: 0, outcome: 'ok' }, new Date(t0.getTime() + 280_000));
  }
  const ok2 = recordReleaseStageSignal(root, split.liveEntries, 0, relCap, t0.getTime() + 300_000);
  expect(ok2).toBe(true);
  const sigs2 = stageSignals(readStageSignals(stageSignalsPath(root)), 'release');
  expect(sigs2).toHaveLength(2);
  expect(sigs2[1]).toEqual({ at: t0.getTime() + 300_000, stage: 'release', waiting: 0, cap: relCap, done: 0, refused: { 'rehearsal-red': 1, rollback: 1 } });
}, 20_000); // 3.5 s on a warm laptop, > 5 s on the remote pregate hosts (live world-ledger host routing) — not a hang

test('release graph commands depend on tick and runtime without back edges', async () => {
  const parser = new Bun.Transpiler({ loader: 'ts' });
  const imports = async (name: string) => {
    const source = await Bun.file(new URL(`./${name}.ts`, import.meta.url)).text();
    return [...new Set(parser.scanImports(source).map(i => i.path)
      .filter(path => path.startsWith('./release-graph-cli')))].sort();
  };
  expect(await imports('release-graph-cli')).toEqual(['./release-graph-cli-runtime.js', './release-graph-cli-tick.js']);
  expect(await imports('release-graph-cli-tick')).toEqual(['./release-graph-cli-runtime.js']);
  expect(await imports('release-graph-cli-runtime')).toEqual([]);
});

test('tick --json reports a missing live schedule without a run', async () => {
  const program = new Command().exitOverride();
  registerReleaseGraphCommands(program.command('release'), {
    stateRoot: root,
    graphConfig: () => ({ mode: 'live', version: '0.3.38' }),
    schedule: () => null,
    heartbeat: () => {},
    exec: () => ({ mode: () => 'live', post: () => 'synthetic' }),
  });
  await program.parseAsync(['release', 'graph', 'tick', '--json'], { from: 'user' });
  expect(lines.map(line => JSON.parse(line))).toEqual([{ outcome: 'red', ok: false, scheduleOutcome: 'red', runs: [] }]);
});

// RELEASE-AGENT-WOKEN-BY-CHANGE: the file the release agent wakes on moves only when the runs differ; last-tick.json moves at every tick.
test('two ticks with the same runs write last-tick.json twice and runs-changed.json once', async () => {
  const tick = async (now: Date) => {
    const program = new Command().exitOverride();
    registerReleaseGraphCommands(program.command('release'), {
      stateRoot: root, graphConfig: () => ({ mode: 'live', version: '0.3.38' }), schedule: () => null, heartbeat: () => {},
      exec: () => ({ now: () => now, mode: () => 'live', post: () => 'synthetic' }),
    });
    await program.parseAsync(['release', 'graph', 'tick', '--json'], { from: 'user' });
    const read = (name: string) => readFileSync(join(root, 'release-graph', name), 'utf8');
    return { last: read('last-tick.json'), changed: read('runs-changed.json') };
  };
  const first = await tick(new Date('2026-12-30T10:00:00.000Z')), second = await tick(new Date('2026-12-30T10:02:00.000Z'));
  expect(second.last).not.toBe(first.last);          // the tick's own proof moves every time
  expect(second.changed).toBe(first.changed);        // nothing changed: the agent's file stands still, time and all
  expect(JSON.parse(first.changed)).toEqual({ at: '2026-12-30T10:00:00.000Z', runs: [] });
  // runs that differ from what the file holds are written at once
  writeFileSync(join(root, 'release-graph', 'runs-changed.json'), JSON.stringify({ at: 'earlier', runs: [{ version: '0.3.37' }] }));
  expect(JSON.parse((await tick(new Date('2026-12-30T10:04:00.000Z'))).changed)).toEqual({ at: '2026-12-30T10:04:00.000Z', runs: [] });
});

// COREFIX-51885: the real tick with one release slot. 0.4.25 is cut but not finished; 0.4.26 waits to begin.
for (const [name, failed, extra, keepsSlot] of [
  ['the Windows signing left no valid receipt: nothing can start, the next release gets the slot', 'desktop-win-sign', { invalidDesktopReceipt: true }, false],
  ['the roster step failed and only `go` was marked by hand: publish cannot start, the next release gets the slot', 'roster', {}, false],
  ['the Mac build failed but Windows can still be signed: the slot is kept', 'desktop-build', { deferredMacFailure: { reason: 'scene' } }, true],
  ['nothing failed and the publish time is still to come: the slot is kept', '', {}, true],
] as const) test('one release slot · ' + name, async () => {
  const now = new Date('2026-12-23T05:00:00.000Z'), at = (h: number) => new Date(+now + h * 3_600_000).toISOString();
  const old = createRun(root, { version: '0.4.25', quick: true, clock: { rehearsalAt: at(-6), cutAt: at(-2), publishAt: at(1) } }, new Date(at(-7)));
  createRun(root, { version: '0.4.26', quick: true, clock: { rehearsalAt: at(-1), cutAt: at(3), publishAt: at(5) } }, new Date(at(-1)));
  const steps = stepsFor(old), from = failed || 'publish';
  expect(steps.map(s => s.id)).toContain(from);
  // Everything that does not stand behind the failed step (or behind the publish that is not due yet) is done.
  const open = new Set<string>([from]);
  for (const s of steps) if (s.needs.some(n => open.has(n))) open.add(s.id);
  if (failed === 'roster') open.delete('go');
  for (const s of steps) old.steps[s.id] = { status: s.id === failed ? 'failed' : open.has(s.id) ? 'pending' : 'done', ...(s.id === failed ? extra : {}) } as never;
  saveRun(root, old);
  mkdirSync(dirname(stageSlotsSnapshotPath(root)), { recursive: true });
  writeFileSync(stageSlotsSnapshotPath(root), JSON.stringify({ at: now.toISOString(), stages: { release: { cap: 1, hostOrder: [], why: 'scene' } } }));
  const started: string[] = [];
  const program = new Command().exitOverride();
  registerReleaseGraphCommands(program.command('release'), {
    stateRoot: root, graphConfig: () => ({ mode: 'live', version: '0.4.26' }), schedule: () => null, heartbeat: () => {},
    exec: () => ({ now: () => now, ledgerRoot: root, mode: () => 'live', detect: async () => null, post: () => 'msg#0', alive: () => true,
      start: (step: { id: string }, _cmd: string, log: string) => { started.push(`${log.includes('0.4.26') ? '0.4.26' : '0.4.25'} ${step.id}`); return 4242; } }),
  });
  await program.parseAsync(['release', 'graph', 'tick', '--json'], { from: 'user' });
  const out = JSON.parse(lines.at(-1)!) as { runs: { version: string }[] };
  expect(out.runs.map(r => r.version).sort()).toEqual(keepsSlot ? ['0.4.25'] : ['0.4.25', '0.4.26']);
  expect(started.some(s => s.startsWith('0.4.26'))).toBe(!keepsSlot);
  // What the slot believed is what the tick did: a run without work starts nothing, and it stays open for its repair.
  if (!keepsSlot) expect(started.filter(s => s.startsWith('0.4.25'))).toEqual([]);
  if (failed === 'desktop-win-sign') expect(loadRun(root, '0.4.25')!.done ?? false).toBe(false);
}, 60_000);
