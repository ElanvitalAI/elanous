// MEMORY-STORE-SPLIT (0.3.35 P0) — CLI · 세션 시작 색인 · memory_save 가 «같은» 저장소를 쓰는지 시험 우주에서 잰다.
// ① #43475: 격리 --test CLI는 ELANOUS_TRACK과 seats/<SEAT> cwd를 무시하며 자리 기억을 쓰거나 주입하지 않는다.
// ② 일반 사용자(본부 배치 없음): clone ⊕ worktree 2 — worktree A 의 memory_save → worktree B 세션 시작 색인에 보임 · 무관한 저장소엔 안 보임.
// 기대값은 제품 상수를 쓰지 않은 독립 리터럴이다.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { simCli } from '../ux-sim/in-process-cli.js';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSeatMemoryIndexSystemMessages, resetSeatBootCacheForTest, resolveSessionMemoryStore } from '../seat/seat-boot-preamble.js';
import { applySeatMemoryTools } from './seat-memory-tools.js';
import { resolveMemoryStore } from './memory-store.js';
import { listSeatMemories } from './seat-memory.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';

const roots: string[] = [];
// Stop the filesystem-based repository lookup at the fixture boundary when TMPDIR is inside a checkout.
const world = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `mem-split-${p}-`))); roots.push(d); writeFileSync(join(d, '.git'), ''); return d; };
afterAll(() => { for (const d of roots) rmSync(d, { recursive: true, force: true }); });

let oldState: string | undefined;
let oldTrack: string | undefined;
beforeEach(() => { oldState = process.env.ELANOUS_STATE_DIR; oldTrack = process.env.ELANOUS_TRACK; delete process.env.ELANOUS_TRACK; resetSeatBootCacheForTest(); });
afterEach(() => {
  if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
  if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
  resetSeatBootCacheForTest();
});

const MEMORY_PATHS = [['memory', 'add'], ['memory', 'seat-index'], ['memory', 'where'], ['memory', 'list']] as const;
const cli = async (args: string[], cwd: string, state: string, env: Record<string, string>) => {
  const r = await simCli(['memory', ...args], { mode: 'spawn', stateRoot: state, cwd, env, allowPaths: MEMORY_PATHS, timeoutMs: 60_000 });
  console.log(`시험 우주 eln memory ${args.join(' ')} (cwd ${cwd}) rc=${r.exitCode}\n${r.stdout}${r.stderr}`);
  return r;
};

test('isolated CLI ignores inherited seat identity for memory writes and session indexes', async () => {
  const root = world('seat');
  const state = join(root, 'state');
  const home = join(root, 'home');
  const elsewhere = join(root, 'plain-dir');
  mkdirSync(elsewhere, { recursive: true });
  mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OP'), { recursive: true });
  const seatCwd = join(home, 'elanous-hq', 'seats', 'OP');
  mkdirSync(seatCwd, { recursive: true });
  const env = { HOME: home, ELANOUS_TRACK: 'OP' };

  const add = await cli(['add', 'feedback', 'split-proof-1124', 'quickpass publish order stands'], elsewhere, state, env);
  expect(add.exitCode).toBe(0);
  const file = join(state, 'elanous', 'memory', 'seats', 'OP', 'split-proof-1124.md');
  // #43475: --test is seatless even when the caller supplies a seat or a seat-shaped cwd.
  expect(existsSync(file)).toBe(false);

  const index = await cli(['seat-index', 'OP'], elsewhere, state, { HOME: home });
  expect(index.exitCode).toBe(0);
  expect(index.stdout).not.toContain('split-proof-1124');

  const where = await cli(['where'], elsewhere, state, env);
  expect(where.stdout).toContain('store        user');
  expect(where.stdout).not.toContain(join(state, 'elanous', 'memory', 'seats', 'OP'));

  const list = await cli(['list'], elsewhere, state, env);
  expect(list.stdout).toContain('split-proof-1124');

  // The isolated session must not reintroduce seat identity through cwd either.
  process.env.ELANOUS_STATE_DIR = state;
  const block = buildSeatMemoryIndexSystemMessages({ cwd: seatCwd }, { home, env: { ELANOUS_LLM_MODE: 'fake' }, msgPath: join(home, 'msg.db') });
  expect(block).toEqual([]);
}, 120_000);

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};

test('general user (no seats/ · no seat-state): clone + 2 worktrees share one project store; unrelated repo does not', async () => {
  const root = world('general');
  const state = join(root, 'state');
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const origin = join(root, 'origin');
  mkdirSync(origin);
  git(origin, 'init', '-q');
  writeFileSync(join(origin, 'README.md'), 'x\n');
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'init');
  const clone = join(root, 'app');
  git(root, 'clone', '-q', origin, clone);
  const wtA = join(root, 'app-wt-a');
  const wtB = join(root, 'app-wt-b');
  git(clone, 'worktree', 'add', '-q', '-b', 'a', wtA);
  git(clone, 'worktree', 'add', '-q', '-b', 'b', wtB);
  const other = join(root, 'other');
  mkdirSync(other);
  git(other, 'init', '-q');
  process.env.ELANOUS_STATE_DIR = state;
  const deps = { home, env: {}, msgPath: join(home, 'msg.db') };

  const targetA = resolveSessionMemoryStore(wtA, deps);
  expect(targetA?.store.kind).toBe('project');
  const specs: LLMToolSpec[] = [{ name: 'memory_save', description: 'global', parameters: { type: 'object', properties: {} } }];
  const dispatch = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  applySeatMemoryTools(specs, dispatch, { seat: targetA!.seat, dir: targetA!.dir });
  expect(await dispatch.get('memory_save')!({ name: 'deploy-uses-port-8080', description: 'deploy on port 8080', type: 'project', body: 'The app deploys on port 8080.' }))
    .toMatchObject({ saved: true, action: 'created', name: 'deploy-uses-port-8080' });

  const inB = buildSeatMemoryIndexSystemMessages({ cwd: wtB }, deps);
  expect(inB).toHaveLength(1);
  expect(String(inB[0]!.content)).toContain('- [deploy-uses-port-8080](deploy-uses-port-8080.md) — deploy on port 8080');
  resetSeatBootCacheForTest();
  expect(buildSeatMemoryIndexSystemMessages({ cwd: clone }, deps).map(m => String(m.content)).join('')).toContain('deploy-uses-port-8080');
  resetSeatBootCacheForTest();
  expect(buildSeatMemoryIndexSystemMessages({ cwd: other }, deps).map(m => String(m.content)).join('')).not.toContain('deploy-uses-port-8080');

  // CLI 도 같은 저장소를 본다(worktree B 에서).
  const list = await cli(['list'], wtB, state, { HOME: home });
  expect(list.stdout).toContain('deploy-uses-port-8080');
  const where = await cli(['where'], other, state, { HOME: home });
  expect(where.stdout).toContain('store        project PROJECT-OTHER-');
}, 120_000);

