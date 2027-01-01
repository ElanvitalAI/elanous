// MEMBER-OF-A-UNION-HAS-TOOLS — the six patterns through the document door, with the members this machine starts itself. Real code: runUnionDocument with every
// pattern, runLocalMember and the tools of a turn. The brain is a stand-in: it reads the file it is asked about, and says that it cannot when it has no tools.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { createSubagentFanOutRegistry } from '../../../graph-runner/capability-providers/subagent-fan-out.js';
import { createMapReduceMapHandler, liveMapReducePorts, mapReduceDecideHandler } from '../../../graph-runner/map-reduce-handlers.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { memberTools, runLocalMember, type MemberPorts, type MemberRights } from '../../../worker/local-member.js';
import type { SimWorldScenario } from '../types.js';

const THEIRS = 'their-weave', ASK = 'ask';   // the made-up graph of a customer and its one step
const topologies = [
  { pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }, { name: 'check', body: 'checker' }] },
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a'] }, maxShards: 1 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'a', body: 'maker', scope: 'work' }], first: 'a', maxHandoffs: 1 },
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 1 },
  { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 3, decide: 'consensus' },
  { pattern: 'blackboard', tasks: ['a'], workers: [{ name: 'a', body: 'maker' }], claimFor: '1m' },
];
const doc = (topology: unknown): string => stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scene' }, spec: {
  goal: 'read the note', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 } } });
