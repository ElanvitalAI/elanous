// UNTRUSTED-GRAPH-CANNOT-EXECUTE. 12-24: a weave in a plugin's folder with `type: execute` and `context.action: trigger.revive` ran `eln loop trigger revive`, and
// nobody was asked. Here the real runner, the real handler, the real CLI and the real trigger registry of a temporary state folder run each way to that door.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import type { GraphRunOptions } from '../../../graph-runner/runner-types.js';
import { shippedGraphFile } from '../../../graph-runner/shipped-graph.js';
import { createTaExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..'), EXECUTE = join(REPO, 'graphs/units/verbs/execute.yaml'), OPS = join(REPO, 'graphs/work/ops-action.yaml'), TRIGGER = 'synthetic-retired-trigger';
const CONTRACT = 'contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence, undo] }', EXITS = 'map: { done: done, rework: failed, needs-human: failed, failed: failed }';
const weave = (id: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: A graph that is not ours }
entry: act
terminal: [done, failed]
nodes:
  - { id: act, type: execute, ${CONTRACT} }
edges:
  - { from: act, on: outcome, ${EXITS} }
`;
const old = (id: string, node: string) => `graph_id: ${id}
version: 1
launcher: graph-run
entry_node: act
terminal_nodes: [done, failed]
nodes:
  - { node_id: act, max_visits: 1, ${node} }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: act, on: outcome, ${EXITS} }
