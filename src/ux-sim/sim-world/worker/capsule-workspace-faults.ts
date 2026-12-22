// CAPSULE-WORKSPACE-FAULTS: disk full and a death mid-cleanup lose no work and leave no folder.
// The collector and the git worktrees are real; only the fault (a lying free-bytes reading, or a throw after salvage) is synthetic.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { prescriptionFile, readPrescriptions } from '../../../kit/mail-door/cos-prescriptions.js';
import { sweepWorkspaceGc, writeWorkspace, type GcPolicy, type WorkspaceGcPort } from '../../../worker/capsule-workspace-gc.js';
import { openWorkspaceStore, workspaceSalvageId } from '../../../worker/capsule-workspace-store.js';
import type { SimWorldScenario } from '../types.js';

const RED = 10 * 1024 ** 3;
const POLICY: GcPolicy = { yellow: 20 * 1024 ** 3, red: RED, grace: 1, ttl: 1, quota: 3 * 1024 ** 3, evictionOrder: ['snapshot', 'harvested', 'autopsy'] };
const NOW = 10_000;
const WORK = 'uncommitted work that must survive';

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function repoOf(root: string): { repo: string; pads: string } {
  const repo = join(root, 'repo'), pads = join(root, 'pads');
  mkdirSync(repo, { recursive: true }); mkdirSync(pads, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'base'), 'base');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  return { repo, pads };
}

function checkout(repo: string, pads: string, name: string): string {
  const path = join(pads, name);
  git(repo, 'worktree', 'add', '--detach', '-q', path);
  return path;
}

function ledgerRows(state: string): number {
  const db = new Database(join(state, 'capsule-ws', 'ledger.sqlite'), { readonly: true });
  try { return (db.query('SELECT COUNT(*) AS n FROM rows').get() as { n: number }).n; }
  finally { db.close(); }
}

function diffText(state: string, path: string): string {
  return readFileSync(join(state, 'capsule-ws', 'salvage', workspaceSalvageId(path), 'uncommitted.diff'), 'utf8');
}

/** freeBytes lies below red; everything else is the real store port. */
function diskFull(port: WorkspaceGcPort): WorkspaceGcPort {
  return new Proxy(port, { get: (target, key) => key === 'freeBytes' ? () => RED - 1 : Reflect.get(target, key) });
}

export function diskFullScene(root: string) {
  const { repo, pads } = repoOf(root);
  const state = join(root, 'state');
  const store = openWorkspaceStore(state);
  const port = diskFull(store.port);
  const live = checkout(repo, pads, 'live');
  const harvested = checkout(repo, pads, 'harvested');
  const dead = checkout(repo, pads, 'dead');
  writeFileSync(join(dead, 'wip'), WORK);
  try {
    for (const path of [live, harvested, dead]) store.register(path, repo, 'capsule-ws');
    const row = (path: string, stateName: 'live' | 'harvested' | 'dead') => {
      const registered = store.port.rows().find(r => r.path === path)!;
      store.port.put({ ...registered, state: stateName, ownerAlive: stateName === 'live', pid: stateName === 'live' ? process.pid : undefined, changedAt: 0 } as never);
    };
    row(live, 'live'); row(harvested, 'harvested'); row(dead, 'dead');
    const sweep = sweepWorkspaceGc(port, POLICY, NOW);
    const liveUntouched = existsSync(live) && existsSync(join(live, 'base'));
    const harvestedGone = !existsSync(harvested);
    const deadGone = !existsSync(dead);
    const recovered = diffText(state, dead).includes(WORK);
    // Red refuses a cow promotion of the live workspace and raises the disk warning; a virtual write is still allowed.
    const refused = writeWorkspace(port, POLICY, live, 'cow', 1, () => 'promoted');
    const warned = readPrescriptions(prescriptionFile(state)).some(r => r.id === 'capsule-workspace-disk-red');
    const ok = sweep.refusals === 0 && liveUntouched && harvestedGone && deadGone && recovered
      && refused.ok === false && refused.reason === 'disk-red' && warned;
    return { ok, liveUntouched, harvestedGone, deadGone, recovered, refused: refused.ok ? 'allowed' : refused.reason, warned, sweep };
  } finally { store.close(); }
}

/** The collector dies after salvage and before the folder is removed. A fresh store finishes the job. */
export function cleanupDeathScene(root: string) {
  const { repo, pads } = repoOf(root);
  const state = join(root, 'state');
  const dead = checkout(repo, pads, 'dead');
  writeFileSync(join(dead, 'wip'), WORK);
  const first = openWorkspaceStore(state);
  first.register(dead, repo, 'capsule-ws');
  let died = false;
  const port: WorkspaceGcPort = new Proxy(first.port, {
    get: (target, key) => key === 'remove'
      ? () => { died = true; throw new Error('collector died after salvage'); }
      : Reflect.get(target, key),
  });
  let crashed: { refusals: number };
  try {
    const registered = first.port.rows().find(r => r.path === dead)!;
    first.port.put({ ...registered, state: 'dead', ownerAlive: false, pid: undefined, changedAt: 0 } as never);
    crashed = sweepWorkspaceGc(port, POLICY, NOW);
  } finally { first.close(); }
  const kept = existsSync(dead) && existsSync(join(dead, 'wip'));
  const once = diffText(state, dead);
  const rowLeft = ledgerRows(state) === 1;
  if (!(died && crashed.refusals === 1 && kept && once.includes(WORK) && rowLeft)) {
    return { ok: false, died, kept, rowLeft, refusals: crashed.refusals };
  }

  const second = openWorkspaceStore(state);
  try {
    const finished = sweepWorkspaceGc(second.port, POLICY, NOW);
    const gone = !existsSync(dead);
    const stillOnce = diffText(state, dead) === once;
    const noRow = ledgerRows(state) === 0;
    const third = sweepWorkspaceGc(second.port, POLICY, NOW);
    const unchanged = third.freedBytes === 0 && third.orphans === 0 && third.evictions === 0 && third.refusals === 0 && ledgerRows(state) === 0;
    return { ok: gone && stillOnce && noRow && unchanged && finished.refusals === 0, gone, stillOnce, noRow, unchanged, finished, third };
  } finally { second.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-CAPSULE-WORKSPACE-FAULTS-DISK-FULL-PROOF', diskFullScene],
  ['CAPSULE-WORKSPACE-FAULTS-CLEANUP-DEATH', cleanupDeathScene],
].map(([id, scene]) => ({
  id: id as string,
  title: id as string,
  async run(ctx) {
    const r = (scene as (root: string) => { ok: boolean })(join(ctx.universeRoot, ctx.seed.toString(), ctx.engine));
    ctx.recorder.event('workspace-fault', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'workspace fault lost work or left a folder', diff: JSON.stringify(r) };
  },
}));
