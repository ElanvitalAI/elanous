// PINNED-BRAIN-KEEPS-THE-90-LINE — real relay handler and live policy/usage readers; only the model is fake.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { relayAuditPath, relayPayerUsagePercent, startBrainRelay } from '../../../llm/brain-relay/serve.js';
import { livePoolFactor, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { loadBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PINNED-BRAIN-KEEPS-THE-90-LINE', title: 'Pinned relay keeps the brain door near-full line',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    const status = join(ctx.universeRoot, 'status');
    mkdirSync(status, { recursive: true });
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy', 'other'], queueWaitSec: 0, perCapsuleMax: 1,
      backends: {
        agy: { id: 'agy', route: 'agy', payer: 'agy:Gemini Models', maxSessions: 2, enabled: true },
        other: { id: 'other', route: 'other', payer: 'grok', maxSessions: 2, enabled: true },
      } };
    const audit: RelayAuditRow[] = [];
    let alternateEnabled = true;
    const admission = new RelayAdmission(policy, {
      payerUsagePercent: relayPayerUsagePercent,
      nearFullPercent: () => loadBrainDoorPolicy().policy?.nearFullPercent ?? null,
      payerFactor: livePoolFactor,
    });
    const relay = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'fixture-token', tailnetPeer: () => '100.64.0.7',
      refOf: id => policy.backends[id] ? { ref: id, provider: id } : null,
      provider: (ref) => ({ name: ref, defaultModel: ref, available: () => true,
        async *streamChat() { yield { type: 'text' as const, delta: 'fixture' }; yield { type: 'finish' as const, reason: 'stop' as const }; },
        async *chat() {} }),
      endSession: () => 0, record: row => audit.push(row),
      next: tried => alternateEnabled && policy.order.find(id => !tried.some(t => t.id === id)) ? { id: policy.order.find(id => !tried.some(t => t.id === id))!, why: 'fixture door' } : null,
    });
    const setUsage = (n: number | null) => {
      writeFileSync(join(status, 'llm-usage.json'), JSON.stringify({ ts: Date.now(), accounts: n === null ? [] : [
        { provider: 'agy', account: 'Gemini Models', status: 'ok', usedPercent: n, resetsAt: Date.now() + 3600000 },
        { provider: 'grok', account: 'default', status: 'ok', usedPercent: n === 95 ? 95 : 10, resetsAt: Date.now() + 3600000 },
        { provider: 'openai-codex', account: 'default', status: 'ok', usedPercent: n === 95 ? 95 : 10, resetsAt: Date.now() + 3600000 },
      ] }));
      resetLivePacing();
    };
    const setBrokenUsage = () => {
      writeFileSync(join(status, 'llm-usage.json'), '{ broken ledger');
      resetLivePacing();
    };
    const ask = async (capsule: string) => {
      const res = await relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json' },
        body: JSON.stringify({ capsule, backend: 'agy', messages: [{ role: 'user', content: 'hello' }] }) }));
      const text = await res.text();
      return { status: res.status, text, row: audit.at(-1) };
    };
    try {
      setUsage(88); const first = await ask('started');
      setUsage(90); const fresh = await ask('fresh'); const continued = await ask('started');
      alternateEnabled = false; const noAlternate = await ask('no-alternate'); alternateEnabled = true;
      setUsage(95); const full = await ask('started'); const fullFresh = await ask('fresh-at-cap');
      setUsage(null); const unknown = await ask('unknown');
      setBrokenUsage(); const unreadable = await ask('unreadable-usage');
      const checks = [
        first.status === 200 && first.row?.backend === 'agy',
        fresh.status === 200 && fresh.row?.backend === 'other' && fresh.row?.why?.includes('near-full') === true && fresh.row?.why?.includes('brain-door near_full.percent 90%') === true,
        continued.status === 200 && continued.row?.backend === 'agy',
        full.status === 503 && full.text.includes('payer-at-cap'),
        unknown.status === 200 && unknown.row?.backend === 'agy',
        noAlternate.status === 503 && noAlternate.text.includes('near-full') && noAlternate.row?.why?.includes('brain-door near_full.percent 90%') === true,
        fullFresh.status === 503 && fullFresh.text.includes('payer-at-cap'),
        unreadable.status === 200 && unreadable.row?.backend === 'agy',
      ];
      const real = await startBrainRelay({ hostname: '127.0.0.1', port: 0, allowLoopback: true, advertise: null, token: 'fixture-token', endSession: () => 0,
        provider: ref => ({ name: ref, defaultModel: ref, available: () => true, async *chat() {},
          async *streamChat() { yield { type: 'text' as const, delta: 'fixture' }; yield { type: 'finish' as const, reason: 'stop' as const }; } }) });
      try {
        const askReal = async (capsule: string) => {
          const res = await fetch(`${real.url}/v1/brain/relay`, { method: 'POST', headers: { authorization: 'Bearer fixture-token', 'content-type': 'application/json' },
            body: JSON.stringify({ capsule, backend: 'agy', messages: [{ role: 'user', content: 'hello' }] }) });
          const text = await res.text();
          const rows = readFileSync(relayAuditPath(), 'utf8').trim().split('\n').map(line => JSON.parse(line) as RelayAuditRow);
          return { status: res.status, text, row: rows.reverse().find(row => row.capsule === capsule) };
        };
        setUsage(88); const realFirst = await askReal('real-started');
        setUsage(90); const realFresh = await askReal('real-fresh'); const realContinued = await askReal('real-started');
        setUsage(95); const realFull = await askReal('real-started'); const realFullFresh = await askReal('real-full-fresh');
        setUsage(null); const realUnknown = await askReal('real-unknown');
        const realChecks = [
          realFirst.status === 200 && realFirst.row?.backend === 'agy',
          realFresh.status === 200 && ['codex', 'grok'].includes(realFresh.row?.backend ?? '') && realFresh.row?.why?.includes('brain-door near_full.percent 90%') === true,
          realContinued.status === 200 && realContinued.row?.backend === 'agy',
          realFull.status === 503 && realFull.text.includes('payer-at-cap') && realFullFresh.status === 503 && realFullFresh.text.includes('payer-at-cap'),
          realUnknown.status === 200 && realUnknown.row?.backend === 'agy',
        ];
        ctx.recorder.event('pinned-near-full', { checks, realChecks, first, fresh, continued, noAlternate, full, fullFresh, unknown, unreadable, realFirst, realFresh, realContinued, realFull, realFullFresh, realUnknown });
        if (checks.some(x => !x) || realChecks.some(x => !x)) return simWorldFailure(`checks ${JSON.stringify(checks)} real ${JSON.stringify(realChecks)}`, 'pinned near-full relay contract failed');
        return { ok: true };
      } finally { real.stop(); }
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
      resetLivePacing();
    }
  },
}];
