import { join } from 'node:path';
import { runDesignOrganScenario } from '../elan-organ/design-organ-v0.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ORGAN-V0-4',
  title: 'Pin observable design organ outcomes',
  async run(ctx) {
    const lifecycle = await runDesignOrganScenario(ctx);
    if (!lifecycle.ok) return lifecycle;

    const missing = await runDesignOrganScenario(ctx, join(ctx.universeRoot, 'missing-design-organ-v0.json'));
    ctx.recorder.event('design-organ.expected-file-failure', { outcome: missing });
    if (missing.ok || missing.reason !== 'Could not read design organ expected outcomes') {
      return { ok: false, diff: `Expected a read failure for the missing fixture, got ${JSON.stringify(missing)}` };
    }
    return { ok: true };
  },
}];
