// Simulated receipts exercise the landing decision; they are not a live pregate receipt.
import { join } from 'node:path';
import { serveReviews } from '../../../agent-substrate/review-wait-serve.js';
import { waitForReview } from '../../../agent-substrate/review-wait.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51754-PROOF',
  title: 'Shared review waits survive the merge and landing requires a green same-head receipt',
  async run(ctx) {
    // Two real clients share one server; the review body is the simulated external boundary.
    const seen: string[] = [], outputs = ['', ''];
    let release!: () => void;
    const together = new Promise<void>(resolve => { release = resolve; });
    let server: Promise<'served' | 'already-served'> | undefined;
    const start = (socket: string) => {
      server ??= serveReviews(socket, async (request, io) => {
        seen.push(request.argv[0]!);
        if (seen.length === 2) release();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const paired = await Promise.race([together.then(() => true), new Promise<boolean>(resolve => {
          timeout = setTimeout(() => resolve(false), 5000); // source: #51754 fixture rendezvous deadline
        })]);
        clearTimeout(timeout);
        if (!paired) throw new Error('Second review did not arrive');
        io.out(request.argv[0]!);
        return request.argv[0] === 'first' ? 0 : 1;
      }, 1000); // source: #51754 fixture idle time, longer than client connection polling
    };
    const ask = (name: string, index: number) => waitForReview([name], {
      root: ctx.universeRoot, cwd: process.cwd(), env: { NODE_ENV: 'test' }, start,
      startMs: 5000, // source: #51754 fixture startup deadline
      out: text => { outputs[index] += text; }, err: text => { outputs[index] += text; }, onStop: () => {},
    });
    const codes = await Promise.all([ask('first', 0), ask('second', 1)]);
    const served = await server;
    if (codes.join(',') !== '0,1' || outputs.join(',') !== 'first,second' || seen.slice().sort().join(',') !== 'first,second' || served !== 'served')
      return simWorldFailure(JSON.stringify({ codes, outputs, seen, served }), 'Shared waiter did not preserve both review answers');

    const head = 'a'.repeat(40), oldHead = 'f4ac1758663c0000000000000000000000000000';
    const pr: PrInfo = { number: 51754, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Shared review waiter', author: 'fixture', files: ['src/agent-substrate/review-wait.ts'] };
    const green: Receipt = { head, host: 'fixture', dir: ctx.universeRoot, rawDir: ctx.universeRoot, focused: pr.files };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | null }> = [
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'red', receipt: { ...green, red: { failed: [{ name: 'ratchet', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'green', receipt: green, older: null, action: 'land', cls: null },
    ];
    for (const row of cases) {
      const reads: string[] = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push(wanted); return number === pr.number && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps), decision = tick.decisions.find(d => d.pr === 51754);
      if (tick.error || decision?.action !== row.action || (decision?.cls ?? null) !== row.cls || !reads.includes(head))
        return simWorldFailure(JSON.stringify({ case: row.name, error: tick.error, decision, reads }), 'Unexpected landing decision');
    }
    ctx.recorder.event('land.repair.51754', { codes, reviews: seen.length, receiptCases: cases.map(row => row.name) });
    return { ok: true };
  },
}];
