import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSupplyEvidence, simWorldScenarios } from './guardian-llm-supply.js';

const complete = () => ({
  transition: { from: 'no-subscription', to: 'subscription', changed: true, implementationSwitched: true, reviewSwitched: true },
  consumers: { ledger: ['implementation', 'review', 'verdict', 'loop-voice'], directPolicyReads: 0 },
  fulfillment: { requested: 8, fulfilled: 8, rate: 1 },
});

describe('guardian supply receipt checks', () => {
  test('records the real policy transition without treating it as a supply receipt', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'guardian-supply-test-'));
    try {
      const events: { name: string; data: unknown }[] = [];
      const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(events.find(e => e.name === 'guardian.phase-probe')?.data).toEqual({
        transition: ['no-subscription', 'subscription', true],
        implementation: [['glm', 'glm-flash'], ['agy', 'terra']],
        review: [['claude-acp', 'gemini-acp'], ['terra', 'claude-acp']],
        reviewLanes: [null, null],
      });
      expect(events.filter(e => e.name.endsWith('-expectation'))).toEqual([
        { name: 'guardian.supply-transition-expectation', data: { observed: null, expected: { from: 'no-subscription', to: 'subscription', changed: true, implementationSwitched: true, reviewSwitched: true } } },
        { name: 'guardian.supply-consumers-expectation', data: { observed: null, expected: { ledger: ['implementation', 'review', 'verdict', 'loop-voice'], directPolicyReads: 0 } } },
        { name: 'guardian.supply-fulfillment-expectation', data: { observed: null, expected: { requested: 8, fulfilled: 8, rate: 1 } } },
      ]);
      expect(outcome).toMatchObject({ ok: false, reason: 'guardian supply evidence unavailable' });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
  test('accepts all three independent expectations', () => {
    expect(checkSupplyEvidence(complete())).toEqual({ ok: true });
  });
  test('rejects an implementation that did not switch with review', () => {
    const e = complete(); e.transition.implementationSwitched = false;
    expect(checkSupplyEvidence(e)).toMatchObject({ ok: false, diff: 'guardian supply evidence unavailable: transition=false consumers=true fulfillment=true' });
  });
  test('rejects a missing consumer', () => {
    const e = complete(); e.consumers.ledger.pop();
    expect(checkSupplyEvidence(e)).toMatchObject({ ok: false, diff: 'guardian supply evidence unavailable: transition=true consumers=false fulfillment=true' });
  });
  test('rejects a direct policy read even when all four consumers are present', () => {
    const e = complete(); e.consumers.directPolicyReads = 1;
    expect(checkSupplyEvidence(e)).toMatchObject({ ok: false, diff: 'guardian supply evidence unavailable: transition=true consumers=false fulfillment=true' });
  });
  test('rejects review not switching when implementation does', () => {
    const e = complete(); e.transition.reviewSwitched = false;
    expect(checkSupplyEvidence(e)).toMatchObject({ ok: false, diff: 'guardian supply evidence unavailable: transition=false consumers=true fulfillment=true' });
  });
  test('rejects an unfulfilled request even with the expected request count', () => {
    const e = complete(); e.fulfillment.fulfilled = 7;
    expect(checkSupplyEvidence(e)).toMatchObject({ ok: false, diff: 'guardian supply evidence unavailable: transition=true consumers=true fulfillment=false' });
  });
  test('rejects extra consumers and an incomplete four-request KPI', () => {
    const e = complete();
    e.consumers.ledger.push('other');
    e.fulfillment.requested = 4;
    e.fulfillment.fulfilled = 4;
    expect(checkSupplyEvidence(e)).toMatchObject({ ok: false, diff: 'guardian supply evidence unavailable: transition=true consumers=false fulfillment=false' });
  });
  test('rejects a false fulfillment rate and unknown evidence', () => {
    const e = complete(); e.fulfillment.rate = 0.75;
    expect(checkSupplyEvidence(e)).toMatchObject({ ok: false, diff: 'guardian supply evidence unavailable: transition=true consumers=true fulfillment=false' });
    expect(checkSupplyEvidence({ transition: null, consumers: null, fulfillment: null })).toMatchObject({ ok: false });
  });
});
