// SLOW-ACCOUNT-GETS-FEWER. 12-29: one of four codex accounts answered in 12-25 s on average where the others took 7, in waves, and a conversation
// stays where it starts. The shipped relay handler, admission and account choice run here; the logins, the clock and the vendor's speed are stand-ins.
// Observation: the relay's record says why an account was chosen. Decision: codex-accounts.ts. Recovery: old answers drop out of the window.
import { fileURLToPath } from 'node:url';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RelayCodexAccounts, accountMark, onCodexAccount } from '../../../llm/brain-relay/codex-accounts.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { LLMProvider } from '../../../llm/types.js';
import { currentCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import type { SimWorldScenario } from '../types.js';

const NAMES = ['north', 'east', 'south', 'west'];

export function world() {
  const { policy, errors } = loadRelayPolicy(fileURLToPath(new URL('../../../../graphs/policies/llm/mix.yaml', import.meta.url)));
  if (errors.length) throw new Error(errors.join(' · '));
  let clock = 1_000_000, talks = 0;
  const w = { windowMs: policy.codexSpeedWindowMs, seconds: Object.fromEntries(NAMES.map(n => [n, 1])) as Record<string, number>, tokens: 300,
    use: Object.fromEntries(NAMES.map(n => [n, 10])) as Record<string, number>, audit: [] as RelayAuditRow[] };
  const model: LLMProvider = { name: 'openai-codex', defaultModel: 'm', available: () => true, async *chat() { /* streamChat only */ },
    async *streamChat(_messages, opts) {
      await Promise.resolve();
      const account = currentCodexAccountOverride() ?? 'none';
      clock += w.seconds[account]! * 1000; opts?.onAccount?.(account); opts?.onUsage?.({ inputTokens: 10, outputTokens: w.tokens });
      yield { type: 'text', delta: account }; yield { type: 'finish', reason: 'stop' };
    } };
  const chooser = new RelayCodexAccounts({ accounts: () => Object.entries(w.use).map(([name, usedPercent]) => ({ name, usedPercent, capPercent: 95, mayPay: false })),
    holdPercent: () => 97, liveMs: () => 24 * 3_600_000, speedWindowMs: () => w.windowMs, now: () => clock });
  const hq = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy, { now: () => clock }), now: () => clock, token: () => 'k', tailnetPeer: () => '100.64.0.7',
    refOf: () => ({ ref: 'm', provider: 'openai-codex' }), provider: (_r, _p, account) => onCodexAccount(model, account!),
    account: (_p, conversation) => chooser.pick(conversation), accountFull: (a, until) => chooser.full(a, until),
    accountTurn: a => chooser.begin(a), accountCrowded: (a, rest, keep) => chooser.tooManyAtOnce(a, rest, keep), endSession: () => 0, record: r => { w.audit.push(r); } });
  /** one turn of this body · the account that answered */
  const turn = async (member: string): Promise<string> => {
    const r = await hq.handle(new Request(`http://hq${BRAIN_RELAY_PATH}`, { method: 'POST', headers: { authorization: 'Bearer k' },
      body: JSON.stringify({ capsule: member, conversation: 'c', backend: 'codex', waits: true, messages: [{ role: 'user', content: 'x' }] }) }));
    const frames = (await r.text()).trim().split('\n').map(l => JSON.parse(l) as { event?: { type: string; delta?: string } });
    return frames.find(f => f.event?.type === 'text')?.event?.delta ?? 'nothing';
  };
  /** so many new conversations · how many each account got */
  const start = async (n: number): Promise<Record<string, number>> => {
    const got: Record<string, number> = Object.fromEntries(Object.keys(w.use).map(a => [a, 0]));
    for (let i = 0; i < n; i++) { const a = await turn(`b${talks++}`); got[a] = (got[a] ?? 0) + 1; }
    return got;
  };
  return Object.assign(w, { turn, start, later: (min: number) => { clock += min * 60_000; } });
}

