import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractDocumentBlock } from '../goal-contract/index.js';
import { liveDeps, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from './graph-nodes.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function makeRepo(root: string): { repo: string; goodSha: string; git: (...args: string[]) => string } {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const write = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
  git('init', '-q', '-b', 'main');
  write('src/good.test.ts', 'export {};\n');
  write('src/good.ts', 'export {};\n');
  git('add', '.');
  git('commit', '-qm', 'good');
  return { repo, goodSha: git('rev-parse', 'HEAD'), git };
}

function goalContract(testFile: string): string {
  return contractDocumentBlock({
    contract: 'goal-contract@1',
    goal: 'Repair',
    core: [{ id: 'C1', claim: 'Proof exists', security4: 'none', proof: { kind: 'test', ref: testFile, status: 'exists' } }],
    edges: [{ id: 'E1', case: 'Base read', expect: 'pinned', proof: { kind: 'test', ref: testFile, status: 'exists' } }],
    sim: { device: 'fleet', status: 'exists' },
    universe: [{ id: 'U1', universe: 'test', event: 'Synthetic test', proof: { kind: 'synthetic', ref: 'bun test src/kit/fleet-conductor/capsule-preflight-base.test.ts', status: 'exists' } }],
  });
}

test('capsulePreflight isolates one unreadable explicit base as retryable while validating other goals', () => {
  const root = mkdtempSync(join(tmpdir(), 'preflight-base-'));
  roots.push(root);
  const { repo, goodSha, git } = makeRepo(root);
  const stateDir = join(root, 'state');
  const conductorDir = join(stateDir, 'loop-agents', 'fleet-conductor');
  mkdirSync(conductorDir, { recursive: true });

  const loaded = loadFleetConductorPolicy();
  const policy = {
    ...loaded,
    ship: { ...loaded.ship, cwd: repo },
    yield: { ...loaded.yield, subagentShare: 1 },
  };
  const live = liveDeps({ input: { vars: { stateRoot: stateDir, seatState: join(root, 'seat') } } }, { policy });

  const now = new Date('2026-12-23T00:00:00Z');
  const at = now.toISOString();
  const none = 0;
  const contract = goalContract('src/good.test.ts');
  const goals: Record<string, GoalRow> = {
    bad: {
      id: 'bad', title: 'Bad base', version: 'test', kind: 'review', world: 'fleet', priority: 'P0', done: '',
      route: 'goal', why: '', isolationTags: ['verb:watch'], verb: 'watch', status: 'verified', attempts: none, at, triedHosts: [],
      base: 'missing-base-ref', goal: contract,
    },
    good: {
      id: 'good', title: 'Good base', version: 'test', kind: 'review', world: 'fleet', priority: 'P0', done: '',
      route: 'goal', why: '', isolationTags: ['verb:watch'], verb: 'watch', status: 'verified', attempts: none, at, triedHosts: [],
      base: goodSha, goal: contract,
    },
  };
  writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {}, waveCanary: { canaries: [], released: true } }));

  const preflightCheck = live.ports.capsulePreflight!('synthetic-worker', [
    { id: 'bad', goal: contract, files: [], verb: 'watch', base: 'missing-base-ref' },
    { id: 'good', goal: contract, files: [], verb: 'watch', base: goodSha },
  ], 'subagent');
  expect(preflightCheck.goals).toEqual({});
  expect(preflightCheck.retry).toEqual({ bad: 'proof-base-unavailable: cannot read or prepare the body base' });
  expect(preflightCheck.bases).toEqual({ good: goodSha });
  expect(preflightCheck.placement ?? '').not.toContain('proof-base-unavailable');

  git('branch', 'missing-base-ref', goodSha);
  const retried = live.ports.capsulePreflight!('synthetic-worker', [
    { id: 'bad', goal: contract, files: [], verb: 'watch', base: 'missing-base-ref' },
  ], 'subagent');
  expect(retried.retry).toBeUndefined();
  expect(retried.goals).toEqual({});
  expect(retried.bases).toEqual({ bad: goodSha });
});
