import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';
import type { ElanOrganDeps, ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import type { SimWorldScenario } from '../scenario.js';

const T0 = new Date('2026-12-19T00:00:00.000Z');
const OWNERLESS = JSON.stringify({ picks: [], missing: [{ organ: 'scale-dispatch', why: 'no executable door' }] });
const SPEC: ElanResidentSpec = { selfCheck: { afterMin: 1 }, brain: { model: 'proof-brain', perHourMax: 2, timeoutSec: 1, picksMax: 1 } };

/** The PR-50052 boundary: an empty executable table must still reach the supervisor decision door. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50052-PROOF',
  title: 'Resident no-decision reaches the real supervisor door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guardian');
    mkdirSync(root, { recursive: true });
    const cards: Array<{ key: string; to: string; body: string }> = [];
    const receipts: Array<Record<string, unknown>> = [];
    const deps: ElanOrganDeps = {
      agentId: 'guardian', existence: 'Guardian keeps the federation moving',
      brain: () => ({ async complete() { return { model: 'proof-brain', text: OWNERLESS }; } }),
      owners: () => ['OP'],
      receipt: row => receipts.push(row),
      repair: (key, to, body) => { cards.push({ key, to, body }); return cards.length; },
    };
    const input = (now: Date) => ({
      agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now,
      kpi: { name: 'demand', target: 0, dir: 'at_most' as const, unit: '' }, value: 1,
      facts: [], facet: { demand: 1, demandLine: 'one unmet demand', choices: [], organChoices: [] },
      acted: {}, actions: [],
    });

    await runPulseElan(SPEC, deps, input(T0), root);
    const result = await runPulseElan(SPEC, deps, input(new Date(T0.getTime() + 2 * 60_000)), root);

    assert.equal(cards.length, 1, 'the empty table must open one supervisor card');
    assert.equal(cards[0]!.to, 'OP');
    assert.match(cards[0]!.body, /엘란 결정 무효/);
    assert.match(cards[0]!.body, /scale-dispatch/);
    assert.deepEqual(receipts.at(-1)?.noDecision, { kind: 'no-action-no-owner', organs: ['scale-dispatch'] });
    assert.deepEqual(result.picks, []);
    ctx.recorder.event('guardian-decision-door', { cardTo: cards[0]!.to, noDecision: receipts.at(-1)?.noDecision });
    return { ok: true };
  },
}];
