import { join } from 'node:path';
import { appendFileSync, mkdirSync } from 'node:fs';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-487611', title: 'Inventory repair changes to landing and verifies health',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.parse('2026-12-23T12:00:00Z'), head = 'a'.repeat(40);
    const wakes: string[] = [];
    const prs = Array.from({ length: 1025 }, (_, i) => ({ number: i + 1, headRefOid: head, updatedAt: new Date(now - (i < 687 ? 3 : 1) * 3600000).toISOString() }));
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    for (let i = 891; i < 1025; i++) appendFileSync(join(root, 'land-graph/pr-triage.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), pr: i + 1, head, state: 'readied' }) + '\n');
    writeJsonAtomic(join(root, 'loop-agents/fleet-lead/last-tick.json'), { at: now, canary_pass_ratio: 0, canary_decided_open: true });
    const tick = (at: number, count: number, items: typeof prs | undefined) => {
      writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(at).toISOString() });
      return catchTick(root, at, { decisions: [], hosts: () => ['minih', 'aws2'], snapshot: { at, count, prs: items },
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }), door: () => ({ rc: 0, out: '' }),
        surgery: { wake: graph => { wakes.push(graph); return true; }, value: () => 'not asked', repair: cell => cell.id } });
    };
    const first = tick(now, 1025, prs);
    const state = () => readJson<{ episodes: Record<string, { line: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    const episode = () => Object.values(state()?.episodes ?? {}).find(e => e.line === 'PR inventory below target');
    const n = first.result.numbers;
    const initial = first.result.active.includes('PR inventory below target:open-prs') && episode()?.status === 'open' &&
      n.open_prs === 1025 && n.open_prs_decrease_per_h === null && n.idle_2h_prs === 687 && n.new_untriaged_prs === 891 && n.canary_pass_ratio === 0 && n.canary_decided_open === 1;
    const strategy = wakes.includes('land-graph') && !wakes.includes('fleet-refill');
    tick(now + 6 * 60000, 1025, undefined);
    const unknown = episode()?.status !== 'closed';
    tick(now + 12 * 60000, 0, []);
    const healthy = episode()?.status === 'closed';
    const result = { initial, strategy, unknown, healthy, wakes };
    ctx.recorder.event('inventory-repair', result);
    if (!initial || !strategy || !unknown || !healthy) return simWorldFailure(JSON.stringify(result));
    return { ok: true };
  },
}];
