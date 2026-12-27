// SONNET-BY-RELAY (12-25): work that names `hq:claude` runs on Claude Sonnet 5.6 through HQ's relay, also from a rented server with
// its own short key. A full Gemini or Codex never hands its turn to it, a key given before it was opened does not open it, and a key
// taken back opens nothing.
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { parseRelayPolicy, relayFreeSlots, relayRefOf, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { paceRowsWithBudgets, parseMix, payerFactors } from '../../../kit/resource-facts/llm-mix.js';
import { spotKeyOf } from '../../../llm/brain-relay/spot-key.js';
import { relayShut } from '../../../kit/fleet-conductor/named-relay-pin.js';
import { catalogFamily, catalogRoute } from '../../../kit/resource-facts/llm-catalog.js';
import { fileURLToPath } from 'node:url';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../../../llm/acp-llm/provider.js';
import type { LLMMessage } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const FAKE_SERVER = fileURLToPath(new URL('../../../../test/fixtures/fake-acp-llm-server.ts', import.meta.url));
type Leases = Parameters<typeof spotKeyOf>[3];
type Fleet = Parameters<typeof spotKeyOf>[4];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'sonnet-by-relay',
  title: 'Claude Sonnet answers through the relay only for work that names it, and only with a key that opens it',
  async run(ctx) {
    const doc = parse(readFileSync(new URL('../../../../graphs/policies/llm/mix.yaml', import.meta.url), 'utf8')) as { hq_relay: { backends: Record<string, { max_sessions: number }>; spot_key: Record<string, unknown> } };
    const shipped = parseRelayPolicy(doc);
    doc.hq_relay.backends.claude!.max_sessions = 4;
    doc.hq_relay.spot_key = { ...doc.hq_relay.spot_key, enabled: true, backends: 'agy,codex,claude' };
    const { policy, errors } = parseRelayPolicy(doc);
    const sonnet = catalogFamily('claude').find((m) => m.label === 'Claude Sonnet 5.6')!.id;
    const now = 1_000_000, sha = (s: string): string => createHash('sha256').update(s).digest('hex');
    const lease = (key: string, backends: string[], extra = {}): unknown => ({ id: key, target: 'spot-1', targetType: 'host', issuedAt: 0, expiresAt: new Date(now + 3_600_000).toISOString(), spotKey: { sha256: sha(key), backends }, ...extra });
    const fleet = { workers: [{ host: 'spot-1', market: 'spot', tailnetIp: '100.1.1.1', state: 'ready' }] } as unknown as Fleet;
    const opens = (key: string, l: unknown, p: RelayPolicy = policy): string[] => spotKeyOf(key, '100.1.1.1', p, [l] as Leases, fleet, now)?.backends ?? [];
    const out = {
      reads: errors.length === 0 && shipped.errors.length === 0,
      model: catalogRoute(policy.backends.claude!.route).modelId === sonnet && catalogRoute(policy.backends.claude!.route).billing === 'subscription',
      neverHandedOver: !policy.order.includes('claude') && relayFreeSlots(policy, [{ backend: 'claude', running: 0, max: 4, queued: 0, coolingDownSec: 0 }]) === 0,
      newKey: opens('esk_new', lease('esk_new', ['agy', 'codex', 'claude'])).includes('claude'),
      oldKey: !opens('esk_old', lease('esk_old', ['agy', 'codex'])).includes('claude'),
      takenBack: opens('esk_gone', lease('esk_gone', ['agy', 'codex', 'claude'], { revokedAt: new Date(now - 1).toISOString() })).length === 0,
      named: relayShut('claude', { known: true, facts: { url: 'http://hq', why: '' } } as Parameters<typeof relayShut>[1]) === null,
    };
    // 12-25 18:47: the usage read gave 26 % and no reset time, the relay took that for a full week, and two Sonnet runs ended on Gemini.
    const mix = parseMix(doc).policy!;
    const roomFor = (usedPercent: number | null): number => payerFactors(paceRowsWithBudgets([{ provider: 'claude', account: 'all models', status: 'ok', usedPercent }] as Parameters<typeof paceRowsWithBudgets>[0], { claude: 80 }, mix, now), mix, null, now).claude!;
    const answered: string[] = [];
    const relayAsk = async (backend: string, claude: number, agy: number): Promise<string> => {
      const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy, { now: () => now, payerFactor: payer => payer === 'claude' ? claude : payer.startsWith('agy') ? agy : 1 }),
        token: () => 'scene', tailnetPeer: () => '100.64.0.7', now: () => now, endSession: () => 0, record: () => {},
        next: tried => { const id = policy.order.find(x => !tried.some(t => t.id === x)); return id ? { id, why: 'door order' } : null; },
        refOf: id => { const r = catalogRoute(policy.backends[id]!.route); return { ref: relayRefOf(r), provider: r.provider }; },
        provider: ref => ({ name: 'scene', defaultModel: ref, available: () => true, async *chat() {}, async *streamChat() { answered.push(ref); yield { type: 'text' as const, delta: 'served' }; yield { type: 'finish' as const, reason: 'stop' as const }; } }) });
      const res = await relay.handle(new Request('http://sim.invalid/v1/brain/relay', { method: 'POST', headers: { authorization: 'Bearer scene', 'content-type': 'application/json' },
        body: JSON.stringify({ capsule: 'scene-body', waits: true, backend, messages: [{ role: 'user', content: 'go on' }] }) }));
      const text = await res.text();
      for (const t of relay.idleTimers.values()) clearTimeout(t);
      return text;
    };
    const asNamed = await relayAsk('claude', 1, 1), full = await relayAsk('claude', 0, 1), before = answered.length, shared = await relayAsk('agy', 1, 0);
    Object.assign(out, {
      readWithoutResetIsRoom: roomFor(26) > 0,
      unreadStaysShut: roomFor(null) === 0,
      atItsStopStaysShut: roomFor(80) === 0,
      namedAnswersItself: asNamed.includes('"backend":"claude"'),
      fullSaysSoAndNobodyAnswersForIt: full.includes('payer-at-cap') && before === 1,
      sharedBrainStillMoves: shared.includes(`"backend":"${policy.order[1]}"`),
    });
    // What answers is what is written down: a version the session does not list is named when the session opens, a next turn keeps
    // it, another model gets a session of its own, and an unknown name is recorded as the model that answered.
    const pool = new AcpLlmPool({ ...ACP_LLM_BACKENDS.claude, spec: async () => ({ id: 'fake-acp-llm', label: 'Fake ACP server', command: process.execPath, args: [FAKE_SERVER], npmPackage: '', npmVersion: '', transport: 'acp' }) },
      { policy: { ...defaultPoolPolicy(16 * 1024 ** 3), sessionOpenMs: 5_000, answerMs: 5_000 }, cwd: ctx.universeRoot, env: { FAKE_ACP_LLM_FLAVOR: 'claude' }, readRssMb: async () => 100 });
    const rows: AcpCallMetrics[] = [];
    const provider = makeAcpLlmProvider('claude', { pool, installed: () => true, onMetrics: m => rows.push(m) });
    const ask = async (model: string, messages: LLMMessage[]): Promise<{ text: string; named?: string; session: string }> => {
      let text = '';
      for await (const e of provider.streamChat!(messages, { model: `claude:${model}`, sessionId: 'sonnet-scene' })) if (e.type === 'text') text += e.delta;
      const r = JSON.parse(text) as { session: string; meta?: { claudeCode?: { options?: { model?: string } } } };
      return { text, named: r.meta?.claudeCode?.options?.model, session: r.session };
    };
    try {
      const hi: LLMMessage = { role: 'user', content: 'MARK:echo one' };
      const a = await ask(sonnet, [hi]);
      const next = (t: string): LLMMessage[] => [hi, { role: 'assistant', content: t }, { role: 'user', content: 'MARK:echo two' }];
      const b = await ask(sonnet, next(a.text));
      const c = await ask(sonnet, [{ role: 'user', content: 'MARK:echo other' }]);
      const d = await ask('no-such-model', [{ role: 'assistant', content: c.text }, { role: 'user', content: 'MARK:echo three' }]);
      const kept = await ask('no-such-model', [{ role: 'user', content: 'MARK:echo other' }, { role: 'assistant', content: c.text }, { role: 'user', content: 'MARK:echo four' }]);
      Object.assign(out, {
        namedAtOpen: a.named === sonnet && c.named === sonnet && rows.slice(0, 3).every(r => r.model === sonnet),
        nextTurnSameSession: b.session === a.session,
        otherModelOwnSession: kept.session !== c.session && kept.named === undefined,
        unknownIsTruthful: d.named === undefined && rows[3]?.model !== 'no-such-model' && !!rows[3]?.model,
      });
    } finally { await pool.dispose(); }
    ctx.recorder.event('sonnet-by-relay', out);
    return Object.values(out).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ out, errors }) };
  },
}];
