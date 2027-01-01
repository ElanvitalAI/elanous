// LANDED-QUESTION-STAYS — the landed PR question remains queued while an unrelated stale check is canceled.
// 칸: LANDED-QUESTION-STAYS · SCENE-AUTHOR-F83804CDBAD5D3DC708EF089
import { join } from 'node:path';
import { cancelStaleHeadJobs, dispatchClaim, fileDeskStore, finish, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = 2_000;
const FACTS = { fetchedAtMs: 1_000, heads: new Map<number, string>() };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-QUESTION-STAYS',
  title: 'Landed PR checks return an answer instead of being canceled',
  async run(ctx) {
    const store = fileDeskStore(join(ctx.universeRoot, 'gate-desk'), () => 0);
    const kinds = loadJobKinds();
    const ask = (by: string, pr: string) => submit(store, kinds, {
      kind: 'cheap-check',
      by,
      params: { pr, head: pr.repeat(40), main: '9'.repeat(40) },
    }, 0).job;
    const landed = ask('landed-red', '1');
    const train = ask('land-train', '2');
    const known = ask('known-red', '3');

    // This is the real gate-desk stale-head entry point with synthetic, unreadable PR-head facts.
    const answer = cancelStaleHeadJobs(store, kinds, () => FACTS, NOW, 'hq0', () => {});
    const landedAfter = store.read(landed.key);
    const trainAfter = store.read(train.key);
    const knownAfter = store.read(known.key);
    // A second pass is the repeated-state check: no answer is emitted twice and neither row changes.
    const repeated = cancelStaleHeadJobs(store, kinds, () => FACTS, NOW, 'hq0', () => {});

    const observed = {
      answer: answer.map(item => item.key),
      landed: landedAfter?.status,
      train: trainAfter?.status,
      repeated: repeated.map(item => item.key),
    };
    ctx.recorder.event('landed-question.answer', observed);

    // Check both exceptions separately, with expected and observed values for a missing exemption.
    for (const [name, status] of [['landed-red', landedAfter?.status], ['known-red', knownAfter?.status]] as const) {
      if (status !== 'queued') return simWorldFailure('landed question did not survive', `${name}: expected queued, observed ${status}`);
    }

    // Independent literals: the landed question stays queued; only the unrelated stale check is canceled.
    const expectedAnswer = [train.key];
    if (JSON.stringify(observed.answer) !== JSON.stringify(expectedAnswer)) {
      return simWorldFailure('wrong stale-head answer', `expected exactly one canceled key: ${expectedAnswer[0]}`);
    }
    if (observed.landed !== 'queued') return simWorldFailure('landed question was canceled', 'landed-red must remain queued');
    if (observed.train !== 'cancelled') return simWorldFailure('stale train check was not canceled', 'land-train must be cancelled');
    if (observed.repeated.length !== 0) return simWorldFailure('stale-head answer repeated', 'a second pass must return no keys');
    // The runner is external; claim through the desk and give its finished result back to the desk.
    for (const job of [landed, known]) {
      const report = dispatchClaim(store, kinds, {
        nowMs: NOW, runnerHost: 'hq0', alive: () => true, kill: () => {},
        room: () => [{ host: 'synthetic-gate', free: 1 }], launch: () => 12345,
      }, job.key);
      const running = store.read(job.key);
      if (!report.launched.some(item => item.key === job.key) || running?.status !== 'running') {
        return simWorldFailure('question was not claimed', `${job.by}: expected running, observed ${running?.status}; waiting ${JSON.stringify(report.waiting)}`);
      }
      finish(store, job.key, running.attempt, { rc: 1, outTail: 'synthetic check: red' }, NOW + 1);
      const done = store.read(job.key);
      ctx.recorder.event('landed-question.finished', { by: job.by, status: done?.status, result: done?.result });
      if (done?.status !== 'done' || done.result?.rc !== 1 || done.result?.outTail !== 'synthetic check: red') {
        return simWorldFailure('question did not record its answer', `${job.by}: expected done with rc 1 and synthetic check: red, observed ${JSON.stringify({ status: done?.status, result: done?.result })}`);
      }
    }
    return { ok: true };
  },
}];
