import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordLlmPolicyEvent } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LLM-POLICY-LAST-LINE-CHECK',
  title: 'Reject torn LLM policy ledger tails',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'policy-events.jsonl');
    const event = { event: 'llm-override', at: '2026-12-24T00:00:00.000Z', by: 'OP', op: 'set', id: 'ovr-sim', scope: '*', action: 'credits_allow', why: 'simulation', until: '2026-12-25T00:00:00.000Z' } as const;
    const torn = '{"event":"llm-state"';
    writeFileSync(path, torn);
    let rejected = false;
    try { recordLlmPolicyEvent(event, path); } catch { rejected = true; }
    if (!rejected || readFileSync(path, 'utf8') !== torn) return { ok: false, reason: 'torn tail', diff: 'C1: torn last line must be rejected without changing ledger' };
    writeFileSync(path, '');
    recordLlmPolicyEvent(event, path);
    const expected = '{"event":"llm-override","at":"2026-12-24T00:00:00.000Z","by":"OP","op":"set","id":"ovr-sim","scope":"*","action":"credits_allow","why":"simulation","until":"2026-12-25T00:00:00.000Z"}\n';
    if (readFileSync(path, 'utf8') !== expected) return { ok: false, reason: 'complete tail', diff: 'empty ledger must accept event' };
    recordLlmPolicyEvent(event, path);
    if (readFileSync(path, 'utf8') !== expected + expected) return { ok: false, reason: 'complete tail', diff: 'complete line must accept append' };
    writeFileSync(path, expected.trimEnd());
    recordLlmPolicyEvent(event, path);
    if (readFileSync(path, 'utf8') !== expected + expected) return { ok: false, reason: 'complete tail', diff: 'complete line without newline must accept append' };
    return { ok: true };
  },
}];
