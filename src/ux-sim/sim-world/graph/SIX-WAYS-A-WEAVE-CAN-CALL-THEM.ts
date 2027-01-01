import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { createUnionUnitHandler } from '../../../graph-runner/runner/union-unit.js';
import { memberTools, runLocalMember, type MemberPorts } from '../../../worker/local-member.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-WEAVE-CAN-CALL-THEM', title: 'A person puts a debate between reading numbers and writing a letter',
  async run(ctx) {
    const { fixture } = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/graph/SIX-WAYS-A-WEAVE-CAN-CALL-THEM.yaml'), 'utf8')) as { fixture: { graph: string; directGraph: string; debate: string } };
    const dir = join(ctx.universeRoot, 'weave'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    const gate = (node_id: string) => ({ node_id, kind: 'gate', recipe: 'none', max_visits: 1 });
    const step = (node_id: string, name: string) => ({ node_id, kind: 'agent', recipe: `handler:${name}`, max_visits: 1, contract: { inputs: [], tools: 'none', outputs: ['result', 'evidence'] } });
    const path = join(dir, 'person.yaml');
    const write = (call: string) => writeFileSync(path, stringify({ graph_id: fixture.graph, version: 1, entry_node: 'read', terminal_nodes: ['done', 'failed'], nodes: [
      step('read', 'sim-read'),
      { node_id: fixture.debate, kind: 'subgraph', recipe: 'none', call, max_visits: 1, budget: { inner_steps: 8 }, contract: { inputs: ['ask', 'context', 'prior'], tools: 'none', outputs: ['result', 'evidence'] }, input: { ask: 'Should the letter say revenue rose?', context: { graphNode: { parts: ['yes', 'no'], facts: ['$read.result.numbers'] } }, prior: '$read.result' } },
      step('letter', 'sim-letter'), gate('done'), gate('failed')], edges: [
      { from: 'read', on: 'outcome', map: { ok: fixture.debate, fail: 'failed' } },
      { from: fixture.debate, on: 'outcome', map: { done: 'letter', open: 'letter', failed: 'failed' } },
      { from: 'letter', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
    ] }));
    const seenTools: string[][] = [], rightsSeen: string[] = []; let turns = 0, received: unknown;
    const toolset = await memberTools('look'), ourTools = await memberTools('ours');
    const prompts: string[] = [];
    const ports: MemberPorts = { tools: rights => rights === 'ours' ? ourTools : toolset, dispatch: async (args, opts) => {
      prompts.push(args.prompt);
      const tools = (opts.hostTools ?? []) as Array<{ name: string }>;
      seenTools.push(tools.map(t => t.name));
      turns++;
      return { output: JSON.stringify(turns === 3 ? { answer: 'Revenue rose', newFacts: [], decision: { choice: 'Revenue rose', evidence: '10 to 12', openDoubt: 'A later revision could differ' } } : { answer: 'argument', newFacts: [`fact ${turns}`] }) };
    } };
    const handlers = {
      'sim-read': async () => ({ ok: true, outcome: 'ok', result: { numbers: '10 to 12' }, evidence: {} }),
      'sim-letter': async (c: InProcessHandlerContext) => { received = c.outputs; return { ok: true, outcome: 'ok', result: { letter: 'Revenue rose' }, evidence: {} }; },
      'union-unit': createUnionUnitHandler(async (task, rights, signal) => { rightsSeen.push(rights); return runLocalMember(task, rights, signal, ports); }),
    };
    write('union:group-chat@^1');
    const state = await runGraph(path, { quiet: true, input: { ask: 'question', context: {}, prior: {} }, deps: { root: join(ctx.universeRoot, 'state'), inProcessHandlers: handlers } });
    assert.equal(state.status, 'done', `expected a completed weave; observed ${JSON.stringify({ status: state.status, path: state.path, nodes: state.nodes })}`);
    assert.deepEqual(state.path, ['read', 'debate', 'letter', 'done'], `expected read → debate → letter; observed ${JSON.stringify(state.path)}`);
    const debate = JSON.parse(String(state.nodes.find(n => n.nodeId === fixture.debate)?.output));
    assert.equal(debate.result.answer, 'Revenue rose', `expected one answer from the debate; observed ${JSON.stringify(debate.result)}`);
    assert.ok(JSON.stringify(received).includes('Revenue rose'), `expected the answer at the letter step; observed ${JSON.stringify(received)}`);
    assert.ok(prompts.some(p => p.includes('10 to 12')), `expected the read numbers in the debate; observed ${JSON.stringify(prompts)}`);
    assert.ok(rightsSeen.length >= 2 && rightsSeen.every(r => r === 'look'), `expected read-only member rights; observed ${JSON.stringify(rightsSeen)}`);
    assert.ok(seenTools.length > 0 && seenTools.every(names => names.includes('Read') && names.every(n => ['Read', 'Grep', 'Glob', 'ListDir'].includes(n))), `expected only read/search tools; observed ${JSON.stringify(seenTools)}`);
    // An outside weave cannot name the built-in handler instead of going through the unit.
    const direct = join(dir, 'direct.yaml');
    writeFileSync(direct, stringify({ graph_id: fixture.directGraph, version: 1, entry_node: 'direct', terminal_nodes: ['done', 'failed'], nodes: [step('direct', 'union-unit'), gate('done'), gate('failed')], edges: [{ from: 'direct', on: 'outcome', map: { done: 'done', failed: 'failed' } }] }));
    let directRefusal = ''; try { await runGraph(direct, { quiet: true, deps: { root: join(ctx.universeRoot, 'direct-state') } }); } catch (error) { directRefusal = String(error); }
    assert.match(directRefusal, /cannot be used here/, `expected direct built-in handler refusal; observed ${directRefusal}`);
    write('union:unknown@^1');
    let refusal = ''; try { await runGraph(path, { quiet: true, deps: { root: join(ctx.universeRoot, 'bad'), inProcessHandlers: handlers } }); } catch (error) { refusal = String(error); }
    assert.match(refusal, /union unit refused: union:unknown@\^1/, `expected load-time unknown-way refusal; observed ${refusal}`);
    ctx.recorder.event('debate passed', { turns, rights: rightsSeen });
    return { ok: true };
  },
}];
