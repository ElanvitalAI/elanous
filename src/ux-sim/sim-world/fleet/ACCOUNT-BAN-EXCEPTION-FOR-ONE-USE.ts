import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginBan } from '../../../kit/brain-door/claude-logins.js';
import type { LoginUsage } from '../../../kit/brain-door/ledger.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { setOverride } from '../../../kit/resource-facts/llm-override.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { relayClaudeBan, relayClaudeException } from '../../../llm/brain-relay/serve.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACCOUNT-BAN-EXCEPTION-FOR-ONE-USE',
  title: 'A banned Claude login answers only the relay, for one model, until a time and a weekly share',
  async run() {
    const dir = mkdtempSync(join(tmpdir(), 'ban-exception-'));
    const before = process.env.RESOURCE_FACTS_LEDGER;
    process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
    resetLlmDecisionCache();
    const login = 'abcd1234', model = catalogRouteModelId('sonnet-acp'), sonnet = `claude:${model}`;
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: [], accountBanCacheMs: 0,
      backends: { claude: { id: 'claude', route: 'sim', payer: 'claude', maxSessions: 2, enabled: true } } };
    let now = Date.now(), ref = sonnet, overage = false, percent: number | null = 10, readAt = 0, full: number | undefined;
    const env = () => ({ CLAUDE_CONFIG_DIR: '/sim/named' });
    const identify = () => login;
    const claudeBan = relayClaudeBan(undefined, identify, env, {
      model: () => ref,
      overage: () => overage,
      usage: (): LoginUsage | undefined => percent === null ? undefined : { provider: 'claude', login, account: 'sim', observedAtMs: now - readAt,
        windows: [{ pool: 'all models', window: 'week', usedPercent: percent, resetsAt: null }], ...(full === undefined ? {} : { fullSinceMs: full }) },
    });
    const admission = new RelayAdmission(policy, { now: () => now, claudeBan, claudeException: relayClaudeException(undefined, identify, env) });
    let calls = 0, paid = 0;
    const relay = makeBrainRelayHandler({
      policy: () => policy, admission, token: () => 'sim-token', tailnetPeer: () => '100.64.0.2',
      refOf: () => ({ ref, provider: 'claude' }), endSession: () => 0, record: () => {},
      next: () => { paid++; return null; },
      provider: name => ({ name, defaultModel: name, available: () => true, async *chat() {},
        async *streamChat() { calls++; yield { type: 'text', delta: 'sonnet answered' }; yield { type: 'finish', reason: 'stop' }; } }),
    });
    const auth = { authorization: 'Bearer sim-token' };
    const ask = async (): Promise<string> => (await relay.handle(new Request('http://relay' + BRAIN_RELAY_PATH, { method: 'POST', headers: auth,
      body: JSON.stringify({ backend: 'claude', capsule: 'sim', messages: [{ role: 'user', content: 'hello' }] }) }))).text();
    const status = async (): Promise<string> => (await relay.handle(new Request('http://relay' + BRAIN_RELAY_PATH + '/status', { headers: auth }))).text();
    const refusedFor = async (cause: string): Promise<string | null> => {
      const before = calls, said = await ask();
      return said.includes('account-banned') && said.includes(cause) && calls === before ? null : `expected a refusal «${cause}», got: ${said.slice(0, 300)}`;
    };
    const write = (exception?: Record<string, unknown>) => setOverride({ by: 'OP', scope: `claude:${login}`, action: 'skip', why: 'sim ban', until: '30d', now: new Date(now - 1000), ...(exception ? { exception } : {}) });
    const full4 = { use: 'relay', model, until: '2d', weeklyPercent: 40 };
    try {
      // 3 — no exception row: today's ban
      const plain = write();
      if ('error' in plain) return simWorldFailure(plain.error);
      const today = await refusedFor('banned by OP');
      if (today || (await status()).includes('accountException')) return simWorldFailure('plain ban changed: ' + today);
      // a wrong or missing field writes nothing
      for (const bad of [{ ...full4, use: 'review' }, { ...full4, until: '8d' }, { ...full4, weeklyPercent: undefined }, { ...full4, model: undefined }])
        if (!('error' in write(bad))) return simWorldFailure('a bad exception was written: ' + JSON.stringify(bad));
      // the ban with the exception replaces the plain one: both in force = the plain one holds
      const excepted = write(full4);
      if ('error' in excepted) return simWorldFailure(excepted.error);
      const both = await refusedFor('banned by OP');
      if (both) return simWorldFailure('a plain ban beside the exception was ignored: ' + both);
      const { clearOverride } = await import('../../../kit/resource-facts/llm-override.js');
      const cleared = clearOverride({ by: 'OP', id: plain.event.id, why: 'replaced', now: new Date(now) });
      if ('error' in cleared) return simWorldFailure(cleared.error);
      // 1 — the relay answers; every other reader (the review door and the brain door call loginBan) refuses
      const said = await ask();
      if (!said.includes('sonnet answered')) return simWorldFailure('the relay refused Sonnet: ' + said.slice(0, 300));
      if (!loginBan('claude', login, now)?.includes('banned by OP')) return simWorldFailure('another door opened');
      const shown = await status();
      if (!shown.includes('relay only') || !shown.includes('below 40%') || !shown.includes(excepted.event.exception!.until)) return simWorldFailure('status hides the exception: ' + shown);
      // 2 — each cause
      const cases: [string, () => void][] = [
        ['may use it', () => { ref = 'claude:another-model'; }],
        ['weekly share is 40%', () => { percent = 40; }],
        ['not known', () => { percent = null; }],
        ['min old', () => { readAt = 16 * 60_000; }],
        ['paid overflow', () => { overage = true; }],
        ['paid overflow', () => { full = now - 1; }],
        ['it ended', () => { now = Date.parse(excepted.event.exception!.until); }],
      ];
      for (const [cause, break_] of cases) {
        const start = now;
        break_();
        const wrong = await refusedFor(cause);
        if (wrong) return simWorldFailure(wrong);
        // 4 — a turn that had begun is not measured again; only another model ends it
        if (cause !== 'may use it' && admission.check('claude')) return simWorldFailure('a begun turn was cut: ' + cause);
        ref = sonnet; percent = 10; readAt = 0; overage = false; full = undefined; now = start;
      }
      if (!(await ask()).includes('sonnet answered')) return simWorldFailure('did not come back');
      if (paid) return simWorldFailure('a refusal looked for another brain');
      return { ok: true };
    } finally {
      if (before === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = before;
      resetLlmDecisionCache();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
