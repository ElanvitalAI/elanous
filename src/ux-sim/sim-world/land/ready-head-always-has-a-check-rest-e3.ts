import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { ReceiptRehome } from '../../../land-graph/receipt-rehome.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-E3', title: 'Full check line leaves the rest in order',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'land'); mkdirSync(root, { recursive: true });
    const head = 'a'.repeat(40);
    const prs: PrInfo[] = [101, 102, 103, 104].map(number => ({ number, head, base: 'main', state: 'OPEN', draft: number === 104, title: `PR ${number}`, author: 'TC', files: [`src/${number}.ts`] }));
    const jobs: number[] = [];
    const rehome: ReceiptRehome = {
      perTickMax: 1, stranded: () => ({ stranded: true, why: 'fixture' }),
      open: (n, h) => jobs.includes(n) ? { key: `job-${n}`, pr: n, head: h, status: 'queued', rc: null } : null,
      submit: n => { jobs.push(n); return { key: `job-${n}`, reused: false, terminal: false, status: 'queued' }; }, collect: () => [],
    };
    const deps: LandDeps = {
      now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: root, mode: 'live', slots: 0,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
    };
    const first = await tickLand(deps);
    const firstRows = first.rehome?.outcomes.map(o => [o.pr, o.action]);
    if (JSON.stringify(firstRows) !== JSON.stringify([[101, 'requested'], [102, 'capped'], [103, 'capped']])) return simWorldFailure(`first look: ${JSON.stringify(firstRows)}`, 'first look requests 101 and leaves 102, 103 waiting in order');
    await tickLand(deps);
    await tickLand(deps);
    if (JSON.stringify(jobs) !== JSON.stringify([101, 102, 103])) return simWorldFailure(`jobs: ${JSON.stringify(jobs)}`, 'later looks request 102 then 103 without duplicates or draft');
    return { ok: true };
  },
}];
