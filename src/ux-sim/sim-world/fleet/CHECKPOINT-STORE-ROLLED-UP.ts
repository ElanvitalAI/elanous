// CHECKPOINT-STORE-ROLLED-UP — the store of the saved work does not grow slower with every save it takes over.
//
// S: HQ fetches the saves of every spot into one store, each minute. C: each fetch left a pack and nothing put them together: 1,811 of them on 12-26, and git read
// them all for every fetch. A: a fetch that finds many starts one roll-up beside it. Real Git, the real fetch; the packs and the saves are what is looked at.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveFetchCheckpoints } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MANY = 5; // not-policy: the fixture's «many packs»

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKPOINT-STORE-ROLLED-UP', title: 'Many small packs of saved work become few, one roll-up at a time, and every save stays readable',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'ckpt-roll-')), spot = join(root, 'spot'), store = join(root, 'store'), mark = join(store, 'roll-up.running');
    const git = (dir: string, ...args: string[]) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`); return r.stdout.trim(); };
    const packs = () => readdirSync(join(store, 'objects', 'pack')).filter(name => name.endsWith('.pack')).length;
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(resolve(import.meta.dir, '../../../..')));
    const heads: string[] = [];
    const save = () => {
      const n = heads.length, at = join(spot, `work-${n}`);
      writeFileSync(at, `${n}\n`.repeat(n + 1)); git(spot, 'add', '.'); git(spot, 'commit', '-q', '-m', `save ${n}`); git(spot, 'update-ref', `${policy.capsule.refPrefix}GOAL-${n}`, 'HEAD');
      heads.push(git(spot, 'rev-parse', 'HEAD'));
      const got = liveFetchCheckpoints('spot-a', { policy, storeAbs: store, objectsFromAbs: join(root, 'hq'), remoteRepo: '', url: () => spot, packs: MANY });
      if (!got.ok) throw new Error(got.detail);
      return got.refs.map(ref => ref.head);
    };
    const ended = async () => { for (let i = 0; i < 1500 && existsSync(mark); i++) await new Promise(done => setTimeout(done, 20)); return !existsSync(mark); }; // wait-reason: the roll-up runs beside the fetch
    try {
      mkdirSync(spot); git(spot, 'init', '-q'); mkdirSync(join(root, 'hq')); git(join(root, 'hq'), 'init', '-q');
      save(); git(store, 'config', 'fetch.unpackLimit', '1'); // each fetch leaves a pack, as a real one of some size does
      while (heads.length < MANY) save();
      // one that runs already is left alone
      writeFileSync(mark, ''); save(); save();
      const before = packs();
      if (before <= MANY) return simWorldFailure(`the fixture has too few packs: ${before}`, 'the fixture has too few packs');
      rmSync(mark);
      const seen = save();
      if (!await ended()) return simWorldFailure('the roll-up did not end', 'the roll-up did not end');
      const after = packs();
      if (after >= before) return simWorldFailure(`the packs stay: ${before} -> ${after}`, 'the packs stay');
      if (!existsSync(join(store, 'objects', 'pack', 'multi-pack-index'))) return simWorldFailure('no index over the packs', 'no index over the packs');
      if (heads.some(head => !seen.includes(head))) return simWorldFailure('a save is gone from the answer', 'a save is gone from the answer');
      git(store, 'fsck', '--connectivity-only');
      for (const head of heads) git(store, 'rev-list', '--objects', head);
      ctx.recorder.event('checkpoint-store.rolled-up', { before, after, saves: heads.length });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
