// LAND-QUEUE-OPEN-ONLY — Closed or landed PRs leave the landing queue and wait-time ledger
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { endedPrs, ledgerWaits } from '../../../land-graph/train/ended-prs.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import { waitingFor } from '../../../kit/council-knowledge/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const assert: (ok: unknown, why: string) => asserts ok = (ok, why) => { if (!ok) throw Error(why); };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-QUEUE-OPEN-ONLY',
    title: 'Closed or landed PRs leave the landing queue and wait-time ledger',
    async run(ctx) {
      try {
        const root = join(ctx.universeRoot, `${ctx.engine}-queue-open-only`);
        const trainDir = join(root, 'land-graph', 'train');
        mkdirSync(trainDir, { recursive: true });
        const queueFile = join(trainDir, 'hq-lane.queue');
        const ledgerFile = join(root, 'land-graph', 'train.jsonl');
        writeFileSync(ledgerFile, '');

        // Queue has 3 PRs: #10 (open), #11 (closed), #12 (landed), #20 (newer open)
        writeFileSync(queueFile, '10|p1 open\n11|p1 closed\n12|p1 landed\n20|p1 open-newest\n');
        const now = Date.now();
        for (const pr of [10, 11, 12, 20]) {
          appendFileSync(ledgerFile, `${JSON.stringify({ at: new Date(now - 600_000).toISOString(), event: 'train.parked', pr })}\n`);
        }

        const queue = fileQueueStore(queueFile);
        const waits = ledgerWaits(ledgerFile);
        let tick = 1;
        const sweep = endedPrs({
          list: () => ({
            fetchedAt: now + (tick++) * 1000,
            prs: [{ number: 10 }, { number: 20 }],
          }),
          waits,
          queue,
          ledger: (row) => appendFileSync(ledgerFile, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`),
        });

        // Two consecutive open-PR lists confirm #11 (closed) and #12 (landed) have ended
        const firstSweep = sweep(new Set());
        assert(firstSweep.length === 0, `first sweep should only observe absent PRs, got ${JSON.stringify(firstSweep)}`);
        const secondSweep = sweep(new Set());
        assert(secondSweep.includes(11) && secondSweep.includes(12), `expected #11 and #12 to leave, got ${JSON.stringify(secondSweep)}`);

        const remainingQueue = parseQueue(readFileSync(queueFile, 'utf8')).map(q => q.pr);
        assert(JSON.stringify(remainingQueue) === JSON.stringify([10, 20]), `expected only open PRs [10, 20] in queue, got ${JSON.stringify(remainingQueue)}`);

        const remainingWaits = [...waits().keys()].sort((a, b) => a - b);
        assert(JSON.stringify(remainingWaits) === JSON.stringify([10, 20]), `expected only open PRs [10, 20] in waits, got ${JSON.stringify(remainingWaits)}`);

        ctx.recorder.event('land-queue-open-only', { left: secondSweep, remainingQueue, remainingWaits });
        const mainCheck = await checkWaitingCounts(ctx);
        if (!mainCheck.ok) return mainCheck;
        return { ok: true };
      } catch (e) {
        return simWorldFailure(String(e));
      }
    },
  },
];

// The real queue sweep removes ended PRs and its ledger rows remove their waiting counts.
async function checkWaitingCounts(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<Awaited<ReturnType<SimWorldScenario['run']>>> {
    const file = join(ctx.universeRoot, 'lane.queue'), ledger = join(ctx.universeRoot, 'train.jsonl');
    writeFileSync(file, '1|closed\n2|merged\n3|open\n');
    writeFileSync(ledger, [1, 2, 3].map(pr => JSON.stringify({ at: '2026-12-25T00:00:00Z', event: 'train.parked', pr, why: 'check' })).join('\n') + '\n');
    let fetchedAt = 1;
    const queue = fileQueueStore(file), waits = ledgerWaits(ledger);
    const sweep = endedPrs({ list: () => ({ fetchedAt, prs: [{ number: 3 }] }), waits, queue,
      ledger: row => appendFileSync(ledger, JSON.stringify({ ...row, at: '2026-12-25T00:01:00Z' }) + '\n') });
    sweep(new Set()); fetchedAt++; const left = sweep(new Set()); fetchedAt++; sweep(new Set());
    const events = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const waiting = waitingFor(events, '2026-12-25T00:02:00Z', 1, x => x);
    ctx.recorder.event('queue-cleanup', { left, queue: queue.read(), waiting });
    if (JSON.stringify(left) !== '[1,2]' || JSON.stringify(queue.read().map(x => x.pr)) !== '[3]' || JSON.stringify(waiting) !== '{"check":1}')
      return simWorldFailure('ended pull requests remained in the queue or waiting counts');
    return { ok: true };
}
