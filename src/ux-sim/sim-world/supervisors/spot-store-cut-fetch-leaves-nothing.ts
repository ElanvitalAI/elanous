// SPOT-STORE-CUT-FETCH-LEAVES-NOTHING — stale interrupted fetch packs are cleaned conservatively.
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ensureCheckpointStore, liveFetchCheckpointsAsync } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GIT = '/usr/bin/git';
const OLD = new Date('2026-12-23T00:00:00.000Z');
const runGit = (cwd: string, ...args: string[]) => {
  const result = spawnSync(GIT, ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.test', ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STORE-CUT-FETCH-LEAVES-NOTHING',
  title: 'Interrupted checkpoint fetch removes only verified stale temporary packs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spot-store-cleanup'), work = join(root, 'work'), remote = join(root, 'remote'), store = join(root, 'store'), bin = join(root, 'bin');
    mkdirSync(work, { recursive: true });
    mkdirSync(bin, { recursive: true });
    runGit(work, 'init', '-q');
    writeFileSync(join(work, 'checkpoint.txt'), 'saved\n');
    runGit(work, 'add', 'checkpoint.txt');
    runGit(work, 'commit', '-qm', 'checkpoint');
    runGit(work, 'update-ref', 'refs/elanous-checkpoint/OLD', 'HEAD');
    runGit(root, 'init', '--bare', '-q', remote);
    runGit(work, 'remote', 'add', 'origin', remote);
    runGit(work, 'push', '-q', 'origin', 'HEAD:refs/heads/main', 'refs/elanous-checkpoint/OLD:refs/elanous-checkpoint/OLD');

    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(resolve(import.meta.dir, '../../../..')));
    const made = ensureCheckpointStore(store, work);
    if (!made.ok) return simWorldFailure('create the real checkpoint store', made.detail);
    const packDir = join(store, 'objects', 'pack');
    mkdirSync(packDir, { recursive: true });
    const oldName = 'tmp_pack_ABC123', newName = 'tmp_pack_NEW123', openName = 'tmp_pack_OPN123', wrongName = 'tmp_pack_TOO_LONG', otherName = 'not_tmp_pack_ABC123';
    writeFileSync(join(packDir, oldName), 'old');
    writeFileSync(join(packDir, newName), 'new');
    writeFileSync(join(packDir, openName), 'open');
    writeFileSync(join(packDir, wrongName), 'wrong');
    writeFileSync(join(packDir, otherName), 'other');
    for (const name of [oldName, openName, wrongName, otherName]) utimesSync(join(packDir, name), OLD, OLD);
    const open = openSync(join(packDir, openName), 'r');
    const failingGit = join(bin, 'git');
    writeFileSync(failingGit, `#!/bin/sh\ncase "$*" in *fetch*) exit 1;; *) exec ${GIT} "$@";; esac\n`);
    chmodSync(failingGit, 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${bin}:${originalPath}`;
    try {
      const result = await liveFetchCheckpointsAsync('sim-host', { policy, storeAbs: store, objectsFromAbs: work, remoteRepo: '', url: () => remote });
      if (result.ok) return simWorldFailure('the real fetch fails before cleanup', JSON.stringify(result));
    } finally {
      process.env.PATH = originalPath;
      closeSync(open);
    }

    const ledger = join(store, 'fetch-cleanup.jsonl');
    const lines = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n') : [];
    const entry = lines.length ? JSON.parse(lines[0]!) as { name?: string; bytes?: number } : {};
    const c1 = !existsSync(join(packDir, oldName)) && entry.name === 'objects/pack/tmp_pack_ABC123' && entry.bytes === 3;
    if (!c1) return simWorldFailure('C1 stale eligible pack is deleted and logged with its size', JSON.stringify({ exists: existsSync(join(packDir, oldName)), entry }));

    const c2 = existsSync(join(packDir, newName)) && existsSync(join(packDir, openName)) && existsSync(join(packDir, wrongName)) && existsSync(join(packDir, otherName));
    if (!c2) return simWorldFailure('C2 newer, open, and differently named files remain', JSON.stringify({ new: existsSync(join(packDir, newName)), open: existsSync(join(packDir, openName)), wrong: existsSync(join(packDir, wrongName)), other: existsSync(join(packDir, otherName)), size: statSync(join(packDir, newName)).size }));
    ctx.recorder.event('spot-store-cleanup', { deleted: oldName, loggedBytes: 3, preserved: [newName, openName, wrongName, otherName] });
    return { ok: true };
  },
}];
