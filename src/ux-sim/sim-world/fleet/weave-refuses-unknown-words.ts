import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lowerGraphFile } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = `apiVersion: elanous.dev/graph/v2
graph: { id: scene, version: 1.0.0, layer: flow, purpose: test }
entry: start
nodes: [{ id: start, type: gate }]
edges: [{ from: start, to: done }]
terminal: [done]
`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-REFUSES-UNKNOWN-WORDS', title: 'Unknown weave words are refused',
  async run(ctx) {
    try {
      const file = join(ctx.universeRoot, 'scene.yaml');
      writeFileSync(file, base.replace('type: gate', 'type: gate, mystery: true'));
      const unknown = lowerGraphFile(readFileSync(file, 'utf8'), file, { justToShow: true });
      assert.ok(unknown.errors.some(i => i.path.endsWith('/nodes/0/mystery') && i.message.includes("'mystery'")), 'unknown word and location must be refused');
      writeFileSync(file, base.replace('type: gate', 'type: gate, contract: { inputs: [], outputs: [], tools: none, mystery: true }'));
      const nested = lowerGraphFile(readFileSync(file, 'utf8'), file, { justToShow: true });
      assert.ok(nested.errors.some(i => i.path.endsWith('/nodes/0/contract/mystery') && i.message.includes("'mystery'")), 'nested unknown word must be refused');
      writeFileSync(file, base.replace('type: gate', 'type: gate, input: { lost: true }'));
      const lost = lowerGraphFile(readFileSync(file, 'utf8'), file, { justToShow: true });
      assert.ok(lost.errors.some(i => i.path.endsWith('/nodes/0/input')), 'ignored input must be refused');
      writeFileSync(file, base.replace('type: gate', 'type: gate, ext: { owner.note: { custom: true } }'));
      const extension = lowerGraphFile(readFileSync(file, 'utf8'), file, { justToShow: true });
      assert.deepEqual(extension.errors, [], 'namespaced extension must pass');
      ctx.recorder.event('unknown-words', { unknown: 'refused', input: 'refused', extension: 'accepted' });
      return { ok: true };
    } catch (error) { return simWorldFailure('unknown word check failed', String(error)); }
  },
}];
