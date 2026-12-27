// SAME-ORDER-ONCE-A-DAY: 12-22, thirteen hourly meetings sent the same order to TRAIN-MANAGER, whose lever answered each time that it had nothing to repair.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { barWhy, leverOutcomes, type Meeting } from '../../../kit/pipeline-council/bars.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readActs } from '../../../kit/pipeline-council/acts.js';
import type { SimWorldScenario } from '../types.js';
import { setBack } from './COUNCIL-ACTS-NOT-WORDS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-SAME-ORDER-ONCE-A-DAY',
  title: 'The meeting sends an order once; when it did nothing, the next meetings write why and send nothing',
  async run({ universeRoot: root, recorder }) {
    // Three owners hold land-repair-lane: TRAIN-MANAGER refuses it although its queue gets shorter, LANDING-DESK runs it and nothing changes, JUDGE-DESK runs it and its stage gets better — only JUDGE-DESK is asked again. Every meeting and every look 20 minutes later is a run of the shipped graph. Only the stage readings and the levers' answers are written by the scene.
    const row = (id: string, owner: string, lever: string, value: number, queue: number) =>
      ({ id, label: id, owner, lever, red: true, below: true, value, target: 50, queue, queueNeed: 5, queueAgeMin: 40, starved: false, why: `${value} of 50`, action: lever });
    const readings = join(root, 'readings.json');
    mkdirSync(join(root, 'stage-capacity'), { recursive: true }); mkdirSync(join(root, 'elan/rx-levers'), { recursive: true });
    writeFileSync(readings, '{}');
    // The meeting's own command writes the release ledger of the machine (~/.elanous): it gets a machine of its own.
    const env = { ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE, HOME: process.env.HOME };
    Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', HOME: join(root, 'home') });
    for (const d of ['home/.elanous', 'flow-council', 'cos/council']) mkdirSync(join(root, d), { recursive: true });
    const before = getElanousConfigDirOverride(), origin = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
    const run = async (graph: string) => {
      const r = await runGraph(resolve(import.meta.dir, `../../../../graphs/triggers/${graph}.yaml`), { input: { vars: { stateRoot: root, readingsFile: readings } }, deps: { root }, pinChildUniverse: true, quiet: true } as never) as { status: string };
      if (r.status !== 'done') throw new Error(`${graph} ended ${r.status}: ${JSON.stringify(r).slice(-1500)}`);
    };
    const put = (trainQueue: number, landQueue: number, judgeQueue: number) => writeFileSync(join(root, 'stage-capacity/latest.json'), JSON.stringify({ at: new Date().toISOString(), verdict: { front: 'train' }, organs: [], requests: [], rates: {}, aux: {},
      stages: [row('review', 'REVIEW-LOOP', 'reviewer-swap', 92, 32), row('train', 'TRAIN-MANAGER', 'land-repair-lane', 11, trainQueue),
        row('land', 'LANDING-DESK', 'land-repair-lane', 20, landQueue), row('judge', 'JUDGE-DESK', 'land-repair-lane', 5, judgeQueue)] }));
    const answer = (owner: string, lever: string, result: string, why = '') => appendFileSync(join(root, 'elan/rx-levers', `${owner}.jsonl`), JSON.stringify({ at: new Date().toISOString(), rx: 'r', lever, result, why }) + '\n');
    // One hour: the meeting, the owners' answers, the look after 20 minutes. The ledgers are set back instead of waiting.
    const back = (ms: number) => { for (const d of ['cos/council', 'elan', 'flow-council']) setBack(join(root, d), ms); };
    const hour = async (now: [number, number, number], after: [number, number, number], answers: [string, string, string, string?][]): Promise<Record<string, string>> => {
      const known = readActs(join(root, 'cos/council')).length;
      put(...now); await run('pipeline-council');
      for (const a of answers) answer(...a);
      back(25 * 60_000); put(...after); await run('pipeline-council-check'); back(35 * 60_000);
      return Object.fromEntries(readActs(join(root, 'cos/council')).slice(known).map(({ act, result }) => [act.stage, `${act.kind === 'door' ? `order ${act.owner}` : 'something else'}${act.kind === 'door' ? `, ${result?.result ?? 'no result'}` : ''}`]));
    };
    const seen = [
      await hour([260, 90, 50], [260, 90, 20], [['TRAIN-MANAGER', 'land-repair-lane', 'failed', 'nothing for the repair lane'], ['REVIEW-LOOP', 'reviewer-swap', 'pulled'], ['LANDING-DESK', 'land-repair-lane', 'pulled'], ['JUDGE-DESK', 'land-repair-lane', 'pulled']]),
      await hour([260, 90, 20], [100, 90, 20], []), // nobody answers · a shorter queue later does not make the refused lever right, and JUDGE-DESK's success does not free LANDING-DESK
      await hour([100, 90, 20], [100, 90, 20], [])];
    recorder.event('council.orders', { seen } as unknown as Record<string, unknown>);
    const want = [{ train: 'order TRAIN-MANAGER, not-run', land: 'order LANDING-DESK, no-effect', judge: 'order JUDGE-DESK, better', review: 'order REVIEW-LOOP, no-effect' },
      { train: 'something else', land: 'something else', judge: 'order JUDGE-DESK, no result', review: 'something else' },
      { train: 'something else', land: 'something else', judge: 'something else', review: 'something else' }];
    const flat = (x: Record<string, string>[]) => JSON.stringify(x.map(m => ['train', 'land', 'judge', 'review'].map(k => m[k] ?? 'nothing')));
    if (flat(seen) !== flat(want)) return { ok: false, reason: 'The meeting sent an order that had done nothing', diff: JSON.stringify({ seen, want }) };

    // Time: only the clock is made here. A success before the failure does not free the order, one after it does, and a day later it is free.
    const T = Date.parse('2026-12-22T00:00:00Z'), at = (h: number) => new Date(T + h * 3_600_000).toISOString();
    const m = (h: number, queue: number, ordered = true, owner = 'O'): Meeting => ({ at: at(h), decisions: ordered ? [{ stage: 'train', owner, action: 'L' }] : [], pipeline: { stages: [{ id: 'train', red: true, value: 10, queue }] } });
    const why = (said: [number, string][], meetings: Meeting[], now: Meeting) =>
      barWhy(leverOutcomes('O', 'L', said.map(([h, result]) => ({ at: at(h), lever: 'L', result, why: result })), meetings, now, 0.1), 24, Date.parse(now.at)) !== null;
    const clock = { oldSuccess: why([[1.1, 'pulled'], [3.1, 'failed']], [m(1, 200), m(2, 100, false), m(3, 100)], m(4, 100)), newSuccess: why([[1.1, 'failed'], [3.1, 'pulled']], [m(1, 200), m(2, 200, false), m(3, 200)], m(4, 100)),
      unanswered: why([], [m(1, 200)], m(2, 200)), nextDay: why([[1.1, 'failed']], [m(1, 200)], m(26, 200, false)),
      // No meeting for 26 hours: the order is a day old, answered or not. And the same lever of another owner says nothing about this one.
      lateMeeting: why([], [m(1, 200)], m(27, 200)) || why([[1.1, 'pulled']], [m(1, 200)], m(27, 200)), withinTheDay: why([], [m(1, 200)], m(24, 200)), otherOwner: why([], [m(1, 200, true, 'P')], m(2, 200)) };
    recorder.event('council.clock', clock);
    return JSON.stringify(clock) === JSON.stringify({ oldSuccess: true, newSuccess: false, unanswered: true, nextDay: false, lateMeeting: false, withinTheDay: true, otherOwner: false }) ? { ok: true } : { ok: false, reason: 'The day of the bar is wrong', diff: JSON.stringify(clock) };
    } finally {
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      if (before) setElanousConfigDir(before, origin); else resetElanousConfigDir();
    }
  },
}];
