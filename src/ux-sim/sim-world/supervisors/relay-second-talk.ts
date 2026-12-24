// RELAY-SECOND-TALK-GETS-NEXT-TURN — one body runs two conversations on its one relay seat. The refused one asked again every ten seconds and
// the first had always taken the seat back by then (12-24: up to 27 refusals in a row). The shipped relay handler and seat table; only the brain is played.
import assert from 'node:assert/strict';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, relayFreeSlots, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import type { LLMMessage } from '../../../llm/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const until = async (ok: () => boolean, why: string) => { for (let i = 0; i < 400; i++) { if (ok()) return; await sleep(5); } assert.fail(why); };

function relay(seats: number, waitSec = 5, tool: { lentMax?: number; processFree?: boolean } = {}) {
  const policy = { ...RELAY_OFF, enabled: true, order: ['x'], fullRetrySec: 1, bodyFullWaitSec: 900, queueWaitSec: waitSec, toolSeatLentMax: tool.lentMax ?? 16,
    backends: { x: { id: 'x', route: 'x', payer: 'x', enabled: true, maxSessions: seats } } } as RelayPolicy;
  const admission = new RelayAdmission(policy), order: string[] = [];
  let live = 0, peak = 0, open!: () => void;
  const gate = new Promise<void>(r => { open = r; });
  const h = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'hq', tailnetPeer: () => '100.64.0.1', refOf: () => ({ ref: 'x', provider: 'x' }), endSession: () => 1, record: () => {},
    provider: () => ({ name: 'x', defaultModel: 'x', processFreeBetweenTurns: tool.processFree ?? true, available: () => true, async *chat() {},
      async *streamChat(messages: LLMMessage[]) {
        const said = String(messages.at(-1)?.content);
        order.push(said.split(' ')[0]!); peak = Math.max(peak, ++live);
        try { if (said.endsWith('hold')) await gate; await sleep(2); if (said.endsWith('tool')) yield { type: 'tool_call' as const, id: 't', name: 't', arguments: {} }; yield { type: 'finish' as const, reason: 'stop' as const }; } finally { live--; }
      } }) } as unknown as Parameters<typeof makeBrainRelayHandler>[0]);
  const ask = async (capsule: string, talk: string, said = 'go', signal?: AbortSignal) => {
    const r = await h.handle(new Request('http://100.64.0.9/v1/brain/relay', { method: 'POST', headers: { authorization: 'Bearer hq' }, signal,
      body: JSON.stringify({ capsule, conversation: talk, backend: 'x', waits: true, messages: [{ role: 'user', content: `${talk} ${said}` }] }) }));
    return { status: r.status, text: await r.text() };
  };
  const waiting = () => admission.snapshot()[0]!.queued;
  return { ask, order, open: () => open(), peak: () => peak, waiting, held: () => admission.snapshot()[0]!.running, free: () => relayFreeSlots(policy, admission.snapshot()) };
}

/** The first conversation works through eight tools in a row, the second asks after its first one: how many answers of the first go before it. */
async function firstAnswersBeforeSecond(tool: { lentMax?: number; processFree?: boolean }): Promise<number> {
  const r = relay(2, 5, tool), said = async (t: string, what: string) => { assert.equal((await r.ask('body', t, what)).status, 200); await sleep(10); };
  await said('one', 'tool');
  const second = (async () => { for (let i = 0; i < 3; i++) await said('two', i < 2 ? 'tool' : 'go'); })();
  await sleep(5);
  for (let i = 0; i < 8; i++) await said('one', i < 7 ? 'tool' : 'go');
  await second;
  assert.deepEqual([r.peak(), r.held(), r.waiting()], [1, 0, 0]);
  return r.order.indexOf('two');
}

/** Three hours at the shipped seat table on a pretended clock: turns of about 20 s with about 5 s between them, and a body that is told «full» asks
 *  again the way the client does. One body has two conversations, the others one each. `before` = the second is refused at once. */
