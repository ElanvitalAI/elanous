import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { accountMark } from '../../../llm/brain-relay/codex-accounts.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { summarizeRelayAudit } from '../../../llm/brain-relay/usage.js';
import type { LLMProvider } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50524-PROOF',
  title: 'Relay records the account actually reported by the HQ provider',
  async run(ctx) {
    const { policy } = loadRelayPolicy('graphs/policies/llm/mix.yaml');
    const rows: RelayAuditRow[] = [];
    let mode: 'named' | 'unnamed' | 'error' = 'named';
    const provider = {
      name: 'synthetic', defaultModel: 'synthetic', available: () => true,
      async *streamChat(_messages, opts) {
        if (mode !== 'unnamed') opts?.onResolvedAccount?.('actual-hq-account');
        if (mode === 'error') throw new Error('synthetic provider failure');
        opts?.onUsage?.({ inputTokens: 3, outputTokens: 2 });
        yield { type: 'text', delta: 'synthetic answer' };
        yield { type: 'finish', reason: 'stop' };
      },
    } as LLMProvider;
    const relay = makeBrainRelayHandler({
      policy: () => policy, admission: new RelayAdmission(policy), token: () => 'synthetic-key', tailnetPeer: () => '100.64.0.1',
      refOf: () => ({ ref: 'synthetic', provider: 'openai-codex' }), provider: () => provider,
      account: () => ({ account: 'picked-but-not-confirmed' }), endSession: () => 0, record: row => rows.push(row),
      shipMission: async () => ({ ok: true, head: 'x', url: 'x' }), spotNotice: async () => ({ ok: true }),
      pullPregateEnvelope: async () => ({ ok: true, envelope: null }), uploadPregateReceipt: async () => ({ ok: true, already: false, collected: true }),
    });
    const ask = async (auth = 'synthetic-key') => {
      const response = await relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${auth}` },
        body: JSON.stringify({ capsule: `scene-${rows.length}`, backend: 'codex', messages: [{ role: 'user', content: 'hello' }] }) }));
      return { status: response.status, wire: await response.text() };
    };
    const named = await ask();
    mode = 'unnamed'; const unnamed = await ask();
    mode = 'error'; const failed = await ask();
    const before = rows.length; const denied = await ask('wrong-key');
    const mark = accountMark('actual-hq-account');
    const summary = summarizeRelayAudit(rows, 0).rows.find(r => r.backend === 'codex');
    const ok = named.status === 200 && named.wire.includes('synthetic answer') && rows[0]?.outcome === 'ok' && rows[0]?.account === mark
      && unnamed.status === 200 && rows[1]?.outcome === 'ok' && rows[1]?.account === undefined
      && failed.status === 200 && rows[2]?.outcome === 'error' && rows[2]?.account === mark
      && denied.status === 401 && rows.length === before + 1 && rows[before]?.outcome === 'refused' && rows[before]?.account === undefined
      && ![named.wire, unnamed.wire, failed.wire].some(w => w.includes('actual-hq-account') || w.includes(mark))
      && summary?.turns === 3 && summary.ok === 2 && summary.errors === 1 && summary.inputTokens === 6 && summary.outputTokens === 4;
    ctx.recorder.event('relay-account-audit', { named: rows[0], unnamed: rows[1], failed: rows[2], denied: denied.status, summary });
    return ok ? { ok: true } : { ok: false, reason: 'Relay account audit or boundary mismatch', diff: JSON.stringify({ named, unnamed, failed, denied, rows, summary }) };
  },
}];
