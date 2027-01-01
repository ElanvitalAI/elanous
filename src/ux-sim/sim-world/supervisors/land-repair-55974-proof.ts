// Exercise the repaired Weave unknown-field rejection and namespace preservation through lowerGraphV2.
import assert from 'node:assert/strict';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55974-PROOF',
  title: 'lowerGraphV2 rejects unknown words and untrusted references without dropping namespaced fields',
  async run(ctx) {
    try {
      const unknownSource = [
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: unknown-word-proof, version: 1.0.0, layer: flow, purpose: test }',
        'entry: start',
        'nodes: [{ id: start, type: gate, mystery: true }]',
        'edges: [{ from: start, to: done }]',
        'terminal: [done]',
      ].join('\n');

      const first = lowerGraphV2(unknownSource);
      const second = lowerGraphV2(unknownSource);
      assert.equal(first.template, undefined, 'unknown field must prevent lowering');
      assert.ok(
        first.errors.some(issue => issue.path.endsWith('/mystery') && issue.message.includes('unknown word')),
        `expected unknown word error for /mystery, got: ${JSON.stringify(first.errors)}`,
      );
      assert.deepEqual(second.errors, first.errors, 'repeated lowering must be deterministic');

      const untrustedWith = [
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: untrusted-with, version: 1.0.0, layer: flow, purpose: test }',
        'entry: start',
        'nodes: [{ id: start, type: gate, with: { Handler: shell } }]',
        'edges: [{ from: start, to: done }]',
        'terminal: [done]',
      ].join('\n');
      const withResult = lowerGraphV2(untrustedWith, { warnUnknownWords: true });
      assert.ok(
        withResult.errors.some(issue => issue.message.includes('only allowed')),
        `expected untrusted handler error, got: ${JSON.stringify(withResult.errors)}`,
      );

      const untrustedExt = [
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: untrusted-ext, version: 1.0.0, layer: flow, purpose: test }',
        'entry: start',
        "nodes: [{ id: start, type: gate, ext: { plugin.note: '  HANDLER:\\t shell' } }]",
        'edges: [{ from: start, to: done }]',
        'terminal: [done]',
      ].join('\n');
      const extResult = lowerGraphV2(untrustedExt, { trustedRecipes: true });
      assert.ok(
        extResult.errors.some(issue => issue.path.endsWith('/ext/plugin.note')),
        `expected ext error for untrusted handler string, got: ${JSON.stringify(extResult.errors)}`,
      );

      const namespacedSource = [
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: namespaced-unknown, version: 1.0.0, layer: flow, purpose: test, futureGraph: { kept: true } }',
        'entry: start',
        'nodes: [{ id: start, type: gate, futureNode: [a, b], ext: { owner.notes: { text: preserve-me } } }]',
        'edges: [{ from: start, to: done }]',
        'terminal: [done]',
        'futureRoot: { raw: 9 }',
      ].join('\n');
      const imported = lowerGraphV2(namespacedSource, { sourceNamespace: 'n8n' });
      assert.deepEqual(imported.errors, []);
      assert.deepEqual(imported.bundleExt?.['n8n.unmapped'], { futureRoot: { raw: 9 } });
      assert.deepEqual(imported.template?.ext?.['n8n.unmapped'], { futureGraph: { kept: true } });
      assert.deepEqual(imported.template?.nodes[0]?.ext?.['n8n.unmapped'], { futureNode: ['a', 'b'] });
      assert.deepEqual(imported.template?.nodes[0]?.ext?.['owner.notes'], { text: 'preserve-me' });

      ctx.recorder.event('lower.proof', {
        unknownErrors: first.errors.length,
        withErrors: withResult.errors.length,
        extErrors: extResult.errors.length,
        importedOk: imported.errors.length === 0,
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, diff: e instanceof Error ? e.message : String(e) };
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-66294-PROOF',
  title: 'Saved graph warnings coexist with strict validation and reference refusal',
  async run(ctx) {
    try {
      const source = [
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: saved, version: 1.0.0, layer: flow, purpose: test }',
        'entry: start',
        'nodes: [{ id: start, type: gate, mystery: ignored }]',
        'edges: [{ from: start, to: done }]',
        'terminal: [done]',
      ].join('\n');
      const saved = lowerGraphV2(source, { warnUnknownWords: true });
      assert.deepEqual(saved.errors, []);
      assert.ok(saved.template);
      assert.ok(saved.warnings.some(issue => issue.path.endsWith('/mystery') && issue.message.includes('word ignored')));
      assert.ok(lowerGraphV2(source).errors.some(issue => issue.path.endsWith('/mystery')));
      const forbidden = lowerGraphV2(source.replace('mystery: ignored', 'with: { CMD: shell }'), { warnUnknownWords: true });
      assert.ok(forbidden.errors.some(issue => issue.message.includes('only allowed')));
      ctx.recorder.event('lower.compatibility', { saved: true, strict: true, forbidden: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, diff: e instanceof Error ? e.message : String(e) };
    }
  },
}];
