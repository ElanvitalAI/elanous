import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getNodeKindRegistration, registerNodeKind, unregisterPluginNodeKind, type NodeKindEntry } from '../../../graph-kinds/registry.js';
import { playWeaveWithRunner } from '../../../graph-v2/play/play.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const prScenario: SimWorldScenario = {
  id: 'PLAY-NEVER-CALLS-A-PLUGIN-TOOL-FOR-REAL', title: 'Play uses stand-ins for plugin tools',
  async run(ctx) {
    const entries: NodeKindEntry[] = [
      { graph: 'harness', kind: 'simtools:http', plugin: 'simtools', description: 'http', core: false, egress: { hosts: ['example.test'] }, run: { http: { method: 'GET', url: 'https://example.test/' } } },
      { graph: 'harness', kind: 'simtools:mcp', plugin: 'simtools', description: 'mcp', core: false, run: { mcp: { server: 'demo', tool: 'demo', args: {} } } },
      { graph: 'harness', kind: 'simtools:skill', plugin: 'simtools', description: 'skill', core: false, run: { skill: { name: 'demo', prompt: 'hello' } } },
      { graph: 'harness', kind: 'simtools:cft', plugin: 'simtools', description: 'cft', core: false, run: { cft: { method: 'demo', config: {} } } },
    ];
    const registered: NodeKindEntry[] = [];
    try {
      for (const entry of entries) {
        if (!registerNodeKind(entry).ok) return simWorldFailure('registration failed', entry.kind);
        registered.push(getNodeKindRegistration('harness', entry.kind)!);
      }
      const yaml = `apiVersion: elanous.dev/graph/v2\ngraph: { id: sim-tools, version: 1.0.0, layer: flow, purpose: test }\nentry: http\nnodes:\n  - { id: http, type: 'simtools:http' }\n  - { id: mcp, type: 'simtools:mcp' }\n  - { id: skill, type: 'simtools:skill' }\n  - { id: cft, type: 'simtools:cft' }\nedges:\n  - { from: http, on: outcome, map: { ok: mcp, fail: failed } }\n  - { from: mcp, on: outcome, map: { ok: skill, fail: failed } }\n  - { from: skill, on: outcome, map: { ok: cft, fail: failed, failed: failed } }\n  - { from: cft, on: outcome, map: { ok: done, fail: failed } }\nterminal: [done, failed]\n`;
      const path = join(ctx.universeRoot, 'tools.yaml'); writeFileSync(path, yaml);
      const seen: string[] = [];
      const devices = {
        egressAllowlist: ['example.test'], fetch: async () => { seen.push('http'); return new Response('{}', { headers: { 'content-type': 'application/json' } }); },
        callMcp: async () => { seen.push('mcp'); return { content: [{ type: 'text', text: 'answer' }] }; },
        runSkill: async () => { seen.push('skill'); return 'answer'; },
        runCft: async () => { seen.push('cft'); return { answer: true }; },
      };
      const real = await runGraph(path, { quiet: true, deps: { root: ctx.universeRoot, toolNode: devices } });
      if (real.status !== 'done' || JSON.stringify(seen) !== '["http","mcp","skill","cft"]') return simWorldFailure(`real tools ${JSON.stringify({ status: real.status, seen, nodes: real.nodes })}`, 'real tools');
      seen.length = 0;
      const originalFetch = globalThis.fetch;
      let sends = 0;
      globalThis.fetch = (async () => { sends++; throw new Error('unexpected fetch'); }) as unknown as typeof fetch;
      try {
        // Enter through Play's runner callback while attaching independently observed outside devices.
        // Keep Play's own simulate port intact; if it is bypassed, actual dispatch reaches these devices.
        const play = await playWeaveWithRunner({ yaml, root: ctx.universeRoot }, (graphPath, options) => runGraph(graphPath, {
          ...options, deps: { ...options.deps, toolNode: { ...devices, ...options.deps?.toolNode } },
        }));
        if (!play.ok) return simWorldFailure('play failed', play.error);
        const calls = play.detail.calls.filter(c => c.kind === 'tool').map(c => c.nodeId);
        const outputs = play.play.outputs.filter(o => o.contract?.startsWith('tool:'));
        const bodies = outputs.map(o => o.body);
        const expected = [
          '(stub) tool:simtools:http · http',
          '(stub) tool:simtools:mcp · mcp',
          '(stub) tool:simtools:skill · skill',
          '(stub) tool:simtools:cft · cft',
        ];
        if (play.play.status !== 'done' || sends !== 0 || seen.length !== 0 || JSON.stringify(calls) !== '["http","mcp","skill","cft"]' || JSON.stringify(bodies) !== JSON.stringify(expected)) return simWorldFailure(`play stand-ins ${JSON.stringify({ status: play.play.status, sends, seen, calls, bodies })}`);
      } finally { globalThis.fetch = originalFetch; }
      ctx.recorder.event('plugin-tools', { playDeviceCalls: [...seen], playGlobalFetchCalls: sends });
      return { ok: true };
    } finally { for (const e of registered) unregisterPluginNodeKind('harness', e.kind, 'simtools', e); }
  },
};

