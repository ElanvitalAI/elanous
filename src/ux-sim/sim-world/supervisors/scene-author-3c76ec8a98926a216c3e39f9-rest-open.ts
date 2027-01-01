import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as recovery } from './scene-author-3c76ec8a98926a216c3e39f9-recovery.js';
import { simWorldScenarios as existing } from './goal-case-repair-4a50956e-6087-1-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-3C76EC8A98926A216C3E39F9-REST-OPEN',
  title: 'A capacity wait is recovered without changing the existing proof',
  async run(ctx) {
    const recoveryRoot = join(ctx.universeRoot, 'recovery');
    const existingRoot = join(ctx.universeRoot, 'existing');
    mkdirSync(recoveryRoot, { recursive: true });
    mkdirSync(existingRoot, { recursive: true });
    assert.deepEqual(await recovery[0]!.run({ ...ctx, universeRoot: recoveryRoot }), { ok: true });
    assert.deepEqual(await existing[0]!.run({ ...ctx, universeRoot: existingRoot }), { ok: true });
    ctx.recorder.event('recovery-and-existing-proof', { recovery: 'pass', existing: 'pass' });
    return { ok: true };
  },
}];
