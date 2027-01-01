import { strict as assert } from 'node:assert';
import { join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { readLive } from '../../elan-sim/sweep/live.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import { parse } from 'yaml';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createTaLandBody } from '../../../loop-agent/v3/ta-land-kind.js';
import { parseTaLandPack } from '../../../kit/ta-land/index.js';
import { listLiveTriggers, listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, shippedTriggerFiles, tickTriggers } from '../../../loops/trigger-registry.js';
import { collectNexusTriggers } from '../../../nexus/api/triggers.js';
import { liveDeps as watcherDeps } from '../../../loop-agent/bodies/watchers-check.js';
import { readTriggerHeaderYaml } from '../../../loops/trigger-declaration.js';
import type { SimWorldScenario } from '../types.js';

const original: SimWorldScenario = {
  id: 'CAUSE-ELSEWHERE-B91F907B9E',
  title: 'TA land rate trigger at 04:00',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    // Every registrable shipped graph keeps its pre-#67145 stale policy; release-rocket has its own override.
    const files = shippedTriggerFiles(root).filter(file => file.startsWith('graphs/triggers/') || file === 'graphs/release-rocket/release-rocket.yaml');
    assert.ok(files.length > 1, 'other shipped registry consumers exist');
    for (const file of files) {
      const decl = readTriggerDecl(file, root, readTriggerHeaderYaml(file));
      // source: graphs/policies/trigger-registry.yaml; graphs/release-rocket/release-rocket.yaml; graphs/triggers/ta-land-rate.yaml
      const overrides: Record<string, number> = { 'graphs/triggers/ta-land-rate.yaml': 60, 'graphs/release-rocket/release-rocket.yaml': 5 };
      const expected = overrides[file] ?? 30;
      assert.equal(decl.staleAfterMin, expected, `${file} retains its own stale policy`);
    }
    // Registry readers must distinguish a retired row from a live row without losing history.
    const registryRoot = join(ctx.universeRoot, 'registry-consumers');
    const registry = openTriggerRegistry(registryRoot);
    try {
      const decl = readTriggerDecl('graphs/triggers/ta-land-rate.yaml', root);
      const at = new Date('2026-12-23T03:00:00Z');
      assert.equal(registerTrigger(registry, decl, { packageRoot: root, now: at }).created, true);
      assert.equal(registerTrigger(registry, decl, { packageRoot: root, now: at }).created, false);
      assert.equal(listLiveTriggers(registry).length, 1, 'supervisors count the live row once');
      assert.deepEqual([...watcherDeps(registryRoot).triggerIds()!], ['ta-land-rate'], 'watchers read the live row');
      assert.equal(setTriggerStage(registry, decl.graphId, 'retired', at), true);
      assert.equal(setTriggerStage(registry, decl.graphId, 'retired', at), false);
      assert.equal(listLiveTriggers(registry).length, 0, 'supervisors exclude retired rows');
      assert.deepEqual([...watcherDeps(registryRoot).triggerIds()!], [], 'watchers omit retired rows');
      assert.deepEqual([...watcherDeps(registryRoot).retiredIds!()!], ['ta-land-rate'], 'watchers retain retired identity');
      assert.equal(listTriggers(registry).length, 1, 'the historical row remains available');
      const view = collectNexusTriggers(registryRoot, { now: at }).filter(row => row.source === 'graph');
      assert.equal(view.length, 1, 'Nexus sees one historical row');
      assert.equal(view[0]?.enabled, false, 'Nexus marks the retired row disabled');
      assert.deepEqual(view[0]?.controls.toggle, ['loop', 'trigger', 'revive', 'ta-land-rate']);
      assert.equal(setTriggerStage(registry, decl.graphId, 'live', at), true);
      assert.equal(listLiveTriggers(registry).length, 1, 'revived row returns to supervisor counts');
      assert.equal(collectNexusTriggers(registryRoot, { now: at }).find(row => row.source === 'graph')?.enabled, true);
    } finally { registry.close(); }
    const stateRoot = join(ctx.universeRoot, 'state');
    const home = join(stateRoot, 'loop-agents/ta-land-rate');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: '2026-12-19T08:30:00Z' }));
    const controlRoot = join(ctx.universeRoot, 'control');
    const controlHome = join(controlRoot, 'loop-agents/ta-land-rate');
    mkdirSync(controlHome, { recursive: true });
    writeFileSync(join(controlHome, 'last-tick.json'), JSON.stringify({ at: '2026-12-19T08:30:00Z' }));
    // The other shipped hourly graph still uses the default stale policy (graphs/triggers/op-hourly-retro.yaml).
    const otherRoot = join(ctx.universeRoot, 'other-trigger');
    const otherDb = openTriggerRegistry(otherRoot);
    try {
      const other = readTriggerDecl('graphs/triggers/op-hourly-retro.yaml', root);
      registerTrigger(otherDb, other, { packageRoot: root, now: new Date('2026-12-23T03:00:00Z') });
      const otherRuns: string[] = [];
      const deps = (time: string) => ({
        now: () => new Date(time), vars: { stateRoot: otherRoot, seatState: join(ctx.universeRoot, 'other-seat') },
        runGraph: async (_decl: typeof other, input: { window: string }, runId: string) => {
          otherRuns.push(input.window); return { status: 'done' as const, runId };
        },
        postCard: async () => 'card', scheduleAction: async () => {},
      });
      const old = await tickTriggers(otherDb, deps('2026-12-23T04:00:00Z'));
      assert.deepEqual(old.filter(e => e.event === 'stale-skipped').map(e => e.window), ['2026-12-23T03:11:00.000Z'], 'other hourly trigger still skips its stale window');
      assert.deepEqual(otherRuns, [], 'other hourly trigger does not execute the stale window');
      await tickTriggers(otherDb, deps('2026-12-23T04:12:00Z'));
      assert.deepEqual(otherRuns, ['2026-12-23T04:11:00.000Z'], 'other hourly trigger still executes its fresh window');
    } finally { otherDb.close(); }
    // Exercise the CLI's unmodified graph runner and shipped command; only GitHub is a fake external device.
    const shippedRoot = join(ctx.universeRoot, 'shipped');
    const fakeBin = join(ctx.universeRoot, 'bin');
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\nprintf "[]\\n"\n', { mode: 0o755 });
    const savedEnv = { state: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, home: process.env.HOME, path: process.env.PATH, dispatch: process.env.ELANOUS_CAPSULE_PROD_DISPATCH };
    // This is a fake-device simulation, not a production capsule dispatch.
    delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
    process.env.ELANOUS_STATE_DIR = shippedRoot;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'test';
    process.env.HOME = ctx.universeRoot;
    process.env.PATH = `${fakeBin}:${savedEnv.path ?? ''}`;
    const shippedHome = join(shippedRoot, 'loop-agents/ta-land-rate');
    mkdirSync(shippedHome, { recursive: true });
    writeFileSync(join(shippedHome, 'last-tick.json'), JSON.stringify({ at: '2026-12-19T08:30:00Z' }));
    const shippedDb = openTriggerRegistry(shippedRoot);
    try {
      registerTrigger(shippedDb, readTriggerDecl('graphs/triggers/ta-land-rate.yaml', root), { packageRoot: root, now: new Date('2026-12-23T03:00:00Z') });
      const shippedEvents = await tickTriggers(shippedDb, tickDeps({
        now: () => new Date('2026-12-23T04:00:00Z'), isolate: null, launcher: null, hqGate: null,
        postCard: async () => 'card',
      }, root, shippedRoot));
      assert.ok(shippedEvents.some(e => e.event === 'fired' && e.window === '2026-12-23T03:23:00.000Z'), `shipped graph runner fires the 03:23 window: ${JSON.stringify(shippedEvents)}`);
      const shippedTick = JSON.parse(readFileSync(join(shippedRoot, 'loop-agents/ta-land-rate/last-tick.json'), 'utf8'));
      assert.equal(shippedTick.graph, 'ta-land-rate', 'shipped command writes the TA tick receipt');
      const shippedNow = new Date(shippedTick.at);
      assert.ok(Number.isFinite(shippedNow.getTime()), 'shipped tick receipt has a measured time');
      const shippedPolicy = loadSweepPolicy();
      for (const _ of [1, 2]) {
        const live = sweepLive(shippedPolicy, { stateRoot: shippedRoot, repoRoot: root, map: null, prev: emptySweepState(), now: shippedNow });
        assert.equal(live.status, 'ok', 'shipped-path sweep is measured');
        recordSweep([live], shippedPolicy, { stateRoot: shippedRoot, map: null, now: shippedNow, ports: { board: null, mail: null } });
      }
      const shippedRows = readRows(ledgerPaths(shippedRoot, shippedPolicy).findings).filter(row => row.key === 'TA-LAND-RATE|stalled');
      assert.equal(shippedRows.length, 0, 'shipped graph tick prevents both stalled sweep rows');
    } finally {
      shippedDb.close();
      for (const [key, value] of Object.entries({ ELANOUS_STATE_DIR: savedEnv.state, ELANOUS_STATE_DIR_SOURCE: savedEnv.source, HOME: savedEnv.home, PATH: savedEnv.path, ELANOUS_CAPSULE_PROD_DISPATCH: savedEnv.dispatch })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
    const db = openTriggerRegistry(stateRoot);
    const runs: string[] = [];
    const refires: string[] = [];
    const gb = readGraphBody('ta-land-rate');
    const pack = parseTaLandPack(parse(readFileSync(join(root, 'graphs/policies/ta-land.yaml'), 'utf8')));
    const body = createTaLandBody({ stateRoot, card: gb.card }, {
      pack: () => pack,
      finish: () => ({ launched: 10, landed: 3, landingRate: 0.3 }),
      deaths: () => [
        { id: 'one', at: '2026-12-23T03:00:00Z', kind: 'run-died', ref: 'run:one', cls: 'run:stall-one' },
        { id: 'two', at: '2026-12-23T03:00:00Z', kind: 'run-died', ref: 'run:two', cls: 'run:stall-two' },
      ],
      existingCell: () => null, cellsToday: () => 0,
      refire: trigger => { refires.push(trigger); return { ok: true, line: 'request accepted' }; },
      openCell: () => ({ ok: true, line: 'cell created' }),
    });
    const ports = { memory: fileAgentMemory(stateRoot, gb.card.id, gb.card.supervisor), post: () => 1, beat: () => {} };
    try {
      const declaration = readTriggerDecl('graphs/triggers/ta-land-rate.yaml', root);
      registerTrigger(db, declaration, { packageRoot: root, now: new Date('2026-12-23T03:00:00Z') });
      const events = await tickTriggers(db, {
        now: () => new Date('2026-12-23T04:00:00Z'),
        vars: { stateRoot, seatState: join(ctx.universeRoot, 'seat') },
        runGraph: async (_decl, input, runId) => {
          runs.push(input.window);
          await graphBodyTick('ta-land-rate', { stateRoot, now: new Date('2026-12-23T04:00:00Z'), body, ports });
          return { status: 'done', runId };
        },
        postCard: async () => 'card',
        scheduleAction: async () => {},
      });
      ctx.recorder.event('ta-land-trigger', { runs, events });
      assert.deepEqual(runs, ['2026-12-23T03:23:00.000Z'], '03:23 window runs at 04:00');
      assert.deepEqual(refires, ['run-supervisor-agent', 'run-supervisor-agent'], 'TA body prescribes both stalled classes');
      const lastTick = JSON.parse(readFileSync(join(stateRoot, 'loop-agents/ta-land-rate/last-tick.json'), 'utf8'));
      assert.equal(lastTick.graph, 'ta-land-rate', 'real body writes its tick receipt');
      const now = new Date('2026-12-23T04:00:00Z');
      const policy = loadSweepPolicy();
      for (const _ of [1, 2]) {
        const live = sweepLive(policy, { stateRoot: controlRoot, repoRoot: root, map: null, prev: emptySweepState(), now });
        assert.equal(live.status, 'ok', 'control sweep is measured');
        recordSweep([live], policy, { stateRoot: controlRoot, map: null, now, ports: { board: null, mail: null } });
      }
      const controlRows = readRows(ledgerPaths(controlRoot, policy).findings).filter(row => row.key === 'TA-LAND-RATE|stalled');
      assert.equal(controlRows.length, 2, 'old TA tick produces two stalled rows');
      const reading = readLive(stateRoot, root, policy, now).find(row => row.id === 'ta-land-rate');
      assert.equal(reading?.lastTickAt, '2026-12-23T04:00:00.000Z', 'sweep reads the fresh TA tick');
      for (const _ of [1, 2]) {
        const live = sweepLive(policy, { stateRoot, repoRoot: root, map: null, prev: emptySweepState(), now });
        assert.equal(live.status, 'ok', 'sweep is measured');
        recordSweep([live], policy, { stateRoot, map: null, now, ports: { board: null, mail: null } });
      }
      const stalledRows = readRows(ledgerPaths(stateRoot, policy).findings).filter(row => row.key === 'TA-LAND-RATE|stalled');
      assert.equal(stalledRows.length, 0, 'two sweeps append no TA-LAND-RATE stalled rows');
      const repeated = await tickTriggers(db, {
        now: () => new Date('2026-12-23T04:00:00Z'),
        vars: { stateRoot, seatState: join(ctx.universeRoot, 'seat') },
        runGraph: async (_decl, input, runId) => {
          runs.push(input.window);
          await graphBodyTick('ta-land-rate', { stateRoot, now: new Date('2026-12-23T04:00:00Z'), body, ports });
          return { status: 'done', runId };
        },
        postCard: async () => 'card',
        scheduleAction: async () => {},
      });
      assert.deepEqual(runs, ['2026-12-23T03:23:00.000Z'], 'repeat tick does not run the same window twice');
      assert.ok(repeated.some(event => event.event === 'deduped'), 'repeat tick is deduplicated');
      return { ok: true };
    } finally { db.close(); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [original, {
  ...original,
  id: 'CAUSE-ELSEWHERE-B91F907B9E-C2',
}];
