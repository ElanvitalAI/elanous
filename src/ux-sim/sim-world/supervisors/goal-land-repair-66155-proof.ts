import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveFetchCheckpoints } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66155-PROOF',
  title: 'Failed checkpoint fetch retains cleanup and configured names roll-up',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'repair-66155-')), spot = join(root, 'spot'), store = join(root, 'store'), bin = join(root, 'bin'), log = join(root, 'nice-args');
    const previous = process.env.PATH, real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    try {
      mkdirSync(spot); mkdirSync(bin);
      const git = (...args: string[]) => { const r = spawnSync(real, ['-C', spot, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };
      git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'saved work');
      const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(resolve(import.meta.dir, '../../../..')));
      git('update-ref', `${policy.capsule.refPrefix}GOAL-1`, 'HEAD');
      const configured = { ...policy, hq: { ...policy.hq, packNamesFrom: 7 } }; // source: #66155
      // The original git may itself be a PATH-based wrapper; remove our fake before calling it.
      writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do if [ "$a" = fetch ]; then touch '${store}/objects/pack/fixture.pack'; exit 1; fi; done\nPATH=${'${PATH#*:}'} exec '${real}' "$@"\n`);
      writeFileSync(join(bin, 'nice'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\n`);
      writeFileSync(join(bin, 'lsof'), '#!/bin/sh\nexit 1\n');
      for (const name of ['git', 'nice', 'lsof']) chmodSync(join(bin, name), 0o755);
      process.env.PATH = `${bin}:${previous}`;
      // Initialize the real store via the product before installing the interrupted fetch fixture.
      const first = liveFetchCheckpoints('host-a', { policy: configured, storeAbs: store, objectsFromAbs: spot, remoteRepo: '', url: () => spot, packs: 0 });
      if (first.ok) return simWorldFailure('Failed fetch reported success', 'fetch-succeeded');
      rmSync(join(store, 'roll-up.running'), { force: true });
      mkdirSync(join(store, 'objects', 'pack'), { recursive: true });
      const stale = join(store, 'objects', 'pack', 'tmp_pack_ABC123');
      writeFileSync(stale, 'old'); utimesSync(stale, new Date('2020-01-01'), new Date('2020-01-01'));
      rmSync(log, { force: true });
      const result = liveFetchCheckpoints('host-a', { policy: configured, storeAbs: store, objectsFromAbs: spot, remoteRepo: '', url: () => spot, packs: 0 });
      // source: #66155 — allow the detached outside process to record its arguments.
      const deadline = Date.now() + 5000;
      while (!existsSync(log) && Date.now() < deadline) await Bun.sleep(10); // wait for the spawned process to write its arguments
      if (result.ok || !result.detail.includes('fetch') || existsSync(stale) || !existsSync(log)) return simWorldFailure('Fetch failure or stale-pack cleanup was lost', 'cleanup-failed');
      const args = readFileSync(log, 'utf8').trim().split('\n');
      const ledger = readFileSync(join(store, 'fetch-cleanup.jsonl'), 'utf8');
      if (args.at(-1) !== '7' || !ledger.includes('tmp_pack_ABC123')) return simWorldFailure('Configured names threshold or cleanup record was lost', 'merge-behaviour-lost');
      return { ok: true };
    } finally { process.env.PATH = previous; rmSync(root, { recursive: true, force: true }); }
  },
}];
