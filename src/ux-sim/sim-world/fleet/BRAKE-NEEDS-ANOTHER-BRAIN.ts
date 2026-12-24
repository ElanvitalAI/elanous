// BRAKE-NEEDS-ANOTHER-BRAIN — a brain without results goes last, and still works when no other brain can take the work.
// On 12-24 at 04:40 Gemini stood at 98 %, grok at 80 %, Claude was banned, and the brake held terra, the one that was left: 13 servers with room
// got one goal in ten minutes instead of thirty. Real: the brain door and its shipped policy. Synthetic: the usage, the history and the logins.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { brainFor, type BrainCandidate, type DoorFacts } from '../../../kit/brain-door/door.js';
import { BrainDoor, type DoorIo } from '../../../kit/brain-door/live.js';
import { foldBrainFacts, type BrainFact } from '../../../kit/brain-door/ledger.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAKE-NEEDS-ANOTHER-BRAIN',
  title: 'The brake on a brain without results sends work to another brain, and is no stop when there is none',
  run(ctx) {
    const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!, NOW = Date.parse('2026-12-23T19:50:00Z');
    const brain = (id: string, provider: string, family: string): BrainCandidate => ({ id, provider, family, context: 1_000_000, accounts: ['w'], billing: 'subscription', model: id, signin: null, probed: true });
    const TERRA = brain('terra', 'codex', 'gpt'), GEMINI = brain('gemini', 'agy', 'gemini');
    const lost: BrainFact[] = Array.from({ length: 5 }, (_, i) => ({ event: 'brain-observed', at: new Date(NOW - (i + 1) * 60_000).toISOString(), by: 'sim', host: `s${i}`, provider: 'codex', fact: 'work', work: 'implement', done: false, fault: true, route: 'terra' }));
    const ask = (o: { candidates?: BrainCandidate[]; gemini?: number; history?: BrainFact[]; refuse?: Record<string, string>; running?: number } = {}) => {
      const facts: DoorFacts = { book: foldBrainFacts(o.history ?? lost), curvePolicy: null, caps: {}, defaultCapPct: 95, pace: {},
        usage: [{ provider: 'codex', account: 'w', usedPercent: 40, status: 'ok' }, { provider: 'agy', account: 'w', usedPercent: o.gemini ?? 40, status: 'ok' }] };
      const r = brainFor({ role: 'implement', host: 'h', candidates: o.candidates ?? [TERRA, GEMINI], needs: { work: 'implement', body: 'capsule' }, inBody: { codex: o.running ?? 7 }, nowMs: NOW, admit: c => o.refuse?.[c.id] ?? null }, facts, policy);
      return { id: r.ok ? r.id : r.refused, why: r.ok ? r.why : '', next: r.ok ? r.next ?? [] : [], held: r.skipped.find(s => s.id === 'terra')?.why ?? '' };
    };
    const HELD = 'it gave no answer on 5 servers since its last capsule result: one goal at a time until one gives a result, and 7 is running';
    // C1 another brain can take the work: the brake holds as before, says why, and does not come back as the next one to try
    const both = ask(); assert.deepEqual([both.id, both.held, both.next], ['gemini', HELD, []], JSON.stringify(both));
    // C2 no other brain can: the braked one goes on and its reason says so — at its cap, refused on this host, and none listed
    for (const o of [{ gemini: 98 }, { refuse: { gemini: 'no login here' } }, { candidates: [TERRA] }]) { const r = ask(o); assert.equal(r.id, 'terra', JSON.stringify(r)); assert.ok(r.why.includes(`no other brain can take this work (${HELD})`), r.why); }
    // C3 alone and at its number: it waits, one free place later it goes on. The number is an operations value.
    const max = policy.fit!.success.aloneMax, full = ask({ gemini: 98, running: max }); assert.ok(max > 1); assert.match(full.id, new RegExp(`no other brain can take this work, so ${max} at once`)); assert.equal(ask({ gemini: 98, running: max - 1 }).id, 'terra');
    const values = readFileSync(join(dirname(brainDoorPolicyPath()), 'ops-values.yaml'), 'utf8'); for (const k of ['one_at_a_time_after', 'alone_max']) assert.ok(values.includes(`brain-door.yaml#fit.success.${k}:`), k);
    // C4 what lies with the goal or the host is no run of the brain; the same end without such a cause is one
    const kept: BrainFact[] = [], door = new BrainDoor({ ledgerPath: '/nonexistent', now: () => NOW, append: (f: BrainFact) => { kept.push(f); }, buildFacts: () => ({ book: new Map(), curvePolicy: null, caps: {}, defaultCapPct: 95, pace: {}, usage: [], routerUses: {}, routerRoutes: {} }), gradeSteps: () => [] } as unknown as DoorIo);
    const end = (cause?: string) => door.worked({ host: 'h', candidate: { id: 'terra', provider: 'codex' }, work: 'implement', result: { ok: false, error: 'it ended without a result' }, ...(cause ? { cause } : {}), consumer: 'sim' });
    assert.deepEqual([end('asks-to-split'), end('no-change'), end('push-refused'), end('unnamed'), end(), kept.length], [false, false, false, true, true, 2]);
    // E1 without lost runs the order is the shipped one; E2 a hard limit still ends it: a braked brain that is refused on the host is no brain
    assert.equal(ask({ history: [] }).id, 'terra'); assert.match(ask({ gemini: 98, refuse: { terra: 'no door' } }).id, /no brain can think on h/);
    ctx.recorder.event('brake', { both: both.id });
    return Promise.resolve({ ok: true });
  },
}];