async function threeHours(seats: number, others: number, rule: 'before' | 'now') {
  let clock = 0, seq = 0, salt = 7;
  const policy = { ...RELAY_OFF, enabled: true, order: ['x'], fullRetrySec: 10, queueWaitSec: 100_000, backends: { x: { id: 'x', route: 'x', payer: 'x', enabled: true, maxSessions: seats } } } as RelayPolicy;
  const seatsOf = new RelayAdmission(policy, { now: () => clock * 1000 }), jobs: { at: number; n: number; run: () => void }[] = [];
  const later = (sec: number, run: () => void) => { jobs.push({ at: clock + sec, n: seq++, run }); };
  const about = (sec: number) => { salt = (salt * 48271) % 2147483647; return sec * (0.5 + salt / 2147483647); };
  const turns = new Map<string, number>(), longest = new Map<string, number>();
  const talk = (body: string, id: string) => {
    let since = 0;
    const ask = async (): Promise<void> => {
      const seat = await seatsOf.admit('x', body, undefined, { queue: false, behindOwn: rule === 'now' });
      if (!seat.ok) return later(10 * Math.min(6, 1 + Math.floor((clock - since) / 60)), () => void ask());
      turns.set(id, (turns.get(id) ?? 0) + 1); longest.set(id, Math.max(longest.get(id) ?? 0, clock - since));
      later(about(20), () => { seat.release(); start(5); });
    };
    const start = (sec: number) => later(about(sec), () => { since = clock; void ask(); });
    start(5);
  };
  talk('two', 'first'); talk('two', 'second');
  for (let i = 0; i < others; i++) talk(`other-${i}`, `other-${i}`);
  while (clock < 3 * 3600) { jobs.sort((a, b) => a.at - b.at || a.n - b.n); const j = jobs.shift()!; clock = j.at; j.run(); for (let i = 0; i < 6; i++) await Promise.resolve(); }
  const rest = [...turns].filter(([id]) => id.startsWith('other')).map(([, n]) => n);
  return { twoTalkBody: turns.get('first')! + turns.get('second')!, eachOther: Math.round(rest.reduce((a, b) => a + b, 0) / others), longestWaitSec: Math.round(Math.max(longest.get('first')!, longest.get('second')!)) };
}

async function cases(): Promise<Record<string, unknown>> {
  const facts: Record<string, unknown> = {};
  { const r = relay(4);                                                 // two conversations, five turns each, the first always ready to ask again at once
    const talk = async (t: string) => { const got: number[] = []; for (let i = 0; i < 5; i++) got.push((await r.ask('body', t)).status); return got; };
    const [a, b] = await Promise.all([talk('one'), talk('two')]);
    facts.order = r.order.join(' ');
    assert.ok([...a, ...b].every(s => s === 200), `every turn is served: ${a} | ${b}`);
    for (let i = 2; i < r.order.length; i++) assert.notEqual(r.order[i], r.order[i - 1], `they take turns: ${facts.order}`);
    assert.deepEqual([r.peak(), r.held()], [1, 0]); }                    // the body still holds one seat at most

  { const r = relay(2);                                                 // while one waits for its own seat, another body gets the free one and the free count is right
    const first = r.ask('body', 'one', 'hold'); await until(() => r.held() === 1, 'the first runs');
    const second = r.ask('body', 'two'); await until(() => r.waiting() === 1, 'the second waits');
    assert.equal(r.free(), 1); assert.equal((await r.ask('other', 'else')).status, 200);
    r.open(); assert.deepEqual([(await first).status, (await second).status], [200, 200]); assert.deepEqual(r.order, ['one', 'else', 'two']); }

  { const r = relay(2);                                                 // edge: the waiting one goes away; the first is not held for it
    const gone = new AbortController(), first = r.ask('body', 'one', 'hold'); await until(() => r.held() === 1, 'the first runs');
    const second = r.ask('body', 'two', 'go', gone.signal).catch(() => null); await until(() => r.waiting() === 1, 'the second waits');
    gone.abort(); await second; assert.equal(r.waiting(), 0); r.open(); await first;
    assert.equal((await r.ask('body', 'one')).status, 200); assert.deepEqual([r.order, r.held()], [['one', 'one'], 0]); }

  { const r = relay(2, 0.05);                                           // edge: one very long answer: told to ask again, not left hanging
    const first = r.ask('body', 'one', 'hold'); await until(() => r.held() === 1, 'the first runs');
    const no = await r.ask('body', 'two'); assert.equal(no.status, 409); assert.match(no.text, /capsule-busy/); assert.match(no.text, /"retryForSec":900/);
    r.open(); await first; assert.equal((await r.ask('body', 'two')).status, 200); }

  { const r = relay(1);                                                 // edge: a body with one conversation, and a full relay: as before
    assert.equal((await r.ask('body', 'one')).status, 200); const hold = r.ask('body', 'one', 'hold'); await until(() => r.held() === 1, 'full');
    const full = await r.ask('other', 'new'); assert.equal(full.status, 429); assert.match(full.text, /saturated/); r.open(); await hold; assert.equal(r.held(), 0); }

  { const now = await firstAnswersBeforeSecond({}), before = await firstAnswersBeforeSecond({ lentMax: 0 }), process = await firstAnswersBeforeSecond({ processFree: false });
    facts.answersOfTheFirstBeforeTheSecond = { now, before, brainWithAProcess: process };
    // While the first one's tool runs nothing of it is on HQ: the second gets the seat at once. A brain that keeps a process there keeps its seat.
    assert.deepEqual([now, before, process], [1, 9, 9]); }

  { const r = relay(1);                                                 // edge: every seat taken and another body just asked: the seat is not passed inside the body
    assert.equal((await r.ask('body', 'one', 'tool')).status, 200); assert.equal((await r.ask('other', 'else')).status, 429);
    const second = r.ask('body', 'two'); await until(() => r.waiting() === 1, 'the second waits'); await sleep(20);
    assert.equal((await r.ask('body', 'one')).status, 200); assert.equal((await second).status, 429); assert.equal((await r.ask('other', 'else')).status, 200);
    assert.deepEqual([r.order, r.held()], [['one', 'one', 'else'], 0]); }

  { const free = { before: await threeHours(4, 3, 'before'), now: await threeHours(4, 3, 'now') }, full = { before: await threeHours(4, 8, 'before'), now: await threeHours(4, 8, 'now') };
    facts.free = free; facts.full = full;
    const seen = JSON.stringify({ free, full });
    // A seat for every body: a conversation waits for about one answer of the other, and no other body has a turn less.
    assert.ok(free.now.longestWaitSec <= 30 && free.before.longestWaitSec > 300, `the wait behind its own body: ${seen}`);
    assert.ok(free.now.twoTalkBody > free.before.twoTalkBody && free.now.eachOther >= free.before.eachOther, `free seats: ${seen}`);
    // Every seat taken: the body with two conversations must not pass one seat between them while others ask.
    assert.ok(full.now.eachOther >= full.before.eachOther * 0.97, `other bodies wait for it: ${seen}`); }
  return facts;
}

