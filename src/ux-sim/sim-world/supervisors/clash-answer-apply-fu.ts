import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { offloadOutPaths } from '../../../kit/gate-desk/live.js';
import { TERMINAL, type Job } from '../../../kit/gate-desk/index.js';
import { finisherCandidates, finisherDesk } from '../../../land-graph/finisher-desk.js';
import { finishHeadMoveJob } from '../../../cli/land-graph-cli.js';
import { TYPE_CHECKER } from '../../../land-graph/smart-merge/tests-here.js';
import { tickHeadMoves } from '../../../land-graph/smart-merge/head-move-clock.js';
import { kinds, TrainWorld } from './train-desk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** The late answer is settled by the shipped finisher, not by a scene-only recorder. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-ANSWER-APPLY-FU', title: 'A late answer uses the real finisher and moves the pull request head',
  async run(ctx) {
    const git = new GitWorld({ 'story.txt': 'base\n' }, ctx.universeRoot);
    const checker = join('node_modules/@typescript/native-preview/bin', 'tsgo');
    mkdirSync(dirname(join(git.author, checker)), { recursive: true });
    writeFileSync(join(git.author, checker), 'process.exit(0);\n');
    git.a(['add', '-f', checker]);
    git.a(['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'sim checker']);
    git.a(['push', '-q', 'origin', 'main']);
    git.l(['fetch', '-q', 'origin', 'main']);
    git.l(['checkout', '-q', 'main']);
    git.l(['reset', '-q', '--hard', 'origin/main']);
    const base = git.a(['rev-parse', 'HEAD']);
    const heads = [1, 2].map(n => git.onBranch(`feature-${n}`, { 'story.txt': `base\nauthor ${n}\n` }, `author ${n}`, base));
    const main = git.onMain({ 'story.txt': 'base\nmain\n' });
    git.l(['fetch', '-q', 'origin', 'main', 'feature-1', 'feature-2']);
    mkdirSync(dirname(join(git.land, TYPE_CHECKER)), { recursive: true });
    writeFileSync(join(git.land, TYPE_CHECKER), '#!/usr/bin/env bun\nprocess.exit(0);\n', { mode: 0o755 });
    const w = new TrainWorld(() => ({ end: 'die', mins: 1 }));
    const realFinishes: number[] = [];
    try {
      const prs = heads.map((head, i) => w.addPr(i + 1, {
        head, headRef: `feature-${i + 1}`, headMove: 'CONFLICTING', files: ['story.txt'],
      }));
      const desk = finisherDesk(w.store, kinds, () => w.now, w.stateRoot, git.land);
      const d = { ...w.deps(), finisherDesk: desk,
        incremental: { mainSha: () => main, mainChangedFiles: () => new Set<string>(), receiptFingerprint: () => '' },
        finisher: { alive: () => false, launchPregate: () => { throw Error('Unexpected pregate'); }, refresh: () => { throw Error('Unexpected refresh'); } } };
      const finishReal = async (job: Job): Promise<void> => {
        const candidate = finisherCandidates(job)[0]!.pr;
        const answer = spawnSync(process.execPath, [join(import.meta.dir, '../../../land-graph/smart-merge/head-move-remote.ts'), JSON.stringify({
          pr: { number: candidate.number, head: candidate.head, headRef: candidate.headRef, body: candidate.body ?? '' }, main, green: false,
        })], { cwd: git.land, encoding: 'utf8', env: { ...process.env, ELANOUS_KEEP_ENV_KEYS: '1' } });
        if (answer.status !== 0) throw Error(`fake check server exited ${answer.status}: ${answer.stderr}`);
        const jsonLine = answer.stdout.slice(answer.stdout.indexOf('{'), answer.stdout.lastIndexOf('}') + 1);
        const remote = JSON.parse(jsonLine) as { result?: { outcome?: string; detail?: string; cls?: string }; receipt?: unknown };
        if (remote.result?.outcome !== 'merged') throw Error(`fake check server did not merge: ${remote.result?.outcome} ${remote.result?.cls ?? ''} ${remote.result?.detail ?? ''}`);
        const output = offloadOutPaths(w.stateRoot, job.key).stdout;
        mkdirSync(join(output, '..'), { recursive: true });
        writeFileSync(output, jsonLine);
        w.store.write({ ...job, status: 'done', result: { rc: 0 }, endedAt: new Date(w.now).toISOString() });
        await finishHeadMoveJob(d, w.store.read(job.key)!, { repo: git.land, seat: 'land-graph-finisher' });
        realFinishes.push(candidate.number);
        const updated = { ...w.prs.get(candidate.number)!, head: git.remoteHead(candidate.headRef!) };
        w.prs.set(candidate.number, updated);
      };
      const cachedAt = w.now;
      const io = {
        prs: () => ({ prs: [...w.prs.values()], fetchedAt: cachedAt }), main: () => main,
        headAt: () => w.now - 2 * 60 * 60_000,
        finish: async (_deps: unknown, job: Job) => finishReal(job),
      };
      const turn = () => tickHeadMoves(d as never, io as never);
      const first = await turn();
      assert.equal(first.submitted, 2);
      const jobs = () => w.store.list().filter(j => j.params.observed && !TERMINAL.has(j.status));
      const [firstJob, lateJob] = jobs().sort((a, b) => Number(a.params.observed) - Number(b.params.observed));
      assert.ok(firstJob && lateJob);
      w.store.write({ ...firstJob!, status: 'done', result: { rc: 0 }, endedAt: new Date(w.now).toISOString() });
      const originalFinish = io.finish;
      io.finish = async (deps: unknown, job: Job) => {
        await originalFinish(deps, job);
        // The second answer arrives while the first real finish is settling.
        w.store.write({ ...lateJob!, status: 'done', result: { rc: 0 }, endedAt: new Date(w.now).toISOString() });
      };
      const settled = await turn();
      io.finish = originalFinish;
      assert.deepEqual(settled.errors, [], `first finish errors: ${JSON.stringify(settled.errors)}`);
      const latePr = finisherCandidates(lateJob!)[0]!.pr.number;
      const rows = readFileSync(join(w.stateRoot, 'land-graph/head-moves.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { pr: number; event: string; why?: string }).filter(row => row.pr === latePr);
      assert.deepEqual(rows.filter(row => row.why === 'reservation lost'), []);
      await turn();
      assert.equal(realFinishes.length, 2, `real finishes: ${JSON.stringify(realFinishes)}`);
      ctx.recorder.event('clash-answer-apply-fu-heads', { before: heads, after: [w.prs.get(1)!.head, w.prs.get(2)!.head], realFinishes });
      assert.notEqual(w.prs.get(1)!.head, heads[0], 'PR 1 head did not advance');
      assert.notEqual(w.prs.get(2)!.head, heads[1], 'PR 2 head did not advance');
      assert.equal(git.remoteHead('feature-1'), w.prs.get(1)!.head, 'PR 1 local state differs from remote');
      assert.equal(git.remoteHead('feature-2'), w.prs.get(2)!.head, 'PR 2 local state differs from remote');
      assert.ok(realFinishes.includes(latePr));
      ctx.recorder.event('clash-answer-apply-fu', {
        realFinishes: 2, latePr, lateReservationLostRows: rows.filter(row => row.why === 'reservation lost').length,
        movedHeads: [w.prs.get(1)!.head !== heads[0], w.prs.get(2)!.head !== heads[1]],
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String((error as Error).stack ?? error));
    } finally {
      w.cleanup();
      git.dispose();
    }
  },
}];
