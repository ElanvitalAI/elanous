// MEMORY-NO-USE-WIRING — verifies per-task `memory: 'off'` wiring across all three caller paths:
//   1. REPL (`resolveReplTurnRecall`, `buildSeatMemoryLayers`, `turn-preamble` ctx.memory=false)
//   2. Mission (`groundMissionInMemory`)
//   3. Harness child (`harnessTaskMemoryEnv` → `seatMemoryRecallText` + `recallMemoryContext` + `buildGenericSkillExecute`)
// Runs MC5-NO-USE-* sim scenes across seeds 1–5 × legacy/graph engines and verifies worlds/expect/memory.json green rows.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildGenericSkillExecute } from '../../../harness/generic-skill-executor.js';
import { harnessTaskMemoryEnv } from '../../../harness/harness-space.js';
import { parseTaskMemoryMode, resolveTaskMemoryMode, TASK_MEMORY_ENV } from '../../../seat-memory/seat-memory-layers.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './contract-scenarios.js';

setDefaultTimeout(60_000); // 출처: graphs/policies/sim-at-land.yaml (5 seeds x 2 engines)

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MC5_IDS = [
  'MC5-NO-USE-FLAG',
  'MC5-NO-USE-KEEPS-STORE',
  'MC5-NO-USE-NEXT-TASK',
  'MC5-NO-USE-REPL',
  'MC5-NO-USE-MISSION',
  'MC5-NO-USE-HARNESS-CHILD',
] as const;

test('worlds/expect/memory.json registers all MC5 per-path scenes as green', () => {
  const expectPath = resolve(import.meta.dir, '../../worlds/expect/memory.json');
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string; redReason?: string }>;
  };
  for (const id of MC5_IDS) {
    const row = table.entries[`memory/${id}`];
    expect(row?.expect).toBe('green');
    expect(row?.redReason).toBeUndefined();
  }
});

test('resolveTaskMemoryMode and harnessTaskMemoryEnv enforce structured precedence (explicit > env > default on)', () => {
  expect(parseTaskMemoryMode('off')).toBe('off');
  expect(parseTaskMemoryMode('on')).toBe('on');
  expect(parseTaskMemoryMode(false)).toBe('off');
  expect(parseTaskMemoryMode('기억 쓰지 마')).toBeUndefined();
  expect(resolveTaskMemoryMode(undefined, {})).toBe('on');
  expect(resolveTaskMemoryMode(undefined, { [TASK_MEMORY_ENV]: 'off' })).toBe('off');
  expect(resolveTaskMemoryMode('on', { [TASK_MEMORY_ENV]: 'off' })).toBe('on');
  expect(resolveTaskMemoryMode('off', {})).toBe('off');
  expect(harnessTaskMemoryEnv('off', {})).toEqual({ [TASK_MEMORY_ENV]: 'off' });
  expect(harnessTaskMemoryEnv('on', { [TASK_MEMORY_ENV]: 'off' })).toEqual({});
});

test('generic-skill-executor harness path skips memory recall when memory=off or ELANOUS_TASK_MEMORY=off', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'sim-mc5-skill-'));
  dirs.push(cwd);
  let recallCalls = 0;
  const runWith = async (opts: { memory?: 'on' | 'off'; env?: NodeJS.ProcessEnv }) => {
    let seenTask = '';
    const exec = buildGenericSkillExecute({
      enhance: false,
      ...opts,
      recallMemory: async () => {
        recallCalls += 1;
        return '[elanous 기억]\n- [memory: should not appear when off]';
      },
      discover: async () => [{ name: 'demo-skill', description: 'demo' }],
      planChain: async () => [{ skill: 'demo-skill', task: 'run demo' }],
      runSkill: async (_skill, task) => { seenTask = task; return 'done'; },
    });
    await exec({ objective: 'do clean task', cwd, worktree: cwd } as never);
    return seenTask;
  };

  const offTask = await runWith({ memory: 'off', env: {} });
  expect(recallCalls).toBe(0);
  expect(offTask).not.toContain('should not appear when off');

  const envOffTask = await runWith({ env: { [TASK_MEMORY_ENV]: 'off' } });
  expect(recallCalls).toBe(0);
  expect(envOffTask).not.toContain('should not appear when off');

  const onTask = await runWith({ memory: 'on', env: {} });
  expect(recallCalls).toBe(1);
  expect(onTask).toContain('should not appear when off');
});

for (const id of MC5_IDS) {
  test(`${id} · seeds 1–5 × legacy/graph green`, async () => {
    const scene = simWorldScenarios.find((s) => s.id === id);
    expect(scene).toBeDefined();
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const universeRoot = mkdtempSync(join(tmpdir(), `sim-mc5-${id.toLowerCase()}-${engine}-${seed}-`));
        dirs.push(universeRoot);
        const ctx = {
          world: 'memory',
          scenarioId: id,
          seed,
          engine,
          universeRoot,
          recorder: { event: () => {} },
          random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        const result = await scene!.run(ctx);
        out.push(`${engine}:${seed}:${result.ok ? 'ok' : `${(result as { reason?: string }).reason} ${(result as { diff?: string }).diff}`}`);
      }
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  });
}
