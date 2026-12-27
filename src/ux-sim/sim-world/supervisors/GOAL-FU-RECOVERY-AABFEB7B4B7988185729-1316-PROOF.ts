import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { checkShipHead, installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { kindOf } from '../../../kit/fleet-conductor/index.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(ctx.universeRoot, 'fu-recovery-1316-'));
  const savedEnv = Object.fromEntries(GIT_LOCATION_ENV_KEYS.map(k => [k, process.env[k]]));
  try {
    const shared = join(root, 'repo.git');
    const dest = join(root, 'destination.git');
    const cwd = join(root, 'tree');
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const key of GIT_LOCATION_ENV_KEYS) delete cleanEnv[key];
    const git = (at: string, ...args: string[]) =>
      execFileSync('git', args, { cwd: at, env: cleanEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

    git(root, 'init', '-q', '--bare', shared);
    git(root, 'init', '-q', '--bare', dest);
    git(shared, 'config', 'user.name', 'Worker');
    git(shared, 'config', 'user.email', 'worker@example.com');
    git(shared, 'worktree', 'add', '-q', '--orphan', '-b', 'main', cwd);

    mkdirSync(join(cwd, 'scripts/ratchets'), { recursive: true });
    mkdirSync(join(cwd, 'test'));
    writeFileSync(join(cwd, 'test/rules-contract.test.ts'), `
      import { expect, test } from 'bun:test';
      import { mkdtempSync } from 'node:fs';
      test('fixture', () => {
        const at = mkdtempSync(${JSON.stringify(join(root, 'fixture-'))});
        const g = (...args: string[]) => Bun.spawnSync(['git', '-C', at, ...args]).stdout.toString().trim();
        g('init', '-q');
        g('config', 'user.name', 'rules-review-sim');
        g('config', 'user.email', 'rules-review-sim@example.invalid');
        expect(g('config', '--file', at + '/.git/config', '--get', 'user.name')).toBe('rules-review-sim');
      });
    `);
    writeFileSync(join(cwd, 'scripts/ratchets/always-ratchets.test.ts'), "import { test } from 'bun:test';\ntest('ratchets', () => {});\n");
    writeFileSync(join(cwd, 'scripts/ci-isolation-hardcode-gate.ts'), 'process.exit(0);\n');
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'base');
    git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

    const hooks = installCapsulePush(cwd);
    if (!hooks) return { ok: false, reason: 'installCapsulePush returned undefined', diff: '' };

    writeFileSync(join(cwd, 'change.ts'), 'export const fixed = true;\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'change');
    const head = git(cwd, 'rev-parse', 'HEAD');

    const config = join(shared, 'config');
    const before = readFileSync(config, 'utf8');

    // Direct checkShipHead call while GIT_DIR points to the shared bare repository must clear Git location env before running git/tests.
    process.env.GIT_DIR = shared;
    process.env.GIT_COMMON_DIR = shared;
    let shipError = '';
    try {
      checkShipHead(cwd, hooks, head);
    } catch (err) {
      shipError = err instanceof Error ? err.message : String(err);
    } finally {
      for (const key of GIT_LOCATION_ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    const pushed = spawnSync('git', ['push', '-q', dest, 'HEAD:refs/heads/change'], { cwd, env: cleanEnv, encoding: 'utf8' });
    const after = readFileSync(config, 'utf8');
    const unchanged = after === before;
    ctx.recorder.event('fu-recovery-1316', { shipError, pushStatus: pushed.status, unchanged });

    if (shipError || pushed.status !== 0 || !unchanged) {
      return {
        ok: false,
        reason: shipError ? `checkShipHead failed with inherited GIT_DIR: ${shipError}` : 'shared git config changed or push failed',
        diff: JSON.stringify({ shipError, pushStatus: pushed.status, pushStderr: pushed.stderr, unchanged }),
      };
    }
    // U1: the conductor consumes a capsule's result and the external PR service says it is open.
    const dir = join(root, 'conductor');
    mkdirSync(dir, { recursive: true });
    const id = 'FU-RECOVERY-AABFEB7B4B7988185729-1316';
    const at = '2026-12-21T10:00:00.000Z';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [id]: {
      id, version: '0.4.25', priority: 'P0', title: id, kind: 'implement', world: 'fleet', done: 'Open a PR', route: 'goal', why: 'recovery', at,
      status: 'placed', batch: 'first', attempts: 0, triedHosts: [],
    } }, batches: { first: { id: 'first', host: 'worker', goals: [id], at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: { [id]: 'implement' } } } }));
    // The PR service is external to the conductor and reports this PR open.
    const ports = { mail: () => true, hosts: () => ['worker'], crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
      readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=52264 head=abcdef1` }] }),
      prView: () => ({ state: 'OPEN', isDraft: false, head: 'abcdef1', branch: 'worker/recovery', base: 'main', title: id, body: '', labels: [], isCrossRepository: false }),
    } as unknown as ConductorPorts;
    const deps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(deps);
    const ledger = readLedger(deps);
    const observed = { state: ledger.batches.first?.state, outcome: ledger.batches.first?.outcomes?.find(row => row.goal === id)?.class, pr: ledger.goals[id]?.pr };
    ctx.recorder.event('recovery-open-pr-harvest', observed);
    if (observed.state !== 'harvested' || observed.outcome !== 'pr' || observed.pr !== 52264) {
      const message = `U1 open PR harvest expected harvested/pr/#52264, observed ${JSON.stringify(observed)}`;
      return { ok: false, reason: message, diff: message };
    }

    const w = world(root, 'retry', { goals: [{ ...goal(id, 'placed', 'first'), kind: kindOf(id, deps.policy), files: ['src/worker/capsule-pre-push.ts'] }], batches: [batchRow('first', [id])], hosts: ['h1', 'h2'] });
    w.seen.ended.push('first');
    const retryPorts = { ...w.d('ports').ports,
      readBatch: (_host: string, batch: string) => batch === 'first' ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'first stopped\nfirst last line' }] }) : null,
    } as unknown as ConductorPorts;
    let path = await walkConductorGraph({ ...w.d('retry'), ports: retryPorts });
    if (w.goals()[id]?.status !== 'placed') path = await walkConductorGraph({ ...w.d('retry-due', 420), ports: retryPorts });
    const retry = w.goals()[id];
    const retryObserved = { launches: w.seen.launched, status: retry?.status, batch: retry?.batch, first: readLedger(w.d('read')).batches.first?.state, path: path.path };
    ctx.recorder.event('recovery-retry', retryObserved);
    if (retryObserved.first !== 'harvested' || retryObserved.status !== 'placed' || retryObserved.batch === 'first' || !retryObserved.launches.includes(`h2:${id}`)) {
      const message = `E1 failed first capsule expected harvested then a second placement on h2, observed ${JSON.stringify(retryObserved)}`;
      return { ok: false, reason: message, diff: message };
    }
    return { ok: true };
  } finally {
    for (const key of GIT_LOCATION_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AABFEB7B4B7988185729-1316-PROOF',
  title: 'Capsule pre-push and checkShipHead clear inherited Git location env and keep shared repo config clean',
  run,
}];
