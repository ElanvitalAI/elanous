// HQ-RELAY-PIN-PACE-AWARE — real relay and admission against simulated payers and providers.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import type { LLMProvider } from '../../../llm/types.js';
import { loadRelayPolicy, relayBrainFor } from '../../../llm/brain-relay/policy.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-RELAY-PIN-PACE-AWARE',
  title: 'HQ relay skips capped payers before fallback',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'mix.yaml');
    mkdirSync(ctx.universeRoot, { recursive: true });
    copyFileSync(join(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml'), path);
    const loaded = loadRelayPolicy(path);
    const policy = { ...loaded.policy, queueWaitSec: 0.01 };
    const factor = (payer: string) => payer === 'agy' || payer === 'grok' ? 0 : null;
    const admission = new RelayAdmission(policy, { payerFactor: factor });
    const rows: RelayAuditRow[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true,
      async *chat() {}, async *streamChat() { await held; yield { type: 'text', delta: 'ok' }; } };
    const relay = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'test-token',
      tailnetPeer: () => '100.64.0.20', refOf: id => policy.backends[id] ? { ref: id, provider: id } : null,
      provider: () => provider, endSession: () => 0, record: row => rows.push(row) });
    const pins: string[] = [], seated: string[] = [], refused: string[] = [];
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    for (let i = 0; i < 24; i++) {
      const pin = relayBrainFor(policy, 'spot-capsule', false, factor).model ?? '';
      pins.push(pin);
      const response = await relay.handle(new Request('http://relay/v1/brain/relay', { method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: JSON.stringify({ capsule: `spot-${i}`, backend: pin.slice(3), messages: [{ role: 'user', content: 'go' }] }) }));
      if (!response.ok) { refused.push((await response.json() as { error: { code: string } }).error.code); continue; }
      const reader = response.body!.getReader(); readers.push(reader);
      const first = await reader.read();
      seated.push(JSON.parse(new TextDecoder().decode(first.value)).admitted.backend);
    }
    release();
    await Promise.all(readers.map(async reader => { while (!(await reader.read()).done) {} }));
    const result = { pinsAgy: pins.filter(x => x === 'hq:agy').length, payerAtCap: refused.filter(x => x === 'payer-at-cap').length,
      codex: seated.filter(x => x === 'codex').length, claude: seated.filter(x => x === 'claude').length,
      fallback: refused.length, auditCap: rows.filter(x => x.code === 'payer-at-cap').length, errors: loaded.errors };
    ctx.recorder.event('relay-pace.result', result);
    const ok = result.pinsAgy === 0 && result.payerAtCap === 0 && result.auditCap === 0 && result.codex === 9 && result.claude === 2 && result.fallback === 13 && result.errors.length === 0;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(result), reason: 'relay pace scene differs from literals' };
  },
}];
