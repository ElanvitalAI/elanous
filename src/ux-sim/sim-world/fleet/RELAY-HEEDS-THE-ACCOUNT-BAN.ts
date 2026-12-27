import { childAbortReason } from '../../../self-implement/implement-budget.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeHqRelayProvider, RelayFailure } from '../../../llm/brain-relay/client.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { relayClaudeBan } from '../../../llm/brain-relay/serve.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-HEEDS-THE-ACCOUNT-BAN',
  title: 'A ban closes only the paying Claude login before a relay turn starts',
  async run() {
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['alias', 'codex', 'agy'], accountBanCacheMs: 30_000,
      backends: Object.fromEntries(Object.entries({ claude: 'claude', alias: 'claude', codex: 'openai-codex', agy: 'agy', paid: 'openrouter' })
        .map(([id, payer]) => [id, { id, route: id, payer, maxSessions: 2, enabled: true, ...(id === 'paid' ? { billing: 'credit' as const } : {}) }])) };
    let now = Date.UTC(2026, 11, 25), until = now + 60_000, unread = false, paid = 0, maxAge = -1;
    let login: string | null = 'abcd1234', during = '', inject = false;
    const claudeBan = relayClaudeBan((date, cacheMs) => {
      maxAge = cacheMs;
      if (unread) throw new Error('private diagnostic');
      return date.getTime() < until ? [{ scope: 'claude:abcd1234', by: 'sim', until: new Date(until).toISOString(), why: 'pause' }] : [];
    }, h => h.home === '/sim/named' && !h.isDefault ? login : null, () => ({ CLAUDE_CONFIG_DIR: '/sim/named' }));
    const admission = new RelayAdmission(policy, { now: () => now, claudeBan });
    const audit: RelayAuditRow[] = [], calls: string[] = [];
    const relay = makeBrainRelayHandler({
      policy: () => policy, admission, token: () => 'sim-token', tailnetPeer: () => '100.64.0.2',
      refOf: id => ({ ref: id, provider: id }), endSession: () => 0, record: row => audit.push(row),
      next: () => ({ id: 'paid', why: 'must be rejected' }),
      provider: name => {
        calls.push(name);
        return { name, defaultModel: name, available: () => true, async *chat() {},
          async *streamChat() {
            if (inject) {
              inject = false;
              until = now + 60_000;
              now += 30_000;
              during = await ask('claude');
            }
            yield { type: 'text', delta: name };
            yield { type: 'finish', reason: 'stop' };
          } };
      },
    });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => relay.handle(req) });
    const url = () => server.url.origin;
    async function ask(id: string): Promise<string> {
      const brain = makeHqRelayProvider(id, { url, token: () => 'sim-token', capsuleBase: () => 'sim', log: () => {},
        mayPay: () => true, fallback: async () => { paid++; return null; } });
      let answer = '';
      try {
        for await (const e of brain.streamChat!([{ role: 'user', content: 'hello' }], {})) if (e.type === 'text') answer += e.delta;
      } catch (e) { if (e instanceof RelayFailure && e.code === 'account-banned') return e.message; throw e; }
      return answer;
    }
    const others = async () => await ask('codex') === 'codex' && await ask('agy') === 'agy';
    try {
      const reason = await ask('claude');
      if (!reason.includes('claude:abcd1234 banned by sim') || !reason.includes('pause') || !audit.some(r => r.code === 'account-banned' && r.outcome === 'refused'))
        return simWorldFailure('missing refusal or audit: ' + reason);
      if (childAbortReason(reason, { timedOut: false, changed: false }) !== 'brain-relay-away')
        return simWorldFailure('a refused body was not returned for placement');
      const status = await fetch(url() + BRAIN_RELAY_PATH + '/status', { headers: { authorization: 'Bearer sim-token' } });
      const { slots } = await status.json() as { slots: { backend: string; accountBan?: string }[] };
      if (!slots.find(s => s.backend === 'alias')?.accountBan?.includes('pause') || !(await ask('alias')).includes('pause') || calls.length || maxAge !== 30_000)
        return simWorldFailure('alias, status or cache missed the ban');
      if (!await others()) return simWorldFailure('ban closed another payer');
      login = 'eeeeeeee';
      if (await ask('claude') !== 'claude') return simWorldFailure('different login refused');
      login = 'abcd1234';
      now = until;
      inject = true;
      if (await ask('claude') !== 'claude' || !during.includes('pause')) return simWorldFailure('expiry or in-flight ban failed');
      login = null;
      if (!(await ask('claude')).includes('nobody knows') || !await others()) return simWorldFailure('unknown login isolation failed');
      unread = true;
      now += 30_000;
      const failure = await ask('claude');
      if (!failure.includes('cannot be read') || failure.includes('private diagnostic') || !await others()) return simWorldFailure('unread list isolation failed');
      if (paid || calls.includes('paid') || calls.filter(x => x === 'claude').length !== 2) return simWorldFailure('unexpected provider or fallback call');
      return { ok: true };
    } finally { server.stop(true); }
  },
}];
