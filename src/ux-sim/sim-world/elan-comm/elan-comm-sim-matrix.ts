// Done when: all 100 body × verb × situation cases produce an organ-event with a stable idempotency key.
// Done when: all 100 cases have an acknowledgement in the organ ledger and zero failed comparisons.
// Done when: each failed comparison reports its body, verb, and situation.
// The current organ event writer is exercised below; it is not a transport or an ack implementation.
import { organEvents } from '../../../kit/elan-organ/events.js';
import { appendOrganEvent, readOrganEvents } from '../../../kit/elan-organ/store.js';
import type { OrganSpec } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

const bodies = ['subagent', 'child-harness', 'hand-tab', 'pod'] as const;
const verbs = ['wake', 'sense', 'steer', 'signal', 'ask'] as const;
const situations = ['normal', 'duplicate', 'receiver-offline-wake', 'sender-replaced', 'relay-retry'] as const;
const missingKey = 'organ event has no idempotency key';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-COMM-SIM-MATRIX',
  title: 'Communication contracts across four bodies, five verbs and five situations',
  async run(ctx) {
    // These labels are test inputs, not fake implementations of the missing transport adapters.
    const spec = { id: 'comm-matrix', members: [] } as unknown as OrganSpec;
    let seq = 0;
    const cases: Array<{ body: string; verb: string; situation: string; seq: number; idem: string }> = [];
    for (const body of bodies) for (const verb of verbs) for (const situation of situations) {
      const [line] = organEvents([{ kind: 'bind', by: 'sender', slot: 'receiver', why: verb, body, shadow: false }], {
        spec, gen: 1, at: '2026-12-04T00:00:00.000Z', seq0: seq, slotRole: () => null,
      });
      seq = line.seq;
      appendOrganEvent(ctx.universeRoot, line);
      cases.push({ body, verb, situation, seq, idem: `comm-matrix:1:sender:${seq}` });
    }
    const ledger = readOrganEvents(ctx.universeRoot, 'comm-matrix', 1);
    const failures: string[] = [];
    for (const item of cases) {
      const line = ledger.find(row => row.seq === item.seq);
      const hasKey = line?.idem === item.idem;
      const acked = ledger.some(row => row.type === 'ack' && row.idem === item.idem);
      if (!hasKey || !acked) failures.push(`body=${item.body} verb=${item.verb} situation=${item.situation} idem=${hasKey} ack=${acked}`);
      ctx.recorder.event('comm.matrix', { ...item, hasKey, acked });
    }
    ctx.recorder.step('compare-ledger');
    ctx.recorder.event('comm.summary', { cases: cases.length, ledgerRows: ledger.length, failures: failures.length, firstFailure: failures[0] ?? null });
    const messages = ledger.filter(row => row.type === 'signal.sent').length;
    if (cases.length !== 100 || messages !== 100) return { ok: false, diff: `expected 100 cases and message rows; got ${cases.length} and ${messages}`, reason: 'matrix did not produce 100 events' };
    const firstMissing = cases.find(item => ledger.find(row => row.seq === item.seq)?.idem !== item.idem);
    if (firstMissing) return { ok: false, diff: `${missingKey}: ${failures[0]}`, reason: missingKey };
    if (failures.length !== 0) return { ok: false, diff: `expected 0 ack failures, got ${failures.length}: ${failures[0]}`, reason: 'organ ledger has no matching acknowledgement' };
    return { ok: true };
  },
}];
