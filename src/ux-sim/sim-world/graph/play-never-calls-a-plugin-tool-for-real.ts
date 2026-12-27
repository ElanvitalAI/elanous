// Exercise the real graph runner with a Play world and with fake real-run devices.
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { spyOn } from 'bun:test';
import * as skillRunner from '../../../skills/runner.js';
import * as mcpCaller from '../../../cli/mcp-call.js';
import { join } from 'node:path';
import { registerNodeKind, getNodeKindRegistration, unregisterPluginNodeKind, type NodeKindEntry } from '../../../graph-kinds/registry.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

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
