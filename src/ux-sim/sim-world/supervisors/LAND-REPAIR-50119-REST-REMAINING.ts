import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { runSubagentVerbMakeL2b } from '../enterprise/subagent-verb-make-l2b.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50119-REST-REMAINING',
  title: 'remaining repair keeps same-head landing admission',
  async run(ctx) {
    // Exercise the merged L2b entrypoint, including verification and promotion, before admitting its simulated receipt.
    const body = await runSubagentVerbMakeL2b(join(ctx.universeRoot, 'body'));
    if (!body.ok) return { ok: false, reason: 'L2b body failed', diff: JSON.stringify(body) };
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 50119, head, base: 'main', state: 'OPEN', draft: false,
      title: 'L2b isolation repair', author: 'fixture', files: ['src/worker/fleet-subagent-capsule.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/worker/subagent-verb-make-l2b.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    const tick = async (name: string, receipt: Receipt | null, fail = 0, pass = 1) => {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({ stateRoot, now: () => new Date('2026-12-24T00:00:00Z'),
        mode: 'live', synthetic: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass, fail }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; }, post: () => {}, record: () => {} });
      if (result.error) throw new Error(result.error);
      if (name === 'green') {
        const row = readLedger(stateRoot).reverse().find(r => r.pr === 50119 && r.head === head && (r.event === 'refused' || r.event === 'landed'));
        return { action: row?.event, cls: row?.cls };
      }
      return result.decisions.find(d => d.pr === 50119 && d.head === head);
    };
    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: 'a'.repeat(40) });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', green, 1);
    const empty = await tick('empty', green, 0, 0);
    const admitted = await tick('green', green);
    const outcomes = { missing, stale, conflict, red, empty, admitted, attempts };
    ctx.recorder.event('land.repair.50119', outcomes);
    return missing?.cls === 'no-receipt' && stale?.cls === 'no-receipt'
      && conflict?.cls === 'merge-conflict' && red?.cls === 'baseline-failing-focused'
      && empty?.cls === 'baseline-failing-focused'
      && admitted?.action === 'landed' && attempts.join(',') === 'green'
      ? { ok: true } : { ok: false, reason: 'Unexpected land admission', diff: JSON.stringify(outcomes) };
  },
}];