test('project-personal isolates seats and repositories while sharing worktrees through session tools', async () => {
  const root = world('personal');
  const repo = join(root, 'repo'); const other = join(root, 'other'); const wt = join(root, 'wt');
  mkdirSync(repo); mkdirSync(other);
  git(repo, 'init', '-q'); git(other, 'init', '-q');
  writeFileSync(join(repo, 'README'), 'init'); git(repo, 'add', 'README'); git(repo, 'commit', '-qm', 'init');
  git(repo, 'worktree', 'add', '-qb', 'personal-wt', wt);
  const base = join(root, 'memory');
  const env = { ELANOUS_TRACK: 'OP', ELANOUS_MEMORY_STORE_SCOPE: 'project-personal' };
  const resolve = (cwd: string, track = 'OP') => resolveMemoryStore(cwd, { baseRoot: base, env: { ...env, ELANOUS_TRACK: track } });
  const first = resolve(repo); const linked = resolve(wt); const otherRepo = resolve(other); const otherSeat = resolve(repo, 'TC');
  expect(first.dir).toBe(linked.dir);
  expect(new Set([first.dir, otherRepo.dir, otherSeat.dir]).size).toBe(3);
  expect(resolveMemoryStore(repo, { baseRoot: base, env: { ELANOUS_TRACK: 'OP' } }).dir).toBe(join(base, 'seats', 'OP'));
  expect(() => resolveMemoryStore(root, { baseRoot: base, env })).toThrow('requires a git project');
  expect(() => resolveMemoryStore(repo, { baseRoot: base, env: { ELANOUS_MEMORY_STORE_SCOPE: 'project-personal' } })).toThrow('requires a seat');
  const deps = { env, seatMemoryRoot: base, home: join(root, 'home'), msgPath: join(root, 'msg.db') };
  const target = resolveSessionMemoryStore(repo, deps)!;
  expect(target.dir).toBe(first.dir);
  const specs: LLMToolSpec[] = [{ name: 'memory_save', description: 'global', parameters: { type: 'object', properties: {} } }];
  const dispatch = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  applySeatMemoryTools(specs, dispatch, { seat: target.seat, dir: target.dir });
  expect(await dispatch.get('memory_save')!({ name: 'personal-proof', description: 'personal proof', type: 'project', body: 'private to this project and seat' })).toMatchObject({ saved: true });
  const shared = resolveMemoryStore(repo, { baseRoot: base, env: {} }).dir;
  const wide = resolveMemoryStore(repo, { baseRoot: base, env: { ELANOUS_TRACK: 'OP' } }).dir;
  expect(listSeatMemories(shared)).toHaveLength(0);
  expect(listSeatMemories(wide)).toHaveLength(0);
  expect(String(buildSeatMemoryIndexSystemMessages({ cwd: wt }, deps)[0]?.content)).toContain('personal-proof');
  resetSeatBootCacheForTest();
  expect(buildSeatMemoryIndexSystemMessages({ cwd: other }, deps).map(m => String(m.content)).join('')).not.toContain('personal-proof');
  resetSeatBootCacheForTest();
  expect(buildSeatMemoryIndexSystemMessages({ cwd: repo }, { ...deps, env: { ...env, ELANOUS_TRACK: 'TC' } }).map(m => String(m.content)).join('')).not.toContain('personal-proof');
});

test('project-personal storage failures do not fall back to broader stores', async () => {
  const root = world('failure');
  const repo = join(root, 'repo'); mkdirSync(repo); git(repo, 'init', '-q');
  const base = join(root, 'memory');
  const env = { ELANOUS_TRACK: 'OP', ELANOUS_MEMORY_STORE_SCOPE: 'project-personal' };
  const target = resolveMemoryStore(repo, { baseRoot: base, env });
  mkdirSync(join(target.dir, '..'), { recursive: true });
  writeFileSync(target.dir, 'not a directory');
  const specs: LLMToolSpec[] = [];
  const dispatch = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  applySeatMemoryTools(specs, dispatch, { seat: 'OP', dir: target.dir });
  await expect(dispatch.get('memory_save')!({ name: 'fail', description: 'failure', type: 'project', body: 'do not escape' })).rejects.toThrow();
  await expect(dispatch.get('memory_search')!({ query: 'fail' })).rejects.toThrow();
  expect(listSeatMemories(resolveMemoryStore(repo, { baseRoot: base, env: {} }).dir)).toHaveLength(0);
  expect(listSeatMemories(resolveMemoryStore(repo, { baseRoot: base, env: { ELANOUS_TRACK: 'OP' } }).dir)).toHaveLength(0);
});