// Every sealed part drives the public relay handler independently. Provider events are facts,
// not an admission decision; the handler and its real seat table decide who runs.
async function sealedParts(): Promise<void> {
  const nextTurn = async () => {
    const r = relay(1, 0.15);
    const first = r.ask('body', 'one', 'hold');
    await until(() => r.held() === 1, 'first conversation running');
    const refused = r.ask('body', 'two');
    await until(() => r.waiting() === 1, 'second conversation waiting behind own seat');
    const again = r.ask('body', 'one');
    await until(() => r.waiting() === 2, 'first conversation also waiting');
    r.open();
    const statuses = await Promise.all([first, refused, again]);
    return { statuses: statuses.map(x => x.status), order: r.order };
  };
  const gone = async () => {
    const r = relay(1, 0.15), abort = new AbortController();
    const first = r.ask('body', 'one', 'hold');
    await until(() => r.held() === 1, 'first conversation running');
    const refused = r.ask('body', 'two', 'go', abort.signal).catch(() => null);
    await until(() => r.waiting() === 1, 'second conversation waiting behind own seat');
    abort.abort(); await refused; r.open(); await first;
    const next = await r.ask('body', 'one');
    return { status: next.status, order: r.order };
  };
  const single = async () => {
    const r = relay(1, 0.15);
    const first = await r.ask('body', 'one');
    const second = await r.ask('body', 'one');
    return { statuses: [first.status, second.status], order: r.order, held: r.held() };
  };
  const rows = [
    { part: 'C1.1 The conversation refused first gets the next turn', event: nextTurn, expect: { statuses: [200, 200, 200], order: ['one', 'two', 'one'] } },
    { part: 'E1.1 The other conversation is not held for the refused conversation that never comes back', event: gone, expect: { status: 200, order: ['one', 'one'] } },
    { part: 'E2.1 A body with one conversation is served exactly as before', event: single, expect: { statuses: [200, 200], order: ['one', 'one'], held: 0 } },
    { part: 'U1.1 The synthetic conversation refused first gets the next turn', event: nextTurn, expect: { statuses: [200, 200, 200], order: ['one', 'two', 'one'] } },
  ];
  const failures: string[] = [];
  for (const row of rows) {
    try {
      const observed = await row.event();
      if (JSON.stringify(observed) !== JSON.stringify(row.expect)) failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
    } catch (error) {
      failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${String(error).replace(/\s+/g, ' ')}`);
    }
  }
  if (failures.length) throw new Error(failures.join('\u2028'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-SECOND-TALK-GETS-NEXT-TURN', title: 'Two conversations of one body take turns on its one relay seat',
  async run(ctx) {
    try { await sealedParts(); ctx.recorder.event('relay-second-talk', await cases()); return { ok: true }; }
    catch (e) { const said = (e instanceof Error ? e.stack ?? e.message : String(e)).replace(/\s*\n\s*/g, ' '); return simWorldFailure(said, said); }
  },
}];
