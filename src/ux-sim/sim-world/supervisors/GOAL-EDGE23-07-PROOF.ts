import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const GIT_ID = {
  GIT_AUTHOR_NAME: 'sim',
  GIT_AUTHOR_EMAIL: 'sim@sim',
  GIT_COMMITTER_NAME: 'sim',
  GIT_COMMITTER_EMAIL: 'sim@sim',
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...GIT_ID } }).trim();

function makeGitWorld(base: string, name: string, withCommit: boolean) {
  const root = join(base, name);
  const origin = join(root, 'origin.git');
  const pad = join(root, 'pad', 'fleet-repo');
  const hq = join(root, 'hq');
  const ssh = join(root, 'ssh');
  for (const dir of [origin, pad]) mkdirSync(dir, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(pad, 'init', '-q', '-b', 'main');
  git(pad, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(pad, 'remote', 'add', 'origin', origin);
  git(pad, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, hq);
  git(pad, 'checkout', '-q', '-b', 'fleet/cell');
  if (withCommit) {
    writeFileSync(join(pad, 'work.ts'), 'export const ok = true;\n');
    git(pad, 'add', '-A');
    git(pad, 'commit', '-q', '-m', 'work');
  }
  writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd "${join(root, 'pad')}" && eval "$1"\n`);
  chmodSync(ssh, 0o755);
  const shipped = loadFleetConductorPolicy();
  const policy = {
    ...shipped,
    placement: { ...shipped.placement, remoteRepo: '~/fleet-repo' },
    ship: { ...shipped.ship, gitSsh: ssh, labels: [] },
  };
  return { origin, pad, hq, policy };
}

async function run(): Promise<SimWorldScenarioOutcome> {
  const base = mkdtempSync(join(tmpdir(), 'goal-edge23-07-'));
  try {
    // 1. Finding 3 (#50437): remote fetch git-upload-pack: command not found counts as host ship try, never hq-ship-held.
    const w3 = makeGitWorld(base, 'f3', true);
    const dir3 = join(base, 'f3', 'conductor');
    mkdirSync(dir3, { recursive: true });
    const goal: GoalRow = {
      id: 'CELL-F3',
      version: '0.4.24',
      kind: 'implement',
      world: 'ops',
      priority: 'P0',
      title: 'CELL-F3',
      done: 'works',
      route: 'goal',
      why: '',
      status: 'ship',
      attempts: 0,
      at: '2026-12-23T00:00:00.000Z',
      triedHosts: ['pad'],
      goal: 'CELL-F3 — implement',
      brain: 'template',
      host: 'pad',
      summary: 'done',
      ship: { host: 'pad', branch: 'fleet/cell', tries: 0 },
    } as unknown as GoalRow;
    writeFileSync(join(dir3, 'ledger.json'), JSON.stringify({ goals: { 'CELL-F3': goal }, batches: {}, pregates: {} }));
    const deps: ConductorDeps = {
      dir: dir3,
      runId: 'goal-edge23-07-proof',
      now: new Date('2026-12-23T00:01:00.000Z'),
      policy: w3.policy,
      ports: {
        readMission: () => ({ status: 'done', summary: '' }),
        prView: () => null,
        shipToHq: () => ({ ok: false, detail: 'fetch: sh: 1: git-upload-pack: command not found' }),
        mail: () => true,
      } as unknown as ConductorDeps['ports'],
    };
    nodeHarvest(deps);
    const eventsPath = join(dir3, 'events.jsonl');
    const events: Record<string, unknown>[] = existsSync(eventsPath)
      ? readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
      : [];
    const after3 = readLedger(deps).goals['CELL-F3'];
    if (after3?.ship?.tries !== 1 || events.some(e => e.kind === 'hq-ship-held')) {
      return {
        ok: false,
        diff: `Finding 3: remote git-upload-pack was treated as HQ fault (tries=${after3?.ship?.tries}, held=${events.filter(e => e.kind === 'hq-ship-held').length})`,
      };
    }

    // 2. Finding 4 (#50437): liveShipToHq refuses to push when fresh main fetch fails.
    const w4 = makeGitWorld(base, 'f4', true);
    const r4 = liveShipToHq(
      { host: 'pad', branch: 'fleet/cell', goalId: 'CELL-F4', title: 't', body: 'b' },
      { ...w4.policy, ship: { ...w4.policy.ship, base: 'missing-main' } },
      w4.hq,
      () => ({ ok: true, exitCode: 0, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0), maybeTruncated: false }),
    );
    if (r4.ok || git(w4.origin, 'for-each-ref', 'refs/heads/fleet/cell') !== '') {
      return {
        ok: false,
        diff: `Finding 4: liveShipToHq pushed or succeeded without fresh main fetch (${JSON.stringify(r4)})`,
      };
    }

    // 3. Finding 6 (#50437): liveShipToHq repairKey path refuses when branch has no commit beyond fresh main.
    const w6 = makeGitWorld(base, 'f6', false);
    const r6 = liveShipToHq(
      { host: 'pad', branch: 'fleet/cell', goalId: 'CELL-F6', title: 't', body: 'b', repairKey: 'main-red-test' },
      w6.policy,
      w6.hq,
      () => ({ ok: true, exitCode: 0, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0), maybeTruncated: false }),
    );
    if (r6.ok || !r6.detail.includes('nothing to ship') || git(w6.origin, 'for-each-ref', 'refs/heads/fleet/') !== '') {
      return {
        ok: false,
        diff: `Finding 6: liveShipToHq repairKey pushed branch with no commit beyond main (${JSON.stringify(r6)})`,
      };
    }

    return { ok: true };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-EDGE23-07-PROOF',
  title: 'Repairs open review findings of #50437',
  run,
}];
