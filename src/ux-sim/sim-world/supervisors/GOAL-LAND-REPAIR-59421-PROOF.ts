import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getNodeKindRegistration, registerNodeKind, unregisterPluginNodeKind, type NodeKindEntry } from '../../../graph-kinds/registry.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { simWorldScenarios as pluginToolScenarios } from '../graph/play-never-calls-a-plugin-tool-for-real.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59421-PROOF',
  title: 'Play reaches subsequent steps in an operations weave with unstubbed plugin tools',
  async run(ctx) {
    const entries: NodeKindEntry[] = [
      { graph: 'harness', kind: 'simtools:proof-http', plugin: 'simtools', description: 'http', core: false, egress: { hosts: ['example.test'] }, run: { http: { method: 'GET', url: 'https://example.test/' } } },
      { graph: 'harness', kind: 'simtools:proof-mcp', plugin: 'simtools', description: 'mcp', core: false, run: { mcp: { server: 'demo', tool: 'demo', args: {} } } },
      { graph: 'harness', kind: 'simtools:proof-skill', plugin: 'simtools', description: 'skill', core: false, run: { skill: { name: 'demo', prompt: 'hello' } } },
      { graph: 'harness', kind: 'simtools:proof-cft', plugin: 'simtools', description: 'cft', core: false, run: { cft: { method: 'demo', config: {} } } },
    ];
    const registered: NodeKindEntry[] = [];
    const originalFetch = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async () => { fetches++; throw new Error('unexpected fetch'); }) as unknown as typeof fetch;
    try {
      const baseResult = await pluginToolScenarios[0]!.run(ctx);
      if (!baseResult.ok) return baseResult;
      for (const entry of entries) {
        const reg = registerNodeKind(entry);
        if (!reg.ok) return simWorldFailure('registration failed', entry.kind);
        registered.push(getNodeKindRegistration('harness', entry.kind)!);
      }
      const yaml = [
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: ops-plugin-proof, version: 1.0.0, layer: flow, purpose: proof }',
        'loop:',
        '  root: ops',
        '  stage: live',
        '  trigger: { events: [test] }',
        'entry: http',
        'nodes:',
        "  - { id: http, type: 'simtools:proof-http' }",
        "  - { id: mcp, type: 'simtools:proof-mcp' }",
        "  - { id: skill, type: 'simtools:proof-skill' }",
        "  - { id: cft, type: 'simtools:proof-cft' }",
        '  - { id: followup, type: judge, with: { prior: "$cft.result" } }',
        'edges:',
        '  - { from: http, on: outcome, map: { ok: mcp, fail: failed } }',
        '  - { from: mcp, on: outcome, map: { ok: skill, fail: failed } }',
        '  - { from: skill, on: outcome, map: { ok: cft, fail: failed, failed: failed } }',
        '  - { from: cft, on: outcome, map: { ok: followup, fail: failed } }',
        '  - { from: followup, on: outcome, map: { ok: done, fail: failed } }',
        'terminal: [done, failed]',
      ].join('\n');
      const play = await playWeave({ yaml, root: join(ctx.universeRoot, 'ops-proof'), requireStandIns: true });
      if (!play.ok) return simWorldFailure('ops weave play failed', play.error);
      assert.equal(play.play.status, 'done');
      const visited = play.play.steps.filter(s => s.type === 'node-enter').map(s => s.node);
      assert.deepEqual(visited, ['http', 'mcp', 'skill', 'cft', 'followup', 'done']);
      assert.equal(fetches, 0);
      ctx.recorder.event('land-repair.59421', { status: play.play.status, steps: visited, fetches });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('PR 59421 proof failed', String(error));
    } finally {
      globalThis.fetch = originalFetch;
      for (const e of registered) unregisterPluginNodeKind('harness', e.kind, 'simtools', e);
    }
  },
}];
