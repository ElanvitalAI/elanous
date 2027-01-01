// SHORT-LIMIT-SHUTS-NO-ACCOUNT. 12-25 11:01-11:23: the fourth codex account, at 2 % of its week, answered «rate limit exceeded» 13 times. Each
// answer shut it for five minutes, and 480 turns of the conversations that stay on it were refused. The shipped relay handler, admission and
// account choice run here; the logins, the clock and the vendor (which takes only so many turns at once) are stand-ins.
// Observation: the refusal names the number. Decision: codex-accounts.ts. Recovery: the asker comes back by itself; the number ends.
import { fileURLToPath } from 'node:url';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RelayCodexAccounts, onCodexAccount } from '../../../llm/brain-relay/codex-accounts.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import type { LLMMessage, LLMProvider } from '../../../llm/types.js';
import { currentCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import type { SimWorldScenario } from '../types.js';

/** The vendor's words of 12-25. */
const TOO_MANY = 'Codex API 429: {"detail":"Rate limit exceeded","error":{"code":"route_rate_limit_exceeded","message":"Rate limit exceeded"}}';
const USED_UP = 'Codex API 429: {"error":{"type":"usage_limit_reached","message":"The usage limit has been reached"}}';

export function world() {
  const { policy, errors } = loadRelayPolicy(fileURLToPath(new URL('../../../../graphs/policies/llm/mix.yaml', import.meta.url)));
  if (errors.length) throw new Error(errors.join(' · '));
  const seats = { ...policy, backends: Object.fromEntries(Object.entries(policy.backends).map(([id, b]) => [id, { ...b, maxSessions: 9 }])) };
  const vendor = { most: 2, words: TOO_MANY, asked: 0, heard: [] as string[], now: {} as Record<string, number> };
  const use: Record<string, number> = { slow: 2 }, lost = new Set<string>();
  let clock = 1_000_000, open: (() => void)[] = [];
  const model: LLMProvider = { name: 'openai-codex', defaultModel: 'm', available: () => true, async *chat() { /* streamChat only */ },
    async *streamChat(messages) {
      const account = currentCodexAccountOverride() ?? 'none'; vendor.asked++;
      vendor.heard.push(`${account}: ${messages.map(m => `${m.codexReasoningItems ? 'sealed+' : ''}${String(m.content)}`).join(' ')}`);
      if (account === 'slow' && (vendor.now[account] ?? 0) >= vendor.most) throw Object.assign(new Error(vendor.words), { status: 429 });
      vendor.now[account] = (vendor.now[account] ?? 0) + 1;
      await new Promise<void>(ok => { open.push(ok); });
      vendor.now[account]!--;
      yield { type: 'text', delta: account }; yield { type: 'finish', reason: 'stop' };
    } };
  const chooser = new RelayCodexAccounts({ accounts: () => Object.entries(use).map(([name, usedPercent]) => ({ name, usedPercent, capPercent: 95, mayPay: false, ...(lost.has(name) ? { unhealthy: true } : {}) })),
    holdPercent: () => 97, liveMs: () => 1_200_000, now: () => clock });
  const hq = makeBrainRelayHandler({ policy: () => seats, admission: new RelayAdmission(seats, { now: () => clock }), now: () => clock, token: () => 'k', tailnetPeer: () => '100.64.0.7',
    refOf: () => ({ ref: 'm', provider: 'openai-codex' }), provider: (_r, _p, account) => onCodexAccount(model, account!),
    account: (_p, conversation) => chooser.pick(conversation), accountFull: (a, until) => chooser.full(a, until),
    accountTurn: a => chooser.begin(a), accountCrowded: (a, rest, keep) => chooser.tooManyAtOnce(a, rest, keep), endSession: () => 0, record() {} });
  const said: Record<string, LLMMessage[]> = {};   // what a member sends · absent = one word
  const one = async (member: string): Promise<string> => {
    const r = await hq.handle(new Request(`http://hq${BRAIN_RELAY_PATH}`, { method: 'POST', headers: { authorization: 'Bearer k' },
      body: JSON.stringify({ capsule: member, conversation: 'c', backend: 'codex', waits: true, messages: said[member] ?? [{ role: 'user', content: 'x' }] }) }));
    const text = await r.text();
    if (r.status !== 200) { const e = (JSON.parse(text) as { error: { code: string; retryAfterSec?: number } }).error; return e.retryAfterSec ? 'come back' : e.code; }
    const frames = text.trim().split('\n').map(l => JSON.parse(l) as { event?: { type: string; delta?: string }; error?: { code: string } });
    return frames.find(f => f.error)?.error?.code ?? frames.find(f => f.event?.type === 'text')?.event?.delta ?? 'nothing';
  };
  /** these members ask at the same time; the vendor answers when all have asked */
  const together = async (...members: string[]): Promise<string[]> => {
    const all = members.map(one);
    for (let i = 0; i < 40; i++) await Promise.resolve();
    await new Promise(ok => setTimeout(ok, 5));
    const waiting = open; open = []; for (const ok of waiting) ok();
    return Promise.all(all);
  };
  return { policy, vendor, use, lost, said, together, later: (sec: number) => { clock += sec * 1000; } };
}

type World = ReturnType<typeof world>;
const CASES: Record<string, { title: string; run(w: World): Promise<unknown>; want: unknown }> = {
  'RESTS-SECONDS': { title: 'An account that answers «too many at once» works again seconds later, with one turn fewer at once', want: [['slow', 'slow', 'limit'], ['come back'], 3, true, ['slow', 'slow', 'come back'], 5],
    async run(w) {
      const first = await w.together('a', 'b', 'c'), atOnce = await w.together('c'), asked = w.vendor.asked;   // the ask right after it does not reach the vendor
      // Ten seconds is the upper bound for the promised short rest, not merely whatever the policy happens to say.
      const withinSeconds = w.policy.fullRetrySec > 0 && w.policy.fullRetrySec <= 10;
      w.later(w.policy.fullRetrySec); return [first, atOnce, asked, withinSeconds, await w.together('a', 'b', 'c'), w.vendor.asked];
    } },
  'NEW-ONE-GOES-ELSEWHERE': { title: 'While it rests a new conversation takes another account, and the refused one goes there too and stays there', want: [['slow', 'slow', 'limit'], ['other'], ['other'], ['other', 'slow'], true, true],
    async run(w) {
      const first = await w.together('a', 'b', 'c'); w.use.other = 60; const fresh = await w.together('d'), moved = await w.together('c');
      w.later(w.policy.cooldownSec); const stayed = await w.together('c', 'a');
      // Exercise both row promises in independent worlds as part of this named scene.
      const rests = CASES['RESTS-SECONDS']!, usedUp = CASES['USED-UP-STILL-SHUTS']!;
      const restResult = await rests.run(world()), usedUpResult = await usedUp.run(world());
      return [first, fresh, moved, stayed, JSON.stringify(restResult) === JSON.stringify(rests.want), JSON.stringify(usedUpResult) === JSON.stringify(usedUp.want)];
    } },
  'NUMBER-ENDS': { title: 'The lower number ends with the time an account was shut before', want: [['slow', 'slow', 'limit'], ['slow', 'slow', 'slow']],
    async run(w) { const first = await w.together('a', 'b', 'c'); w.vendor.most = 9; w.later(w.policy.cooldownSec); return [first, await w.together('a', 'b', 'c')]; } },
  'USED-UP-STILL-SHUTS': { title: 'A used-up window still shuts its account for the whole time', want: [['slow', 'slow', 'limit'], ['come back'], true, ['come back'], ['slow'], ['slow']],
    async run(w) {
      w.vendor.words = USED_UP; const first = await w.together('a', 'b', 'c');
      w.later(w.policy.fullRetrySec); const soon = await w.together('a');
      // Probe one millisecond before the original cooldown boundary, then at it.
      const hasBoundary = w.policy.cooldownSec > w.policy.fullRetrySec + 0.001;
      if (hasBoundary) w.later(w.policy.cooldownSec - w.policy.fullRetrySec - 0.001);
      const beforeEnd = await w.together('a');
      if (hasBoundary) w.later(0.001);
      const atEnd = await w.together('a');
      // Preserve the original check at retry + cooldown too.
      w.later(w.policy.fullRetrySec); return [first, soon, hasBoundary, beforeEnd, atEnd, await w.together('a')];
    } },
  'CROWDED-AND-FULL-WAITS': { title: 'A conversation whose account is crowded and has a full window too waits on it, with room elsewhere', want: [['slow', 'slow', 'limit'], ['come back'], ['slow']],
    async run(w) {
      const first = await w.together('a', 'b', 'c'); w.use.other = 60; w.use.slow = 98; const waits = await w.together('c');
      w.use.slow = 2; w.later(w.policy.fullRetrySec); return [first, waits, await w.together('c')];
    } },
  'CROWDED-AND-LOGIN-LOST-WAITS': { title: 'A conversation whose account is crowded and has a login that cannot be used waits on it, with room elsewhere', want: [['slow', 'slow', 'limit'], ['come back'], ['slow']],
    async run(w) {
      const first = await w.together('a', 'b', 'c'); w.use.other = 60; w.lost.add('slow'); const waits = await w.together('c');
      w.lost.clear(); w.later(w.policy.fullRetrySec); return [first, waits, await w.together('c')];
    } },
  'LONG-TALK-GOES-ON': { title: 'A conversation of many messages goes on at the other account with all its words, without what the first account sealed, and stays there',
    want: [['slow'], ['slow', 'slow', 'limit'], ['other'], ['other'], ['slow: q1', 'slow: q1 sealed+a1 q2', 'other: q1 a1 q2', 'other: q1 a1 q2 a2 q3']],
    async run(w) {
      const u = (content: string): LLMMessage => ({ role: 'user', content });
      const a1: LLMMessage = { role: 'assistant', content: 'a1', codexReasoningItems: [{ type: 'reasoning', encrypted_content: 'for slow only', summary: [] }] };
      w.said.c = [u('q1')]; const opens = await w.together('c');
      w.said.c = [u('q1'), a1, u('q2')]; const first = await w.together('a', 'b', 'c'); w.use.other = 60; const moved = await w.together('c');
      w.said.c = [...w.said.c, { role: 'assistant', content: 'a2' }, u('q3')]; w.later(w.policy.cooldownSec);
      return [opens, first, moved, await w.together('c'), w.vendor.heard.filter(h => h.includes('q1'))];
    } },
  'NO-ROOM-ELSEWHERE-WAITS': { title: 'When the other account is at its line or cannot be used, the conversation waits on its own and does not move', want: [['slow', 'slow', 'limit'], ['come back'], ['slow']],
    async run(w) {
      const first = await w.together('a', 'b', 'c'); w.use.other = 95; const waits = await w.together('c');
      w.later(w.policy.fullRetrySec); return [first, waits, await w.together('c')];
    } },
  'SLOW-ACCOUNT-GETS-FEWER': { title: 'Of two accounts with the same room, the one with turns still running gets fewer new conversations', want: [['slow', 'other'], ['slow', 'other']],
    async run(w) {
      w.vendor.most = 9; w.use.slow = 1; w.use.other = 2; const first = [...await w.together('a'), ...await w.together('b')];
      const long = w.together('a'); await new Promise(ok => setTimeout(ok, 0)); const fresh = w.together('d');   // the turn of `a` still runs when `d` comes
      return [first, [...await long, ...await fresh]];
    } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]): SimWorldScenario => ({ id: `SHORT-LIMIT-${name}`, title: c.title,
  async run(ctx) {
    const got = await c.run(world()); ctx.recorder.event('short-limit', { got: JSON.stringify(got) });
    return JSON.stringify(got) === JSON.stringify(c.want) ? { ok: true as const } : { ok: false as const, reason: 'the account was shut or crowded', diff: `got ${JSON.stringify(got)} · wanted ${JSON.stringify(c.want)}` };
  } }));
