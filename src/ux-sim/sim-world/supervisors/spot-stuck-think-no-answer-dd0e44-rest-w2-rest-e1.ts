// Partial evidence: preserve the previously delivered relay diagnostic behavior.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRelayKit, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-STUCK-THINK-NO-ANSWER-DD0E44-REST-W2-REST-E1',
  title: 'Spot relay errors keep their cause',
  async run(ctx) {
    ctx.readProduct('src/res-graphs/spot-workers.ts');
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nprintf '%s\n' '${'x'.repeat(180)}' 'error: simulated startup failure' >&2\nexit 1\n`, { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before ?? ''}`;
    try {
      const kit = liveRelayKit(join(ctx.universeRoot, 'fleet'), join(ctx.universeRoot, 'state'), loadSpotPolicy());
      for (const host of ['spot-gcp-a', 'spot-gcp-b']) {
        const result = await kit.writeUrl(host, 'http://example.invalid');
        assert.equal(result.ok, false);
        assert.ok(result.detail.includes('error: simulated startup failure'), 'startup failure diagnostic is retained');
        ctx.recorder.event('startup-diagnostic', { host, ok: result.ok, detail: result.detail });
      }
    } finally {
      if (before === undefined) delete process.env.PATH; else process.env.PATH = before;
    }
    return { ok: true };
  },
}];
