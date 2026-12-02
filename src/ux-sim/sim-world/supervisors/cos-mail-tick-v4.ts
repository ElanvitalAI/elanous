// SIM-WORLD supervisors · COS-MAIL-TICK-V4 (LOOP-AGENT-V4 · 대표 12-01 «루프 에이전트 v4 계속 · COS 도 v4»): the COS mail tick's ten
// edges (내부 문서 `LOOP-AGENT-V4` §5 fitted to the mail tick). The main tick = classify ⊕ route only, inside tick_budget_sec;
// a heavy call (steward tick · Jev · upper model) starts only with heavy_floor_sec left and is raced against what is left; new items
// past items_per_tick_max wait for the next tick; old info is consumed without a card. Each scene runs the real kind
// (createMailQueueBody ⊕ the live doors on a universe-local ledger) through supervisorTick, with a scenario clock the heavy stubs
// advance (no real waiting). Expected numbers are independent literals.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { MsgStore, type Message, type MessageEnvelope } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000; // not-policy: scenario clock unit
const SEC = 1_000; // not-policy: scenario clock unit
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];
const never = <T>(): Promise<T> => new Promise<T>(() => { /* a heavy call that never answers */ });

interface Heavy { stewardSec?: number; stewardHang?: boolean; jevSec?: number; jevHang?: boolean; recommendSec?: number; postFails?: (m: { kind: string }) => boolean; queueNull?: boolean }

