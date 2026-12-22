import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { declaredAfter } from './declared-order.js';
import { tickLand, type PrInfo } from './land-graph.js';

const head = 'a'.repeat(40);
const target: PrInfo = { number: 11, head, base: 'main', draft: false, state: 'OPEN', title: 'target', author: 'TC', files: ['src/x.ts'], body: '착지 순서: after #12' };
const dependency: PrInfo = { ...target, number: 12, body: '', state: 'OPEN' };
const receipt = { dir: '/r', head, host: 'minim5', focused: ['src/x.test.ts'], rawDir: '/raw' };
async function run(dep: PrInfo) {
  const root = mkdtempSync(join(tmpdir(), 'declared-order-'));
  const org = join(root, 'federation.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const landed: number[] = [];
  const result = await tickLand({ now: () => new Date('2026-11-28T00:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 1, org: { path: org },
    listPrs: async () => [target], prNow: async n => n === 11 ? target : n === 12 ? dep : null,
    receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async p => { landed.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
  });
  return { result, landed };
}
test('declared predecessor blocks until merged', async () => {
  const r = await run(dependency);
  expect(r.landed).toEqual([]);
  // Two order gates word it differently (orderedAfter #40680: «not merged or unreadable» · checkDeclaredOrder: «not merged»); the rule is
  // the same — a wait that names the unmerged predecessor.
  expect(r.result.decisions[0]).toMatchObject({ pr: 11, action: 'wait' });
  expect(r.result.decisions[0]?.why).toMatch(/^ordered-after #12 not merged\b/);
});
test('merged predecessor permits landing without OP HOLD', async () => {
  const r = await run({ ...dependency, state: 'MERGED' });
  expect(r.landed).toEqual([11]);
});
test('cycle is refused', async () => {
  const r = await run({ ...dependency, body: 'after: #11' });
  expect(r.landed).toEqual([]);
  expect(r.result.decisions[0]).toMatchObject({ action: 'refuse', why: 'ordered-after cycle at #11' });
});
test('accepts both declared forms', () => {
  expect(declaredAfter('after: #12\n착지 순서: after #13')).toEqual([12, 13]);
});
