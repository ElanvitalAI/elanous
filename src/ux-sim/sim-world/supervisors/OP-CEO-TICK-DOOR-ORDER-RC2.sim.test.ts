import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OP-CEO-TICK-DOOR-ORDER-RC2.js';

test('order door rc 2 verifies with the repair and fails door order rc 2 without it', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ceo-order-rc2-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});


test('a fresh process resumes interrupted orders once and preserves unread evidence', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ceo-order-restart-'));
  const worker = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { dirname, join } from 'node:path';
    import { loadMandate } from './src/kit/op-mandate/index.ts';
    import { runCeoTick, tickCalls } from './src/kit/op-mandate/live.ts';
    const [root, phase] = process.argv.slice(-2);
    const mandate = loadMandate();
    const nowMs = Date.now();
    for (const f of [...mandate.inputs.guardian_diagnosis.files,
      ...Object.values(mandate.inputs.elan_reports.elans).map(f => join('loop-agents', f))]) {
      const p = join(root, f); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, '{}');
    }
    const calls = [];
    const reads = tickCalls({ budgetMs: 1000, minCallMs: 1, clock: () => 0,
      call: () => ({ status: 2, stdout: 'broken', stderr: 'read failed' }) });
    const row = await runCeoTick({ root, mandate, nowMs, version: '0.4.23',
      ports: { fedKpi: () => reads.json(['fed', 'kpi']), unread: () => reads.unread,
        loadPerCpu: () => mandate.hq_overload.load_per_cpu + 1,
        hqCauses: () => [{ cause: 'tests-gates', value: 450 }] },
      door: argv => { calls.push(argv); return phase === 'interrupted'
        ? { rc: 143, out: 'interrupted' } : { rc: 0, out: 'posted #7' }; } });
    console.log(JSON.stringify({ row, calls }));
  `;
  type Receipt = { row: { unsent?: { argv: string[]; cause: string }[];
    resent?: { rc: number }[]; unread?: string[] }; calls: string[][] };
  const run = async (phase: string): Promise<Receipt> => {
    const child = Bun.spawn([process.execPath, '-e', worker, universeRoot, phase], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, rc] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ rc, stderr }).toEqual({ rc: 0, stderr: '' });
    return JSON.parse(stdout) as Receipt;
  };
  try {
    const first = await run('interrupted');
    expect(first.row.unsent?.map(x => x.cause)).toContain('tests-gates');
    expect(first.row.unread).toContain('fed kpi: rc 2 · 6 chars of broken JSON');
    const resumed = await run('resumed');
    expect(resumed.row.unsent).toBeUndefined();
    expect(resumed.row.resent?.length).toBe(first.row.unsent!.length);
    expect(resumed.row.resent?.every(x => x.rc === 0)).toBe(true);
    for (const order of first.row.unsent!) {
      // The resumed order takes the same route as the first try: once, with its own text.
      const body = order.argv[order.argv.indexOf('--body') + 1]!;
      expect(resumed.calls.filter(argv => argv.includes(body))).toHaveLength(1);
    }
    expect(resumed.row.unread).toEqual(first.row.unread);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
