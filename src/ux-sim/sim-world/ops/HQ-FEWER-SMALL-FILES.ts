// A PR head is read without temporary scene files; minute copies take turns.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, watch, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { headSceneRegistry, loadCellDoorPolicy, sceneRegistry } from '../../../kit/cell-door/index.js';
import { liveFetchCheckpointsInLine } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-FEWER-SMALL-FILES', title: 'PR head scene lists and one-at-a-time checkpoint copies',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'hq-fewer-')), repo = join(root, 'repo'), temp = join(root, 'temp');
    const previousTmp = process.env.TMPDIR;
    const git = (...args: string[]) => {
      const result = spawnSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`git failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    try {
      mkdirSync(repo); mkdirSync(temp); git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', 'empty');
      const empty = git('rev-parse', 'HEAD');
      const policy = loadCellDoorPolicy();
      const files: Record<string, string> = {
        [`${policy.sceneRegistry}/packs/ops/proof.yaml`]: 'schema: 1\nworld: ops\nscenarios:\n  - { id: PROOF, module: src/ux-sim/sim-world/ops/proof.ts }\n',
        [`${policy.sceneRegistry}/expect/ops/proof.json`]: JSON.stringify({ schema: 1, entries: { 'ops/PROOF': { expect: 'green', greenSince: '2026-12-25 X', reason: 'proof' } } }),
        'src/ux-sim/sim-world/ops/proof.ts': '// 한글\nexport {};\n',
      };
      for (const [path, text] of Object.entries(files)) { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
      git('add', '-A'); git('commit', '-q', '-m', 'scene');
      const head = git('rev-parse', 'HEAD');
      process.env.TMPDIR = temp;
      // Watch while the synchronous read runs: an end-of-read directory listing alone
      // misses a transient unpack that has already been removed.
      const tempEvents: string[] = [];
      const watcher = watch(temp, (event, name) => tempEvents.push(`${event}: ${name}`));
      let read: ReturnType<typeof headSceneRegistry>;
      try {
        read = headSceneRegistry(repo, head, policy);
        await new Promise<void>(resolve => setTimeout(resolve, 50)); // drain filesystem notifications
      } finally {
        watcher.close();
      }
      assert.deepEqual(tempEvents, [], `expected no temp filesystem events during head registry read; observed ${JSON.stringify(tempEvents)}`);
      assert.deepEqual([...read], [['ops/', { world: 'ops', expect: null }], ['ops/PROOF', { world: 'ops', expect: 'green' }], ['PROOF', { world: 'ops', expect: 'green' }]]);
      assert.deepEqual([...read], [...sceneRegistry(repo, policy)]);
      assert.deepEqual([...headSceneRegistry(repo, empty, policy)], []);
      assert.throws(() => headSceneRegistry(repo, 'f'.repeat(40), policy), /PR head scene registry unavailable/);
      assert.deepEqual(readdirSync(temp), []);
      recorder.event('head-registry', { entries: [...read], empty: true, unreadableRejected: true, temp: [] });

      const seen: string[] = [];
      const productRoot = resolve(import.meta.dir, '../../../..');
      const ask = { policy: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(productRoot)), storeAbs: join(root, 'store'), objectsFromAbs: repo, remoteRepo: '', url: (host: string) => { seen.push(`start ${host}`); return join(root, 'missing'); } };
      const requests = ['a', 'b', 'c'].map(host => liveFetchCheckpointsInLine(host, ask, () => false).then(result => { seen.push(`end ${host}`); return result.ok; }));
      const leaving = liveFetchCheckpointsInLine('leaving', ask, () => true);
      assert.deepEqual(seen, ['start leaving']);
      assert.equal((await leaving).ok, false);
      assert.deepEqual(await Promise.all(requests), [false, false, false]);
      const ordered = seen.filter(s => !s.includes('leaving'));
      assert.deepEqual(ordered, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
      recorder.event('checkpoint-line', { ordered, leaving: 'started immediately', outcomes: [false, false, false] });
      return { ok: true };
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
