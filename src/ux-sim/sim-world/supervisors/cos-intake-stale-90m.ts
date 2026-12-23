import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COS-INTAKE-STALE-90M',
  title: 'COS intake preserves a ledger without a trailing newline',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'cos');
    mkdirSync(dir, { recursive: true });
    // A valid but unterminated last record, as could result from an interrupted write.
    writeFileSync(join(dir, 'intake.jsonl'), '{"id":"old"}');
    const recipients: string[] = [];
    const io = liveIncidentIo(ctx.universeRoot, (_key, to) => { recipients.push(to); });
    assert.ok(io?.notify);
    const notice = { kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:new', body: 'New incident',
      dedupeKey: 'new', mailKind: 'event', actionRequired: false, threadRef: 'incident:subject-lost:new' } as const;
    io.notify(notice);
    io.notify(notice);
    assert.deepEqual(readIntake(ctx.universeRoot).map(row => row.id), ['old', 'new']);
    assert.deepEqual(recipients, ['GUARDIAN', 'GUARDIAN']);
    return { ok: true };
  },
}];
