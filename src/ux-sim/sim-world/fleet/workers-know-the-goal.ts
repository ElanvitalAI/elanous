// WORKERS-KNOW-THE-GOAL — the first real run of the six patterns (12-29): a worker was told «do only your part of the goal: which lines set the words of a placement» and never
// the goal. It answered about another placement, and the pattern ended «done». Real pattern, made-up members.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const doc = (goal: string, prompt?: string): string => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'parts' }, spec: { goal, bodies: { maker: { needs: { verbs: ['research'] } } }, failure: { retry: 0 },
  topology: { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['the cause', 'the readers'] }, shardSize: 1, maxShards: 2, ...(prompt ? { prompt } : {}) }, reduce: { strategy: 'concat' } } } });
async function workers(): Promise<unknown> {
  const play = async (goal: string, prompt?: string) => { const said: string[] = []; const r = await runUnionDocument(doc(goal, prompt), { now: () => 0, record() {}, launch: async ({ task }) => { said.push(task.prompt); return { ok: true, output: 'x' }; } }); assert.equal(r.record.endReason, 'done'); return said.sort(); };
  // C1: each worker gets its own part, the goal as material, and not the part of the other one.
  const goal = 'Repair the first placement in the grid and "nothing" else', a = await play(goal, 'Do only your part: {shard}');
  assert.equal(a.length, 2); assert.match(a[0]!, /^Do only your part: the cause\n/u); assert.match(a[1]!, /^Do only your part: the readers\n/u);
  for (const p of a) { assert.equal(JSON.parse(p.split('DATA: ')[1]!), goal); assert.match(p, /Do only your part of it/u); } assert.ok(!a[0]!.includes('the readers'));
  // E1: a prompt that names no place for the part still gets it. E2: a goal that holds the word for that place is told as it is.
  const b = await play('Say what {shard} means', 'Your part'); assert.match(b[0]!, /^Your part\n\nthe cause\n/u); assert.equal(JSON.parse(b[0]!.split('DATA: ')[1]!), 'Say what {shard} means');
  // E3: a document without a prompt of its own, or with the goal in it, is told the goal once, as before.
  for (const p of [...await play(goal), ...await play(goal, `${goal}. Part: {shard}`)]) { assert.equal(p.split(goal).length, 2, p); assert.ok(!p.includes('DATA:')); }
  return { told: a };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'WORKERS-KNOW-THE-GOAL', title: 'Each worker of a divided job is told the goal its part belongs to', async run(ctx) {
  try { ctx.recorder.event('workers', { seen: await workers() }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a worker does not know the goal'); }
} }];
