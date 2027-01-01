import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import type { DecisionCategory } from '../decisions/decision-types.js';
import { trialDoor } from './trial-door.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('urgency is recomputed from an open owner decision and its live deadline at delivery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'urgent-question-')); dirs.push(dir);
  const now = Date.parse('2026-12-28T03:00:00Z');
  const ledger = new DecisionLedger({ stateDir: dir, now: () => new Date(now), pointToBus: () => undefined, resolveVersion: () => ({ released: '0', dev: '0', codename: null }) });
  const trial = trialDoor(dir, { start: now, decisionLedger: ledger });
  try {
    const raise = (category: DecisionCategory, dueAt: string | undefined, refs = ['tier:first_class', 'to:owner']) => ledger.raise({ title: 'private question', category, scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'A', consequence: 'a' }, { key: 'b', label: 'B', consequence: 'b' }], recommendation: { option: 'a', why: 'w' }, raisedBy: { agent: 'test' }, refs, ...(dueAt === undefined ? {} : { dueAt }) });
    const sent = async (id: string, kind = 'decision') => {
      trial.door.happened({ key: `decision-${id}`, kind, place: 'decision', url: '/app/', name: 'private question', deadline: now + 3_600_000 });
      await trial.pass();
      const result = trial.sent.at(-1);
      expect(result?.payload.tag).toBe(`decision-${id}`);
      return result?.payload.data?.urgent;
    };
    const date = (offset: number) => new Date(now + offset).toISOString();
    expect(await sent(raise('money', date(7_200_000 + 2_000)).id)).toBe(true); // settle time reaches the exact two-hour boundary
    const money = raise('money', date(3_600_000));
    expect(await sent(money.id)).toBe(true);
    expect(await sent(raise('security', date(3_600_000)).id)).toBe(true);
    expect(await sent(raise('scope', date(3_600_000)).id)).toBeUndefined();
    expect(await sent(raise('money', undefined).id)).toBeUndefined();
    expect(await sent(raise('money', date(0)).id)).toBeUndefined();
    expect(await sent(raise('money', date(7_200_000 + 300_000)).id)).toBeUndefined();
    expect(await sent(raise('money', date(3_600_000), ['tier:delegated']).id)).toBeUndefined();
    expect(await sent(money.id, 'event_rule_asks')).toBeUndefined();
    expect(await sent('D-20261228-999999')).toBeUndefined();
    ledger.decide(money.id, 'a', { kind: 'human' });
    expect(await sent(money.id)).toBeUndefined();
    expect(JSON.stringify(trial.sent)).not.toContain('private question');
  } finally { trial.close(); }
});
