import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { replay } from './heal-fix-unmeasured-train-checks-2612222357.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic readings: the incident's 15-minute condition, not a copy of its unavailable ledger.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-STALLED-2612261343',
  title: 'A stalled check leaves the rest of the train moving',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.UTC(2026, 11, 26, 13, 43), head = 'a'.repeat(40);
    const train = join(root, 'land-graph/train.jsonl');
    mkdirSync(join(root, 'land-graph/train'), { recursive: true });
    writeFileSync(train, JSON.stringify({ at: new Date(now - 20 * 60_000).toISOString(), event: 'train.green-intake', pr: 46955 }) + '\n');
    writeFileSync(join(root, 'land-graph/train/hq-lane.queue'), '46955|p1 green-intake\n46956|p1 green-intake\n');
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: new Date(now).toISOString(), head, status: 'green' });
    const wakes: string[] = [];
    const tick = (at: number) => catchTick(root, at, {
      snapshot: { at, count: 1 }, decisions: [], hosts: () => ['host-a', 'host-b'],
      git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '0' }),
      door: () => ({ rc: 0, out: '' }),
      surgery: { wake: graph => { wakes.push(graph); return true; }, value: () => true, repair: cell => cell.id },
    });
    tick(now);
    const watch = tick(now + 5 * 60_000);
    if (!watch.result.active.includes('Train stalled:land')) return simWorldFailure(JSON.stringify(watch.result.active), 'stall remains active');
    if (!wakes.includes('land-graph')) return simWorldFailure(JSON.stringify(wakes), 'WATCH wakes land-graph');
    const heal = JSON.parse(readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8'));
    if (heal.episodes['Train stalled:land']?.evidence !== `${train} no landings in 15m`) return simWorldFailure(JSON.stringify(heal), 'WATCH retains stall evidence');
    const r = await replay(join(root, 'train-service'));
    const park = r.events.find(e => e.event === 'train.parked' && e.pr === 46955);
    const wake = r.events.find(e => e.event === 'train.unpark' && e.pr === 46955 && e.why === 'cheap-check wait expired');
    if (JSON.stringify(r.landed) !== '[46956]') return simWorldFailure(JSON.stringify(r.landed), 'only the healthy car lands');
    if (!park || !wake || Date.parse(String(park.until)) - Number(park.time) !== 600_000 || Number(wake.time) - Number(park.time) !== 600_000)
      return simWorldFailure(JSON.stringify({ park, wake }), 'failing check expires automatically after ten minutes');
    if (!r.events.some(e => e.event === 'train.check' && e.verdict === 'unmeasured' && Number(e.time) >= Number(wake.time) && JSON.stringify(e.cars) === '[46955]'))
      return simWorldFailure(JSON.stringify(r.events), 'expired check is retried without treating it as passed');
    ctx.recorder.event('train.stall-replay', { evidence: heal.episodes['Train stalled:land'].evidence, wakes, landed: r.landed, park, wake });
    return { ok: true };
  },
}];
