import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, nodeLaunch, loadSpotPolicy, rankOffers } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-PLACEMENT-MEM-TERM', title: 'Gate spot launches prioritize TSC-capable memory',
  async run(ctx) {
    const w = spotWorld(ctx.universeRoot, { stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 20 } } } }) });
    const d = w.deps();
    d.policy = { ...d.policy, offers: loadSpotPolicy().offers.filter(o => ['c8g.2xlarge', 'm7g.2xlarge', 'r7g.2xlarge'].includes(o.type)) };
    d.ratesTsv = () => 'vm\tc8g.2xlarge\tx\tlinux\t0.4\nvm\tm7g.2xlarge\tx\tlinux\t0.5\nvm\tr7g.2xlarge\tx\tlinux\t0.6\n';
    const original = d.spot.bind(d);
    d.spot = (step, host, offer) => step === 'score' ? { status: 0, stdout: JSON.stringify({ score: String(offer?.type).startsWith('c8g') ? 10 : 1 }), stderr: '' } : step === 'price' ? { status: 0, stdout: JSON.stringify({ usd: String(offer?.type).startsWith('c8g') ? 0.1 : 0.2 }), stderr: '' } : original(step, host, offer);
    const ledger = join(ctx.universeRoot, 'replay', 'launches.jsonl'); mkdirSync(join(ctx.universeRoot, 'replay'), { recursive: true });
    for (let i = 0; i < 140; i++) appendFileSync(ledger, JSON.stringify({ at: '2026-12-13T05:00:00Z', type: i < 80 ? 'c8g.2xlarge' : 'm7g.2xlarge' }) + '\n');
    await nodeFacts(d); const result = await nodeLaunch(d);
    const calls = w.calls.filter(c => c.startsWith('launch:'));
    const first = calls[0]?.split(':').at(-1);
    const offer = d.policy.offers.find(o => o.id === first);
    const prices = Object.fromEntries(d.policy.offers.map(o => [o.id, o.type.startsWith('c8g') ? 0.1 : 0.2]));
    const scores = Object.fromEntries(d.policy.offers.map(o => [o.id, o.type.startsWith('c8g') ? 10 : 1]));
    const ranked = rankOffers(d.policy, { prices, scores, onDemand: {}, hold: null, spentUsd: 0, tscFloorGb: 25 }).usable;
    const replay = readFileSync(ledger, 'utf8').trim().split('\n').map(x => JSON.parse(x));
    ctx.recorder.event('spot.launch', { first, memGb: offer?.memGb, outcome: result.outcome, replay: replay.length });
    const checks = [replay.length === 140 && replay.filter(x => x.type === 'c8g.2xlarge').length === 80, result.outcome === 'ok', offer?.type === 'm7g.2xlarge', offer?.memGb === 32, ranked.length === 12 && ranked.slice(0, 8).every(x => (x.offer.memGb ?? 0) >= 25) && ranked.slice(8).every(x => x.offer.memGb === 16)];
    return checks.every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ checks, first, result, calls }), reason: 'launch or ranking did not meet memory floor' };
  },
}];
