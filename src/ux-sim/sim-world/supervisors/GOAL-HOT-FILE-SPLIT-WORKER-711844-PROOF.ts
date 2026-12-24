import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { judgeSimWorldScenario, lookupSimWorldExpectation, resolveSimWorldExpectation, SIM_WORLD_RED_VERDICTS } from '../expect.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { simWorldFailure, type SimWorldExpectTable, type SimWorldScenario } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

// #48388 (b7bd281a11cc) moved 54 rows and retained 12 core rows. Pin only those IDs so new scenes can join.
const original = {
  'worker.json': [
    'WORKER-STALL', 'WORKER-DEATH', 'WORKER-APPROVAL', 'WORKER-REORDER', 'WORKER-FLOOD', 'WORKER-MIXED',
  ],
  'worker/child-harness-toolcap.json': ['CHILD-HARNESS-TOOLCAP-STILL-TURN1'],
  'worker/cli-worker-approval.json': ['WORKER-CLI-APPROVAL'],
  'worker/bindings.json': ['WORKER-BINDINGS'],
  'worker/wire.json': ['WORKER-WIRE-ACCEPT', 'WORKER-WIRE-REJECT'],
  'worker/mission-lifecycle.json': ['WORKER-S5-MISSION-LIFECYCLE'],
  'worker/audit.json': [
    'KIT-AUDIT-APPEND', 'KIT-AUDIT-SCHEMA', 'KIT-AUDIT-ROTATE', 'KIT-AUDIT-MALFORMED-TAIL',
    'KIT-AUDIT-FAIL-SOFT',
  ],
  'worker/decompose.json': [
    'DECOMPOSE-BIG-FIVE', 'DECOMPOSE-CYCLE-REPLAN', 'DECOMPOSE-TINY-UNTOUCHED', 'DECOMPOSE-NEEDS-DESIGN',
    'DECOMPOSE-INDIVISIBLE', 'DECOMPOSE-BOARD-UNREGISTERED', 'DECOMPOSE-GRAPH-CHILD-PR',
    'DECOMPOSE-SUBCELL-FAILS-TWICE', 'DECOMPOSE-NEW-FILE-GOAL-LAUNCHES', 'DECOMPOSE-SMALL-SKIPS',
    'DECOMPOSE-BIG-NEW-FILES-SPLIT', 'GOAL-RUBRIC-ATOMIC-MULTI-MODULE', 'DECOMPOSE-BATCH-SIXTEEN',
  ],
  'worker/fleet.json': [
    'FLEET-POOL-60-MIXED', 'FLEET-POOL-ACCOUNT-PACING', 'FLEET-POOL-PARENT-CONTEXT',
    'FLEET-POOL-BODY-BY-SHAPE', 'FLEET-POOL-HOST-DIES', 'FLEET-POOL-DUPLICATE', 'FLEET-POOL-JOIN-MID-RUN',
    'FLEET-POOL-LEAVE-MID-RUN', 'FLEET-POOL-MERGE-SPLIT', 'FLEET-POOL-GOING-AWAY', 'FLEET-POOL-LEASE-EXPIRY',
    'FLEET-POOL-CHAOS-30', 'FLEET-POOL-CONTRACT-MATRIX', 'FLEET-POOL-SIZE-BODIES',
    'FLEET-POOL-SIZE-MIXED-PLAN',
  ],
  'worker/map-reduce.json': [
    'MAP-REDUCE-30-SHARDS', 'MAP-REDUCE-HOST-DIES', 'MAP-REDUCE-SHARD-FAILS', 'MAP-REDUCE-DUPLICATE',
    'MAP-REDUCE-CANCEL',
  ],
  'worker/remote.json': [
    'REMOTE-CHILD-TEST-UNIVERSE-5', 'RTU-SAME-SHA', 'RTU-SHA-FETCH', 'RTU-DIRTY-PATCH',
    'RTU-PROD-WRITE-REFUSED', 'RTU-WORKER-OFFLINE', 'RTU-PROD-PARENT', 'REMOTE-CHILD-TEST-UNIVERSE-3',
    'RTU-CACHE-LRU',
  ],
  'worker/subagents.json': [
    'SUBAGENT-FANOUT-30', 'SUBAGENT-HOST-OFFLINE', 'SUBAGENT-CHILD-CRASH', 'SUBAGENT-TURN-ENDED',
    'SUBAGENT-NESTED', 'SUBAGENT-NO-COUNT-CAP', 'SUBAGENT-DUPLICATE',
  ],
};

