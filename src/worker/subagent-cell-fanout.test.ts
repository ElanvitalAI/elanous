import { expect, test } from 'bun:test';
import { runSubagentCellFanout, type CellFanoutPorts } from './subagent-cell-fanout.js';
const input = { goal: 'change two files', files: ['a.ts', 'b.ts'] };
function ports(overrides: Partial<CellFanoutPorts> = {}): CellFanoutPorts {
  return { snapshot: async () => 'head', density: () => 1,
    plan: async () => input.files.map(id => ({ id, kind: 'make', files: [id] })),
    run: async (s, c) => ({ id: s.id, snapshot: c.snapshot, files: s.files, patch: s.id, ok: true }),
    merge: async () => ({ ok: true, patch: 'merged' }), verify: async () => true, ...overrides };
}
test('failures promote one level; density caps active children', async () => {
  const levels: number[] = []; let active = 0; let peak = 0;
  const result = await runSubagentCellFanout(input, ports({ run: async (s, c) => {
    levels.push(c.level); peak = Math.max(peak, ++active);
    await Promise.resolve(); active--;
    if (c.level === 0) throw new Error('retry');
    return { id: s.id, snapshot: c.snapshot, files: s.files, patch: s.id, ok: c.level === 2 };
  } }));
  expect(result.status).toBe('green'); expect(levels).toEqual([0, 1, 2, 0, 1, 2]); expect(peak).toBe(1);
});
test('empty and oversized inputs never plan; failed verification returns no patch', async () => {
  let calls = 0; const p = ports({ plan: async () => { calls++; return []; } });
  expect((await runSubagentCellFanout({ ...input, files: [] }, p)).status).toBe('blocked');
  // 출처: graphs/policies/subagent-cell-fanout.yaml — synthetic one-file ceiling exercises oversized input.
  expect((await runSubagentCellFanout(input, p, { maxFiles: input.files.length - 1 })).status).toBe('blocked'); expect(calls).toBe(0);
  const result = await runSubagentCellFanout(input, ports({ verify: async () => false }));
  expect(result.status).toBe('blocked'); expect(result.patch).toBeUndefined();
});
test('overlapping assignments re-slice; research findings reach makers', async () => {
  let plans = 0; let received = false;
  const p = ports();
  const result = await runSubagentCellFanout(input, ports({
    plan: async c => {
      if (++plans === 1) return [{ id: 'one', kind: 'make', files: input.files }, { id: 'two', kind: 'make', files: ['a.ts'] }];
      expect(c.conflicts).toEqual(['a.ts']);
      return [{ id: 'research', kind: 'research', files: input.files }, ...await p.plan(c)];
    },
    run: async (s, c) => {
      if (s.kind === 'research') return { id: s.id, snapshot: c.snapshot, files: [], patch: '', ok: true, output: 'finding' };
      received = c.findings[0]?.output === 'finding'; return p.run(s, c);
    },
  }));
  expect(result.status).toBe('green'); expect(plans).toBe(2); expect(received).toBe(true);
});
