// The shipped relay handler, its real seat table and its real codex account choice. Only the brain is synthetic: it answers at once,
// ends on a tool call («park») or waits for the gate («hold»). Policy times are shortened to milliseconds.
import assert from 'node:assert/strict';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RelayCodexAccounts } from '../../../llm/brain-relay/codex-accounts.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { LLMMessage } from '../../../llm/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const until = async (ok: () => boolean, why: string) => { for (let i = 0; i < 400; i++) { if (ok()) return; await sleep(5); } assert.fail(why); };
const KEEP = 0.05, LONG = 90;

function relay(seats: number, o: { lentMax?: number; processFree?: boolean; keep?: number; idle?: number; queue?: number } = {}) {
  const policy = { ...RELAY_OFF, enabled: true, order: ['x'], fullRetrySec: 1, bodyFullWaitSec: 900, queueWaitSec: o.queue ?? 5,
    backends: { x: { id: 'x', route: 'x', payer: 'x', enabled: true, maxSessions: seats } },
    toolSeatKeepSec: o.keep ?? KEEP, toolSeatLentMax: o.lentMax ?? 16, toolResultWaitSec: o.idle ?? 30 } as RelayPolicy;
  const s = { drain: false, spot: ['x'], used: { one: 40, two: 45 } as Record<string, number>, live: 0, peak: 0, ended: [] as string[], seen: [] as string[], rows: [] as RelayAuditRow[], policy };
  const admission = new RelayAdmission(policy);
  let open!: () => void;
  const gate = new Promise<void>(r => { open = r; });
  const accounts = new RelayCodexAccounts({ accounts: () => Object.entries(s.used).map(([name, usedPercent]) => ({ name, usedPercent, capPercent: 90, mayPay: false })), holdPercent: () => 97, liveMs: () => 60_000 });
  const h = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'hq', tailnetPeer: () => '100.64.0.1', draining: () => s.drain,
    spotKey: (bearer: string) => bearer === 'spot' ? { backends: s.spot } : null,
    refOf: () => ({ ref: 'x', provider: 'x' }), account: (_p: string, conversation: string) => accounts.pick(conversation),
    endSession: (key: string) => { s.ended.push(key); return 1; }, record: (row: RelayAuditRow) => { s.rows.push(row); },
    provider: (_ref: string, _route: string, account?: string) => ({ name: 'x', defaultModel: 'x', processFreeBetweenTurns: o.processFree ?? true, available: () => true, async *chat() {},
      async *streamChat(messages: LLMMessage[]) {
        const said = String(messages.at(-1)?.content);
        s.seen.push(`${said} ${account}`); s.peak = Math.max(s.peak, ++s.live);
        try {
          if (said.endsWith('hold')) await gate;
          await sleep(1);
          if (said.endsWith('park')) yield { type: 'tool_call' as const, id: 't', name: 't', arguments: {} };
          yield { type: 'finish' as const, reason: 'stop' as const };
        } finally { s.live--; }
      } }) } as unknown as Parameters<typeof makeBrainRelayHandler>[0]);
  const post = async (path: string, capsule: string, said: string, key = 'hq', waits = true) => {
    const r = await h.handle(new Request(`http://100.64.0.9/v1/brain/relay${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({ capsule, backend: 'x', waits, messages: [{ role: 'user', content: `${capsule} ${said}` }] }) }));
    return { status: r.status, text: await r.text() };
  };
  return { s, open: () => open(), ask: (c: string, said: string, key?: string, waits?: boolean) => post('', c, said, key, waits), close: (c: string) => post('/close', c, ''),
    held: () => admission.snapshot()[0]!.running, queued: () => admission.snapshot()[0]!.queued, order: () => s.seen.map(x => x.split(' ')[0]!) };
}
const ids = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);

/** Every seat is parked on a long tool and as many new bodies ask at once: how many of them are served meanwhile. */
export async function servedDuringTools(lentMax: number): Promise<number> {
  const r = relay(32, { lentMax, queue: 0.1 });
  await Promise.all(ids(32, 'old').map(c => r.ask(c, 'park')));
  assert.equal(r.held(), 32);
  await sleep(LONG);
  const got = (await Promise.all(ids(32, 'new').map(c => r.ask(c, 'go')))).filter(x => x.status === 200).length;
  const back = await Promise.all(ids(32, 'old').map(c => r.ask(c, 'back')));
  assert.ok(back.every(x => x.status === 200) && r.s.peak <= 32 && r.held() === 0);
  return got;
}

/** A tool of two minutes on a full relay with ten new bodies waiting: the place of the returning body among those served next. */
export async function returningPlace(lentMax: number): Promise<number> {
  const r = relay(1, { lentMax });
  await r.ask('A', 'park');
  await sleep(LONG);
  const hold = r.ask('H', 'hold');
  await sleep(20);
  if (!r.s.seen.some(x => x.startsWith('H'))) { r.open(); await r.close('A'); await hold; return -1; }
  const news = ids(10, 'n').map(c => r.ask(c, 'go', 'hq', false));
  await until(() => r.queued() === 10, 'ten new bodies wait');
  const back = r.ask('A', 'back');
  await until(() => r.queued() === 11, 'the body came back');
  r.open();
  await Promise.all([hold, back, ...news]);
  assert.deepEqual([r.s.peak, r.held()], [1, 0]);
  const row = r.s.rows.find(x => x.capsule === 'A' && x.lent);
  assert.ok(row && typeof row.waitedMs === 'number' && row.waitedMs > 0, 'its row says it had lent and how long it waited');
  return r.order().slice(2).indexOf('A');
}

export async function seatLentCases(): Promise<Record<string, unknown>> {
  const facts: Record<string, unknown> = {};
  facts.newBodiesServedDuringTools = { lending: await servedDuringTools(16), without: await servedDuringTools(0) };
  assert.deepEqual(facts.newBodiesServedDuringTools, { lending: 16, without: 0 });
  assert.deepEqual([await returningPlace(16), await returningPlace(0)], [0, -1]);

  { const r = relay(1, { keep: 5 });                                    // a short tool keeps its seat
    await r.ask('A', 'park'); await sleep(LONG); assert.equal(r.held(), 1);
    assert.equal((await r.ask('A', 'back')).status, 200); assert.deepEqual([r.s.rows.at(-1)!.waitedMs, r.s.rows.at(-1)!.lent, r.held()], [0, undefined, 0]); }

  { const r = relay(2, { processFree: false });                         // something of it runs on HQ: the seat stays with it
    await r.ask('A', 'park'); await sleep(LONG); assert.equal(r.held(), 1); await r.close('A'); assert.equal(r.held(), 0); }

  { const r = relay(2, { lentMax: 1 });                                 // the second long tool keeps its seat
    await r.ask('A', 'park'); await r.ask('B', 'park'); await sleep(LONG); assert.equal(r.held(), 1);
    await r.ask('A', 'back'); await until(() => r.held() === 0, 'B lends once A is back'); await r.ask('B', 'back'); assert.equal(r.held(), 0); }

  { const r = relay(2, { lentMax: 20 });                                // twenty come back in one second
    for (const c of ids(20, 'b')) { await r.ask(c, 'park'); await until(() => r.held() === 0, 'lent'); }
    const holds = [r.ask('h0', 'hold'), r.ask('h1', 'hold')]; await until(() => r.s.live === 2, 'full');
    const fresh = r.ask('new', 'go', 'hq', false); await until(() => r.queued() === 1, 'a new body waits');
    const from = r.s.seen.length, asked = Date.now(), backs = ids(20, 'b').map(c => r.ask(c, 'back')); await until(() => r.queued() === 21, 'all back');
    const freshDone = fresh.then(() => Date.now() - asked); r.open(); await Promise.all([...holds, ...backs]); facts.longestNewWaitMs = await freshDone;
    assert.deepEqual(r.order().slice(from), [...ids(20, 'b'), 'new']); assert.deepEqual([r.s.peak, r.held()], [2, 0]); }

  { const r = relay(1);                                                 // the same account, though another one has much more left now
    await r.ask('A', 'park'); await sleep(LONG); const before = r.s.seen[0]!.split(' ')[2]; r.s.used[before === 'one' ? 'two' : 'one'] = 1;
    await r.ask('A', 'back'); assert.equal(r.s.seen[1]!.split(' ')[2], before); assert.equal(before, 'one');
    await r.ask('B', 'park'); await sleep(LONG); const hold = r.ask('H', 'hold'); await until(() => r.held() === 1, 'full');
    r.s.used = { one: 99, two: 99 };                                      // its account is full: it is told at once, though every seat is taken
    const full = await r.ask('B', 'back'); r.open(); await hold; assert.equal(full.status, 429); assert.match(full.text, /retryAfterSec/); assert.equal(r.held(), 0); }

  { const r = relay(1, { idle: 0.15 });                                 // it never comes back
    await r.ask('A', 'park'); await until(() => r.s.ended.length > 0, 'its conversation ends'); await sleep(LONG); assert.deepEqual([r.s.ended.length, r.held()], [1, 0]); }

  { const r = relay(1);                                                 // closed after lending, and closed while it waits
    await r.ask('A', 'park'); await sleep(LONG); await r.close('A'); assert.equal(r.held(), 0);
    await r.ask('B', 'park'); await sleep(LONG); const hold = r.ask('H', 'hold'); await until(() => r.held() === 1, 'full');
    const back = r.ask('B', 'back'); await until(() => r.queued() === 1, 'waits'); await r.close('B'); r.open(); await hold;
    assert.equal((await back).status, 499); assert.deepEqual([r.held(), r.queued(), r.s.seen.filter(x => x.startsWith('B')).length], [0, 0, 1]); }

  { const r = relay(1, { idle: 0.3 });                                  // still full after its whole wait: told to ask again, and it is before a new body then too
    await r.ask('A', 'park'); await sleep(LONG); const hold = r.ask('H', 'hold'); await until(() => r.held() === 1, 'full');
    const no = await r.ask('A', 'back'); assert.equal(no.status, 429); assert.match(no.text, /retryAfterSec/); const fresh = r.ask('N', 'go', 'hq', false); await until(() => r.queued() === 1, 'a new body waits');
    const again = r.ask('A', 'back'); await until(() => r.queued() === 2, 'and it again'); r.open(); await hold;
    assert.equal((await again).status, 200); await fresh; assert.deepEqual([r.order().at(-2), r.s.rows.find(x => x.capsule === 'A' && x.outcome === 'ok' && x.lent)?.lent, r.held()], ['A', true, 0]); }

  { const r = relay(1);                                                 // the relay drains: a lent body is in the middle of its work
    await r.ask('A', 'park'); await sleep(LONG); r.s.drain = true;
    assert.deepEqual([(await r.ask('A', 'back')).status, (await r.ask('N', 'go')).status], [200, 503]); }

  { const r = relay(1);                                                 // the brain was switched off, or the spot's key no longer opens it: an answer at once, no seat
    await r.ask('A', 'park'); await r.ask('S', 'park', 'spot', false).catch(() => null); await sleep(LONG);
    (r.s.policy.backends.x as { enabled: boolean }).enabled = false;
    assert.equal((await r.ask('A', 'back')).status, 503); (r.s.policy.backends.x as { enabled: boolean }).enabled = true;
    await r.ask('S', 'park', 'spot'); await sleep(LONG); r.s.spot = ['y']; const n = r.s.seen.length;
    assert.notEqual((await r.ask('S', 'back', 'spot')).status, 200); assert.deepEqual([r.s.seen.length, r.held()], [n, 0]); }
  return facts;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-SEAT-LENT-DURING-TOOLS', title: 'A body whose tool runs long lends its relay seat, and gets one back before any new body',
  async run(ctx) {
    try { ctx.recorder.event('relay-seat-lent', await seatLentCases()); return { ok: true }; }
    catch (e) { const said = (e instanceof Error ? e.stack ?? e.message : String(e)).replace(/\s*\n\s*/g, ' '); return simWorldFailure(said, said); }
  },
}];
