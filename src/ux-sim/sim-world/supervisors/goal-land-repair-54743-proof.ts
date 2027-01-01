import { join } from 'node:path';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// A simulated receipt exercises the landing decision; it is not an actual pregate receipt.
const PR = 54743;
const HEAD = '11d667d0ecf7ab87d4e8a4c86f0406ee8562e8e4';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54743-PROOF',
  title: 'Relay admission and landing protect the repaired PR',
  async run(ctx) {
    let usage: number | null = 88;
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy'], queueWaitSec: 0,
      backends: { agy: { id: 'agy', route: 'agy', payer: 'agy', enabled: true, maxSessions: 2 } } };
    const admission = new RelayAdmission(policy, {
      payerFactor: () => usage === 95 ? 0 : 1,
      payerUsagePercent: () => usage,
      nearFullPercent: () => 90,
    });
    const rows: RelayAuditRow[] = [];
    const handler = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'fixture-token',
      tailnetPeer: () => '100.64.0.7', refOf: id => ({ ref: id, provider: id }),
      provider: ref => ({ name: ref, defaultModel: ref, available: () => true, async *chat() {},
        async *streamChat() { yield { type: 'text' as const, delta: 'ok' }; yield { type: 'finish' as const, reason: 'stop' as const }; } }),
      next: () => null, endSession: () => 0, record: row => rows.push(row) });
    const ask = async (capsule: string) => {
      const response = await handler.handle(new Request('http://hq/v1/brain/relay', { method: 'POST',
        headers: { authorization: 'Bearer fixture-token' },
        body: JSON.stringify({ capsule, backend: 'agy', messages: [{ role: 'user', content: 'go' }] }) }));
      await response.text();
      return { status: response.status, row: rows.at(-1) };
    };
    const low = await ask('existing');
    usage = 90;
    const fresh = await ask('fresh');
    const continued = await ask('existing');
    usage = 95;
    const capped = await ask('existing');
    usage = null;
    const unknown = await ask('unknown');
    if (low.status !== 200 || low.row?.backend !== 'agy' || fresh.status !== 503 || fresh.row?.code !== 'near-full'
      || continued.status !== 200 || continued.row?.backend !== 'agy' || capped.status !== 503
      || capped.row?.code !== 'payer-at-cap' || capped.row?.error !== 'payer agy is at its cap (mix.yaml pace factor 0)'
      || unknown.status !== 200 || unknown.row?.backend !== 'agy') {
      return simWorldFailure(JSON.stringify({ low, fresh, continued, capped, unknown }), 'merged relay behavior');
    }

    const candidate: PrInfo = { number: PR, head: HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'relay repair', author: 'fixture', files: ['src/llm/brain-relay/server.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: HEAD, host: 'fixture',
      focused: ['src/llm/brain-relay/pinned-near-full.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    const tick = async (name: string, receipt: Receipt | null) => {
      const stateRoot = join(ctx.universeRoot, name);
      const deps: LandDeps = { stateRoot, now: () => new Date('2026-12-27T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [candidate], prNow: async () => candidate,
        receipt: () => receipt, olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }, security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {} };
      const result = await tickLand(deps);
      return { error: result.error, decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed') };
    };
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const stale = await tick('stale', { ...green, head: '1140ff8161d786c6046038b28d7189eb95f612ab' });
    if (conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red'
      || stale.decision?.cls !== 'no-receipt' || attempts.length !== 0 || conflict.error || red.error || stale.error) {
      return simWorldFailure(JSON.stringify({ conflict, red, stale, attempts }), 'red, conflict and stale receipts must stay out');
    }
    const accepted = await tick('green', green);
    const again = await tick('green', green);
    if (accepted.error || again.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== HEAD
      || again.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure(JSON.stringify({ accepted, again, attempts }), 'same-head green lands once');
    }
    ctx.recorder.event('land.repair.54743.proof', { low, fresh, continued, capped, unknown, conflict, red, stale, accepted, again, attempts });
    return { ok: true };
  },
}];
