import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, setHold, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { ReceiptRehome } from '../../../land-graph/receipt-rehome.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-E1', title: 'Blocked heads do not request a check',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'land'); mkdirSync(root, { recursive: true });
    const head = 'a'.repeat(40);
    const prs: PrInfo[] = [
      { number: 101, head, base: 'main', state: 'OPEN', draft: true, title: 'draft', author: 'TC', files: ['src/a.ts'] },
      { number: 102, head, base: 'main', state: 'OPEN', draft: false, title: 'held', author: 'TC', files: ['src/b.ts'] },
      { number: 103, head, base: 'main', state: 'OPEN', draft: false, title: 'conflict', author: 'TC', files: ['src/c.ts'], headMove: 'CONFLICTING' },
      { number: 104, head, base: 'main', state: 'OPEN', draft: false, title: 'failed review', author: 'TC', files: ['src/d.ts'] },
      { number: 105, head, base: 'main', state: 'OPEN', draft: false, title: 'ready', author: 'TC', files: ['src/e.ts'] },
    ];
    setHold(root, 102, 'wait', 'DIRECTOR');
    const requests: number[] = [];
    const rehome: ReceiptRehome = {
      perTickMax: 20, stranded: () => ({ stranded: true, why: 'fixture' }), open: () => null,
      submit: n => { requests.push(n); return { key: `job-${n}`, reused: false, terminal: false, status: 'queued' }; }, collect: () => [],
    };
    const deps: LandDeps = {
      now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: root, mode: 'live', slots: 0,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
      reviewHold: p => p.number === 104 ? { admit: false, cls: 'review-fail', why: 'failed on current head' } : { admit: true, via: 'clear', why: 'clear' },
    };
    await tickLand(deps);
    for (const [id, expected] of [[101, false], [102, false], [103, false], [104, false], [105, true]] as const) {
      if (requests.includes(id) !== expected) return simWorldFailure(`PR ${id}: requests ${JSON.stringify(requests)}`, `PR ${id} requested = ${expected}`);
    }
    return { ok: true };
  },
}];
