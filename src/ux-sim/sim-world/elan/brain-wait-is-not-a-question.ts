// BRAIN-WAIT-IS-NOT-A-QUESTION — 12-25 07:03 KST: one part of the land-repair organ (#55316) was refused a brain three times and the organ raised a decision
// card every 15 s, 42 in 14 minutes. The reason was longer than a card holds, so the card was refused, asked for again at each tick, and the
// line in the log became a card of its own each time.
// Real: the live driver, the organ's tick and state on disk, the decision ledger, the Work board's store and its stamp. Given: the parts that fail.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { raiseOrganHumanDecision } from '../../../kit/elan-organ/live-wiring.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { markBlockedNotified, readOrganState, organStatePath, runOrganTick } from '../../../kit/elan-organ/store.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { askStamper, decisionSurfaces } from '../../../work-canvas/hitl.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** What the part #55316 was told, word for word but for the names of accounts. */
const NO_BRAIN = 'brain supply: no brain supplied for code (fleet-batch@spot-gcp-12241402-f0acf209#1970240 · d9f12fb6-455b-4bf0-8d19-3a870799816c): the coding model — Codex account refused: default — override by OP until 2027-01-05T05:15:28.119Z («no credit of the first account · measured today: 20,401 fewer») — subscription room unknown on this host';
const LONG = `The tests of this part fail. The first one is «a page opens after sign-in». ${'It expected 200 and got 500. '.repeat(12)}`;
const TICK_S = 15;

interface Given { reason(n: number): string; ledger?: 'busy'; ticks?: number }
async function organ(root: string, g: Given) {
  mkdirSync(root, { recursive: true });
  const shipped = loadOrgans().find(o => o.spec?.id === 'land-repair')!.spec!, spec = { ...shipped, form: { ...shipped.form, unitsAtLeast: 1 } };
  let now = Date.UTC(2026, 11, 24, 22, 4); const starts: number[] = [];
  const clock = () => new Date(now);
  const ledger = new DecisionLedger({ stateDir: join(root, 'state'), now: clock, resolveVersion: () => ({ released: '0.4.27', dev: null, codename: null }), pointToBus: () => undefined });
  const board = createOrganEventStore({ dir: join(root, 'organs'), policy: workCanvasPolicy(), ledger: createArtifactsLedger(join(root, 'artifacts'), workCanvasPolicy()), now: clock, stampAsk: askStamper({ ledger, now: clock }) });
  const deps: LiveOrganDeps = {
    door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() {} },
    async start() { starts.push(now); const n = starts.length; return { elan: `e${n}`, done: Promise.resolve({ verdict: 'failed', reason: g.reason(n), artifacts: [] }) }; },
    brainOf: () => ({ route: 'sim', family: 'sim', channel: 'native', model: 'sim' }) as ElanBrain,
    tick: (facts, at, d) => runOrganTick(spec, root, facts, at, d),
    recoverState: () => readOrganState(root, spec.id),
    markBlockedNotified: (gen, unit, decision) => markBlockedNotified(root, spec.id, gen, unit, decision),
    human: { ask(q) { if (g.ledger === 'busy') return { refused: 'the ledger is busy' }; try { return { id: raiseOrganHumanDecision(ledger, q, 'sim').entry.id, options: [] }; } catch (e) { return { refused: (e as Error).message }; } }, answer: () => null },
    emit(e) { board.append(spec.id, [e as unknown as Record<string, unknown>]); }, now: clock, sleep: async () => { now += TICK_S * 1000; },
  };
  const run = () => driveLiveOrgan({ spec, units: [{ id: '55316', goal: 'repair #55316' }], maxTicks: g.ticks ?? 400, tickEveryMs: TICK_S * 1000 }, deps);
  const seen = (events: readonly { type: string }[]) => ({ asked: events.filter(e => e.type === 'human.needed').length, cards: ledger.list({ status: 'all' }), starts: starts.length,
    gapMin: starts.length > 1 ? Math.min(...starts.slice(1).map((t, i) => (t - starts[i]!) / 60_000)) : 0, over: readOrganState(root, spec.id)?.phase !== 'active' });
  return { spec, run, seen, ledger, board, clock };
}

export async function wrong(root: string): Promise<string[]> {
  const out: string[] = []; const say = (ok: boolean, what: string, got: unknown) => { if (!ok) out.push(`${what}: ${JSON.stringify(got).slice(0, 400)}`); };
  const waits = await organ(join(root, 'waits'), { reason: () => NO_BRAIN }), w = waits.seen((await waits.run()).events);
  say(w.asked === 0 && w.cards.length === 0, 'a part without a brain asks nobody', w);
  say(w.starts > 3 && w.gapMin >= 10, 'it is tried again after ten minutes, more than three times', w);
  say(w.over, 'the organ ends with its own runs and time', w);

  const back = await organ(join(root, 'back'), { reason: n => n <= 4 ? NO_BRAIN : 'gate red' }), b = back.seen((await back.run()).events);
  say(b.starts === 6 && b.cards.length === 1, 'waiting for a brain is no failure of the part: its own failures count from the first', b);

  const long = await organ(join(root, 'long'), { reason: () => LONG }), l = long.seen((await long.run()).events);
  say(l.asked === 1 && l.cards.length === 1 && !!l.cards[0]!.refs?.some(r => r.startsWith('organ-human:')), 'a long reason is one card, also on the Work board', l);
  say(l.cards.every(c => !decisionSurfaces(c).telegram), "an organ's own trouble rings no phone", l.cards.map(c => c.refs));

  const busy = await organ(join(root, 'busy'), { reason: () => 'gate red', ledger: 'busy', ticks: 40 }), y = busy.seen((await busy.run()).events);
  say(y.asked === 1 && y.cards.length === 1, 'a card that cannot be written is told once', y);

  const old = await organ(join(root, 'old'), { reason: () => NO_BRAIN, ticks: 3 }); await old.run();
  const state = readOrganState(join(root, 'old'), old.spec.id)!; state.units['55316']!.retry = { failures: 3, reason: NO_BRAIN, nextAt: old.clock().toISOString(), blocked: true };
  writeFileSync(organStatePath(join(root, 'old'), old.spec.id), JSON.stringify(state)); const o = old.seen((await old.run()).events);
  say(o.asked === 0 && o.cards.length === 0 && o.starts >= 2, 'a part stopped by the version before goes on', o);

  const ask = { type: 'human.needed', gen: 7, node: 'booth', ask: 'Which wall gets the logo?' }, desk = await organ(join(root, 'desk'), { reason: () => '' });
  desk.board.append('fair', [ask]); desk.board.append('fair', [ask]);
  const first = desk.ledger.list({ status: 'open' }); say(first.length === 1, 'the same open question is one card', first.map(c => c.id));
  desk.board.append('fair', [{ ...ask, node: 'poster' }]); say(desk.ledger.list({ status: 'open' }).length === 2, 'the same words about another part are another card', 0);
  desk.ledger.withdraw(first[0]!.id, 'sim'); desk.board.append('fair', [ask]);
  say(desk.ledger.list({ status: 'open' }).length === 2, 'asked again after its answer it is a new card', desk.ledger.list({ status: 'open' }).map(c => c.id));
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'BRAIN-WAIT-IS-NOT-A-QUESTION', title: 'A part without a brain waits and raises no decision card', async run(ctx) {
  const bad = await wrong(join(ctx.universeRoot, 'brain-wait')); ctx.recorder.event('brain-wait-is-not-a-question', { ok: !bad.length });
  return bad.length ? simWorldFailure('a card was raised where nobody has to decide, or one was missing', bad.join('\n')) : { ok: true };
} }];
