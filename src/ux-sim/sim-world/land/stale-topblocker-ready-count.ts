import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OBS-STALE-TOPBLOCKER-READY-COUNT',
  title: 'Gate refusals clear current readiness before the next train pass',
  async run(ctx) {
    const prs: PrInfo[] = [101, 102].map(number => ({
      number, head: String(number).padEnd(40, '0'), base: 'main', state: 'OPEN', draft: false,
      title: 'Synthetic change', author: 'fixture', files: [`src/fixture-${number}.ts`],
    }));
    const now = new Date('2026-12-06T12:00:00Z');
    let attempted = 0;
    const deps: LandDeps = {
      now: () => now, stateRoot: ctx.universeRoot, mode: 'live', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (_n, head) => ({ head, dir: '/fixture/receipt', host: 'fixture', rawDir: '', focused: ['fixture.test.ts'], focusedExit: 0 }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async pr => {
        attempted++;
        return pr.number === 101 ? { rc: 6, text: 'STOP preflight rc=1' } : { rc: 10, text: 'STOP tsc-preflight rc=1' };
      },
      post: () => {}, record: () => {},
    };
    const first = await tickLand(deps);
    now.setUTCMinutes(5);
    const next = await tickLand({
      ...deps,
      desk: {
        collect: () => [],
        open: () => [],
        submit: ({ pr }) => ({ key: String(pr.number), reused: false, terminal: false }),
      },
    });
    for (const tick of [first, next]) {
      ctx.recorder.event('gate-readiness', { ready: tick.ready, refused: tick.gateRefused, basis: tick.orderBasis, attempted });
      if (tick.ready !== 0 || tick.gateRefused !== 2 || tick.landed.length !== 0 ||
          !prs.every(pr => new RegExp(`#${pr.number} p0=\\S+ ready=0 wait=-`).test(tick.orderBasis ?? ''))) {
        return { ok: false, diff: `Expected both refusals and no ready PRs: ready=${tick.ready}, refused=${tick.gateRefused}, ${tick.orderBasis}` };
      }
    }
    if (next.desk?.submitted !== 0 || next.desk.inFlight !== 0) {
      return { ok: false, diff: `Expected an empty train queue, got ${JSON.stringify(next.desk)}` };
    }
    return attempted === 2 ? { ok: true } : { ok: false, diff: `Expected no retries of binding refusals, got ${attempted} attempts` };
  },
}];
