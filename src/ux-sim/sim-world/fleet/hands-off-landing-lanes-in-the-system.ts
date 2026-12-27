// Partial evidence: an unreadable train queue must not masquerade as an empty queue.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-OFF-LANDING-LANES-IN-THE-SYSTEM',
  title: 'An unreadable landing queue is not an empty queue',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'landing-queue');
    const store = fileQueueStore(file);
    assert.deepEqual(store.read(), []);
    writeFileSync(file, '42|waiting\n');
    assert.deepEqual(store.read(), [{ pr: 42, note: 'waiting' }]);
    const broken = join(ctx.universeRoot, 'broken-queue');
    mkdirSync(broken);
    assert.throws(() => fileQueueStore(broken).read(), 'queue read failure must surface');
    assert.throws(() => fileQueueStore(broken).rawLines(), 'raw queue read failure must surface');
    ctx.recorder.event('queue-read-failure-visible', {});
    return { ok: true };
  },
}];