// SHA-256 over sorted [key, expect, reason, greenSince] tuples from b7bd281a11cc^:src/ux-sim/worlds/expect/worker.json.
const beforeSplit = '00b50157a7375b833e1d15cf55a0a1f477cb1348bddedd00e5c9f709cc4ccd71';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOT-FILE-SPLIT-WORKER-711844-PROOF',
  title: 'Resolve all original worker expectations and reject a deleted wire row',
  async run(ctx) {
    const pack = loadSimWorldPack('worker', DEFAULT_SIM_WORLD_PACK_ROOT);
    const registered = new Set(pack.scenarios.map(row => row.id));
    const source = join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect');
    const root = join(ctx.universeRoot, 'worlds');
    const target = join(root, 'expect');
    const load = () => readSimWorldExpectTable(join(root, 'sim-world-expect.json'));
    const judge = (table: SimWorldExpectTable, id: string) => judgeSimWorldScenario({
      ...resolveSimWorldExpectation(table, null, 'worker', id, ctx.engine),
      actual: 'pass', observedReason: null,
    });

    for (const [file, ids] of Object.entries(original)) {
      const path = join(source, file);
      if (!existsSync(path)) return simWorldFailure(`Missing worker feature file: ${file}`);
      const { entries } = JSON.parse(readFileSync(path, 'utf8'));
      for (const id of ids) {
        if (!registered.has(id)) return simWorldFailure(`Unregistered worker scene: ${id}`);
        if (!entries[`worker/${id}`]) return simWorldFailure(`${file} lost worker/${id}`);
      }
    }
    cpSync(join(source, 'worker.json'), join(target, 'worker.json'));
    cpSync(join(source, 'worker'), join(target, 'worker'), { recursive: true });
    const table = load();
    // Exact pre-#48388 snapshots, independently extracted from b7bd281a11cc^.
    const historic = JSON.parse(readFileSync(join(import.meta.dir, 'HOT-FILE-SPLIT-WORKER-711844-original.json'), 'utf8')) as SimWorldExpectTable;
    const oldPack = parseYaml(readFileSync(join(import.meta.dir, 'HOT-FILE-SPLIT-WORKER-711844-original-pack.yaml'), 'utf8')) as { scenarios: { id: string }[] };
    const oldReaders = new Set(oldPack.scenarios.map(row => row.id));
    for (const [key, expected] of Object.entries(historic.entries)) {
      const id = key.slice('worker/'.length);
      if (!key.startsWith('worker/') || !oldReaders.has(id)) return simWorldFailure(`Historical ${key}: expected an original worker pack reader, observed none`);
      if (!registered.has(id)) return simWorldFailure(`Historical ${key}: expected a current worker pack reader, observed none`);
      const found = lookupSimWorldExpectation(table, 'worker', id, ctx.engine);
      const fields = (row: typeof expected) => [row.expect, row.reason, row.greenSince, row.redReason];
      if (!found || found.key !== key || JSON.stringify(fields(found.entry)) !== JSON.stringify(fields(expected))) {
        return simWorldFailure(`Historical ${key}: expected ${JSON.stringify(fields(expected))}, observed ${JSON.stringify(found && fields(found.entry))}`);
      }
    }
    const rows = [];
    for (const id of Object.values(original).flat().sort()) {
      const found = lookupSimWorldExpectation(table, 'worker', id, ctx.engine);
      const verdict = judge(table, id);
      if (!found || verdict !== 'pass') return simWorldFailure(`worker/${id}: expected pass, got ${verdict}`);
      rows.push([found.key, found.entry.expect, found.entry.reason, found.entry.greenSince]);
    }
    const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    ctx.recorder.event('worker.resolved', { engine: ctx.engine, count: rows.length, digest });
    if (rows.length !== 66 || digest !== beforeSplit) return simWorldFailure('Original worker expectations changed');

    const moved = 'WORKER-WIRE-ACCEPT';
    const runMoved = (runId: string) => runSimWorlds({
      worldId: 'worker', only: moved, seed: ctx.seed, engine: ctx.engine,
      stateRoot: join(ctx.universeRoot, 'nested'), runId, expectBaseFile: null,
      expectFile: join(root, 'sim-world-expect.json'), isolate: 'inline',
    });
    const executed = await runMoved('moved');
    const executedRow = executed.scenarios[0];
    if (executed.scenarios.length !== 1 || executedRow?.scenario !== moved || executedRow.actual !== 'pass' || executedRow.verdict !== 'pass') {
      return simWorldFailure(`Moved worker/${moved}: expected one actual pass with verdict pass, observed ${executed.scenarios.length} runs, actual ${executedRow?.actual ?? 'missing'}, verdict ${executedRow?.verdict ?? 'missing'}.\n${executedRow?.diffFirstLine ?? ''}`);
    }
    const wire = join(target, 'worker/wire.json');
    const fragment = JSON.parse(readFileSync(wire, 'utf8'));
    delete fragment.entries[`worker/${moved}`];
    writeFileSync(wire, JSON.stringify(fragment));
    const deleted = judge(load(), moved);
    ctx.recorder.event('worker.deleted', { id: moved, before: judge(table, moved), after: deleted });
    return deleted === 'unlisted' && SIM_WORLD_RED_VERDICTS.includes(deleted)
      ? { ok: true }
      : simWorldFailure(`Deleted worker/${moved} must be red (unlisted), got ${deleted}`);
  },
}];
