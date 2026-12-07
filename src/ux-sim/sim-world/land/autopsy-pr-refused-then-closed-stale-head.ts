import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FINISH_CONCURRENCY } from '../../../land-graph/finisher.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const CELL = 'AUTOPSY-PR-REFUSED-THEN-CLOSED-STALE-HEAD';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Recover seven stale-head refusals with fresh receipts',
  async run(ctx) {
    const orgPath = join(ctx.universeRoot, 'federation.yaml');
    writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    // Keep each batch within the finisher's concurrency limit so all PRs
    // in the batch go through the same refusal, relaunch and landing ticks.
    const repeats = 7;
    const olderHead = 'a'.repeat(40);
    const currentHead = 'b'.repeat(40);
    const start = Date.parse('2026-12-04T09:00:00Z');
    for (let first = 1; first <= repeats; first += FINISH_CONCURRENCY) {
      const batchSize = Math.min(FINISH_CONCURRENCY, repeats - first + 1);
      const stateRoot = join(ctx.universeRoot, String(first));
      const batch = new Map(Array.from({ length: batchSize }, (_, index) => {
        const pr = first + index;
        const candidate: PrInfo = {
          number: pr, head: currentHead, base: 'main', draft: false, state: 'OPEN',
          title: 'Synthetic change', author: 'TC', files: [`src/example-${pr}.ts`],
          headRef: `sim-${pr}`, createdAt: new Date(start).toISOString(),
        };
        return [pr, { candidate, launches: [] as string[], lands: [] as Array<{ head: string; receiptHead: string }> }] as const;
      }));
      const receipt = (pr: number, head: string): Receipt => ({
        dir: join(stateRoot, String(pr), head), head, host: 'synthetic', focused: ['src/example.test.ts'],
        rawDir: '', focusedExit: 0, focusedBaseline: { mine: 0, onMain: 0, newFailures: [] },
      });
      let freshReceiptReady = false;
      let now = start;
      const deps: LandDeps = {
        now: () => new Date(now), stateRoot, mode: 'live', slots: batchSize, org: { path: orgPath },
        listPrs: async () => [...batch.values()].map(({ candidate }) => ({ ...candidate })).filter(pr => pr.state === 'OPEN'),
        prNow: async number => {
          const replay = batch.get(number);
          return replay ? { ...replay.candidate } : null;
        },
        receipt: (number, head) => batch.has(number) && (head === olderHead || (head === currentHead && freshReceiptReady))
          ? receipt(number, head)
          : null,
        olderReceiptHead: () => olderHead,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        staleRevert: () => ({ ok: true }),
        land: async (p, r) => {
          const replay = batch.get(p.number)!;
          replay.lands.push({ head: p.head, receiptHead: r.head });
          replay.candidate.state = 'MERGED';
          return { rc: 0, text: 'merged' };
        },
        post: () => {}, record: () => {},
        smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
        finisher: {
          launchPregate(p) {
            const { launches } = batch.get(p.number)!;
            launches.push(p.head);
            return { ok: true, pid: 1, log: String(launches.length) };
          },
          alive: () => false,
          readLog: log => log === '1'
            ? 'FINISHER_PREGATE_LAUNCH\nPREGATE_REFUSED NOT_GIT_CWD\n'
            : 'FINISHER_PREGATE_LAUNCH\nPREGATE_HAND_REPORT end\n',
          refresh: () => { throw new Error('A stale receipt must trigger pregate'); },
        },
      };

      await tickLand(deps);
      const refused = readLedger(stateRoot).filter(row => row.event === 'decision' && row.action === 'refuse');
      for (const pr of batch.keys()) {
        const refusal = refused.find(row => row.pr === pr);
        ctx.recorder.event('stale-head.refused', { pr, head: refusal?.head, cls: refusal?.cls, next: refusal?.next });
        if (refusal?.head !== currentHead || refusal.cls !== 'stale-head'
          || refusal.next?.owner !== 'land-graph' || refusal.next.action !== 'finisher pregate') {
          return { ok: false, diff: `PR ${pr}: expected a stale-head refusal owned by the pregate finisher` };
        }
      }

      now += 4 * 60_000;
      await tickLand(deps);
      for (const [pr, { launches, lands }] of batch) {
        ctx.recorder.event('stale-head.relaunched', { pr, launches: [...launches], lands: [...lands] });
        if (lands.length || launches.length !== 2 || launches.some(head => head !== currentHead)) {
          return { ok: false, diff: `PR ${pr}: expected two pregate launches for the current head and zero lands` };
        }
      }

      freshReceiptReady = true;
      now += 4 * 60_000;
      await tickLand(deps);
      const landed = readLedger(stateRoot).filter(row => row.event === 'landed');
      for (const [pr, { candidate, lands }] of batch) {
        ctx.recorder.event('stale-head.recovered', { pr, lands, state: candidate.state });
        if (lands.length !== 1 || lands[0]?.head !== currentHead || lands[0].receiptHead !== currentHead
          || !landed.some(row => row.pr === pr && row.head === currentHead)) {
          return { ok: false, diff: `PR ${pr}: expected a single land with the fresh same-head receipt` };
        }
      }
    }
    return { ok: true };
  },
}];
