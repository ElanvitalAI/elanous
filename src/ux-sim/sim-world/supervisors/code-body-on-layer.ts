// Partial evidence: an unavailable workspace adapter reports its reason before fallback.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { CapsuleView, materializeWorkspace } from '../../../worker/capsule-workspace-view.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODE-BODY-ON-LAYER',
  title: 'Workspace adapter records why a layer could not be opened',
  async run(ctx) {
    const lower = join(ctx.universeRoot, 'snapshot'), target = join(ctx.universeRoot, 'body', 'tree');
    mkdirSync(lower, { recursive: true });
    writeFileSync(join(lower, 'source'), 'snapshot');
    const events: unknown[] = [];
    const off = debug.registerSink({ name: 'layer-fallback-scene', emit(row) {
      if (row.category === 'capsule-view' && row.event === 'adapter-unavailable') events.push(row.data);
    } });
    try {
      const view = new CapsuleView(lower, join(ctx.universeRoot, 'body', 'upper'));
      materializeWorkspace(view, target, () => {}, ['broken-adapter', 'copy']);
      if (!events.some(row => (row as { kind?: string; reason?: string }).kind === 'broken-adapter' &&
        (row as { reason?: string }).reason === 'Unknown workspace adapter')) return simWorldFailure('fallback event omitted the adapter failure reason');
      if (readFileSync(join(target, 'source'), 'utf8') !== 'snapshot') return simWorldFailure('fallback copy did not open the snapshot');
      ctx.recorder.event('adapter-fallback', { reason: 'Unknown workspace adapter' });
      return { ok: true };
    } finally { off(); }
  },
}];