type World = ReturnType<typeof world>;
const even = { north: 10, east: 10, south: 10, west: 10 };
/** 40 conversations, about ten on each account, so every account has numbers; west answers in this many seconds */
const measured = async (w: World, west: number) => { w.seconds.west = west; return w.start(40); };
const CASES: Record<string, { title: string; run(w: World): Promise<unknown>; want: unknown }> = {
  'NO-NUMBERS-IS-NORMAL': { title: 'Accounts without numbers share new conversations evenly', want: even, run: w => w.start(40) },
  'SLOW-GETS-FEWER': { title: 'The slow account gets fewer new conversations and the quick ones stay even', want: { fewer: true, others: true },
    async run(w) { await measured(w, 2); const g = await w.start(120); return { fewer: g.west! < 20 && g.west! > 5, others: Math.max(g.north!, g.east!, g.south!) - Math.min(g.north!, g.east!, g.south!) <= 1 }; } },
  'KEEPS-HALF-OF-ITS-SHARE': { title: 'A very slow account still holds half of its even share', want: { atLeastHalf: true, notMore: true },
    async run(w) { w.windowMs = 24 * 3_600_000; const first = await measured(w, 20), g = await w.start(200), has = first.west! + g.west!, half = 240 / 4 / 2; return { atLeastHalf: has >= half, notMore: has <= half + 1 }; } },
  'WAVE-IS-OVER': { title: 'When the slow answers are older than the window the account is normal again and catches up', want: { fewerAtFirst: true, all: [20, 20, 20, 20] },
    async run(w) { const first = await measured(w, 5); w.later(16); w.seconds.west = 1; const g = await w.start(40); return { fewerAtFirst: first.west! < 10, all: NAMES.map(n => first[n]! + g[n]!) }; } },
  'NEW-ACCOUNT-IS-NORMAL': { title: 'An account that joins without numbers gets as much as a quick one', want: { joined: true, slowFewer: true },
    async run(w) { await measured(w, 3); w.use.fresh = 10; w.seconds.fresh = 1; const g = await w.start(60); return { joined: g.fresh! >= g.north!, slowFewer: g.west! < g.north! }; } },
  'LONG-ANSWERS-DO-NOT-COUNT': { title: 'Long answers say nothing about an account', want: even,
    async run(w) { w.tokens = 5000; await measured(w, 5); w.tokens = 300; w.seconds.west = 1; return w.start(40); } },
  'OFF-IS-THE-OLD-WAY': { title: 'With the value 0 speed is not looked at', want: even, async run(w) { w.windowMs = 0; await measured(w, 5); return w.start(40); } },
  'NOBODY-MOVES': { title: 'A conversation that runs on the slow account stays there', want: true,
    async run(w) { w.seconds.west = 5; const on: string[] = []; for (let i = 0; i < 40; i++) on.push(await w.turn(`m${i}`)); await w.start(20); for (let i = 0; i < 40; i++) if (await w.turn(`m${i}`) !== on[i]) return `m${i} moved`; return true; } },
  'SAYS-WHY': { title: 'The record names the reason once per conversation, by short ids only', want: { once: true, slow: true, names: [] },
    async run(w) {
      await measured(w, 5); w.audit.length = 0; await w.turn('n1'); await w.turn('n1'); const all = JSON.stringify(w.audit), [first, second] = w.audit;
      return { once: !!first?.accountWhy?.startsWith(accountMark((NAMES.find(n => accountMark(n) === first.account)) ?? '')) && second?.accountWhy === undefined,
        slow: /answers in 1 s, the quickest in 1 s/.test(first?.accountWhy ?? ''), names: NAMES.filter(n => all.includes(n)) };
    } },
};

export const simWorldScenarios: SimWorldScenario[] = Object.entries(CASES).map(([id, c]) => ({ id: `SLOW-ACCOUNT-${id}`, title: c.title,
  async run(ctx) {
    const got = await c.run(world());
    ctx.recorder.event('slow-account', { id, got: JSON.stringify(got) });
    return JSON.stringify(got) === JSON.stringify(c.want) ? { ok: true } : { ok: false, reason: 'account-choice', diff: `got ${JSON.stringify(got)} · wanted ${JSON.stringify(c.want)}` };
  } }));
