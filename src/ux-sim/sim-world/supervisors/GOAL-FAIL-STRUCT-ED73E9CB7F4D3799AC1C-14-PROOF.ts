import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { join, resolve } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { buildLiveTick, runCeoTick, ticksPath } from '../../../kit/op-mandate/live.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { listLoops } from '../../../loops/registry.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-ED73E9CB7F4D3799AC1C-14-PROOF',
  title: 'OP CEO tick stays registered, launches under full tick_spawn at load1=18, and keeps ceo-ticks.jsonl fresh',
  async run({ universeRoot }) {
    // 1. Registry visibility under coordinator root (rejects old root: OP).
    const file = resolve(import.meta.dir, '../../../../graphs/triggers/op-ceo-tick.yaml');
    const yaml = oldFormText(readFileSync(file, 'utf8'), file);
    const graphDir = join(universeRoot, 'graphs');
    mkdirSync(graphDir, { recursive: true });
    const fixture = join(graphDir, 'op-ceo-tick.yaml');
    const options = { root: universeRoot, stateRoot: universeRoot, schedules: [] };
    writeFileSync(fixture, yaml);
    const entry = listLoops(options).find(loop => loop.id === 'op-ceo-tick');
    if (!entry || entry.root !== '조율자' || entry.owner !== 'OP') return simWorldFailure(JSON.stringify({ entry }));
    const mutant = yaml.replace(/root: 조율자[^\n]*/, 'root: OP');
    if (mutant === yaml) return simWorldFailure('mutation did not apply');
    writeFileSync(fixture, mutant);
    if (listLoops(options).some(loop => loop.id === 'op-ceo-tick')) return simWorldFailure('invalid-root mutant was accepted');

    // 2. Runtime admission at load1=18 with ordinary slots full (per-trigger owners so group_budget does not cap them).
    const stateRoot = join(universeRoot, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const db = openTriggerRegistry(stateRoot);
    try {
      let now = new Date('2026-12-21T23:55:00.000Z');
      let pid = 2000;
      const makeDeps = () => {
        const d = tickDeps({
          now: () => now,
          hqGate: null,
          postCard: async () => 'sent',
          launcher: {
            root: REPO,
            timeouts: loadRunTimeoutPolicy(),
            load: () => ({ load1: 18, ncpu: 4 }),
            alive: () => true,
            stop: () => 'stopped',
            async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; },
          },
        }, REPO, stateRoot);
        d.vars.seatState = stateRoot;
        return d;
      };
      const baseDecl = readTriggerDecl('graphs/triggers/pr-triage.yaml', REPO);
      const deps = makeDeps();
      const cap = deps.tickLimit ?? 0;
      if (cap < 1) return simWorldFailure(`unexpected tickLimit=${cap}`);

      let launchedOrdinary = 0;
      for (let i = 0; i < cap; i++) {
        const id = `ordinary-fill-${i}`;
        registerTrigger(db, { ...baseDecl, graphId: id, owner: `OWNER-${i}` }, { now, packageRoot: REPO });
        setTriggerStage(db, id, 'live', now);
        requestFire(db, id, now);
        const fillEvents = await tickTriggers(db, makeDeps(), { only: id });
        if (fillEvents.some(e => e.graphId === id && e.event === 'launched')) launchedOrdinary++;
        now = new Date(now.getTime() + 2 * 60_000);
      }
      if (launchedOrdinary !== cap) {
        return simWorldFailure(JSON.stringify({ cap, launchedOrdinary }), 'failed to fill ordinary tick_spawn slots');
      }

      // These are long-running loops: without history the current policy admits them to the separate short lane.
      const longHistory = (id: string) => db.query(`INSERT INTO graph_trigger_launches
        (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json)
        VALUES (?, ?, ?, 1, ?, 'fixture', ?, 600, 'done', ?, '{}')`).run(
          `history-${id}`, id, 'history', `history-${id}`, '2026-12-20T00:00:00.000Z', '2026-12-20T00:10:00.000Z');
      const overflowId = 'ordinary-overflow';
      longHistory(overflowId);
      registerTrigger(db, { ...baseDecl, graphId: overflowId, owner: 'OWNER-OVERFLOW' }, { now, packageRoot: REPO });
      setTriggerStage(db, overflowId, 'live', now);
      requestFire(db, overflowId, now);
      const overflowEvents = await tickTriggers(db, makeDeps());
      const overflowDeferred = overflowEvents.find(e => e.graphId === overflowId && e.event === 'deferred');
      if (!overflowDeferred?.detail?.includes('run_concurrency.tick_spawn')) {
        return simWorldFailure(JSON.stringify({ overflowEvents }), 'expected ordinary overflow to defer on run_concurrency.tick_spawn');
      }

      // Mutant (repair disabled): without the dedicated op stage share, op-ceo-tick defers behind tick_spawn.
      const opDecl = readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', REPO);
      longHistory(opDecl.graphId);
      registerTrigger(db, opDecl, { now, packageRoot: REPO });
      setTriggerStage(db, 'op-ceo-tick', 'live', now);
      requestFire(db, 'op-ceo-tick', now);
      const noShareDeps = makeDeps();
      const pruned = new Map(noShareDeps.tickStages);
      pruned.delete('op-ceo-tick');
      noShareDeps.tickStages = pruned;
      const mutantEvents = await tickTriggers(db, noShareDeps);
      const mutantDeferred = mutantEvents.find(e => e.graphId === opDecl.graphId && e.event === 'deferred');
      if (!mutantDeferred?.detail?.includes('run_concurrency.tick_spawn')) {
        return simWorldFailure(JSON.stringify({ mutantEvents }), 'expected op-ceo-tick without dedicated share to defer on tick_spawn');
      }

      // Repaired path: with tick-spawn.yaml op dedicated share active, op-ceo-tick launches in a full pass.
      const repairedEvents = await tickTriggers(db, makeDeps());
      if (!repairedEvents.some(e => e.graphId === opDecl.graphId && e.event === 'launched')) {
        return simWorldFailure(JSON.stringify({ repairedEvents }), 'expected op-ceo-tick to launch with dedicated op share');
      }
    } finally {
      db.close();
    }

    // 3. Real live tick entry (buildLiveTick -> runCeoTick) lands ceo-ticks.jsonl and clears Organ tick stale.
    const liveRoot = join(universeRoot, 'live-state');
    const hqRoot = join(universeRoot, 'live-hq');
    mkdirSync(liveRoot, { recursive: true });
    mkdirSync(hqRoot, { recursive: true });
    const nowMs = Date.parse('2026-12-21T23:55:00.000Z');
    const t = await buildLiveTick({
      root: liveRoot,
      hqRoot,
      nowMs,
      clock: () => 0,
      readbackMs: 1,
      loadPerCpu: () => 4.5,
      spawn: () => ({ status: 0, stdout: '{}', stderr: '' }),
      ps: () => null,
      git: () => null,
      cwds: () => [],
      start: () => ({ pid: 4242, exited: Promise.resolve(0), unref: () => {}, tail: () => '' }),
    });
    // Watch only registry-operated organs. Seed a genuinely stale existing tick file,
    // then let the production tick be the only operation that can refresh it.
    const staleFile = ticksPath(liveRoot, loadMandate());
    mkdirSync(join(liveRoot, 'elan/organs/op'), { recursive: true });
    writeFileSync(staleFile, '');
    const oldTime = new Date(Date.now() - 30 * 24 * 60 * 60_000);
    utimesSync(staleFile, oldTime, oldTime);
    const liveDb = openTriggerRegistry(liveRoot);
    try {
      registerTrigger(liveDb, readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', REPO), { now: new Date(nowMs), packageRoot: REPO });
      setTriggerStage(liveDb, 'op-ceo-tick', 'live', new Date(nowMs));
    } finally { liveDb.close(); }
    const staleKey = 'Organ tick stale:elan/organs/op/ceo-ticks.jsonl';
    const watchIo = {
      decisions: [],
      snapshot: { at: Date.now(), count: 0 },
      hosts: () => ['hq'],
      git: () => ({ status: 0, stderr: '', stdout: '0' }),
      door: () => ({ rc: 0, out: '' }),
    };
    const before = catchTick(liveRoot, Date.now(), watchIo);
    if (!before.result.active.includes(staleKey)) {
      return simWorldFailure(JSON.stringify(before.result.active), `expected ${staleKey} before the tick; it was missing`);
    }
    const ticked = await runCeoTick({
      root: liveRoot,
      nowMs,
      version: '0.4.19',
      door: t.door,
      detach: t.detach,
      ports: t.ports,
      mandate: t.mandate,
      noReader: t.noReader,
      decide: t.decide,
    });
    const ceoTicksFile = ticksPath(liveRoot, loadMandate());
    if (!existsSync(ceoTicksFile)) return simWorldFailure('ceo-ticks.jsonl was not written');
    // A new date on the file proves nothing by itself: the tick has to have written its own row.
    const written = readFileSync(ceoTicksFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    if (written.length !== 1 || JSON.stringify(written[0]) !== JSON.stringify(ticked) || Date.parse(String(written[0]!.at)) !== nowMs) {
      return simWorldFailure(JSON.stringify(written).slice(0, 400), 'expected exactly the row of this tick in the empty file');
    }
    // Allow for fractional filesystem mtimes within the current millisecond.
    const after = catchTick(liveRoot, Date.now() + 1000, watchIo);
    if (after.result.active.includes(staleKey)) {
      return simWorldFailure(JSON.stringify(after.result.active), `expected ${staleKey} cleared by the tick; it is still there`);
    }
    utimesSync(ceoTicksFile, new Date(nowMs), new Date(nowMs));
    const watch = catchTick(liveRoot, nowMs, {
      decisions: [],
      snapshot: { at: nowMs, count: 0 },
      hosts: () => ['hq'],
      git: () => ({ status: 0, stderr: '', stdout: '0' }),
      door: () => ({ rc: 0, out: '' }),
    });
    if (watch.result.active.includes('Organ tick stale:elan/organs/op/ceo-ticks.jsonl')) {
      return simWorldFailure(JSON.stringify(watch.result.active), 'Organ tick stale still active after fresh ceo-ticks.jsonl');
    }

    return { ok: true };
  },
}];
