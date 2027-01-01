import { expect, test } from 'bun:test';
import { DOCTOR, nextFlowSteps, REPAIR, withAct, type FlowPolicy, type FlowRow, type Held } from './index.js';

const T0 = Date.parse('2026-12-23T12:00:00Z'), at = (min: number) => new Date(T0 + min * 60_000);
const p: FlowPolicy = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 2, repairsMax: 2 };
const held = (code: string, n: number): Held[] => Array.from({ length: n }, (_, i) => ({ id: `${code}-${i}`, code, since: at(-60 - i).toISOString(), why: `${code} holds it` }));
const ways = (code: string) => (code === 'rightly' ? null : code === 'none' ? [] : ['first', 'second']);
/** ticks with what waits at each; every step is taken */
function run(looks: readonly (readonly [min: number, held: readonly Held[] | null])[], policy = p) {
  let row: FlowRow | null = null; const said: string[] = [];
  for (const [min, all] of looks) {
    const r = nextFlowSteps(all, 1, row, policy, ways, at(min));
    row = r.steps.reduce(withAct, r.row);
    said.push([...r.undo.map(a => `undo ${a.code}:${a.way}`), ...r.steps.map(s => `${s.code}:${s.way}:${s.ids.length}`)].join(' ') || '-');
  }
  return { said, row: row! };
}

test('every cause gets its own step in one tick, the largest first, and what waits rightly gets none', () => {
  const all = [...held('small', 1), ...held('big', 5), ...held('none', 2), ...held('rightly', 9)];
  expect(run([[0, all], [10, all]]).said).toEqual([`big:first:2 none:${REPAIR}:2 small:first:1`, '-']);
});

test('two steps that change the same thing do not run side by side', () => {
  const all = [...held('small', 1), ...held('big', 5)];
  expect(run([[0, all], [10, all]], { ...p, touches: () => 'disk' }).said).toEqual(['big:first:2', '-']);
});

test('a step is judged by its own cause: one falls and goes on, the other is taken back and gets the next way', () => {
  const r = run([[0, [...held('a', 9), ...held('b', 3)]], [30, [...held('a', 4), ...held('b', 3)]], [31, [...held('a', 4), ...held('b', 3)]]]);
  expect(r.said).toEqual(['a:first:2 b:first:2', 'undo b:first a:first:2', 'b:second:2']);
  expect(r.row.acts.slice(0, 2)).toMatchObject([{ code: 'a', before: 9, after: 4, helped: true }, { code: 'b', before: 3, after: 3, helped: false }]);
});

test('the next way is tried on the same thing before its repair opens', () => {
  const one = held('big', 1);
  expect(run([0, 30, 31, 61, 62, 100].map(m => [m, one] as const)).said).toEqual(['big:first:1', 'undo big:first', 'big:second:1', 'undo big:second', `big:${REPAIR}:1`, '-']);
});

test('repair and doctor retain the bounded oldest held goal IDs', () => {
  const all = held('none', 3);
  const row = nextFlowSteps(all, 1, null, p, ways, at(0)).row;
  const repair = nextFlowSteps(all, 1, { ...row, repairs: { none: 0 } }, p, ways, at(0)).steps[0]!;
  const doctor = nextFlowSteps(all, 1, { ...row, repairs: { none: 2 } }, p, ways, at(0)).steps[0]!;
  expect(repair.way).toBe(REPAIR);
  expect(doctor.way).toBe(DOCTOR);
  expect(repair.ids).toEqual(['none-2', 'none-1']);
  expect(doctor.ids).toEqual(['none-2', 'none-1']);
  expect(repair.heldIds).toEqual(['none-2', 'none-1']);
  expect(doctor.heldIds).toEqual(['none-2', 'none-1']);
});

test('what waits was not read: nothing is judged and nothing is done', () => {
  const r = run([[0, held('big', 9)], [31, null], [40, held('big', 3)]]);
  expect(r.said).toEqual(['big:first:2', '-', 'big:first:2']);
  expect(r.row.acts[0]).toMatchObject({ before: 9, after: 3, helped: true });
});

test('a cause that outlives two repairs goes to RUN-DOCTOR once; when it ends the count starts again', () => {
  const none = held('none', 1);
  const r = run([[0, none], [360, none], [720, none], [1080, none], [1440, none], [1450, []], [1460, none]]);
  expect(r.said).toEqual([`none:${REPAIR}:1`, `none:${REPAIR}:1`, `none:${DOCTOR}:1`, '-', '-', '-', `none:${REPAIR}:1`]);
});
