import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-CAPSULE-WORKSPACE-GC-V2-PROOF.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({} as never)).toEqual({ ok: true });
});

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openWorkspaceStore, workspaceSalvageId } from '../../../worker/capsule-workspace-store.js';
import { sweepWorkspaceGc, writeWorkspace } from '../../../worker/capsule-workspace-gc.js';
test('durable port salvages an orphan checkout and raw upper; live registration survives', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-gc-')), repo = join(root, 'repo'), pads = join(root, 'pads');
  mkdirSync(repo); mkdirSync(pads);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: process.env }).trim();
  const store = openWorkspaceStore(join(root, 'state'));
  const refusals: string[] = []; const refuse = store.port.refusal;
  store.port.refusal = (path, reason) => { refusals.push(reason); refuse(path, reason); };
  try {
    git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const live = join(pads, 'live'), orphan = join(pads, 'orphan'), upper = join(pads, 'upper-only');
    git('worktree', 'add', '--detach', '-q', live); git('worktree', 'add', '--detach', '-q', orphan);
    store.register(live, repo, 'mission-pad'); writeFileSync(join(orphan, 'uncommitted'), 'saved');
    mkdirSync(upper); writeFileSync(join(upper, 'upper-file'), 'upper saved');
    store.port.put({ path: upper, kind: 'capsule-ws', state: 'dead', ownerAlive: false, changedAt: 0,
      bytes: 0, upperBytes: 0, mounts: [], upper } as never);
    const autopsy = join(pads, 'autopsy'); mkdirSync(join(autopsy, 'upper'), { recursive: true });
    writeFileSync(join(autopsy, 'upper', 'wip'), 'keep');
    store.port.put({ path: autopsy, kind: 'autopsy', state: 'dead', ownerAlive: false, changedAt: 0,
      bytes: 0, upperBytes: 0, mounts: [], upper: join(autopsy, 'upper') } as never);
    utimesSync(orphan, new Date(0), new Date(0)); utimesSync(live, new Date(0), new Date(0));
    const result = sweepWorkspaceGc(store.port, { yellow: 0, red: 0, grace: 1, ttl: 1, quota: 1, evictionOrder: ['snapshot', 'harvested', 'autopsy'] }, 10000);
    expect(refusals).toEqual([]); expect(result.refusals).toBe(0); expect(result.orphans).toBe(1);
    expect(existsSync(orphan)).toBe(false); expect(existsSync(live)).toBe(true);
    expect(existsSync(autopsy)).toBe(false);
    expect(existsSync(join(root, 'state/capsule-ws/salvage', workspaceSalvageId(autopsy), 'upper/wip'))).toBe(true);
    expect(git('show', 'refs/salvage/' + workspaceSalvageId(upper) + ':upper-file')).toBe('upper saved');
    expect(existsSync(join(root, 'state/capsule-ws/salvage', workspaceSalvageId(orphan), 'uncommitted.diff'))).toBe(true);
    const quota = { yellow: 0, red: 0, grace: 1, ttl: 1, quota: 1, evictionOrder: [] };
    expect(writeWorkspace(store.port, quota, live, 'virtual', 1, () => { throw Error('partial'); }).ok).toBe(false);
    expect(writeWorkspace(store.port, quota, live, 'virtual', 1, () => 'must not run').ok).toBe(false);

  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
