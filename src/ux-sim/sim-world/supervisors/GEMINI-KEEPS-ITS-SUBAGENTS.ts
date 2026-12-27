import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor, type DoorFacts, type DoorIo } from '../../../kit/brain-door/index.js';
import { spreadBrain } from '../../../kit/fleet-conductor/account-pin.js';
import { missionBrainFor, type MissionBodies } from '../../../kit/fleet-conductor/mission-brain.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GEMINI-KEEPS-ITS-SUBAGENTS';
const NOW = Date.parse('2026-12-25T00:45:00Z'), AGY_END = Date.parse('2026-12-27T03:46:00Z'), FRESH_END = Date.parse('2027-01-01T00:12:00Z');
const MAX = 4;
const BODIES: MissionBodies = { backends: [{ id: 'agy', provider: 'agy' }, { id: 'codex', provider: 'codex' }], hqHost: 'hq', probe: () => null, relay: () => ({ url: 'http://hq.sim' }) };

/** A door with no record of finished work: pace and the listed order decide. `agyPace` = how fast the Gemini plan burns against its window. */
function door(root: string, name: string, agyPace: number, agy: { signedIn?: boolean; used?: number } = {}): BrainDoor {
  const ledger = join(root, `${name}.jsonl`);
  // Only the sign-ins are on file.
  writeFileSync(ledger, ['agy', 'codex'].map(provider => JSON.stringify({ event: 'brain-observed', at: new Date(NOW - 60_000).toISOString(), by: 'sim', host: 'hq', provider, fact: 'signin', signedIn: provider !== 'agy' || agy.signedIn !== false })).join('\n') + '\n');
  const row = (provider: string, account: string, usedPercent: number, resetsAt: number) => ({ provider, account, usedPercent, resetsAt, observedAtMs: NOW, status: 'ok' });
  const world: Omit<DoorFacts, 'book'> = { curvePolicy: null, defaultCapPct: 95, caps: {},
    usage: [row('codex', 'default', 100, FRESH_END), row('codex', 'team', 0, FRESH_END), row('codex', 'third', 100, FRESH_END), row('agy', 'Gemini Models', agy.used ?? 8, AGY_END), row('agy', 'Claude and GPT models', 100, AGY_END),
      row('claude', 'all models', 100, AGY_END), row('grok', 'default', 100, AGY_END), row('zai', 'plan-week', 100, AGY_END)],
    pace: { 'agy:Gemini Models': { state: agyPace > 1.15 ? 'warm' : 'even', endMs: AGY_END, ratio: agyPace }, 'codex:team': { state: 'even', endMs: FRESH_END, ratio: 0.9 } } };
  const io: DoorIo = { ledgerPath: ledger, now: () => NOW, buildFacts: () => ({ ...world, routerUses: {}, routerRoutes: {} }), gradeSteps: () => [], append: () => {} };
  return new BrainDoor(io);
}
/** Subagents placed one after another on servers that think through HQ. Each one out counts under its vendor, as the batch rows do. */
function placed(d: BrainDoor, count: number): string[] {
  const out = new Map<string, number>(), order: string[] = [];
  for (let i = 0; i < count; i++) {
    const brain = spreadBrain(avoid => missionBrainFor(d, BODIES, { host: 'spot-1', native: false, relay: true, capsule: true, avoid, needs: { work: 'implement', body: 'capsule' } }),
      { busy: [...out.keys()], full: [...out].filter(([, n]) => n + 1 > MAX).map(([k]) => k) });
    if ('wait' in brain) { order.push('wait'); continue; }
    out.set(brain.payer!, (out.get(brain.payer!) ?? 0) + 1);
    order.push(brain.payer!);
  }
  return order;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A fresh codex account does not take the subagents away from the Gemini plan that has more left',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'spread-'));
    // 12-25 09:44: Gemini at 8 % with two days left, a codex account at 0 %. The plan the door puts first fills up before the next one starts.
    // Edge: a full share still ends it, and when both are full the next goal waits. A codex that thinks through HQ is counted too.
    const now = placed(door(root, 'now', 0.12), 9);
    assert.deepEqual(now, ['agy', 'agy', 'agy', 'agy', 'codex', 'codex', 'codex', 'codex', 'wait']);
    // Edge: Gemini burns too fast. The door puts codex first, which burns under its pace and keeps the work.
    const fast = placed(door(root, 'fast', 1.4), 5);
    assert.deepEqual(fast, ['codex', 'codex', 'codex', 'codex', 'agy']);
    // Edge: the first subscription is refused (its login is gone, or its plan is used up). The next one takes the work; only when that is full too a goal waits.
    for (const [name, agy] of [['signed-out', { signedIn: false }], ['used-up', { used: 100 }]] as const)
      assert.deepEqual(placed(door(root, name, 0.12, agy), 5), ['codex', 'codex', 'codex', 'codex', 'wait'], name);
    // Edge: the door's pick is at its pace. Then the work spreads over the subscriptions, as before; a pace nobody measured is no reason to stay.
    const pick = (pace: number | null) => spreadBrain<{ pace: number | null; who: string } | { wait: string }>(avoid => avoid.includes('a') ? { pace: 0.5, who: 'b' } : { pace, who: 'a' }, { busy: ['a'], full: [] });
    assert.deepEqual([pick(1), pick(null), pick(0.99)].map(r => 'wait' in r ? r.wait : r.who), ['b', 'b', 'a']);
    ctx.recorder.event('gemini-keeps-its-subagents', { now, fast });
    return { ok: true };
  },
}];
