import { createWatchPromise } from '../../../kit/watch-promise/index.js';
import type { DecisionEntry, RaiseInput } from '../../../decisions/decision-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Two watches of one person. The stop arrives while the first page is still being read. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOPPED-WATCH-STAYS-STOPPED',
  title: 'A stop that arrives while the watched page is being read stays: no later check, no card',
  async run(ctx) {
    const start = Date.UTC(2026, 11, 28, 3);
    const at = (minutes: number) => new Date(start + minutes * 60_000);
    const cards: string[] = [];
    const watch = createWatchPromise({ stateDir: ctx.universeRoot, now: () => at(0), ledger: {
      raiseOnce: (_input: RaiseInput, ref: string) => { cards.push(ref); return { id: `card-${cards.length}` } as DecisionEntry; },
    } });
    const url = (name: string) => `https://fixture.invalid/${name}`;
    for (const name of ['slow', 'second', 'kept']) {
      watch.record({ owner: 'fixture', target: { url: url(name) }, condition: { kind: 'contains', text: 'ready' }, every: 60, until: at(600) });
    }
    const patrol = async (minutes: number, during?: () => void) => {
      const reads: string[] = [];
      const counts = await watch.patrolOnce(at(minutes), async target => {
        const read = 'url' in target ? new URL(target.url).pathname.slice(1) : '';
        reads.push(read);
        if (read === 'slow') during?.();
        await Promise.resolve();
        return 'ready';
      });
      return { counts, reads };
    };
    const first = await patrol(61, () => { watch.stop('fixture', url('slow')); watch.stop('fixture', url('second')); });
    const second = await patrol(122);
    const seen = {
      statuses: watch.list('fixture').map(row => row.status),
      cards: cards.length,
      firstReads: first.reads, fired: first.counts.fired, observed: first.counts.observations.length,
      secondReads: second.reads,
    };
    ctx.recorder.event('stopped-watch', seen);
    const want = { statuses: ['stopped', 'stopped', 'fired'], cards: 1, firstReads: ['slow', 'kept'], fired: 1, observed: 1, secondReads: [] };
    const got = JSON.stringify(seen);
    return got === JSON.stringify(want) ? { ok: true }
      : simWorldFailure(`want ${JSON.stringify(want)}\ngot  ${got}`, 'a watch the person stopped was read or told about again');
  },
}];
