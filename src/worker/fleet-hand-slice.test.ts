import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from './fleet.js';
import { realChildHarnessHost } from './fleet-child-harness.js';
import { createHandSliceFleetDriver, FLEET_HAND_WORKSPACE } from './fleet-hand.js';
import { resolveCurrentElanWorkdir } from './workdir-contract.js';

const identity = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...identity }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setupRepo() {
  const root = mkdtempSync(join(tmpdir(), 'hand-slice-test-'));
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const stateDir = join(root, 'state');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, repo);
  writeFileSync(join(repo, 'part'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'push', '-q', 'origin', 'HEAD:main');
  const base = git(repo, 'rev-parse', 'HEAD');
  return { root, origin, repo, stateDir, base };
}

describe('createHandSliceFleetDriver', () => {
  test('refuses a person workspace (OP) before opening any tab', async () => {
    const { root, repo, stateDir, base } = setupRepo();
    const elsCalls: string[] = [];
    try {
      const store = new WorkerRegistryStore(join(stateDir, 'worker-registry.sqlite'));
      const driver = createHandSliceFleetDriver(realChildHarnessHost, { rulesGatePolicy: null, afterDone: null, salvagePushPolicy: null }, {
        platform: 'darwin',
        els: async (req) => { elsCalls.push(req.op); return { exitCode: 0, message: '{"pane":"p1"}' }; },
      });
      const fleet = createWorkerFleet({ store, drivers: [driver] });
      const workdir = resolveCurrentElanWorkdir({ run: 'r1', repo });
      const spawned = await fleet.spawn({
        target: 'hand',
        goal: 'Write done',
        owner: 'test',
        params: { repo, base, branch: 'OP/hand-test', ws: 'OP', workdir },
      });
      expect(spawned.ok).toBe(false);
      expect(elsCalls).toEqual([]);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('Mac opens a fleet-only tab, closes it even on failure, and never reads empty/broken output as done', async () => {
    const { root, repo, stateDir, base } = setupRepo();
    const opened: string[] = [];
    const closed: string[] = [];
    try {
      const store = new WorkerRegistryStore(join(stateDir, 'worker-registry.sqlite'));
      const driver = createHandSliceFleetDriver(realChildHarnessHost, { rulesGatePolicy: null, afterDone: null, salvagePushPolicy: null }, {
        platform: 'darwin',
        pollMs: 5,
        els: async (req) => {
          if (req.op === 'new') {
            expect(req.ws).toBe(FLEET_HAND_WORKSPACE);
            opened.push('p1');
            return { exitCode: 0, message: JSON.stringify({ pane: 'p1' }) };
          }
          if (req.op === 'read') return { exitCode: 0, message: '   \n' };
          if (req.op === 'close') { closed.push(req.pane); return { exitCode: 0, message: 'closed' }; }
          if (req.op === 'status') return { exitCode: 0, message: JSON.stringify({ state: 'idle', exitCode: 1, pid: process.pid }) };
          return { exitCode: 0, message: 'ok' };
        },
      });
      const fleet = createWorkerFleet({ store, drivers: [driver], policy: loadWorkerFleetPolicy() });
      const workdir = resolveCurrentElanWorkdir({ run: 'r2', repo });
      const spawned = await fleet.spawn({
        target: 'hand',
        goal: 'Write done',
        owner: 'test',
        params: { repo, base, branch: 'OP/hand-fail', workdir },
      });
      expect(spawned.ok).toBe(true);
      if (!spawned.ok) return;
      for (;;) {
        const c = await fleet.collect(spawned.workerId);
        if ('refused' in c) throw new Error(c.refused);
        if (c.final) {
          expect(c.result?.ok).toBe(false);
          expect(c.cleanup?.left).toEqual([]);
          break;
        }
        await Bun.sleep(10);
      }
      expect(opened).toEqual(['p1']);
      expect(closed).toEqual(['p1']);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
