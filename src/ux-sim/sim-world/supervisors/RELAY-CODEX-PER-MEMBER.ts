// Three bodies of one union ask the relay for codex at once. The real handler, admission and account choice; only the logins, their use
// and the model are stand-ins. The model answers with the account its turn really runs on.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { relayTryLoop } from '../../../llm/brain-relay/cli.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { RelayCodexAccounts, onCodexAccount, type RelayCodexAccount } from '../../../llm/brain-relay/codex-accounts.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { LLMProvider } from '../../../llm/types.js';
import { currentCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { policy, errors } = loadRelayPolicy(fileURLToPath(new URL('../../../../graphs/policies/llm/mix.yaml', import.meta.url)));
  if (errors.length) return { ok: false, reason: 'policy', diff: errors.join(' · ') };
  const dir = join(ctx.universeRoot, 'relay');
  mkdirSync(dir, { recursive: true });
  let clock = 1_000_000;
  const use = { alpha: 6, beta: 8, gamma: 0 } as Record<string, number>;
  const line = { alpha: 85, beta: 95, gamma: 95 } as Record<string, number>;
  let limit: string | null = null;
  let nextBrain: string | null = null;
  let toolTurn = false, blind = false;
  const accounts = (): RelayCodexAccount[] => Object.keys(use).map(name => ({ name, ...(blind && name === 'alpha' ? {} : { usedPercent: use[name] }), capPercent: line[name]!, mayPay: name === 'alpha' }));
  const audit: RelayAuditRow[] = [];
  const model: LLMProvider = { name: 'openai-codex', defaultModel: 'm', available: () => true, async *chat() { /* streamChat only */ },
    async *streamChat(messages) {
      await Promise.resolve();
      const account = currentCodexAccountOverride() ?? 'the-host-choice';
      if (limit === account) throw Object.assign(new Error('usage limit reached'), { status: 429 });
      if (toolTurn && messages.length === 1) {
        use[account] = line[account]!;
        yield { type: 'tool_call', id: 'tc1', name: 'RunShell', args: { command: 'echo ok' } };
        yield { type: 'finish', reason: 'tool_calls' };
        return;
      }
      yield { type: 'text', delta: account };
      yield { type: 'finish', reason: 'stop' };
    } };
  const agyModel: LLMProvider = { name: 'agy', defaultModel: 'agy-m', available: () => true, async *chat() { /* streamChat only */ },
    async *streamChat(messages) {
      await Promise.resolve();
      if (toolTurn && messages.length === 1) {
        yield { type: 'tool_call', id: 'tc-agy', name: 'RunShell', args: { command: 'echo ok' } };
        yield { type: 'finish', reason: 'tool_calls' };
        return;
      }
      yield { type: 'text', delta: 'agy' };
      yield { type: 'finish', reason: 'stop' };
    } };
  const relay = () => {
    const chooser = new RelayCodexAccounts({ accounts, holdPercent: () => policy.codexHoldPercent, liveMs: () => 1_200_000, file: join(dir, 'codex-accounts.json'), now: () => clock });
    return makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy, { now: () => clock }), now: () => clock, token: () => 'k', tailnetPeer: () => '100.64.0.7',
      refOf: (b) => b === 'agy' ? { ref: 'agy-m', provider: 'agy' } : { ref: 'm', provider: 'openai-codex' },
      provider: (_ref, route, account) => route === 'agy' ? agyModel : account ? onCodexAccount(model, account) : model,
      account: (route, conversation) => route === 'openai-codex' ? chooser.pick(conversation) : null, accountFull: (a, until) => chooser.full(a, until),
      next: (tried) => nextBrain && !tried.some(t => t.id === nextBrain) ? { id: nextBrain, why: 'next brain' } : null,
      endSession: () => 0, record: r => { audit.push(r); } });
  };
  let hq = relay();
  /** the account that answered this member, or the refusal */
  const turn = async (member: string): Promise<string> => {
    clock += 1_000;
    const r = await hq.handle(new Request(`http://hq${BRAIN_RELAY_PATH}`, { method: 'POST', headers: { authorization: 'Bearer k' },
      body: JSON.stringify({ capsule: member, conversation: 'c1', backend: 'codex', waits: true, messages: [{ role: 'user', content: 'x' }] }) }));
    const text = await r.text();
    if (r.status !== 200) { const e = (JSON.parse(text) as { error: { code: string; retryAfterSec?: number; retryForSec?: number } }).error; return `${e.code}${e.retryAfterSec ? ` ask again for ${e.retryForSec} s` : ''}`; }
    const frames = text.trim().split('\n').map(l => JSON.parse(l) as { event?: { type: string; delta?: string }; error?: { code: string } });
    return frames.find(f => f.error)?.error?.code ?? frames.find(f => f.event?.type === 'text')?.event?.delta ?? 'nothing';
  };
  // A body without an account waits as long as one before a full brain (BODY-WAITS-FOR-A-BRAIN-SEAT).
  const WAITS = `saturated ask again for ${policy.bodyFullWaitSec} s`;
  const expectAll = (step: string, got: readonly string[], want: readonly string[]) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${step}: got ${got.join(', ')} · wanted ${want.join(', ')}`);
    ctx.recorder.event('relay-codex-accounts', { step, accounts: got.length });
  };
  try {
    expectAll('three members, three accounts, the most left first', [await turn('m1'), await turn('m2'), await turn('m3')], ['gamma', 'alpha', 'beta']);
    use.gamma = 60; use.beta = 1;
    expectAll('nobody moves when the shares change', [await turn('m1'), await turn('m2'), await turn('m3')], ['gamma', 'alpha', 'beta']);
    use.gamma = 95;
    expectAll('an account at its line takes no new member, the one on it goes on', [await turn('m4'), await turn('m1')], ['beta', 'gamma']);
    hq = relay();
    expectAll('a new relay process keeps the choice', [await turn('m1'), await turn('m2')], ['gamma', 'alpha']);
    limit = 'beta';
    expectAll('a full answer shuts that account only', [await turn('m4'), await turn('m2'), await turn('m5')], ['limit', 'alpha', 'alpha']);
    limit = null; clock += policy.cooldownSec * 1000;
    use.alpha = 85; use.beta = 95;
    expectAll('every account at its line: a new member waits', [await turn('m6')], [WAITS]);
    expectAll('an account that may spend credits stops its own member at the line and it does not move, the others go on', [await turn('m2'), await turn('m3')], [WAITS, 'beta']);
    use.alpha = 2;
    expectAll('its window opens again: the member goes on there', [await turn('m2')], ['alpha']);
    use.alpha = 85;
    use.gamma = policy.codexHoldPercent;
    expectAll('close to full the member on it waits too, it does not move', [await turn('m1')], [WAITS]);
    nextBrain = 'agy';
    const client = (member: string) => makeHqRelayProvider('codex', {
      url: () => 'http://hq', token: () => 'k', capsuleBase: () => member,
      fetch: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => hq.handle(new Request(input, init))) as typeof fetch,
      now: () => clock, sleep: async (ms) => { clock += ms; }, log: () => {},
    });
    use.alpha = 2; toolTurn = true;
    const afterTool = await relayTryLoop(client('m2') as never, 'work', dir, () => ({ exit: 0, out: 'ok' }), 4, 'c1');
    toolTurn = false;
    if (!afterTool.ok || afterTool.answer !== 'agy') throw new Error(`tool turn then full account: ok=${afterTool.ok} answer=${afterTool.answer} err=${afterTool.error ?? ''}`);
    ctx.recorder.event('relay-codex-accounts', { step: 'tool turn then full account spills to next brain', accounts: 1 });
    use.beta = 2; limit = 'beta'; toolTurn = true;
    const after429 = await relayTryLoop(client('m4') as never, 'work', dir, () => ({ exit: 0, out: 'ok' }), 4, 'c1');
    toolTurn = false; limit = null; nextBrain = null;
    if (!after429.ok || after429.answer !== 'agy') throw new Error(`429 then next brain: ok=${after429.ok} answer=${after429.answer} err=${after429.error ?? ''}`);
    ctx.recorder.event('relay-codex-accounts', { step: '429 on pinned account spills to next brain', accounts: 1 });
    // m4 stays on beta, which has just said it is full.
    nextBrain = 'agy'; hq = relay();
    expectAll('a new relay process still knows the account is shut', [await turn('m4')], ['agy']);
    clock += policy.cooldownSec * 1000; use.alpha = 2; blind = true;
    expectAll('an account that may spend credits is not used while its use is unknown', [await turn('m2')], ['agy']);
    blind = false; nextBrain = null;
    for (let h = 0; h < 25; h++) { clock += 3_600_000; await turn('m2'); }
    hq = relay();
    expectAll('a member at work for more than a day keeps its account over an install', [await turn('m2')], ['alpha']);
    const written = JSON.stringify(audit) + readFileSync(join(dir, 'codex-accounts.json'), 'utf8');
    const named = Object.keys(use).filter(n => written.includes(n));
    if (named.length) return { ok: false, reason: 'an account name was written down', diff: named.join(', ') };
    return { ok: true };
  } catch (e) { return { ok: false, reason: 'account-choice', diff: String((e as Error).message) }; }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'RELAY-CODEX-PER-MEMBER', title: 'Each relayed member gets the codex account with the most left and keeps it', run }];