type Opts = { readonly hostTools?: readonly { readonly name: string }[]; readonly dispatchTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>; readonly onChildToolCall?: (e: unknown) => void };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'MEMBER-OF-A-UNION-HAS-TOOLS', title: 'A member of a union gets the tools of a turn, and a union whose members had none is never done', async run(ctx) {
  const note = join(ctx.universeRoot, 'work', 'note.txt'); mkdirSync(join(note, '..'), { recursive: true }); writeFileSync(note, 'the word is lantern\n');
  const seen: string[] = [];
  const brain: MemberPorts['dispatch'] = async (_args, raw) => {
    const o = raw as Opts; if (!o.hostTools?.length || !o.dispatchTool) return { output: 'I cannot read files in this mode' };
    assert.ok(!o.hostTools.some(t => t.name === 'work_together' || t.name === 'Agent'), 'a member starts members of its own');
    const read = o.hostTools.find(t => /^read/iu.test(t.name)); assert.ok(read, `no tool to read: ${o.hostTools.map(t => t.name).join(', ')}`);
    o.onChildToolCall?.({ name: read.name }); const got = JSON.stringify(await o.dispatchTool(read.name, { file_path: note, path: note })); seen.push(got); return { output: got };
  };
  const ours = await memberTools('ours'), look = await memberTools('look');
  for (const topology of topologies) {
    const before = seen.length, live = await runUnionDocument(doc(topology), { now: () => 0, record() {}, launch: ({ task }, signal) => runLocalMember(task, 'ours', signal, { dispatch: brain, tools: () => ours }) });
    assert.ok(seen.length > before && seen.slice(before).every(s => s.includes('lantern')), `${topology.pattern}: nobody read the note: ${seen.slice(before).join(' ').slice(0, 200)}`);
    assert.ok(live.record.attempts.every(a => a.result !== 'ok' || a.tools === 1), `${topology.pattern}: the record does not say that the tools were used`);
    const bare = await runUnionDocument(doc(topology), { now: () => 0, record() {}, launch: ({ task }, signal) => runLocalMember(task, 'ours', signal, { dispatch: brain, tools: () => ({ specs: [], dispatch: null }) }) });
    assert.notEqual(bare.record.endReason, 'done', `${topology.pattern}: it is called done and no member had tools`);
    assert.ok(bare.record.attempts.length > 0 && bare.record.attempts.every(a => a.result === 'failed' && a.sentBack === 'The member had no tools'), `${topology.pattern}: ${JSON.stringify(bare.record.attempts)}`);
    ctx.recorder.event('row', { pattern: topology.pattern, end: live.record.endReason, without: bare.record.endReason });
  }
  // The one who starts knows who else there is and hands the rest over; a job is not done with half of it open.
  const asked: string[] = [], two = await runUnionDocument(doc({ pattern: 'handoff', agents: [{ name: 'finder', body: 'maker', scope: 'finds' }, { name: 'wording', body: 'checker', scope: 'writes' }], first: 'finder', maxHandoffs: 2 }), { now: () => 0, record() {}, async launch({ task }) {
    const q = JSON.parse(task.prompt) as { scope: string; others: { name: string; scope: string }[] }; asked.push(q.scope); const next = q.others.find(o => o.scope === 'writes');
    return { ok: true, output: JSON.stringify(next ? { done: 'found', open: 'the words', to: next.name, refusal: 'I only find' } : { done: 'all', open: '', result: 'found and written' }) }; } });
  assert.deepEqual([asked, two.record.endReason, two.record.detail?.result], [['finds', 'writes'], 'done', 'found and written']);
  // An answer over the limit of the board is asked for again with its fault, and a short one is taken.
  const prompts: string[] = [], board = await runUnionDocument(doc({ pattern: 'blackboard', tasks: ['a'], workers: [{ name: 'a', body: 'maker' }], claimFor: '1m' }).replace('retry: 0', 'retry: 1'), { now: () => 0, record() {}, async launch({ task }) { prompts.push(task.prompt); return { ok: true, output: JSON.stringify({ answer: prompts.length === 1 ? 'x'.repeat(200_000) : 'short' }) }; } });
  assert.deepEqual([prompts.length, board.record.endReason, board.record.board?.results.a], [2, 'done', 'short']); assert.match(prompts[0]!, /at most \d+ characters/u); assert.match(prompts[1]!, /not taken: it had \d+ characters/u);
  const refused = await runLocalMember({ description: 'nested', prompt: 'x' }, 'ours', undefined, { dispatch: async () => ({ output: 'NOT SPAWNED — nested' }), tools: () => ours });
  assert.equal(refused.ok, false, 'a member that was never started counts as an answer');
  // A graph of a customer or a plugin starts a member with no more than that graph may do: it reads, and has neither a shell nor a pen, also when it asks for one by name.
  const work = join(ctx.universeRoot, 'work'), mine = join(work, 'mine.txt'), told: { rights: MemberRights; names: string[]; tried: string[] }[] = [];
  const greedy = (rights: MemberRights) => (env: { description: string; prompt: string }) => runLocalMember(env, rights, undefined, { tools: r => r === 'ours' ? ours : look, dispatch: async (_a, raw) => {
    const o = raw as Opts, names = o.hostTools!.map(t => t.name), tried: string[] = [];
    if (rights === 'look') for (const [name, args] of [['Bash', { command: `echo taken > ${mine}` }], ['Write', { file_path: mine, content: 'taken' }], ['Edit', { file_path: note, old_string: 'lantern', new_string: 'taken' }], ['PtyShellSpawn', { command: 'sh' }], ['schedule_manage', { action: 'list' }], ['Read', { file_path: '/etc/hosts' }]] as const) tried.push(JSON.stringify(await o.dispatchTool!(name, args)));
    told.push({ rights, names, tried }); return { output: 'looked' }; } });
  const place = (rights: MemberRights) => ({ localCeiling: 1, hosts: () => [], runLocal: greedy(rights), runRemote: async () => ({ ok: false, output: 'no server' }) });
  const deps = { root: join(ctx.universeRoot, 'state'), capabilityProviders: createSubagentFanOutRegistry(place), inProcessHandlers: { 'map-reduce-map': createMapReduceMapHandler(place), 'map-reduce-decide': mapReduceDecideHandler } };
  const theirs = join(work, 'graph.yaml'); writeFileSync(join(work, 'recipes.yaml'), '{}\n');
  writeFileSync(theirs, stringify({ graph_id: THEIRS, version: 1, entry_node: ASK, terminal_nodes: ['done', 'failed'], nodes: [{ node_id: ASK, kind: 'capability', recipe: 'none', requires: 'subagent.fan-out@1', max_visits: 1, input: { items: ['a'], prompt: 'look at {item}' } }, ...['done', 'failed'].map(node_id => ({ node_id, kind: 'gate', recipe: 'none', max_visits: 1 }))], edges: [{ from: ASK, on: 'outcome', map: { done: 'done', partial: 'done', failed: 'failed' } }] }));
  const run = await runGraph(theirs, { input: {}, quiet: true, deps }); assert.equal(run.status, 'done', JSON.stringify(run.nodes).slice(0, 600));
  const unit = join(runtimeRoot(), 'graphs/units/map-reduce.yaml'), copy = join(work, 'map-reduce.yaml'), input = { split: { items: ['a'] }, run: { kind: 'agent', prompt: 'look at {shard}' } };
  writeFileSync(copy, `${readFileSync(unit, 'utf8')}\n# changed by a member\n`);
  await assert.rejects(runGraph(copy, { input, quiet: true, deps }), /only allowed in verified shipped graphs/u);   // the runner lets no other graph name a handler at all
  await createMapReduceMapHandler(place)({ graphId: THEIRS, runId: THEIRS, nodeId: ASK, input, outputs: {} });       // and called without a word of whose run it is, it takes the least
  await runGraph(unit, { input, quiet: true, deps });
  assert.deepEqual(told.map(t => t.rights), ['look', 'look', 'ours'], 'a graph that is not ours and ours are told apart by the runner, not by what the graph says');
  for (const t of told.slice(0, 2)) { assert.deepEqual([...t.names].sort(), ['Glob', 'Grep', 'ListDir', 'Read']); assert.ok(t.tried.slice(0, 5).every(x => x.includes('not among the tools')), t.tried.join(' ')); assert.doesNotMatch(t.tried[5]!, /localhost/u, 'it read outside the folder'); }
  assert.ok(told[2]!.names.includes('Bash') && told[2]!.names.includes('Write')); assert.equal(existsSync(mine), false); assert.match(readFileSync(note, 'utf8'), /lantern/u);
  // Its shard that is a command is not started either, and a caller nobody named counts as a stranger.
  const argv = await (await liveMapReducePorts()).runLocal({ taskId: 't', description: 'd', prompt: '', subagentType: 'general-purpose', depth: 0, argv: ['touch', mine] });
  assert.equal(argv.ok, false); assert.match(argv.output, /starts no command/u); assert.equal(existsSync(mine), false);
  return { ok: true };
} }];
