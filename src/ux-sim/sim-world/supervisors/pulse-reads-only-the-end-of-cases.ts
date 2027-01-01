import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guardianDef } from '../../../guardian-agent/def.js';
import { pendingPulseTimeouts } from '../../../kit/guardian-pulse/pulse-turn.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-READS-ONLY-THE-END-OF-CASES',
  title: 'A pulse reads only the end of the guardian cases',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'loop-agents/guardian');
    mkdirSync(home, { recursive: true });
    const ledger = join(home, 'cases.jsonl');
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ pulseTimeoutCursor: '2020-01-01' }));
    // source: 내부 문서 `SIMKIT` — a multi-megabyte synthetic ledger.
    writeFileSync(ledger, `${JSON.stringify({ at: '2021-01-01', subject: 'other', why: 'x'.repeat(1024) })}\n`.repeat(3000));
    appendFileSync(ledger, `${JSON.stringify({ at: '2022-01-01', subject: 'pulse-timeout', why: 'new timeout' })}\n`);
    const rchar = () => Number(readFileSync('/proc/self/io', 'utf8').match(/^rchar: (\d+)/m)?.[1]);
    guardianDef(); // The running pulse loads its guardian definition before reading timeouts.
    const before = rchar();
    const result = pendingPulseTimeouts(ctx.universeRoot);
    const bytes = rchar() - before;
    // source: 내부 문서 `SIMKIT` — includes small reads of the cursor and /proc/self/io.
    assert.ok(bytes < 70000, `ledger read exceeded bound: ${bytes}`);
    assert.equal(result.rows.length, 1, 'new timeout reported');
    assert.equal(result.rows[0]?.why, 'new timeout');
    assert.equal(result.olderRowsNotRead, true, 'older ledger rows were not read');
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ pulseTimeoutCursor: result.cursor }));
    assert.equal(pendingPulseTimeouts(ctx.universeRoot).rows.length, 0, 'reported timeout is not repeated');
    writeFileSync(ledger, 'broken line\n');
    assert.equal(pendingPulseTimeouts(ctx.universeRoot).rows.length, 0, 'broken lines are ignored');
    assert.equal(pendingPulseTimeouts(ctx.universeRoot).olderRowsNotRead, false, 'short ledger is fully read');
    ctx.recorder.event('tail-read', { bytes });
    return { ok: true };
  },
}];
