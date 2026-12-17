// Exercise the real BRD tick and rights rows against the shared synthetic board devices.
import { join } from 'node:path';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { world, type Cell } from '../../../loop-agent/v3/rights-turn-kind.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-SUPPLY-PULL-HONEST-KPI',
  title: 'BRD honest flow KPI and shortfall supply pull',
  async run(ctx) {
    const next: Cell[] = Array.from({ length: 40 }, (_, i) => ({ id: `NEXT-${i}`, priority: i % 2 ? 'P1' : 'P0' }));
    const boards: Record<string, Cell[]> = { '0.4.10': [], '0.4.11': [...next, { id: 'NEXT-P2', priority: 'P2' }] };
    const w = world({ root: join(ctx.universeRoot, 'pull'), ready: 0, claims: 0, noLlm: true, pull: true, boards });
    const first = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T00:30:00Z'));
    const moves1 = w.calls.filter(c => c.startsWith('eln ') && c.includes('"move"')).length;
    const mails1 = w.calls.filter(c => c.startsWith('mail DSP request ')).length;
    const rows1 = w.calls.filter(c => c.startsWith('record rights supply-pull ')).length;
    const second = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T01:01:00Z'));
    const moves2 = w.calls.filter(c => c.startsWith('eln ') && c.includes('"move"')).length - moves1;
    const recovered = world({ root: join(ctx.universeRoot, 'recovered'), ready: 40, claims: 52, noLlm: true, pull: true, boards });
    const third = await tickAgent(recovered.card, recovered.body, recovered.agentPorts, new Date('2026-12-10T01:40:00Z'));
    const stock = world({ root: join(ctx.universeRoot, 'stock'), ready: 110, claims: 12, noLlm: true, pull: true, boards: { '0.4.10': [{ id: 'CURRENT', priority: 'P0' }], '0.4.11': [...next] } });
    const stockTick = await tickAgent(stock.card, stock.body, stock.agentPorts, new Date('2026-12-10T00:30:00Z'));
    const checks = {
      first: first.kpi === 0 && first.kpiOk === false && first.acted.join() === 'rights-turn:kpi:ready_to_claim_per_hour' && moves1 === 30 && moves1 <= 50 && mails1 === 1 && rows1 === 1,
      second: second.kpiOk === false && moves2 === 10 && moves2 <= 20 && w.calls.filter(c => c.startsWith('mail DSP request ')).length === 2 && w.calls.filter(c => c.startsWith('record rights supply-pull ')).length === 2,
      conservation: boards['0.4.10']!.length === 40 && boards['0.4.11']!.length === 1 && boards['0.4.11']![0]!.id === 'NEXT-P2',
      recovered: third.kpi === 52 && third.kpiOk === true && third.acted.length === 0 && recovered.calls.length === 0,
      stockNotFlow: stockTick.kpi === 12 && stockTick.kpiOk === false && stockTick.acted.join() === 'rights-turn:kpi:ready_to_claim_per_hour' && !stock.calls.some(c => c.includes('"move"')) && stock.calls.filter(c => c.startsWith('mail DSP request ')).length === 1,
    };
    ctx.recorder.event('literal-checks', { checks, moves1, moves2, calls: w.calls, stockCalls: stock.calls });
    if (Object.values(checks).some(ok => !ok)) return { ok: false, reason: 'BRD supply pull or flow KPI failed', diff: JSON.stringify(checks) };
    return { ok: true };
  },
}];