// Exercise the real graph runner with a Play world and with fake real-run devices.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { spyOn } from 'bun:test';
import * as skillRunner from '../../../skills/runner.js';
import * as mcpCaller from '../../../cli/mcp-call.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

// Observe the actual fallback doors, not the simulated dependency. Both spies throw if reached;
// fetch also catches any network traffic from the real HTTP or MCP/skill implementations.
async function checkedPlay(yaml: string, root: string, name: string) {
  const originalFetch = globalThis.fetch;
  const outside = { fetch: 0, mcp: 0, skill: 0 };
  globalThis.fetch = (async () => { outside.fetch++; throw new Error('unexpected outside fetch'); }) as unknown as typeof fetch;
  const mcp = spyOn(mcpCaller, 'callDaemonMcpTool').mockImplementation(async () => { outside.mcp++; throw new Error('unexpected MCP'); });
  const skill = spyOn(skillRunner, 'runSkillEnvelope').mockImplementation(async () => { outside.skill++; throw new Error('unexpected skill'); });
  try {
    const simulated = await playWeave({ yaml, root });
    assert.deepEqual(outside, { fetch: 0, mcp: 0, skill: 0 }, `outside calls ${name}`);
    if (!simulated.ok) throw new Error(`Play ${name}: ${simulated.error}`);
    if (simulated.play.status !== 'done') {
      const state = join(root, 'weave-play', simulated.play.playId, 'state', 'graph-runs', simulated.play.graphId, `${simulated.play.runId}.json`);
      throw new Error(`Play ${name}: ${readFileSync(state, 'utf8')}`);
    }
    return simulated;
  } finally { globalThis.fetch = originalFetch; mcp.mockRestore(); skill.mockRestore(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAY-NEVER-CALLS-A-PLUGIN-TOOL-FOR-REAL', title: 'Play plugin tools use stand-ins',
  async run(ctx) {
    const prResult = await prScenario.run(ctx);
    if (!prResult.ok) return prResult;
    const runs: NodeKindEntry['run'][] = [
      { http: { method: 'GET', url: 'https://example.test/' } },
      { mcp: { server: 'example', tool: 'lookup' } },
      { skill: { name: 'example' } },
      { cft: { method: 'rca' } },
    ];
    const names = ['http', 'mcp', 'skill', 'cft'];
    const registered: NodeKindEntry[] = [];
    const priorConfig = getElanousConfigDirOverride(), priorConfigSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      for (let i = 0; i < names.length; i++) {
        const kind = `simtools:${names[i]}`;
        assert.deepEqual(registerNodeKind({ graph: 'harness', kind, plugin: 'simtools', description: 'synthetic', core: false, egress: { hosts: ['example.test'] }, run: runs[i] }), { ok: true });
        registered.push(getNodeKindRegistration('harness', kind)!);
      }
      for (const name of names) {
        const yaml = `apiVersion: elanous.dev/graph/v2\ngraph: { id: sim-${name}, version: 1.0.0, layer: flow, purpose: synthetic }\nentry: step\nnodes:\n  - { id: step, type: 'simtools:${name}' }\nedges:\n  - { from: step, on: outcome, map: { ok: done, done: done, fail: failed, failed: failed } }\nterminal: [done, failed]\n`;
        const path = join(ctx.universeRoot, `${name}.yaml`); writeFileSync(path, yaml);
        const answer = await checkedPlay(yaml, ctx.universeRoot, name);
        assert.deepEqual(answer.play.outputs.map(o => o.body), [`(stub) plugin tool · ${name}`], `Play answer ${name}`);
        let calls = 0;
        const real = await runGraph(path, { quiet: true, routeGraphEvents: false, deps: { root: ctx.universeRoot, toolNode: {
          fetch: async () => { calls++; return Response.json({ text: 'real-device' }); },
          callMcp: async () => { calls++; return { structuredContent: 'real-device' }; },
          runSkill: async () => { calls++; return 'real-device'; },
          runCft: async () => { calls++; return 'real-device'; },
        } } });
        assert.equal(real.status, 'done', `real ${name}`); assert.equal(calls, 1, `real device ${name}`);
        assert.match(readFileSync(real.statePath, 'utf8'), /real-device/);
      }
      // The called part lives in the test universe, never in the package's shipped parts.
      const units = join(ctx.universeRoot, 'graphs', 'units');
      mkdirSync(units, { recursive: true });
      writeFileSync(join(units, 'recipes.yaml'), '{}\n');
      for (const name of names) {
        writeFileSync(join(units, `sim-part-${name}.yaml`), `graph_id: sim-part-${name}\nversion: 1\nunit: { inputs: [], outputs: [result, evidence], exits: [done, failed] }\nentry_node: step\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: step, kind: 'simtools:${name}', recipe: none, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: step, on: outcome, map: { ok: done, done: done, fail: failed, failed: failed } }\n`);
        const parent = `graph_id: sim-parent-${name}\nversion: 1\nentry_node: part\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: part, kind: subgraph, recipe: none, call: 'sim-part-${name}@1', max_visits: 1, budget: { inner_steps: 5 }, contract: { inputs: [], tools: none, outputs: [result, evidence] } }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: part, on: outcome, map: { done: done, failed: failed } }\n`;
        const nested = await checkedPlay(parent, ctx.universeRoot, `part ${name}`);
        assert.deepEqual(nested.play.outputs.map(o => o.body), [`(stub) plugin tool · ${name}`], `part answer ${name}`);
        const parentPath = join(ctx.universeRoot, `parent-${name}.yaml`);
        writeFileSync(parentPath, parent);
        writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
        let nestedCalls = 0;
        const realNested = await runGraph(parentPath, { quiet: true, routeGraphEvents: false, deps: { root: ctx.universeRoot, toolNode: {
          fetch: async () => { nestedCalls++; return Response.json({ text: 'real-device' }); },
          callMcp: async () => { nestedCalls++; return { structuredContent: 'real-device' }; },
          runSkill: async () => { nestedCalls++; return 'real-device'; },
          runCft: async () => { nestedCalls++; return 'real-device'; },
        } } });
        assert.equal(realNested.status, 'done', `real part ${name}`);
        assert.equal(nestedCalls, 1, `real part device ${name}`);
      }
      ctx.recorder.event('tool-boundaries', { kinds: names, outside: 0 });
      return { ok: true };
    } finally {
      for (const entry of registered) unregisterPluginNodeKind('harness', entry.kind, 'simtools', entry);
      if (priorConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(priorConfig, priorConfigSource);
    }
  },
}];
