// CAPTAIN-MAKES-ELANS-REST-U1 — A job makes two Elans with different roles and joins them to match the simple captain
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, type CaptainPorts, type GridEnd } from '../../../kit/grid/captain-live.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const receiptFor = (e: WorkEnvelope): string =>
  [`GRID_RECEIPT ${envelopeId(e)}`, ...e.done.map(d => `${d.id} proven repaired`), 'GRID_END'].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPTAIN-MAKES-ELANS-REST-U1',
    title: 'A job makes two Elans with different roles and joins them to match the simple captain',
    async run(ctx) {
      try {
        const seed = ctx.seed;
        const setupRepo = (name: string) => {
          const repo = join(ctx.universeRoot, name);
          mkdirSync(join(repo, 'src'), { recursive: true });
          git(repo, 'init', '-q', '-b', 'main');
          writeFileSync(join(repo, 'src/a.txt'), `old a ${seed}\n`);
          writeFileSync(join(repo, 'src/b.txt'), `old b ${seed}\n`);
          git(repo, 'add', '-A');
          git(repo, 'commit', '-qm', 'base');
          return { repo, base: git(repo, 'rev-parse', 'HEAD') };
        };

        const work = ['a', 'b'].map(x =>
          plainWork({
            do: `Repair src/${x}.txt for seed ${seed}.`,
            write: [`src/${x}.txt`],
            done: [{ id: 'D1', text: `${x} is repaired for seed ${seed}` }],
          }),
        );

        const makeBatch = (repo: string, prefix: string, seenGoals: string[]): CaptainPorts['batch'] => {
          let n = 0;
          return async goal => {
            seenGoals.push(goal.goal);
            const idx = work.findIndex(e => goal.goal.includes(envelopeId(e)));
            assert.ok(idx >= 0, 'goal must name one of the job envelopes');
            const name = ['a', 'b'][idx]!;
            const branch = `${prefix}-${seed}-${++n}`;
            const wt = join(ctx.universeRoot, branch);
            git(repo, 'worktree', 'add', '-q', '-b', branch, wt, goal.base);
            writeFileSync(join(wt, `src/${name}.txt`), `repaired ${name} seed-${seed}\n`);
            git(wt, 'add', '-A');
            const summary = receiptFor(work[idx]!);
            git(wt, 'commit', '-qm', `repair ${name}\n\n${summary}`);
            const head = git(wt, 'rev-parse', 'HEAD');
            return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${head}\n${summary}` }];
          };
        };

        const greenSee: CaptainPorts['see'] = async (_chunk, e) =>
          new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'simulated server check' }]));

        // 1. Run simple captain on the job.
        const simple = setupRepo('repo-simple');
        const simpleDir = join(ctx.universeRoot, 'simple');
        mkdirSync(simpleDir, { recursive: true });
        writeFileSync(join(simpleDir, 'chunk.json'), JSON.stringify({ batch: 'simple-job', captain: 'captain', base: simple.base, places: 1, tries: 1, envelopes: work }));
        writeFileSync(join(simpleDir, 'lease.json'), JSON.stringify({ batch: 'simple-job', captain: 'captain', until: 100 }));
        const simpleGoals: string[] = [];
        const simpleEnd = await captainHere(simpleDir, simple.repo, { now: () => 1, see: greenSee, batch: makeBatch(simple.repo, 'simple', simpleGoals) });

        // 2. Run captain with two Elans having different roles on the same job.
        const elan = setupRepo('repo-elan');
        const elanDir = join(ctx.universeRoot, 'elan');
        mkdirSync(elanDir, { recursive: true });
        writeFileSync(join(elanDir, 'chunk.json'), JSON.stringify({
          batch: 'elan-job',
          captain: 'captain',
          base: elan.base,
          places: 1,
          tries: 1,
          envelopes: work,
          elans: [
            { role: 'builder', name: `builder-${seed}`, envelopes: [0] },
            { role: 'fixer', name: `fixer-${seed}`, envelopes: [1] },
          ],
        }));
        writeFileSync(join(elanDir, 'lease.json'), JSON.stringify({ batch: 'elan-job', captain: 'captain', until: 100 }));
        const elanGoals: string[] = [];
        const elanEnd = await captainHere(elanDir, elan.repo, { now: () => 1, see: greenSee, batch: makeBatch(elan.repo, 'elan', elanGoals) });

        // Independent literal checks for every done-when clause:
        assert.equal(elanGoals.length, 2, 'two Elans must each run once');
        assert.ok(elanGoals[0]!.includes(`Elan (builder-${seed}): role=builder`), 'first Elan must carry builder role');
        assert.ok(elanGoals[1]!.includes(`Elan (fixer-${seed}): role=fixer`), 'second Elan must carry fixer role');
        assert.deepEqual(elanEnd.elans?.map(e => e.role), ['builder', 'fixer'], 'two Elans must have distinct roles');
        assert.notEqual(elanEnd.elans?.[0]?.role, elanEnd.elans?.[1]?.role, 'Elan roles must differ');

        assert.deepEqual([elanEnd.done, elanEnd.stuck, elanEnd.stopped, elanEnd.left.length], [2, 0, null, 0], 'joined Elan job must finish all pieces cleanly');
        assert.deepEqual(
          [elanEnd.done, elanEnd.stuck, elanEnd.stopped, elanEnd.left.length],
          [simpleEnd.done, simpleEnd.stuck, simpleEnd.stopped, simpleEnd.left.length],
          'joined Elan counts must equal simple captain counts',
        );
        assert.ok(elanEnd.head && simpleEnd.head, 'both captains must produce a joined head commit');
        assert.equal(elanEnd.branch, 'grid/elan-job');
        assert.equal(git(elan.repo, 'show', `${elanEnd.head}:src/a.txt`), `repaired a seed-${seed}`);
        assert.equal(git(elan.repo, 'show', `${elanEnd.head}:src/b.txt`), `repaired b seed-${seed}`);
        assert.equal(git(elan.repo, 'show', `${elanEnd.head}:src/a.txt`), git(simple.repo, 'show', `${simpleEnd.head}:src/a.txt`));
        assert.equal(git(elan.repo, 'show', `${elanEnd.head}:src/b.txt`), git(simple.repo, 'show', `${simpleEnd.head}:src/b.txt`));

        const disk = JSON.parse(readFileSync(join(elanDir, 'end.json'), 'utf8')) as GridEnd;
        assert.equal(disk.head, elanEnd.head);
        assert.deepEqual(disk.elans?.map(e => e.role), ['builder', 'fixer']);

        ctx.recorder.event('captain.makes-elans', { seed, roles: ['builder', 'fixer'], done: elanEnd.done, head: elanEnd.head });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: elanEnd.done, hints: 0, calls: elanGoals.length });
        return { ok: true as const };
      } catch (error) {
        return simWorldFailure('two-Elan join did not match simple captain', String(error instanceof Error ? error.stack : error));
      }
    },
  },
];