`;
const REFUSED = /only for graphs that come with Elanous/u;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'UNTRUSTED-GRAPH-CANNOT-EXECUTE', title: 'A graph that is not ours gets no registered action done, on no way round, and our own graphs do, also after an install', async run(ctx) {
  const root = ctx.universeRoot, db = openTriggerRegistry(root);
  const stage = (): string => (db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(TRIGGER) as { stage: string }).stage;
  const retire = (): void => { db.run(`INSERT OR REPLACE INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at) VALUES (?, ?, 'synthetic', 'retired', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, [TRIGGER, JSON.stringify({ graphId: TRIGGER, file: 'synthetic.yaml' })]); };
  const context = { action: 'trigger.revive', params: { graphId: TRIGGER }, undo: 'Retire it again', approvedBy: 'somebody' }, input = { ask: 'Bring it back', context, prior: {} };
  const go = (path: string, more: Partial<GraphRunOptions> = {}) => runGraph(path, { input, quiet: true, routeGraphEvents: false, ...more, deps: { root, ...more.deps } });
  const file = (folder: string, name: string, text: string): string => { const dir = join(root, folder); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'recipes.yaml'), '{}\n'); const path = join(dir, name); writeFileSync(path, text); return path; };
  const refused = (what: string, run: Awaited<ReturnType<typeof runGraph>>): void => { assert.equal(run.status, 'failed', what); assert.match(JSON.stringify(run), REFUSED, what); assert.equal(stage(), 'retired', `${what}: the trigger is on`); ctx.recorder.event('refused', { what }); };
  retire();

  // Not ours: a plugin's weave, a member's old-form graph with the handler itself, both approved by «somebody», and a changed copy of ours at our own path.
  refused('a plugin\'s weave', await go(file('plugins/some/graphs', 'graph.yaml', weave('plugin-weave'))));
  refused('a member\'s graph with the handler', await go(file('member', 'graph.yaml', old('member-graph', "kind: agent, recipe: 'handler:ta-execute'"))));
  refused('a graph through our unit', await go(file('member', 'unit.yaml', old('through-our-unit', `kind: subgraph, recipe: none, call: verb-execute@1, budget: { inner_steps: 2 }, ${CONTRACT}`))));
  const text = readFileSync(EXECUTE, 'utf8'); refused('a changed copy at our path', await go(EXECUTE, { graphSource: `${text}# changed\n` }));
  assert.equal(shippedGraphFile(dirname(EXECUTE), text), undefined, 'a path of ours that cannot be read counts as ours');
  refused('the same text in another folder', await go(file('copy', 'execute.yaml', text)));
  // … a handler of a foreign graph that starts one of our graphs, and our graph resumed alone after a foreign one had called it.
  let inside: Awaited<ReturnType<typeof runGraph>> | undefined;
  await go(file('member', 'round.yaml', old('round-about', "kind: agent, recipe: 'handler:starts-ours'")), { deps: { inProcessHandlers: { 'starts-ours': async () => { inside = await go(EXECUTE); return { ok: true, outcome: 'done', result: 'ran', evidence: {}, undo: 'none' }; } } } });
  refused('our graph started by a foreign one', inside!);
  assert.equal(readGraphRun('verb-execute', inside!.runId, root).foreignCaller, true);
  refused('… and resumed alone', await runGraph(EXECUTE, { resumeRunId: inside!.runId, resumeGraphId: 'verb-execute', fromNodeId: 'execute', quiet: true, routeGraphEvents: false, deps: { root } }));
  // An action somebody registers tomorrow is closed too, without a line about it.
  let ran = 0; const tomorrow = createTaExecuteHandler({ executors: { 'pay.somebody': () => { ran++; return { ok: true, result: {}, undo: 'pay back' }; } } });
  await go(file('member', 'tomorrow.yaml', weave('tomorrow')), { input: { ...input, context: { ...context, action: 'pay.somebody' } }, deps: { inProcessHandlers: { 'ta-execute': tomorrow } } }); assert.equal(ran, 0, 'a new action was open');
  await go(EXECUTE, { input: { ...input, context: { ...context, action: 'pay.somebody' } }, deps: { inProcessHandlers: { 'ta-execute': tomorrow } } }); assert.equal(ran, 1, 'a new action is closed for us');

  // Ours: the unit alone, and our graph that calls it.
  assert.equal((await go(EXECUTE)).path.at(-1), 'done'); assert.equal(stage(), 'live'); retire();
  const ops = await go(OPS); assert.equal(ops.unitCalls?.find(c => c.unit === 'verb-execute')?.exit, 'done', JSON.stringify(ops.nodes)); assert.equal(stage(), 'live', 'our own graph cannot act any more'); retire();

  // An install in the middle: the run began with the text of the old package, the new package has another text. It goes on; a copy with the same story does not.
  const home = mkdtempSync(join(tmpdir(), 'install-')), pack = (id: string): string => join(home, 'versions', id, 'node_modules/elanous');
  try {
    const now = pack('new'); mkdirSync(now, { recursive: true });
    for (const part of ['src', 'graphs', 'bin', 'scripts', 'plugins', 'package.json', 'tsconfig.json']) cpSync(join(REPO, part), join(now, part), { recursive: true, filter: from => !/\.test\.tsx?$/u.test(from) });
    for (const part of ['node_modules', 'apps']) symlinkSync(join(REPO, part), join(now, part));
    const place = 'graphs/units/verbs/execute.yaml', was = join(pack('old'), place), copied = join(home, 'copy', place);
    for (const at of [was, copied]) { mkdirSync(dirname(at), { recursive: true }); cpSync(join(dirname(EXECUTE), 'recipes.yaml'), join(dirname(at), 'recipes.yaml')); writeFileSync(at, `${text}# the text before the install\n`); }
    const program = join(now, 'resume.ts');
    writeFileSync(program, `import { runGraph } from './src/graph-runner/runner.ts';\nconst [path, runId, root] = process.argv.slice(2) as [string, string, string];\nconst run = await runGraph(path, { resumeRunId: runId, resumeGraphId: 'verb-execute', fromNodeId: 'execute', quiet: true, routeGraphEvents: false, deps: { root } });\nconsole.log('RESULT ' + JSON.stringify({ last: run.path.at(-1), nodes: run.nodes }));\n`);
    const goesOn = async (path: string): Promise<string> => {
      const runId = crypto.randomUUID();
      // The step fails before it did anything; a run whose action may have happened waits for a person instead.
      assert.equal((await go(path, { runId, deps: { inProcessHandlers: { 'ta-execute': async () => ({ ok: false, outcome: 'failed', result: {}, error: 'the server was full', evidence: {}, undo: 'none' }) } } })).status, 'failed');
      return execFileSync(process.execPath, [program, path, runId, root], { cwd: now, encoding: 'utf8', timeout: 240_000, env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_RUNTIME_ROOT: REPO } }).split('\n').find(l => l.startsWith('RESULT ')) ?? '';
    };
    const said = await goesOn(was); assert.match(said, /"last":"done"/u, said); assert.equal(stage(), 'live', 'an install cut our own run off'); retire();
    const copy = await goesOn(copied); assert.match(copy, REFUSED, copy); assert.equal(stage(), 'retired');
    ctx.recorder.event('install', { goesOn: true, copy: 'refused' });
  } finally { rmSync(home, { recursive: true, force: true }); }
  return { ok: true };
} }];
