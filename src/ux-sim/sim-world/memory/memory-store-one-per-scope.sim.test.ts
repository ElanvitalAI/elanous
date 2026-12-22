// MEMORY-STORE-ONE-PER-SCOPE (E-1 · §6a⑤) — runs memory/ME5-USER-ONE-STORE and
// memory/ME5-SEAT-ONE-STORE across both engines (legacy · graph) × seeds 1–5,
// verifies worlds/expect/memory.json flips ME5-USER-ONE-STORE to green, and
// confirms `eln memory status` and `eln memory where` report the same canonical
// store path in both user scope and seat scope (never splitting to XDG_DATA_HOME).
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { memoryRoot, saveMemory } from '../../../memory.js';
import { memoryStoreBaseRoot, resolveMemoryStore } from '../../../seat-memory/memory-store.js';
import { saveSeatMemory, seatMemoryDir } from '../../../seat-memory/seat-memory.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './contract-scenarios.js';

setDefaultTimeout(60_000); // 출처: graphs/policies/sim-at-land.yaml (5 seeds x 2 engines + simCli)

const dirs: string[] = [];
const origState = process.env.ELANOUS_STATE_DIR;
const origXdg = process.env.XDG_DATA_HOME;
const origTrack = process.env.ELANOUS_TRACK;

afterEach(() => {
  if (origState === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = origState;
  if (origXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = origXdg;
  if (origTrack === undefined) delete process.env.ELANOUS_TRACK;
  else process.env.ELANOUS_TRACK = origTrack;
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

test('worlds/expect/memory.json promotes memory/ME5-USER-ONE-STORE to green', () => {
  const expectPath = resolve(import.meta.dir, '../../worlds/expect/memory.json');
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string; greenSince?: string; redReason?: string }>;
  };
  const row = table.entries['memory/ME5-USER-ONE-STORE'];
  expect(row?.expect).toBe('green');
  expect(row?.greenSince).toBe('MEMORY-STORE-ONE-PER-SCOPE');
  expect(row?.redReason).toBeUndefined();
});

test('ME5-USER-ONE-STORE and ME5-SEAT-ONE-STORE · seeds 1–5 × legacy/graph all green', async () => {
  for (const id of ['ME5-USER-ONE-STORE', 'ME5-SEAT-ONE-STORE'] as const) {
    const scene = simWorldScenarios.find((s) => s.id === id);
    expect(scene).toBeDefined();
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const universeRoot = mkdtempSync(join(tmpdir(), `sim-me5-${id}-${engine}-${seed}-`));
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
        out.push(
          `${engine}:${seed}:${result.ok ? 'ok' : `${(result as { reason?: string }).reason} ${(result as { diff?: string }).diff}`}`,
        );
      }
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  }
});

test('eln memory status and where agree on canonical store path in user and seat scopes (never XDG)', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mem-status-one-store-')));
  dirs.push(root);
  const stateDir = join(root, 'state');
  const homeDir = join(root, 'home');
  const xdgDir = join(root, 'decoy-xdg');
  const plainCwd = join(root, 'plain');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(xdgDir, { recursive: true });
  mkdirSync(plainCwd, { recursive: true });

  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.XDG_DATA_HOME = xdgDir;
  delete process.env.ELANOUS_TRACK;

  const expectedUserDir = join(stateDir, 'elanous', 'memory');
  expect(memoryRoot()).toBe(expectedUserDir);
  expect(memoryStoreBaseRoot()).toBe(expectedUserDir);
  expect(resolveMemoryStore(plainCwd, { env: {} }).dir).toBe(expectedUserDir);
  saveMemory({ type: 'user', name: 'one-store-pref', description: 'user pref', body: 'one canonical user store' });

  const allowPaths = [['memory', 'status'], ['memory', 'where']] as const;
  const userStatus = await simCli(['memory', 'status'], {
    mode: 'spawn',
    stateRoot: stateDir,
    cwd: plainCwd,
    env: { HOME: homeDir, XDG_DATA_HOME: xdgDir },
    allowPaths,
    timeoutMs: 60_000, // 출처: graphs/policies/sim-at-land.yaml
  });
  expect(userStatus.exitCode).toBe(0);
  expect(userStatus.stdout).toContain(expectedUserDir);
  expect(userStatus.stdout).toContain('1건');
  expect(userStatus.stdout).not.toContain(xdgDir);

  const userWhere = await simCli(['memory', 'where'], {
    mode: 'spawn',
    stateRoot: stateDir,
    cwd: plainCwd,
    env: { HOME: homeDir, XDG_DATA_HOME: xdgDir },
    allowPaths,
    timeoutMs: 60_000, // 출처: graphs/policies/sim-at-land.yaml
  });
  expect(userWhere.exitCode).toBe(0);
  expect(userWhere.stdout).toContain(expectedUserDir);
  expect(userWhere.stdout).not.toContain(xdgDir);

  // Seat scope: resolveMemoryStore(ELANOUS_TRACK='OP') points to <state>/elanous/memory/seats/OP,
  // while isolated `--test` CLI launches stay seatless and fake (TEST-UNIVERSE-SEAT-CWD-LEAK · #43475).
  const expectedSeatDir = seatMemoryDir('OP');
  expect(expectedSeatDir).toBe(join(expectedUserDir, 'seats', 'OP'));
  expect(resolveMemoryStore(plainCwd, { env: { ELANOUS_TRACK: 'OP' } }).dir).toBe(expectedSeatDir);
  expect(resolveMemoryStore(plainCwd, { env: { ELANOUS_TRACK: 'OP', ELANOUS_LLM_MODE: 'fake' } }).dir).toBe(expectedUserDir);
  saveSeatMemory(
    { name: 'seat-rule-one-store', description: 'seat rule', type: 'feedback', body: 'seat body' },
    expectedSeatDir,
    'OP',
  );

  const seatStatus = await simCli(['memory', 'status'], {
    mode: 'spawn',
    stateRoot: stateDir,
    cwd: plainCwd,
    env: { HOME: homeDir, XDG_DATA_HOME: xdgDir, ELANOUS_TRACK: 'OP' },
    allowPaths,
    timeoutMs: 60_000, // 출처: graphs/policies/sim-at-land.yaml
  });
  expect(seatStatus.exitCode).toBe(0);
  expect(seatStatus.stdout).toContain(expectedUserDir);
  expect(seatStatus.stdout).not.toContain(expectedSeatDir);
  expect(seatStatus.stdout).not.toContain(xdgDir);

  const seatWhere = await simCli(['memory', 'where'], {
    mode: 'spawn',
    stateRoot: stateDir,
    cwd: plainCwd,
    env: { HOME: homeDir, XDG_DATA_HOME: xdgDir, ELANOUS_TRACK: 'OP' },
    allowPaths,
    timeoutMs: 60_000, // 출처: graphs/policies/sim-at-land.yaml
  });
  expect(seatWhere.exitCode).toBe(0);
  expect(seatWhere.stdout).toContain(expectedUserDir);
  expect(seatWhere.stdout).not.toContain(expectedSeatDir);
  expect(seatWhere.stdout).toContain('store        user');
});
