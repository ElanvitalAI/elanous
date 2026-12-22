// DRILL-FAIL-IS-FAIL — the weekly switch drill reports its own result, never a green run over a failed switch.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqStandbyDrill } from './trigger-nodes.js';

test('a drill whose switch wrote nothing is a failed run', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'drill-'));
  try {
    const rows: string[] = [];
    const io = { peer: 'standby-host', promote: () => 'ssh: connect timed out', back: () => null, clockMs: () => 0,
      appendDrill: (row: string) => { rows.push(row); }, appendLedger: () => {}, mail: () => {} };
    const ctx = { input: { vars: { stateRoot, seatState: stateRoot }, stage: 'live' as const }, nodeInput: { ledger_dir: stateRoot, sim_script: 'x' } };
    const bad = await hqStandbyDrill(ctx as Parameters<typeof hqStandbyDrill>[0], { now: new Date(), io });
    expect(bad).toMatchObject({ outcome: 'fail', result: 'FAIL' });
    expect(String(bad.error)).toContain(rows[0]!);
    expect(JSON.parse(readFileSync(join(stateRoot, 'hq-standby/drill.json'), 'utf8')).result).toBe('FAIL');
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
