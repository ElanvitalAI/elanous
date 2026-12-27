// PROMISE-KEPT-SPOT-HELD-LEAVER-LETS-A-NEW-ONE-COME — The code does what SPOT-HELD-LEAVER-LETS-A-NEW-ONE-COME promised
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleet, nodeDecide, saveFleet } from '../../../res-graphs/spot-workers.js';
import { HOST, NONE, NOW, git, world } from './spot-retire-keeps-work.js';
import type { SimWorldScenario } from '../types.js';

type World = Parameters<Parameters<typeof world>[0]>[0];
const burst = (w: World, extra: object = {}) => {
  w.put('draining');
  const f = loadFleet(w.root);
  Object.assign(f.workers[0]!, {
    why: 'Burst retirement',
    burstDraining: true,
    launchedAt: new Date(+NOW - 3600_000).toISOString(),
    stage: 'test',
    roles: ['test', 'gate'],
    firstWorkAt: NOW.toISOString(),
    ...extra,
  });
  saveFleet(w.deps, f);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-SPOT-HELD-LEAVER-LETS-A-NEW-ONE-COME',
    title: 'The code does what SPOT-HELD-LEAVER-LETS-A-NEW-ONE-COME promised',
    async run(ctx) {
      let completed = 0;

      // 1. Held leaver still counts as a machine and lets an allowed launch take the next round.
      await world(async w => {
        burst(w);
        const leave = { action: 'retire', host: HOST, allowed: true, why: 'drained (goneBy now)' };
        const come = { action: 'launch', host: null, allowed: true, why: 'want 24' };
        const round = async (...candidates: object[]) => {
          writeFileSync(join(w.dir, 'candidates.json'), JSON.stringify({ ts: w.s.now.toISOString(), candidates }));
          const out = await nodeDecide({
            ...w.deps,
            now: w.s.now,
            jev: async () => ({ ok: true, probabilities: { retire: 0.98 }, threshold: 0.7 }),
          } as never);
          return out.outcome;
        };
        assert.deepEqual(
          [await round(leave, come), await round(leave, come), await round(leave, come)],
          ['retire', 'launch', 'retire'],
          'held leaver and allowed launch alternate rounds',
        );
        assert.equal(loadFleet(w.root).workers.length, 1, 'held leaver remains counted in fleet');
        assert.equal(w.row().state, 'draining', 'held leaver stays draining');
        completed += 1;
        ctx.recorder.event('promise.c1.round_robin', { ok: true });
      });

      // A short real repository with a relative origin must not lose either kind of work.
      await world(async w => {
        const tmp = join(w.home, 'tmp');
        const repo = join(tmp, 'working');
        mkdirSync(tmp, { recursive: true });
        w.s.tmp = tmp;
        git(w.root, 'init', '-q', '-b', 'main', repo);
        git(repo, 'commit', '-q', '--allow-empty', '-m', 'unique');
        const tip = git(repo, 'rev-parse', 'HEAD');
        git(repo, 'remote', 'add', 'origin', 'sub/origin.git');
        writeFileSync(join(repo, 'unsaved'), 'precious work');
        burst(w);
        const result = await w.tick(NONE);
        if (w.s.terminated) {
          assert.equal(spawnSync('git', ['--git-dir=' + join(w.root, 'hq.git'), 'cat-file', '-e', tip]).status, 0, 'unique commit reaches HQ');
          assert.ok(w.kept().some(line => {
            const sha = line.split(' ')[0]!;
            return spawnSync('git', ['--git-dir=' + join(w.root, 'hq.git'), 'show', `${sha}:unsaved`], { encoding: 'utf8' }).stdout === 'precious work';
          }), 'unsaved file reaches HQ');
        } else {
          assert.equal(w.s.terminated, 0, 'unsafe retirement is blocked');
          assert.equal(result?.outcome, 'fail', 'blocked retirement reports failure');
        }
      });

      // 2 & 3. Explicitly discarded fixtures are left out; ordinary repositories are checked
      // or hold the machine with their reason, regardless of history length or origin.
      await world(async w => {
        const tmp = join(w.home, 'tmp');
        mkdirSync(tmp, { recursive: true });
        w.s.tmp = tmp;

        const made = (at: string, url: string | null, more = 1, shallow = false) => {
          git(w.root, 'init', '-q', '-b', 'main', at);
          git(at, 'commit', '-q', '--allow-empty', '-m', at);
          if (url) {
            git(at, 'remote', 'add', 'origin', url);
            git(at, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
          }
          for (let i = 0; i < more; i++) git(at, 'commit', '-q', '--allow-empty', '-m', `only here ${i}`);
          const tip = git(at, 'rev-parse', 'HEAD');
          if (shallow) writeFileSync(join(at, '.git/shallow'), `${tip}\n`);
          return tip;
        };

        const runCase = async (name: string, url: string | null, inTmp: boolean, more = 1, shallow = false) => {
          burst(w);
          w.s.terminated = 0;
          rmSync(join(w.dir, 'checkpoints'), { recursive: true, force: true });
          // These explicitly disposable short fixtures use the same discard boundary as real discarded work.
          const folder = join(inTmp ? tmp : w.home, name.endsWith('-short') ? '.eln-discard' : '', name);
          mkdirSync(join(folder, '..'), { recursive: true });
          const tip = made(folder, url, more, shallow);
          const out = await w.tick(NONE);
          const kept = spawnSync('git', ['--git-dir=' + join(w.root, 'hq.git'), 'cat-file', '-e', tip]).status === 0;
          const why = out?.outcome === 'fail' ? (w.why() ?? '') : '';
          rmSync(folder, { recursive: true, force: true });
          return { gone: w.s.terminated === 1, kept, why };
        };

        // Short non-shallow test repos in tmp are left out.
        for (const [name, url] of [
          ['none-short', null],
          ['example-short', 'https://github.com/example/repo.git'],
          ['rel-dot-short', './origin.git'],
          ['rel-sub-short', 'sub/origin.git'],
          ['tmp-abs-short', join(tmp, 'other.git')],
        ] as const) {
          assert.deepEqual(await runCase(name, url, true, 1, false), { gone: true, kept: false, why: '' }, `${name} left out`);
        }

        // A real short repository in /tmp is kept even when its relative origin looks like a fixture.
        assert.deepEqual(await runCase('rel-sub-real', 'sub/origin.git', true, 1, false), { gone: true, kept: true, why: '' }, 'short real repository with relative origin is kept');

        // Long-history repos in tmp with relative/temp/no origin are NOT left out: their work is kept.
        for (const [name, url, more, shallow] of [
          ['rel-dot-long', './origin.git', 21, false],
          ['rel-sub-long', 'sub/origin.git', 21, false],
          ['tmp-abs-long', join(tmp, 'other.git'), 21, false],
          ['none-long', null, 21, false],
        ] as const) {
          assert.deepEqual(await runCase(name, url, true, more, shallow), { gone: true, kept: true, why: '' }, `${name} kept`);
        }

        // Shallow repo in tmp with relative origin is NOT left out (held because shallow base is missing at HQ).
        {
          const r = await runCase('rel-dot-shallow', './origin.git', true, 1, true);
          assert.equal(r.gone, false, 'rel-dot-shallow holds machine');
          assert.match(r.why, /HQ does not hold what it took/, 'rel-dot-shallow records reason');
        }

        // Outside tmp, long example in tmp, or unknown real addresses: held with reason or kept.
        for (const [name, url, inTmp, more] of [
          ['example-home', 'https://github.com/example/repo.git', false, 1],
          ['example-long', 'https://github.com/example/repo.git', true, 21],
          ['unknown-https', 'https://github.com/someone/else.git', true, 1],
          ['unknown-ssh', 'git@github.com:someone/else.git', true, 1],
        ] as const) {
          const r = await runCase(name, url, inTmp, more, false);
          assert.equal(r.gone, false, `${name} holds machine`);
          assert.match(r.why, /HQ does not hold what it took/, `${name} records reason`);
        }

        completed += 2;
        ctx.recorder.event('promise.c2.retire_guard', { ok: true });
      });

      // 4. A machine held for half an hour is escalated by name.
      await world(async w => {
        const told: { key: string; detail: string }[] = [];
        Object.assign(w.deps, {
          incident: {
            raise: (r: { key: string; detail: string }) => {
              told.push(r);
              return 'raised';
            },
          },
        });
        burst(w, { leftReadyAt: new Date(+NOW - 29 * 60_000).toISOString() });
        w.s.ps = '100 1 9000 sshd\n101 100 300 bun';
        assert.equal((await w.tick(NONE))?.outcome, 'fail');
        assert.equal(told.length, 0, 'not raised before 30 min');

        w.s.now = new Date(+NOW + 2 * 60_000);
        assert.equal((await w.tick(NONE))?.outcome, 'fail');
        assert.equal(told.length, 1, 'raised once at 31 min');
        assert.equal(told[0]?.key, `spot-leave-held:${HOST}`);
        assert.match(told[0]!.detail, /31 min .*work running outside the ledgers: bun/);
        assert.equal(w.s.terminated, 0);
        completed += 1;
        ctx.recorder.event('promise.c2.held_30m_escalated', { key: told[0]?.key });
      });

      ctx.recorder.event('simkit.metric', { tasks: 4, completed, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
      return { ok: true };
    },
  },
];
