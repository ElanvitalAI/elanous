// GRID-WATCHES-MANY: the JSON watch door must not classify an unread source as an ordinary unmet condition.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-WATCHES-MANY', title: 'Unread watch sources are not treated as unchanged',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'source.json');
    const input = { context: { condition: { kind: 'json-field', path, field: 'status', equals: 'ready' } } };
    const unread = await watchUnitOutput(input);
    assert.equal(unread.result.unknown, true, 'missing source must be unread');
    assert.equal(unread.outcome, 'failed');
    writeFileSync(path, '{broken');
    assert.equal((await watchUnitOutput(input)).result.unknown, true, 'broken source must be unread');
    writeFileSync(path, '{"status":"waiting"}');
    const read = await watchUnitOutput(input);
    assert.equal(read.result.unknown, undefined, 'a valid unequal value is a read');
    assert.equal(read.result.met, false);
    assert.match(read.result.lastReadAt ?? '', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u, 'a successful JSON read has its time');
    assert.equal(unread.result.lastReadAt, undefined, 'an unread source has no read time');
    ctx.recorder.event('json-watch-unread', { missing: unread.result.unknown, validMet: read.result.met });
    return { ok: true };
  },
}];
