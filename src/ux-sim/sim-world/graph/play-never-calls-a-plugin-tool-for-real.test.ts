import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getNodeKindRegistration, registerNodeKind, unregisterPluginNodeKind, type NodeKindEntry } from '../../../graph-kinds/registry.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { simWorldScenarios } from './play-never-calls-a-plugin-tool-for-real.js';

test('both plugin tool scenarios run through the real graph runner', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'play-plugin-tools-'));
  try {
    const events: string[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event(name: string) { events.push(name); } } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['plugin-tools', 'tool-boundaries']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('Play reaches subsequent steps in an operations weave with unstubbed plugin tools', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'play-ops-plugin-tools-'));
  const entries: NodeKindEntry[] = [
    { graph: 'harness', kind: 'simtools:ops-http', plugin: 'simtools', description: 'http', core: false, egress: { hosts: ['example.test'] }, run: { http: { method: 'GET', url: 'https://example.test/' } } },
    { graph: 'harness', kind: 'simtools:ops-mcp', plugin: 'simtools', description: 'mcp', core: false, run: { mcp: { server: 'demo', tool: 'demo', args: {} } } },
    { graph: 'harness', kind: 'simtools:ops-skill', plugin: 'simtools', description: 'skill', core: false, run: { skill: { name: 'demo', prompt: 'hello' } } },
    { graph: 'harness', kind: 'simtools:ops-cft', plugin: 'simtools', description: 'cft', core: false, run: { cft: { method: 'demo', config: {} } } },
  ];
  const registered: NodeKindEntry[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('unexpected fetch'); }) as unknown as typeof fetch;
  try {
    for (const entry of entries) {
      expect(registerNodeKind(entry).ok).toBe(true);
      registered.push(getNodeKindRegistration('harness', entry.kind)!);
    }
    const yaml = [
      'apiVersion: elanous.dev/graph/v2',
      'graph: { id: ops-plugin-tools, version: 1.0.0, layer: flow, purpose: test }',
      'loop:',
      '  root: ops',
      '  stage: live',
      '  trigger: { events: [test] }',
      'entry: http',
      'nodes:',
      "  - { id: http, type: 'simtools:ops-http' }",
      "  - { id: mcp, type: 'simtools:ops-mcp' }",
      "  - { id: skill, type: 'simtools:ops-skill' }",
      "  - { id: cft, type: 'simtools:ops-cft' }",
      '  - { id: followup, type: judge, with: { prior: "$cft.result" } }',
      'edges:',
      '  - { from: http, on: outcome, map: { ok: mcp, fail: failed } }',
      '  - { from: mcp, on: outcome, map: { ok: skill, fail: failed } }',
      '  - { from: skill, on: outcome, map: { ok: cft, fail: failed, failed: failed } }',
      '  - { from: cft, on: outcome, map: { ok: followup, fail: failed } }',
      '  - { from: followup, on: outcome, map: { ok: done, fail: failed } }',
      'terminal: [done, failed]',
    ].join('\n');
    const play = await playWeave({ yaml, root: universeRoot, requireStandIns: true });
    expect(play.ok).toBe(true);
    if (!play.ok) throw new Error(JSON.stringify(play));
    expect(play.play.status).toBe('done');
    expect(play.play.steps.filter(s => s.type === 'node-enter').map(s => s.node)).toEqual(['http', 'mcp', 'skill', 'cft', 'followup', 'done']);
  } finally {
    globalThis.fetch = originalFetch;
    for (const e of registered) unregisterPluginNodeKind('harness', e.kind, 'simtools', e);
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
