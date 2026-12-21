import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { FACT_WINDOW_CARRY_MS, readFacts, recordFact } from '../../../fed-state/ledger.js';
import { fedKpi } from '../../../fed-state/kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48631-PROOF',
  title: 'Window event counts and pre-carry hand state on isolated ledgers',
  async run(ctx) {
    const since = new Date('2026-12-20T11:00:00Z');
    const now = new Date(since.getTime() + 3_600_000);
    const kpi = (path: string) => fedKpi({ path, now, window: '1h' });
    const path = join(ctx.universeRoot, 'mail.jsonl');
    const mail = { type: 'mail', state: 'post', to: 'OP', ts: since.toISOString() } as const;
    if (!recordFact(mail, path) || !recordFact(mail, path)) throw new Error('mail write failed');
    const rows = readFacts({ path, since, until: now }).facts.length;
    const inbound = kpi(path).opInbound;

    const before = (ms: number) => new Date(since.getTime() - FACT_WINDOW_CARRY_MS - ms).toISOString();
    const idle = { ts: before(2), type: 'hand', seat: 'RES', state: 'idle', workReady: true } as const;
    const empty = { ts: before(1), type: 'work', seat: 'RES', state: 'empty' } as const;
    const legacy = join(ctx.universeRoot, 'legacy.jsonl');
    appendFileSync(legacy, JSON.stringify(idle) + '\n');
    const migrated = kpi(legacy).idleWithWorkSeats;
    if (!recordFact(empty, legacy)) throw new Error('empty write failed');
    const afterAppend = kpi(legacy).idleWithWorkHands;

    const indexed = join(ctx.universeRoot, 'indexed.jsonl');
    appendFileSync(indexed, [idle, empty].map(row => JSON.stringify(row) + '\n').join(''));
    const afterBuild = kpi(indexed).idleWithWorkHands;
    const fresh = join(ctx.universeRoot, 'fresh.jsonl');
    if (!recordFact(idle, fresh) || !recordFact(empty, fresh)) throw new Error('state write failed');
    const afterWrites = kpi(fresh).idleWithWorkHands;
    const observed = { rows, inbound, migrated, afterAppend, afterBuild, afterWrites };
    ctx.recorder.event('fed-kpi-carry', observed);
    if (rows !== 2 || inbound !== 2 || migrated.join() !== 'RES' || afterAppend !== 0 || afterBuild !== 0 || afterWrites !== 0)
      return { ok: false, reason: 'Expected two posts, RES idle on migration and no idle hands after empty', diff: JSON.stringify(observed) };
    return { ok: true };
  },
}];
