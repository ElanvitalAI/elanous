// HOST-LAYOUT-YAML S1 (HOST-LAYOUT-FLEET) — direct and through the sim-world kernel on both engines.
import { describe, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import { fleetCheckoutScript, parseFleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqSeenGenerationPath } from '../../../hq/hq.js';
import { runSimWorldPackInProcess, runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './host-layout-fleet.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';

test('PR 52156 proof pack runs its entrypoint checks on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-52156-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-52156-PROOF',
      seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-52156-PROOF.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);

describe('HOST-LAYOUT-FLEET', () => {
  test('shipped layout preserves legacy HQ and fleet Docker paths until migration', () => {
    expect(hostPath('hq', { id: 'mirror' })).toBe('~/.elanous-hqstate-mirror');
    expect(hostPath('hq', { id: 'survival-stage' })).toBe('~/.elanous-hq-survival-stage');
    expect(hostPath('hq', { id: 'standby' })).toBe('~/elanous-hq-standby');
    expect(hostPath('hq', { id: 'host' })).toBe('~/.elanous-hq/host');
    expect(hostPath('hq', { id: 'seen-generation' })).toBe('~/.elanous-hq/seen-generation');
    expect(hostPath('cache', { id: 'docker-fleet' })).toBe('~/.docker-fleet');
  });
  test('shipped fence layout and HQ share the same seen-generation file', () => {
    const expected = join(homedir(), '.elanous-hq', 'seen-generation');
    expect(hostPathAbsolute(hostPath('hq', { id: 'seen-generation' }))).toBe(expected);
    expect(hqSeenGenerationPath({})).toBe(expected);
  });
  test('direct: moved layout → one root · shipped layout → today · escape refused', async () => {
    const steps: string[] = []; const events: { name: string; data: Record<string, unknown> }[] = [];
    const ctx = { seed: 1, universeRoot: tmpdir(), recorder: { step: (n: string) => { steps.push(n); }, event: (name: string, data: Record<string, unknown>) => { events.push({ name, data }); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(steps).toEqual(['layout:moved', 'producers:no-home-literals', 'layout:shipped', 'fake-home:batch', 'edge:old-repo-link', 'edge:escape', 'layout:no-unused-surface']);
    expect(events[0]!.data.paths).toEqual(['~/sim-elanous-root/repo', '~/sim-elanous-root/work/fleet', '~/sim-elanous-root/repo', '~/sim-elanous-root/repo/.universe-cache', '~/sim-elanous-root/universes']);
  });
  test('pinned checkout links the legacy repo once and bypasses a held lock when complete', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pinned-legacy-'));
    try {
      const old = join(home, 'old-repo');
      mkdirSync(old);
      const git = (...args: string[]) => {
        const result = spawnSync('git', args, { cwd: old, encoding: 'utf8' });
        if (result.status !== 0) throw new Error(result.stderr);
        return result.stdout.trim();
      };
      git('init', '-q');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.invalid');
      writeFileSync(join(old, 'file.txt'), 'content\n');
      git('add', 'file.txt');
      git('commit', '-qm', 'fixture');
      const sha = git('rev-parse', 'HEAD');
      const base = parseFleetConductorPolicy(parseYaml(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-conductor.yaml'), 'utf8')));
      const policy = { ...base, placement: { ...base.placement, remoteRepo: '~/nested/repo' } };
      const script = fleetCheckoutScript(policy, '~/missing-mirror', sha, '~/old-repo');
      const env = { ...process.env, HOME: home };
      const run = () => Bun.spawn(['bash', '-euo', 'pipefail', '-c', script], { env, stdout: 'pipe', stderr: 'pipe' });
      const first = run();
      const second = run();
      expect(await Promise.all([first.exited, second.exited])).toEqual([0, 0]);
      const repo = join(home, 'nested', 'repo');
      expect(lstatSync(repo).isSymbolicLink()).toBe(true);
      expect(readlinkSync(repo)).toBe(old);
      const lock = `${repo}.checkout-lock`;
      mkdirSync(lock);
      const repeated = spawnSync('bash', ['-euo', 'pipefail', '-c', script], { env, timeout: 3000, encoding: 'utf8' });
      expect(repeated.status).toBe(0);
      expect(existsSync(lock)).toBe(true);
      expect(git('rev-parse', 'HEAD')).toBe(sha);
    } finally { rmSync(home, { recursive: true, force: true }); }
  }, 15_000);
  test('pinned checkout recovers an empty canonical directory left by an interrupted start', () => {
    const home = mkdtempSync(join(tmpdir(), 'pinned-cut-'));
    try {
      const old = join(home, 'old-repo');
      mkdirSync(old);
      const git = (...args: string[]) => {
        const result = spawnSync('git', args, { cwd: old, encoding: 'utf8' });
        if (result.status !== 0) throw new Error(result.stderr);
        return result.stdout.trim();
      };
      git('init', '-q');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.invalid');
      writeFileSync(join(old, 'file.txt'), 'content\\n');
      git('add', 'file.txt');
      git('commit', '-qm', 'fixture');
      const sha = git('rev-parse', 'HEAD');
      const base = parseFleetConductorPolicy(parseYaml(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-conductor.yaml'), 'utf8')));
      const policy = { ...base, placement: { ...base.placement, remoteRepo: '~/nested/repo' } };
      const repo = join(home, 'nested', 'repo');
      mkdirSync(repo, { recursive: true });
      const script = fleetCheckoutScript(policy, '~/missing-mirror', sha, '~/old-repo');
      const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
      expect(result.status, `${result.stdout}\\n${result.stderr}`).toBe(0);
      expect(lstatSync(repo).isSymbolicLink()).toBe(true);
      expect(readlinkSync(repo)).toBe(old);
      expect(git('rev-parse', 'HEAD')).toBe(sha);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  test('sim-world kernel, both engines', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'host-layout-fleet-'));
    try {
      const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'HOST-LAYOUT-FLEET', stateRoot, runId: 'host-layout-fleet-1', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map((r) => [r.scenario, r.engine, r.verdict])).toEqual([['HOST-LAYOUT-FLEET', 'legacy', 'pass'], ['HOST-LAYOUT-FLEET', 'graph', 'pass']]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
});
