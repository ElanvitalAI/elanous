import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFedTerrainCli } from './terrain-cli.js';

const saved = process.env.ELANOUS_STATE_DIR;
afterEach(() => { if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved; });

test('eln fed terrain is read only: an expired phase row is not expired by it · target falls back to standing · no minutes = unmeasured red', async () => {
  const root = mkdtempSync(join(tmpdir(), 'terrain-cli-'));
  try {
    process.env.ELANOUS_STATE_DIR = root;
    const ledger = join(root, 'op-phase', 'ledger.jsonl');
    mkdirSync(join(root, 'op-phase'), { recursive: true });
    const row = { v: 1, id: 'desired-20261216000000', type: 'desired', at: '2026-12-16T00:00:00.000Z', by: 'OP', why: 'sim', phase: 'ACCEL',
      targets: { landsPerHour: 30, greensPerHour: 10 }, budgets: {}, until: '2026-12-16T01:00:00.000Z', expiresAt: '2026-12-16T01:00:00.000Z', decision: 'approved' };
    writeFileSync(ledger, `${JSON.stringify(row)}\n`);
    mkdirSync(join(root, 'loop-agents', 'bottleneck-doctor'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'bottleneck-doctor', 'observations.jsonl'),
      `${JSON.stringify({ at: '2026-12-16T11:00:00.000Z', metrics: { ready_to_claim_per_hour: 99, lands_per_hour: 99, pregate_waiting: 5, pregate_desk_room: 0, claim_requests_unanswered: 0, stalled_hands: 0, test_run_queued: 0, test_run_running: 1 } })}\n[1,2]\n`);
    const before = readFileSync(ledger, 'utf8');
    let out = '';
    const write = process.stdout.write.bind(process.stdout);
    (process.stdout as unknown as { write: (s: string) => boolean }).write = (s: string) => { out += s; return true; };
    try { expect(await runFedTerrainCli({ json: true })).toBe(0); } finally { (process.stdout as unknown as { write: typeof write }).write = write; }
    expect(readFileSync(ledger, 'utf8')).toBe(before);   // no expired row written
    const doc = JSON.parse(out) as { counts: { unmeasuredStages: number }; pressure: { target: { source: string }; first: { stage: string; owner: string; supplier: string | null } } };
    expect(doc.pressure.target.source).toBe('standing');
    expect(doc.counts.unmeasuredStages).toBe(7);          // minutes missing → every stage with a signal is red, not green
    expect(doc.pressure.first).toMatchObject({ stage: 'pregate', owner: 'GATE-DESK', supplier: 'GUARDIAN' });   // ⑧ room 0 ⊕ waiting 5 (array row skipped)
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
