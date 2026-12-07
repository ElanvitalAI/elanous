import { deepStrictEqual, ok } from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allocView, meterLlmCallSpend } from '../../../kit/alloc/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPEND-METER-APPEND-ONLY',
  title: 'Spending events survive append and replay',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'spend-ledger', 'events.jsonl');
    const now = () => new Date('2026-12-01T10:00:00.000Z');
    const deps = { path, now, env: {}, cwd: ctx.universeRoot };
    const first = {
      id: 'al-seat-turn-sim-spend-000001',
      provider: 'openrouter',
      seatHint: 'SIM-A',
      inputTokens: 120,
      outputTokens: 40,
      usd: 0.03,
    };
    const next = {
      provider: 'openrouter',
      seatHint: 'SIM-B',
      inputTokens: 260,
      outputTokens: 90,
      usd: 0.07,
    };

    ctx.recorder.step('create-spend-records');
    deepStrictEqual(existsSync(path), false);
    deepStrictEqual(meterLlmCallSpend(first, deps).recorded, true);
    const original = readFileSync(path);
    for (let call = 0; call < 2; call++) {
      const before = readFileSync(path);
      deepStrictEqual(meterLlmCallSpend(next, deps).recorded, true);
      const after = readFileSync(path);
      ok(after.length > before.length, 'Each distinct call must append bytes');
      deepStrictEqual(after.subarray(0, before.length), before);
    }

    ctx.recorder.step('retry-and-replay');
    const appended = readFileSync(path);
    deepStrictEqual(appended.subarray(0, original.length), original);
    deepStrictEqual(meterLlmCallSpend({ ...first, usd: 0.99 }, deps).recorded, false);
    deepStrictEqual(readFileSync(path), appended);

    const { events, rows } = await allocView({ path, now, snapshot: () => null });
    deepStrictEqual(events.map(event => event.event), [
      'alloc.reserve', 'alloc.grant', 'alloc.release',
      'alloc.reserve', 'alloc.grant', 'alloc.release',
      'alloc.reserve', 'alloc.grant', 'alloc.release',
    ]);
    deepStrictEqual(new Set(rows.map(row => row.id)).size, 3);
    deepStrictEqual(rows.map(row => ({
      seat: row.who.id,
      usage: row.usage,
    })), [
      { seat: 'SIM-A', usage: { inputTokens: 120, outputTokens: 40, usd: 0.03, billing: 'paid', basis: 'caller' } },
      { seat: 'SIM-B', usage: { inputTokens: 260, outputTokens: 90, usd: 0.07, billing: 'paid', basis: 'caller' } },
      { seat: 'SIM-B', usage: { inputTokens: 260, outputTokens: 90, usd: 0.07, billing: 'paid', basis: 'caller' } },
    ]);
    deepStrictEqual(readFileSync(path), appended);
    ctx.recorder.event('spend-ledger.replayed', { calls: rows.length, events: events.length });
    return { ok: true };
  },
}];