function world(ctx: SimWorldScenarioContext, tag: string, seed: number, heavy: Heavy = {}) {
  const card = loadCard('steward-mail');
  const root = join(ctx.universeRoot, `cos-v4-${tag}-${seed}`);
  const stateRoot = join(root, 'state');
  const storePath = join(root, 'msg', 'messages.db');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = new MsgStore(storePath);
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'HAND-40', 'HAND-41'] }] });
  const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  let clk = 0;
  const h = { jevCalls: 0, stewardCalls: 0, recommendCalls: 0, jevIds: [] as number[], fail: heavy.postFails ?? null };
  const after = <T>(sec: number | undefined, v: T): Promise<T> => { clk += (sec ?? 0) * SEC; return Promise.resolve(v); };
  const deps: MailQueueDeps = {
    ...live,
    clock: () => clk,
    // a macrotask later the clock has moved by `ms` — any heavy call that answered at once wins the race
    wait: (ms: number) => new Promise<void>(res => { setTimeout(() => { clk += ms; res(); }, 0); }),
    jev: async (it) => { h.jevCalls += 1; h.jevIds.push(it.id); return heavy.jevHang ? never() : after(heavy.jevSec, { word: 'decision', p: 0.9 }); },
    stewardTick: async () => { h.stewardCalls += 1; return heavy.stewardHang ? never() : after(heavy.stewardSec, 'sorting tick (sim)'); },
    recommend: async () => { h.recommendCalls += 1; return after(heavy.recommendSec, null); },
    post: (m) => (h.fail?.(m) ? null : live.post(m)),
    ...(heavy.queueNull ? { queue: () => null, depth: () => null, readError: () => 'store locked (sim)' } : {}),
  };
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} };
  const T0 = Date.now() + 2_000; // 출처: 내부 문서 `CONDUCTOR` (clock offset past synchronous post timestamps)
  const fresh = () => createMailQueueBody({ stateRoot, card }, deps);
  let body = fresh();
  const used: number[] = [];
  const tick = async (min: number, b = body): Promise<TickReport> => {
    clk = (T0 + min * MIN);
    const start = clk;
    const r = (await supervisorTick(card, b, ports, new Date(T0 + min * MIN))).report;
    used.push((clk - start) / SEC);
    return r;
  };
  const post = (m: MessageEnvelope) => store.post(m, { dedupe: false }).id;
  const all = (): Message[] => store.list('OP', 0, 1000, { includeAcked: true });
  const opQueue = () => store.list('OP', store.getCursor('OP'), 1000);
  const cosCards = () => all().filter(m => m.from === 'COS');
  const refsOf = (m: Message) => (m.refs ?? []).filter(r => r.startsWith('msg:')).map(r => Number(r.slice(4)));
  const mq = (): { kpi: Record<string, unknown>; budget: { limitSec: number; usedSec: number; deferred: number }; consumed: number; jev: { calls: number } } =>
    JSON.parse(readFileSync(join(agentHome(stateRoot, card.id), 'mail-queue.json'), 'utf8'));
  const stateOf = () => JSON.parse(readFileSync(join(agentHome(stateRoot, card.id), 'mail-queue-state.json'), 'utf8')) as { handled: Record<string, unknown>; held: Record<string, unknown> };
  return { store, card, stateRoot, h, tick, post, all, opQueue, cosCards, refsOf, mq, stateOf, used, restart: () => { body = fresh(); return body; }, fresh };
}
type W = ReturnType<typeof world>;
const infos = (w: W, n: number, s: number, kind = 'status') => Array.from({ length: n }, (_, i) => w.post({ from: 'HAND-41', to: 'OP', kind, intent: 'info', body: `s${s} 진행 보고 ${i}` }));
const asks = (w: W, n: number, s: number) => Array.from({ length: n }, (_, i) => w.post({ from: 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', body: `s${s} 결정 필요 ${i}` }));
const overBudget = (w: W): string | null => (w.used.some(u => u > 90) ? `used ${JSON.stringify(w.used)}` : null); // 90 = tick_budget_sec (literal)

async function scene(ctx: SimWorldScenarioContext, id: string, run: (w: W, seed: number) => Promise<string | null>, heavy: Heavy = {}): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) {
    const w = world(ctx, id, seed, heavy);
    try {
      const bad = await run(w, seed);
      if (bad) return fail(id, `seed ${seed}: ${bad}`);
      const over = overBudget(w);
      if (over) return fail(`${id}-budget`, `seed ${seed}: ${over}`);
      ctx.recorder.event(`sup:cos-mail-tick-v4:${id}`, { seed, used: w.used, jev: w.h.jevCalls });
    } finally { w.store.close(); }
  }
  return { ok: true };
}

/** every source id is referenced by at most one COS card · returns the doubles */
const doubles = (w: W): number[] => { const n = new Map<number, number>(); for (const c of w.cosCards()) for (const i of w.refsOf(c)) n.set(i, (n.get(i) ?? 0) + 1); return [...n].filter(([, k]) => k > 1).map(([i]) => i); };

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'COS-V4-E1', title: 'COS v4 E1: the tick dies mid-act (card write throws) → a restarted body handles every mail once', run: ctx => scene(ctx, 'E1', async (w, s) => {
    const ids = infos(w, 30, s);
    let crash = true;
    w.h.fail = () => { if (crash) throw new Error('crash (sim)'); return false; };
    try { await w.tick(0); } catch { /* the process died */ }
    crash = false; w.restart();
    await w.tick(5);
    const left = w.opQueue().filter(m => ids.includes(m.id)).length;
    if (left !== 0) return `left ${left}`;
    if (doubles(w).length) return `doubles ${doubles(w).length}`;
    const cards = w.cosCards().length;
    return cards === 1 ? null : `cards ${cards}`;
  }) },
  { id: 'COS-V4-E2', title: 'COS v4 E2: steward tick and Jev never answer → each tick ends inside the budget · the work waits', run: ctx => scene(ctx, 'E2', async (w, s) => {
    asks(w, 12, s);
    await w.tick(0);
    const calls = (): string => `steward ${w.h.stewardCalls} jev ${w.h.jevCalls} deferred ${w.mq().budget.deferred}`;
    if (calls() !== 'steward 1 jev 0 deferred 12') return `t0 ${calls()}`;
    await w.tick(5);
    if (calls() !== 'steward 1 jev 1 deferred 11') return `t5 ${calls()}`;
    return null;
  }, { stewardHang: true, jevHang: true }) },
  { id: 'COS-V4-E3', title: 'COS v4 E3: two instances tick the same queue at the same minute → one card · every mail once', run: ctx => scene(ctx, 'E3', async (w, s) => {
    const ids = infos(w, 20, s);
    const other = w.fresh();
    await w.tick(0);
    await w.tick(0, other);
    if (w.opQueue().some(m => ids.includes(m.id))) return 'unhandled left';
    if (doubles(w).length) return `doubles ${doubles(w).length}`;
    return w.cosCards().length === 1 ? null : `cards ${w.cosCards().length}`;
  }) },
  { id: 'COS-V4-E4', title: 'COS v4 E4: a deferred mail the seat acked meanwhile is dropped — never carded', run: ctx => scene(ctx, 'E4', async (w, s) => {
    const ids = infos(w, 50, s);
    await w.tick(0);
    if (w.mq().budget.deferred !== 10) return `t0 deferred ${w.mq().budget.deferred}`;
    const late = ids.slice(-10); const acked = late.slice(0, 5);
    for (const i of acked) w.store.ackMessage('OP', i);
    await w.tick(5); await w.tick(60); // the news card is hourly (fold_guarantee_min 60 · COS-LOOP-V4)
    const carded = new Set(w.cosCards().flatMap(c => w.refsOf(c)));
    if (acked.some(i => carded.has(i))) return 'acked mail carded';
    if (late.slice(5).some(i => !carded.has(i))) return 'deferred mail not carded';
    return w.opQueue().some(m => ids.includes(m.id)) ? 'unhandled left' : null;
  }) },
  { id: 'COS-V4-E5', title: 'COS v4 E5: flood 200 → 40 per tick · the rest next tick · wait age climbs, then 0 once drained', run: ctx => scene(ctx, 'E5', async (w, s) => {
    const ids = infos(w, 200, s);
    const deferred: number[] = []; const ages: number[] = [];
    for (const m of [0, 5, 10, 15, 20]) { await w.tick(m); deferred.push(w.mq().budget.deferred); ages.push(Number(w.mq().kpi.queueOldestAgeMin)); }
    if (JSON.stringify(deferred) !== JSON.stringify([160, 120, 80, 40, 0])) return `deferred ${JSON.stringify(deferred)}`;
    if (!(ages[1]! > ages[0]! && ages[2]! > ages[1]! && ages[3]! > ages[2]! && ages[3]! >= 15 && ages[4] === 0)) return `ages ${JSON.stringify(ages)}`;
    await w.tick(60); // the hourly news card carries what waited (held — never re-triaged)
    if (w.opQueue().some(m => ids.includes(m.id))) return 'unhandled left';
    return doubles(w).length ? `doubles ${doubles(w).length}` : null;
  }) },
  { id: 'COS-V4-E6', title: 'COS v4 E6: the mail store cannot be read → unreadable fact · depth unknown · no card · tick inside budget', run: ctx => scene(ctx, 'E6', async (w, s) => {
    infos(w, 5, s);
    const r = await w.tick(0);
    if (w.mq().kpi.opQueueDepth !== null) return `depth ${String(w.mq().kpi.opQueueDepth)}`;
    if (w.cosCards().length !== 0) return `cards ${w.cosCards().length}`;
    return r.failed.length ? `failed ${JSON.stringify(r.failed)}` : null;
  }, { queueNull: true }) },
  { id: 'COS-V4-E7', title: 'COS v4 E7: the news card write fails, the decision card goes → the news waits one tick, then one card', run: ctx => scene(ctx, 'E7', async (w, s) => {
    const news = infos(w, 6, s); const dec = asks(w, 4, s);
    let down = true;
    w.h.fail = m => down && m.kind === 'info';
    await w.tick(0);
    const briefs = w.cosCards().filter(c => (c.refs ?? []).includes('steward-mail:brief'));
    if (briefs.length !== 1 || dec.some(i => !w.refsOf(briefs[0]!).includes(i))) return `t0 briefs ${briefs.length}`;
    if (w.cosCards().some(c => (c.refs ?? []).includes('steward-mail:card'))) return 't0 news carded while the door is down';
    down = false;
    await w.tick(5);
    const cards = w.cosCards().filter(c => (c.refs ?? []).includes('steward-mail:card'));
    if (cards.length !== 1 || news.some(i => !w.refsOf(cards[0]!).includes(i))) return `t5 cards ${cards.length}`;
    return doubles(w).length ? `doubles ${doubles(w).length}` : null;
  }) },
  { id: 'COS-V4-E8', title: 'COS v4 E8: Jev takes 20 s · 10 ticks → 4 Jev per tick · each mail asked once', run: ctx => scene(ctx, 'E8', async (w, s) => {
    asks(w, 40, s);
    const per: number[] = [];
    for (let k = 0; k < 10; k++) { const before = w.h.jevCalls; await w.tick(k * 5); per.push(w.h.jevCalls - before); }
    if (JSON.stringify(per) !== JSON.stringify([4, 4, 4, 4, 4, 4, 4, 4, 4, 4])) return `per tick ${JSON.stringify(per)}`;
    return new Set(w.h.jevIds).size === 40 ? null : `distinct ${new Set(w.h.jevIds).size}`;
  }, { jevSec: 20 }) },
  { id: 'COS-V4-E9', title: 'COS v4 E9: an hour of mixed mail (old info consumed) → no tmp file · held ⊆ queue · state bounded', run: ctx => scene(ctx, 'E9', async (w, s) => {
    const old = infos(w, 8, s, 'info');
    for (let k = 0; k <= 12; k++) { infos(w, 5, s * 100 + k); if (k % 3 === 0) asks(w, 2, s * 100 + k); await w.tick(125 + k * 5); }
    const home = agentHome(w.stateRoot, w.card.id);
    if (readdirSync(home).some(f => f.endsWith('.tmp'))) return 'tmp file left';
    const q = new Set(w.opQueue().map(m => String(m.id)));
    const st = w.stateOf();
    if (Object.keys(st.held).some(k => !q.has(k))) return 'held row outside the queue';
    const consumed = old.filter(i => !w.opQueue().some(m => m.id === i) && !w.cosCards().some(c => w.refsOf(c).includes(i))).length;
    if (consumed !== 8) return `old info consumed ${consumed}`;
    if (!existsSync(join(home, 'mail-queue-state.json'))) return 'no state';
    return readFileSync(join(home, 'mail-queue-state.json'), 'utf8').length < 200_000 ? null : 'state over 200 kB';
  }) },
  { id: 'COS-V4-E10', title: 'COS v4 E10: every heavy call slow (steward 30 s · Jev 20 s · model 30 s) · 60 mails → tick ≤ 90 s · the rest next tick', run: ctx => scene(ctx, 'E10', async (w, s) => {
    asks(w, 30, s); infos(w, 30, s);
    await w.tick(0);
    const a = w.mq();
    if (a.budget.deferred < 1) return `deferred ${a.budget.deferred}`;
    await w.tick(5);
    return w.used.length === 2 && w.used.every(u => u <= 90) ? null : `used ${JSON.stringify(w.used)}`;
  }, { stewardSec: 30, jevSec: 20, recommendSec: 30 }) },
];
