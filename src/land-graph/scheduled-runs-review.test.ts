import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRailWatchRollbackPolicy, scheduledToolsSmoke } from '../cli/land-rail-watch-cli.js';
import { tickRailWatch, type RailWatchDeps, type SmokeResult } from './rail-watch.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const tools = (ok: boolean): SmokeResult => ({ id: 'scheduled-tools', ok, ...(!ok ? { failure: 'missing-tools' as const } : {}), detail: ok ? 'found' : 'scheduled runs do not find gh by name' });
const version = (ok: boolean): SmokeResult => ({ id: 'version', ok, detail: ok ? 'exit 0' : 'exit 1' });
function world() {
  const root = mkdtempSync(join(tmpdir(), 'scheduled-review-')); roots.push(root);
  let sha = A; let reads: SmokeResult[][] = []; let fallback: SmokeResult[] = [tools(true), version(true)];
  const file = join(root, 'land-graph', 'scheduled-runs.json');
  let publishedAtRollback = false;
  const deps: RailWatchDeps = {
    stateRoot: root, now: () => new Date('2026-12-22T05:20:00Z'), installedSha: () => sha,
    runSmokes: () => reads.shift() ?? fallback, landedBetween: () => [], post: () => {}, recipients: [],
    scheduledRuns: { on: true, take: () => ({ from: sha, root: A }) },
    rollbackPolicy: { ...loadRailWatchRollbackPolicy()!, auto: false, cardOnly: [] },
    rollback: () => { publishedAtRollback = existsSync(file); sha = A; return { ok: true, to: A }; }, installSource: () => 'rail-edge',
  };
  return { root, file, deps, set(s: string, smoke: SmokeResult[], again: SmokeResult[][] = []) { sha = s; fallback = smoke; reads = [...again]; }, published: () => publishedAtRollback };
}

test('known break: second broken build must confirm tools before recording its choice', () => {
  const w = world(); tickRailWatch(w.deps);
  w.set(B, [tools(false), version(true)]); tickRailWatch(w.deps);
  const before = readFileSync(w.file, 'utf8');
  w.set(C, [tools(false), version(true)], [[tools(false), version(true)], [tools(true), version(true)]]); tickRailWatch(w.deps);
  expect(readFileSync(w.file, 'utf8')).toBe(before);
});

test('mixed regression: other smoke still fails after tools recover', () => {
  const w = world(); tickRailWatch(w.deps);
  w.set(B, [tools(false), version(false)], [[tools(false), version(false)], [tools(true), version(false)], [tools(true), version(false)]]);
  tickRailWatch(w.deps);
  expect(existsSync(w.file)).toBe(false);
});

test('policy read error is not evidence of missing tools', () => {
  const w = world(); tickRailWatch(w.deps);
  const policyError = scheduledToolsSmoke({ ELANOUS_SCHEDULED_PATH: 'missing', PATH: '' }, join(w.root, 'missing-policy'));
  expect(policyError[0]?.ok).toBe(false);
  w.set(B, [...policyError, version(true)]); tickRailWatch(w.deps);
  expect(existsSync(w.file)).toBe(false);
});

test('rollback finishes before any scheduled-runs choice is published', () => {
  const w = world(); tickRailWatch(w.deps);
  w.deps.rollbackPolicy!.auto = true;
  w.set(B, [tools(false), version(true)]);
  expect(tickRailWatch(w.deps).status).toBe('rolled-back');
  expect(w.published()).toBe(false);
  expect(existsSync(w.file)).toBe(false);
});

test('real scheduled tools probe distinguishes a missing executable from a policy error', () => {
  const w = world();
  const bin = join(w.root, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'probe-tool'), '', { mode: 0o755 });
  const policy = join(w.root, 'policy.yaml'); writeFileSync(policy, 'scheduled_tools: [probe-tool]\n');
  const measured = scheduledToolsSmoke({ ELANOUS_SCHEDULED_PATH: w.root, PATH: bin }, policy);
  expect(measured[0]).toMatchObject({ id: 'scheduled-tools', ok: false, failure: 'missing-tools' });
  tickRailWatch(w.deps);
  w.set(B, [...measured, version(true)]); tickRailWatch(w.deps);
  expect(existsSync(w.file)).toBe(true);
});

test('empty confirmation is not proof that tools are missing', () => {
  const w = world(); tickRailWatch(w.deps);
  w.set(B, [tools(false), version(false)], [[tools(false), version(false)], [version(false)], [version(false)]]);
  tickRailWatch(w.deps);
  expect(existsSync(w.file)).toBe(false);
});
