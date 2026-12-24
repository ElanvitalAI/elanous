import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stewardStep, triageInputs } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy } from '../../../kit/pr-aging/index.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { LIAISON_MAP_PATH, parseLiaisonMap } from '../../../kit/liaison/index.js';
import { whyAddressee } from '../../../kit/kpi-drop/why.js';
import type { Situation } from '../../../kit/liaison/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-439797',
  title: 'PR inventory accountability and KPI routing',
  async run(ctx) {
    const { map, errors } = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8'));
    if (!map || errors.length) return simWorldFailure(`liaison map unreadable: ${errors.join('; ')}`);
    const expected = [
      ['open_pr_inventory', 'openPrInventory', 150],
      ['pr_age_p90_h', 'prAgeP90H', 24],
      ['draft_stale_24h', 'draftStale24h', 0],
      ['red_fail_untouched_4h', 'redFailUntouched4h', 0],
    ] as const;
    for (const [kpi, measure, limit] of expected) {
      const row = map.kpiTree.stages.find(s => s.kpi === kpi);
      const domain = row && map.rnr.domains.get(row.stage);
      if (!row || row.owner !== 'TC' || row.measure !== measure || JSON.stringify(row.want) !== JSON.stringify({ at_most: limit }) || JSON.stringify(domain?.A) !== '["TC"]' || map.actors.get('TC')?.kpis[kpi] !== 'at_most') {
        return simWorldFailure(`inventory accountability ${kpi}: ${JSON.stringify({ row, domain: domain?.A })}`);
      }
    }
    const situation = { at: '2026-12-19T15:30:00Z', openPrInventory: 501 } as Situation;
    const recipient = whyAddressee(map, situation, 'OP');
    ctx.recorder.event('inventory.accountability', { recipient, kpis: expected.length });
    if (recipient.to !== 'TC') return simWorldFailure(`inventory breach routed to ${recipient.to}`);

    // Enter the live triage input reader, then the same steward step used by the CLI. Only outside devices are faked.
    const now = new Date('2026-12-19T10:00:00Z');
    const pol = livePrTriagePolicy();
    if (!pol) return simWorldFailure('triage policy unavailable');
    const ids = [101, 102, 103, 104];
    const prs: PrInfo[] = ids.map(n => ({ number: n, head: String(n).padEnd(40, 'a'), base: 'main', state: 'OPEN', draft: n === 101,
      headRef: `fleet/repair-${n}`, title: `Work ${n}`, author: 'HAND', files: [], labels: [] }));
    const green = prs[0]!;
    const dir = join(pregateLaneDir('PREGATE-GREEN', ctx.universeRoot), `${green.number}-${green.head.slice(0, 12)}-host-a`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: green.number, head: green.head, status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [] }));
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ head: green.head, status: 'LIGHT_PASS_NOT_FULL_GATE' }));
    const d = { stateRoot: ctx.universeRoot, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, now.getTime() - (p.number === 103 ? 80 : 5) * 3_600_000])) };
    const { inputs } = await triageInputs(d, { seatRoot: ctx.universeRoot, cellOf: p => ({ id: `CELL-${p.number}`, status: p.number === 103 ? 'done' : 'todo' }), reviewMust: () => null, reviewFail: p => p.number === 102 });
    const mail: Array<{ to: string; body: string }> = [];
    const readied: number[] = []; const closed: number[] = [];
    const result = stewardStep({ stateRoot: ctx.universeRoot, post: (to, body) => { mail.push({ to, body }); } }, inputs, pol, now, new Set([102]),
      { ready: n => { readied.push(n); return { ok: true }; }, close: n => { closed.push(n); return { ok: true }; } });
    ctx.recorder.event('inventory.triage', { rows: result?.rows, mail, readied, closed });
    if (JSON.stringify(readied) !== '[101]' || JSON.stringify(closed) !== '[103]' || mail.length !== 1 || mail[0]?.to !== 'DSP' || !mail[0].body.includes('#102') || !mail[0].body.includes('review FAIL')) {
      return simWorldFailure(`triage repair/ready/close: ${JSON.stringify({ result, mail, readied, closed })}`);
    }
    return { ok: true };
  },
}];
