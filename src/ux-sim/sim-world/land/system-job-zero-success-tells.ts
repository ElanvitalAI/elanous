// SYSTEM-JOB-ZERO-SUCCESS-TELLS — A system job with tries and no success for an hour tells its owner why
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { livePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { join } from 'node:path';
import { executeHeadMove, skipHeadMove } from '../../../land-graph/smart-merge/head-move.js';
import { askHandBack } from '../../../land-graph/train/hand-back.js';
import { tellSystemJobZeroSuccess } from '../../../land-graph/train/system-job-zero-success.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
const H = (c: string) => c.repeat(40);
const prInfo = (number: number, head: string) => ({
  number, head, headRef: `feat/${number}`, base: 'main', state: 'OPEN', draft: false, title: `PR ${number}`,
  author: 'OP', labels: [], files: ['src/a.ts'], mergeable: 'CONFLICTING', headMove: 'CONFLICTING',
} as never);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SYSTEM-JOB-ZERO-SUCCESS-TELLS',
    title: 'A system job with tries and no success for an hour tells its owner why',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'sysjob-'));
      try {
        const t0 = Date.UTC(2026, 11, 25, 10, 0, 0);
        const ledgerFile = join(root, 'land-graph', 'train.jsonl');
        const sent: { key: string; to: string; body: string }[] = [];
        const mail = (key: string, to: string, body: string) => { sent.push({ key, to, body }); return sent.length; };
        const tell = (at: number) => tellSystemJobZeroSuccess(root, at, { ledgerFile, mail });

        // E1: empty hour stays silent
        const silentAtStart = tell(t0);
        ctx.recorder.event('e1.empty', { count: silentAtStart.length });
        if (silentAtStart.length !== 0) return simWorldFailure('E1 failed: empty hour notified', JSON.stringify(silentAtStart));

        // U1 + C1: four clash repairs in an hour all end with module not found (real executeHeadMove + skipHeadMove door)
        for (let i = 1; i <= 4; i++) {
          const at = t0 + i * 60_000;
          await executeHeadMove(root, prInfo(100 + i, H(String(i))), at, () => at,
            async () => ({ outcome: 'card', cls: 'ERR_MODULE_NOT_FOUND: missing src/missing.ts', headBefore: H(String(i)) } as never),
            () => false);
        }
        // goal-repairs: 3 tries, 2 with same reason, 1 with another, 0 successes
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        appendFileSync(join(root, 'land-graph', 'goal-to-main.jsonl'), [
          JSON.stringify({ at: new Date(t0 + 120_000).toISOString(), node: 'repair', outcome: 'red', code: 'ratchet', why: 'ratchet failed on host-a', sec: 10 }),
          JSON.stringify({ at: new Date(t0 + 180_000).toISOString(), node: 'repair', outcome: 'red', code: 'ratchet', why: 'ratchet failed on host-a', sec: 10 }),
          JSON.stringify({ at: new Date(t0 + 240_000).toISOString(), node: 'repair', outcome: 'person', code: 'timeout', why: 'wallclock expired', sec: 10 }),
        ].join('\n') + '\n');
        // hand-backs: 2 hand-backs, 0 landings via real askHandBack door
        askHandBack(root, ledgerFile, 201, H('a'), 20, t0 + 300_000, 'worker stalled on lock');
        askHandBack(root, ledgerFile, 202, H('b'), 20, t0 + 360_000, 'worker stalled on lock');

        const first = tell(t0 + 10 * 60_000);
        ctx.recorder.event('c1.u1.first', { notices: first });
        if (first.length !== 3) return simWorldFailure('C1 failed: expected 3 job notices', JSON.stringify(first));
        const clashNotice = first.find(x => x.job === 'clash-repairs');
        const goalNotice = first.find(x => x.job === 'goal-repairs');
        const handNotice = first.find(x => x.job === 'hand-backs');
        if (!clashNotice || clashNotice.owner !== 'TRAIN-MANAGER' || !clashNotice.body.includes('4 tries') || !clashNotice.body.includes('ERR_MODULE_NOT_FOUND')) {
          return simWorldFailure('U1 failed: clash-repairs notice mismatch', JSON.stringify(clashNotice));
        }
        if (!goalNotice || !goalNotice.body.includes('3 tries') || !goalNotice.body.includes('ratchet failed on host-a')) {
          return simWorldFailure('C1 failed: goal-repairs notice mismatch', JSON.stringify(goalNotice));
        }
        if (!handNotice || !handNotice.body.includes('2 tries') || !handNotice.body.includes('worker stalled on lock')) {
          return simWorldFailure('C1 failed: hand-backs notice mismatch', JSON.stringify(handNotice));
        }

        // E2: same reason lasts for hours -> told once a day; a new reason -> told at once
        skipHeadMove(root, prInfo(105, H('5')), t0 + 2 * HOUR, t0 + 2 * HOUR, 'ERR_MODULE_NOT_FOUND: missing src/missing.ts');
        const sameReason = tell(t0 + 2 * HOUR + 60_000);
        ctx.recorder.event('e2.same-reason', { notices: sameReason });
        if (sameReason.some(x => x.job === 'clash-repairs')) {
          return simWorldFailure('E2 failed: same reason repeated within 24h', JSON.stringify(sameReason));
        }
        skipHeadMove(root, prInfo(106, H('6')), t0 + 3 * HOUR, t0 + 3 * HOUR, 'ENOENT: worktree disappeared');
        skipHeadMove(root, prInfo(107, H('7')), t0 + 3 * HOUR + 1000, t0 + 3 * HOUR + 1000, 'ENOENT: worktree disappeared');
        const newReason = tell(t0 + 3 * HOUR + 60_000);
        ctx.recorder.event('e2.new-reason', { notices: newReason });
        const clashNew = newReason.find(x => x.job === 'clash-repairs');
        if (!clashNew || !clashNew.body.includes('ENOENT: worktree disappeared') || !clashNew.body.includes('2 tries')) {
          return simWorldFailure('E2 failed: new reason was not told at once', JSON.stringify(newReason));
        }

        // E2 day+1: after 24h with same reason, told again once
        skipHeadMove(root, prInfo(108, H('8')), t0 + 28 * HOUR, t0 + 28 * HOUR, 'ENOENT: worktree disappeared');
        const nextDay = tell(t0 + 28 * HOUR + 60_000);
        ctx.recorder.event('e2.next-day', { notices: nextDay });
        if (!nextDay.some(x => x.job === 'clash-repairs')) {
          return simWorldFailure('E2 failed: same reason after 24h was not told', JSON.stringify(nextDay));
        }

        // E3: unreadable ledger is told as unread, not as success
        const hmPath = join(root, 'land-graph', 'head-moves.jsonl');
        writeFileSync(hmPath, '{broken json line\n');
        const unread = tell(t0 + 29 * HOUR);
        ctx.recorder.event('e3.unread', { notices: unread });
        const clashUnread = unread.find(x => x.job === 'clash-repairs');
        if (!clashUnread || !clashUnread.unread || !clashUnread.body.toLowerCase().includes('unread')) {
          return simWorldFailure('E3 failed: broken ledger not told as unread', JSON.stringify(unread));
        }
        chmodSync(hmPath, 0o644);

        // The serve loop asks at every intake: a second question within ten minutes reads nothing.
        appendFileSync(ledgerFile, `${JSON.stringify({ at: new Date(t0 + 29 * HOUR + 30_000).toISOString(), event: 'train.handed-back', why: 'another reason' })}\n`);
        if (tell(t0 + 29 * HOUR + 60_000).length) return simWorldFailure('the ledgers were read again within ten minutes');
        // An hour in the middle of a ledger far larger than one read, behind a spoilt row, is still found.
        writeFileSync(ledgerFile, `{spoilt\n${JSON.stringify({ at: new Date(t0 + 30 * HOUR).toISOString(), event: 'train.handed-back', why: 'behind a large ledger' })}\n`
          + `${JSON.stringify({ at: new Date(t0 + 30 * HOUR + 1000).toISOString(), event: 'train.noise', pad: 'x'.repeat(1000) })}\n`.repeat(6000));
        const far = tell(t0 + 30 * HOUR + 60_000).find(x => x.job === 'hand-backs');
        if (!far?.body.includes('behind a large ledger')) return simWorldFailure('a large ledger hid the hour', JSON.stringify(far));

        // An hour without a row: silence where nobody ever switched the goal runs on; the value that ended is named, once, and again after new rows.
        const { setOpsValue } = await import('../../../kit/ops-values/door.js'), quietAt = t0 + 40 * HOUR, KEY = 'goal-to-main.yaml#runs_at_once';
        const goal = (now: number) => tell(now).filter(x => x.job === 'goal-repairs').map(x => x.body);
        if (goal(quietAt).length) return simWorldFailure('a place that never switched the goal runs on was told');
        const set = await setOpsValue({ key: KEY, value: '3', by: 'OP', untilMs: quietAt + HOUR, why: 'sim' }, { stateRoot: root, now: new Date(quietAt) });
        if (!set.ok) return simWorldFailure(`the value was not set: ${set.error}`);
        const on = goal(quietAt + HOUR / 2), ended = goal(quietAt + 26 * HOUR), again = goal(quietAt + 27 * HOUR);
        ctx.recorder.event('quiet', { on, ended, again });
        if (on.length !== 1 || !on[0]!.includes('not one row in 1h') || !on[0]!.includes('goal-runs/*.err')) return simWorldFailure('quiet runs were not told', JSON.stringify(on));
        if (ended.length !== 1 || !ended[0]!.includes('ended at') || again.length) return simWorldFailure(`the ended value was not told once: ${JSON.stringify({ ended, again })}`);

        // Observe the actual owner mail through the production train intake, not just the
        // helper's return value. Each boot takes one sweep with an external clock.
        const serviceRoot = join(root, 'service');
        const serviceLand = join(serviceRoot, 'land-graph');
        mkdirSync(serviceLand, { recursive: true });
        const serviceLedger = join(serviceLand, 'train.jsonl');
        const headMoves = join(serviceLand, 'head-moves.jsonl');
        const queueFile = join(serviceRoot, 'queue');
        const env = { ...process.env, LAND_TRAIN_REPO: serviceRoot, LAND_TRAIN_QUEUE: queueFile, ELANOUS_PREGATE_GREEN_DIR: join(serviceRoot, 'green') };
        const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
        const ownerMail: { key: string; to: string; body: string; actionRequired: boolean }[] = [];
        const paths = { ...livePaths(env), seatState: serviceRoot, stateRoot: serviceRoot, ledgerFile: serviceLedger,
          tell: (key: string, to: string, body: string, meta: { actionRequired: boolean }) => { ownerMail.push({ key, to, body, actionRequired: meta.actionRequired }); return ownerMail.length; } };
        const github = { listPrs: async () => [], prNow: async () => null, heads: () => new Map<number, string>(), head: () => null, view: async () => { throw new Error('unexpected PR'); } };
        const sweep = async (at: number) => {
          let waits = 0;
          await serveLandTrain(policy, paths, { queue: fileQueueStore(queueFile), now: () => at, stop: () => waits >= 1,
            ledger: () => {}, resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('unexpected train'); } },
            { wait: async () => { waits++; } }, github, env);
        };
        const checkMail = (label: string, expected: unknown, actual: unknown) =>
          JSON.stringify(expected) === JSON.stringify(actual) ? null : simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        const messages = () => ownerMail.map(({ to, body, actionRequired }) => ({ to, body, actionRequired }));
        const reason = 'ERR_MODULE_NOT_FOUND: missing src/missing.ts';
        const other = 'ENOENT: worktree disappeared';
        const putClashes = (at: number, why: string, count: number) => writeFileSync(headMoves,
          Array.from({ length: count }, (_, i) => JSON.stringify({ at: new Date(at + i * 1000).toISOString(), event: 'clash', why })).join('\n') + '\n');
        await sweep(t0);
        let mismatch = checkMail('E1 owner mail for empty hour', [], messages());
        if (mismatch) return mismatch;
        putClashes(t0 + 60_000, reason, 4);
        await sweep(t0 + 10 * 60_000);
        const firstMail = { to: 'TRAIN-MANAGER', body: `System job clash-repairs: 4 tries, 0 successes in 1h — top reason: ${reason} (4/4)`, actionRequired: true };
        mismatch = checkMail('C1/U1 owner mail after four clashes', [firstMail], messages());
        if (mismatch) return mismatch;
        putClashes(t0 + 2 * HOUR, reason, 4);
        await sweep(t0 + 2 * HOUR + 60_000);
        mismatch = checkMail('E2 same reason within a day', [firstMail], messages());
        if (mismatch) return mismatch;
        putClashes(t0 + 3 * HOUR, other, 2);
        await sweep(t0 + 3 * HOUR + 60_000);
        const otherMail = { to: 'TRAIN-MANAGER', body: `System job clash-repairs: 2 tries, 0 successes in 1h — top reason: ${other} (2/2)`, actionRequired: true };
        mismatch = checkMail('E2 new reason immediately', [firstMail, otherMail], messages());
        if (mismatch) return mismatch;
        putClashes(t0 + 28 * HOUR, other, 2);
        await sweep(t0 + 28 * HOUR + 60_000);
        mismatch = checkMail('E2 reason after a day', [firstMail, otherMail, otherMail], messages());
        if (mismatch) return mismatch;
        // A directory at the ledger path reliably fails to read, including when run as root.
        rmSync(headMoves);
        mkdirSync(headMoves);
        await sweep(t0 + 29 * HOUR + 60_000);
        const unreadMail = ownerMail.slice(3);
        if (unreadMail.length !== 1 || unreadMail[0]?.to !== 'TRAIN-MANAGER' || !unreadMail[0]?.actionRequired ||
            !unreadMail[0]?.body.includes('ledger unread') || !unreadMail[0]?.body.includes('not counted as success')) {
          return simWorldFailure(`E3 expected one owner mail saying ledger unread and not counted as success, observed ${JSON.stringify(unreadMail)}`);
        }
        ctx.recorder.event('service.owner-mail', { messages: ownerMail });

        ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: sent.length, costUsd: 0, timeMs: 100 });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
