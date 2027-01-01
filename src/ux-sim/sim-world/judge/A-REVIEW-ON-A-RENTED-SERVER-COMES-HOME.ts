// 1 Jan 2027, 00:51: headquarters sent two reviews to a rented server that had room for one. Both gave a verdict. Neither got a row in the ledger of headquarters, and one
// was thrown away as «the pull request moved», because it had landed in the same second and its branch was gone.
// Real: the placement, its places, the question about the branch (a real git store), the return of files and rows, the line of `eln green status`.
// Synthetic: ssh, and the review body, which writes what a finished body writes.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewBrainRequest } from '../../../agent-substrate/review-brain-placement.js';
import { livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import { rentedReviews } from '../../../kit/grid/rented-reviews.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
import type { SimWorldScenario } from '../types.js';

const HOST = 'worker-7';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-REVIEW-ON-A-RENTED-SERVER-COMES-HOME',
  title: 'A review that a rented server finished is booked and saved at headquarters, and one place takes one review',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'comes-home'), at = (...p: string[]) => join(root, ...p), hq = at('hq'), server = at('server'), unpin = pinFixedReviewColumn();
    const git = (...a: string[]) => execFileSync('git', ['-C', at('work'), '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
    try {
      for (const d of ['work', 'hq', 'server']) mkdirSync(at(d), { recursive: true });
      git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'one');
      const head = git('rev-parse', 'HEAD'); git('commit', '-q', '--allow-empty', '-m', 'two'); const newer = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/heads/open', head);
      let store = at('work'), rowsFail = false, bodies = 0, most = 0;
      let during: (() => void | Promise<void>) | undefined;

      const review = async (pr: number, branch: string, cap = 1) => {
        const { brain } = reviewBrainRequest(pr, { model: 'terra' }, { NODE_ENV: 'test' }); assert.ok(brain);
        const live = livePlacementDeps(hq), events: string[] = [];
        let said: Buffer | undefined, ran = 0, outbox = '';
        const deps = { ...live, hosts: () => ({ localCap: 0, hosts: [{ host: HOST, cap, load1: 0, ncpu: 8, preemptible: true, inflight: 0 }] }), place: ({ candidates }: { candidates: readonly { host: string }[] }) => candidates.map(c => c.host),
          relayFor: () => () => ({ backend: 'codex', url: 'http://127.0.0.1:1' }), gateway: () => false, brainChoices: () => () => ({ ok: false, refused: 'no sign-in here' }), reviewerBlocked: () => null, sticky: undefined, isHq: () => true, recordSelection: () => true,
          trackBody: () => () => {}, interrupted: () => false, reportBrain: () => {}, overCapAllow: () => null, localFiles: () => null, seedOutbox: () => null, claimLocalAcp: () => null, sleep: async () => false, fail: () => {},
          giveHead: async () => ({ ok: true, given: { pr, head, base: head, baseRefOid: head, remote: store, branch } }), log: (event: string) => { events.push(event); },
          ssh: async (_: string, command: string, o: { input?: Buffer }) => {
            if (!command.includes(' self review ')) {
              if (rowsFail && command.includes('review-outbox/') && command.includes('tar -cf')) return { rc: 255 };
              const r = spawnSync('sh', ['-c', command], { input: o.input, env: { PATH: process.env.PATH, HOME: server } as unknown as NodeJS.ProcessEnv, maxBuffer: 16 << 20 });
              return { rc: r.status, stdout: r.stdout };
            }
            ran++; most = Math.max(most, ++bodies);
            const result = { pr: String(pr), reviewed: true, verdict: 'warn', headCommit: head, reviewHost: HOST };
            outbox = /review-outbox\/[a-z0-9-]+/u.exec(command)![0];
            const put = (path: string, text: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
            put(join(server, '.elanous', outbox, 'stage-ledger/review.jsonl'), JSON.stringify({ phase: 'result', at: new Date().toISOString(), meta: { pr, head, reviewed: true, verdict: 'warn' } }) + '\n');
            put(join(server, '.elanous/review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify(result));
            await during?.(); bodies--;
            return { rc: 0, stdout: Buffer.from(JSON.stringify([result]) + '\n') };
          } } as unknown as PlacementRunDeps;
        const rc = await placeSelfReview({ localHost: 'hq', reviewArgv: [String(pr), '--json'], prArgs: [String(pr)], env: { NODE_ENV: 'test' } as unknown as NodeJS.ProcessEnv, brain, remoteArgv: () => [String(pr), '--json'],
          policy: { ...loadReviewPlacementPolicy(), localSlots: {}, remoteConfigDir: '$HOME/.elanous' }, takeStdout: b => { said = b; } }, deps);
        const answer = said ? [JSON.parse(said.toString())].flat()[0] as Record<string, unknown> : undefined;
        const ledger = existsSync(join(hq, 'stage-ledger/review.jsonl')) ? readFileSync(join(hq, 'stage-ledger/review.jsonl'), 'utf8') : '';
        const got = { rc, ran, verdict: answer?.verdict, stale: answer?.stale, booked: ledger.split('\n').filter(l => l.includes(`"pr":${pr},`)).length,
          saved: existsSync(join(hq, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`)), copy: !!outbox && existsSync(join(server, '.elanous', outbox)) };
        ctx.recorder.event('review.home', { pr, ...got, events });
        return got;
      };
      const home = { rc: 0, ran: 1, verdict: 'warn', stale: undefined, booked: 1, saved: true, copy: false };

      assert.deepEqual(await review(11, 'open'), home, 'a finished review is booked and saved at headquarters, and only then its copy goes');
      assert.deepEqual(await review(12, 'landed'), home, 'a landed pull request, whose branch is gone, keeps its review');
      store = at('nothing-answers-here');
      assert.deepEqual(await review(13, 'open'), home, 'no answer about the branch is not «moved»');
      store = at('work'); during = () => { git('update-ref', 'refs/heads/open', newer); };
      const moved = await review(14, 'open');
      assert.deepEqual([moved.verdict, moved.stale, moved.saved], [undefined, true, false], 'a branch that stands at another head gets no verdict');
      git('update-ref', 'refs/heads/open', head); during = undefined;

      rowsFail = true;
      assert.deepEqual(await review(15, 'open'), { ...home, booked: 0, copy: true }, 'rows that could not be fetched stay on the server, and the caller still has its answer');
      rowsFail = false;

      // Two within the same moment, one place. The process table shows neither of them yet.
      let open!: () => void, started!: () => void;
      const gate = new Promise<void>(r => { open = r; }), running = new Promise<void>(r => { started = r; });
      during = async () => { started(); await gate; }; most = 0;
      const one = review(16, 'open'); await running;
      during = undefined;
      const two = await review(17, 'open'); open();
      assert.deepEqual([(await one).rc, two.rc, two.ran, most], [0, 75, 0, 1], 'one place takes one review; the second comes back later');
      assert.deepEqual(await review(17, 'open'), home, 'the place is free again when the first has ended');
      during = async () => { started2(); await gate2; };
      let open2!: () => void, started2!: () => void;
      const gate2 = new Promise<void>(r => { open2 = r; }), running2 = new Promise<void>(r => { started2 = r; });
      const three = review(18, 'open', 2); await running2; during = undefined;
      const four = await review(19, 'open', 2); open2(); await three;
      assert.deepEqual([four.rc, four.ran], [0, 1], 'two places take two');

      // The hourly line reads the same ledger. It goes on in a new file at 10 MB, and the hour does not begin again with it.
      const seen = () => rentedReviews(hq, Date.now(), h => h === HOST).rented, before = seen();
      assert.equal(before, 7, 'every booked review of the rented server is counted');
      renameSync(join(hq, 'stage-ledger/review.jsonl'), join(hq, 'stage-ledger/review.jsonl.1')); writeFileSync(join(hq, 'stage-ledger/review.jsonl'), '');
      assert.equal(seen(), before, 'a new ledger file does not hide the reviews of the same hour');
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'a review of a rented server at headquarters', diff: String((error as Error)?.stack ?? error).slice(0, 1500) }; }
    finally { unpin(); rmSync(root, { recursive: true, force: true }); }
  },
}];
