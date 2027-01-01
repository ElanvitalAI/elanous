// FULL-SEAT-GOES-ON — a body on a spot asks a brain whose seats are full while another subscription of its key has room: it is answered there at once.
// The relay handler, its seats, the choice of the next brain and the brain door are the shipped ones; the brains and what they have used are played.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor, type DoorIo } from '../../../kit/brain-door/index.js';
import { nextRelayBrain } from '../../../kit/fleet-conductor/mission-brain.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-28T10:17:00Z'), END = Date.parse('2026-12-31T00:00:00Z');
const until = async (ok: () => boolean, why: string) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise(r => { setTimeout(r, 5); }); } assert.fail(why); };

function relay(root: string, name: string, key: readonly string[], codexUsed: number) {
  const dir = join(root, name); mkdirSync(dir, { recursive: true });
  const row = (provider: string, account: string, usedPercent: number) => ({ provider, account, usedPercent, resetsAt: END, observedAtMs: NOW, status: 'ok' });
  const io: DoorIo = { ledgerPath: join(dir, 'door.jsonl'), now: () => NOW, gradeSteps: () => [], append: f => { appendFileSync(join(dir, 'door.jsonl'), `${JSON.stringify(f)}\n`); },
    buildFacts: () => ({ curvePolicy: null, defaultCapPct: 95, caps: {}, routerUses: {}, routerRoutes: {}, usage: [row('agy', 'Gemini Models', 8), ...['default', 'team', 'third', 'fourth'].map(a => row('codex', a, codexUsed))], pace: { 'agy:Gemini Models': { state: 'even', endMs: END, ratio: 0.4 } } }) };
  const door = new BrainDoor(io); for (const p of ['agy', 'codex']) door.signin('hq', p, true, 'sim');
  // As many brains as the shipped table has: most of them are not on the key of a spot.
  const ids = ['agy', 'codex', 'claude', 'grok', 'paid', 'paid-luna', 'paid-glm', 'paid-terra', 'paid-sonnet'];
  const policy = { ...RELAY_OFF, enabled: true, order: ['agy', 'codex', 'claude', 'grok'], fullRetrySec: 1, bodyFullWaitSec: 900, spotKey: { backends: key },
    backends: Object.fromEntries(ids.map(id => [id, { id, route: id, payer: id, enabled: true, maxSessions: id === 'agy' ? 1 : 8, ...(id.startsWith('paid') ? { billing: 'credit' } : {}) }])) } as unknown as RelayPolicy;
  let open!: () => void; const gate = new Promise<void>(r => { open = r; }), ran: string[] = [];
  const relays = [{ id: 'agy', provider: 'agy', route: 'relay.agy' }, { id: 'codex', provider: 'codex', route: 'terra' }, { id: 'grok', provider: 'grok', route: 'grok' }];
  const h = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'hq', tailnetPeer: () => '100.64.0.1', refOf: (id: string) => ({ ref: id, provider: id }), endSession: () => 1, record: () => {},
    spotKey: (bearer: string) => bearer === 'spot' ? { backends: key } : null, next: (tried: readonly { id: string; why: string }[], openTo?: readonly string[]) => nextRelayBrain(tried, door, relays, 'hq', openTo),
    provider: (ref: string | { ref: string }) => { const id = typeof ref === 'string' ? ref : ref.ref; return { name: id, defaultModel: id, available: () => true, async *chat() {}, async *streamChat(messages: { content: unknown }[]) { ran.push(id); if (String(messages.at(-1)?.content) === 'hold') await gate; yield { type: 'finish' as const, reason: 'stop' as const }; } }; },
  } as unknown as Parameters<typeof makeBrainRelayHandler>[0]);
  const ask = async (capsule: string, said = 'go') => { const r = await h.handle(new Request('http://100.64.0.9/v1/brain/relay', { method: 'POST', headers: { authorization: 'Bearer spot' }, body: JSON.stringify({ capsule, conversation: capsule, backend: 'agy', waits: true, messages: [{ role: 'user', content: said }] }) })); return { status: r.status, text: await r.text() }; };
  return { ask, ran, open: () => open() };
}
async function goesOn(root: string): Promise<unknown> {
  // C1: the only seat of the asked brain is taken. The next body is answered by the other subscription of the key, not told to wait.
  const one = relay(root, 'free', ['agy', 'codex'], 20), first = one.ask('body-1', 'hold'); await until(() => one.ran.length === 1, 'the first body never began');
  const second = await one.ask('body-2'); assert.deepEqual([second.status, one.ran], [200, ['agy', 'codex']], second.text.slice(0, 300)); one.open(); assert.equal((await first).status, 200);
  // C2: a brain that is not on the key is never the next one, though it has room.
  const two = relay(root, 'key', ['agy'], 20), hold = two.ask('body-1', 'hold'); await until(() => two.ran.length === 1, 'the first body never began');
  const no = await two.ask('body-2'); assert.equal(no.status, 429); assert.match(no.text, /"retryForSec":900/u); assert.deepEqual(two.ran, ['agy']); two.open(); await hold;
  // E1: the other subscription is used up. The body is told to ask again, and nothing that costs money is taken instead.
  const three = relay(root, 'used-up', ['agy', 'codex', 'paid-luna'], 100), held = three.ask('body-1', 'hold'); await until(() => three.ran.length === 1, 'the first body never began');
  const full = await three.ask('body-2'); assert.equal(full.status, 429); assert.deepEqual(three.ran, ['agy']); three.open(); await held;
  return { second: second.status, alone: no.status, full: full.status };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'FULL-SEAT-GOES-ON', title: 'A body whose brain is full goes on at once with the next free subscription of its key', async run(ctx) {
  try { ctx.recorder.event('relay', { seen: await goesOn(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).slice(0, 900), 'a full brain keeps a body waiting'); }
} }];
