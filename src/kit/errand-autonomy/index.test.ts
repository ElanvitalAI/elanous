import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ERRAND_POLICY_PATH, gateErrandAction, loadErrandPolicy } from './index.js';
import { gateErrandWithCard } from '../../work-canvas/hitl.js';
import type { DecisionEntry } from '../../decisions/decision-types.js';

const policy = loadErrandPolicy(() => readFileSync(ERRAND_POLICY_PATH, 'utf8'));
describe('errand autonomy policy', () => {
  test('literal dial matrix and irreversible override', () => {
    expect(gateErrandAction({ dial: 'trust', actionKind: 'pay', reversible: false }, policy)).toBe('card');
    expect(gateErrandAction({ dial: 'trust', actionKind: 'click', reversible: true }, policy)).toBe('proceed');
    expect(gateErrandAction({ dial: 'normal', actionKind: 'send', reversible: false }, policy)).toBe('card');
    expect(gateErrandAction({ dial: 'normal', actionKind: 'click', reversible: true }, policy)).toBe('proceed');
    expect(gateErrandAction({ dial: 'ask', actionKind: 'click', reversible: true }, policy)).toBe('ask-first');
    expect(gateErrandAction({ dial: 'normal', actionKind: 'unknown', reversible: false }, policy)).toBe('card');
    expect(gateErrandAction({ dial: 'normal', actionKind: 'unknown', reversible: true }, policy)).toBe('proceed');
    expect(gateErrandAction({ dial: 'trust', actionKind: 'pay', reversible: true }, policy)).toBe('card');
  });
  test('corrupt file fails closed', () => {
    const broken = loadErrandPolicy(() => 'dials: [broken');
    expect(gateErrandAction({ dial: 'trust', actionKind: 'click', reversible: true }, broken)).toBe('ask-first');
  });
  test('one card resolves only for a timely human approval', async () => {
    let entry: DecisionEntry | undefined;
    let raises = 0;
    const now = new Date('2026-12-07T00:00:00.000Z');
    const ledger = {
      raiseOnce(input: any) {
        raises++;
        entry ??= { ...input, id: 'D-1', status: 'open', history: [] } as DecisionEntry;
        return entry;
      },
      show() { return entry!; },
    };
    const action = { id: 'cart-pay', title: 'Pay', dial: 'trust', actionKind: 'pay', reversible: false };
    const approved = await gateErrandWithCard(action, { ledger, policy, now: () => now,
      wait: async () => { entry = { ...entry!, status: 'decided', choice: 'a', decidedBy: { kind: 'human' }, decidedAt: now.toISOString() }; } });
    expect(approved).toEqual({ verdict: 'card', allowed: true, decisionId: 'D-1' });
    expect(raises).toBe(1);
    expect(entry!.category).toBe('irreversible');
    expect(entry!.refs).toContain('tier:first_class');
    entry = undefined;
    const denied = await gateErrandWithCard(action, { ledger, policy, now: () => now,
      wait: async () => { entry = { ...entry!, status: 'decided', choice: 'b', decidedBy: { kind: 'human' }, decidedAt: now.toISOString() }; } });
    expect(denied.allowed).toBe(false);
    entry = undefined;
    let clock = now.getTime();
    const expired = await gateErrandWithCard(action, { ledger, policy, now: () => new Date(clock), wait: async (ms) => { clock += ms + 60_000; } });
    expect(expired.reason).toBe('expired');
  });
});
