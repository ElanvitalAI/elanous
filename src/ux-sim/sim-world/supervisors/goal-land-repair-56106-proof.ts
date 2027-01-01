import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lowerGraphFile } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56106-PROOF',
  title: 'Saved execute words remain ignored and visible',
  async run(ctx) {
    try {
      const file = join(ctx.universeRoot, 'saved-member.yaml');
      writeFileSync(file, `apiVersion: elanous.dev/graph/v2
graph: { id: saved-member, version: 1.0.0, layer: flow, purpose: replay }
entry: start
nodes: [{ id: start, type: execute, action: land, auto: true }]
edges: [{ from: start, on: outcome, map: { done: done, rework: done, needs-human: done, failed: done } }]
terminal: [done]
`);
      const result = lowerGraphFile(readFileSync(file, 'utf8'), file);
      assert.deepEqual(result.errors, []);
      const ignored = result.warnings.filter(issue => /\/(action|auto)$/.test(issue.path));
      assert.deepEqual(ignored.map(issue => issue.path.split('/').pop()), ['action', 'auto']);
      assert.ok(ignored.every(issue => issue.message.includes('word ignored')));
      assert.equal(Object.hasOwn(result.template?.nodes[0]?.input ?? {}, 'action'), false);
      assert.equal(Object.hasOwn(result.template?.nodes[0]?.input ?? {}, 'auto'), false);
      ctx.recorder.event('saved-graph.replay', { ignored: ['action', 'auto'] });
      return { ok: true };
    } catch (error) { return simWorldFailure('saved graph compatibility failed', String(error)); }
  },
}];
