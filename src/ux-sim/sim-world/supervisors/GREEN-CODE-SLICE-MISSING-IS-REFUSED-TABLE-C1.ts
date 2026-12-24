import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HETERO_BODY_CONTRACT_PATH, parseHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-CODE-SLICE-MISSING-IS-REFUSED-TABLE-C1',
  title: 'Table members preserve their named fields and order',
  async run(ctx) {
    const shipped = readFileSync(HETERO_BODY_CONTRACT_PATH, 'utf8');
    const block = /^code_slice:\n(?:[ #].*\n)+/m;
    if (!block.test(shipped)) return { ok: false, reason: 'fixture-code-slice-not-found', diff: 'shipped code_slice block missing' };
    const source = shipped.replace(block, `code_slice:
  subagent: { state: on, order: 2, launch: subagent-door, needs: second, conditions: [ready] }
  child-harness: { state: registered, order: 1, launch: child-door, needs: first, why: reserved, proof: ticket }
`);
    const path = join(ctx.universeRoot, 'hetero-body.yaml');
    writeFileSync(path, source);
    const parsed = parseHeteroBodyContract(readFileSync(path, 'utf8'));
    if (!('contract' in parsed)) return { ok: false, reason: 'C1-table-accepted', diff: JSON.stringify(parsed) };
    const expected = [
      { body: 'child-harness', state: 'registered', order: 1, launch: 'child-door', needs: 'first', why: 'reserved', proof: 'ticket' },
      { body: 'subagent', state: 'on', order: 2, launch: 'subagent-door', needs: 'second', conditions: ['ready'] },
    ];
    const normalize = (value: unknown): string => JSON.stringify(value, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
    if (normalize(parsed.contract.members) !== normalize(expected) || normalize(parsed.contract.codeSlice) !== normalize(['subagent']))
      return { ok: false, reason: 'C1-table-members-as-written', diff: JSON.stringify({ actual: parsed.contract.members, codeSlice: parsed.contract.codeSlice, expected }) };
    ctx.recorder.event('C1-table-members-as-written', { members: parsed.contract.members.length });
    return { ok: true };
  },
}];
