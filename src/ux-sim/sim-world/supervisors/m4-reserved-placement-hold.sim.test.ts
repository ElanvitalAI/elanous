import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('placement hold is observed before refusal and returns the slot in both engines', async () => {
  const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  for (const engine of ['legacy', 'graph'] as const) {
    const runDir = mkdtempSync(join(scratch, 'm4-placement-hold-'));
    try {
      const { rows } = await runSimWorldPackInProcess({ world: 'supervisors', only: 'M4-RESERVED-PLACEMENT-HOLD',
        runDir, seed: 1, engine, packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/m4-reserved-placement-hold.json') });
      expect(rows.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
      const events = readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      const relevant = events.filter((event) => ['placement-observed', 'hold-activated', 'admission-result', 'unheld-control'].includes(event.kind));
      expect(relevant.map((event) => event.kind)).toEqual(['placement-observed', 'hold-activated', 'admission-result', 'unheld-control']);
      expect(relevant[0].data).toMatchObject({ member: 'cloud', inflight: { cloud: 1 } });
      expect(relevant[2].data).toMatchObject({ member: null, inflight: { cloud: 0 } });
      expect(relevant[2].data.refusal).toContain('배치 관측 후 hold: cloud');
      expect(relevant[3].data.member).toBe('cloud');
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
});
