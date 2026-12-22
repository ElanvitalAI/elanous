// REPAIR-HISTORY-DEEPEN — 12-22 minim5 (fc-202612220745-17003): the host's store held main only since 12-20, and a repair of an older PR
// ended with «refusing to merge unrelated histories». Real: the launch script and git. Replaced: GitHub (a bare repository) and the agent.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, missionLaunchScript, missionStartupFailure } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript, infraFailureOf } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';

export const SCENES = ['short-history', 'recent-pr', 'older-than-window', 'full-history'] as const;
export type Scene = typeof SCENES[number];
const HOUR = 3_600_000; // not-policy: one hour in ms

export function historyScene(scene: Scene): void {
  const root = mkdtempSync(join(tmpdir(), 'repair-history-'));
  try {
    const shipped = loadFleetConductorPolicy(), days = shipped.missionDoor.historyDays;
    const seed = join(root, 'seed'), remote = join(root, 'remote.git'), host = join(root, 'fleet-checkout'), w = join(root, 'w');
    const git = (cwd: string, ...a: string[]) => {
      const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
      assert.equal(r.status, 0, `${a.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const commit = (file: string, ageHours: number) => {
      const at = new Date(Date.now() - ageHours * HOUR).toISOString();
      writeFileSync(join(seed, file), file); git(seed, 'add', '-A');
      const r = spawnSync('git', ['-c', 'user.email=s@example.invalid', '-c', 'user.name=s', 'commit', '-qm', file], { cwd: seed, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
      assert.equal(r.status, 0, r.stderr);
    };
    mkdirSync(seed); git(seed, 'init', '-q', '-b', 'main');
    // main: one commit long ago, one four days ago, two today. The PR leaves main at the commit its scene names.
    commit('old', (days + 20) * 24); if (scene === 'older-than-window') git(seed, 'branch', 'pr');
    commit('mid', 4 * 24); if (scene === 'short-history' || scene === 'full-history') git(seed, 'branch', 'pr');
    commit('today', 3); if (scene === 'recent-pr') git(seed, 'branch', 'pr');
    commit('tip', 1);
    git(seed, 'switch', '-q', 'pr'); commit('fix', 2); git(seed, 'switch', '-q', 'main');
    git(root, 'clone', '-q', '--bare', seed, remote); git(remote, 'update-ref', 'refs/pull/7/head', 'refs/heads/pr'); git(remote, 'update-ref', '-d', 'refs/heads/pr');
    git(root, 'clone', '-q', ...(scene === 'full-history' ? [] : ['--depth=2', '--single-branch']), `file://${remote}`, host);
    const policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: host, repoUrl: `file://${remote}` } };
    mkdirSync(w);
    const script = missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(w), checkout: fleetMissionCheckoutScript(policy, 7, join(root, 'no-hq')),
      command: 'ls > "$w/files"; echo {} > "$w/receipt.tmp"' });
    const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, SSH_AUTH_SOCK: '', HOME: root } });
    const files = existsSync(join(w, 'files')) ? readFileSync(join(w, 'files'), 'utf8').split('\n') : null;
    if (scene === 'older-than-window') {
      const said = missionStartupFailure(`failed\n${r.stderr}`) ?? '';
      assert.equal(files, null, 'no agent starts on a folder that cannot be merged');
      assert.match(said, /PR 7 left main before the history of this host begins/u);
      assert.ok(infraFailureOf(said, shipped), 'the host is at fault, so the goal spends no attempt and goes elsewhere');
    } else assert.ok(files?.includes('fix') && files.includes('tip'), `the agent starts with the PR and fresh main together: ${r.stderr}`);
    assert.equal(existsSync(`${host}.lock`), false, 'the checkout lock is released');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-REPAIR-HISTORY-DEEPEN-PROOF${scene === 'short-history' ? '' : `-${scene.toUpperCase()}`}`,
  title: `A repair starts only with the history it needs: ${scene}`,
  async run() { historyScene(scene); return { ok: true }; },
}));
