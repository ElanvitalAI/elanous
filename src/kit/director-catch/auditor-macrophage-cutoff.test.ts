import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, cutChecklistGate } from '../../release-loop/checklist.js';
import { repairCell } from './surgery.js';
import { setBoard } from '../../release-loop/current-board.js';
import { listChecklist } from '../../release-loop/checklist.js';

test('new auditor macrophage KPI repair remains blocked after the cutoff', () => {
  const root = mkdtempSync(join(tmpdir(), 'auditor-kpi-cutoff-'));
  setElanousConfigDir(root);
  try {
    const cell = repairCell('auditor organ macrophage ineffective KPI', 'AUDITOR', 'unchanged KPI', [], Date.parse('2026-12-24T00:00:00Z'), 24, false);
    expect(cell.disposition).toBe('block');
    addItem('0.4.33', cell);
    const gate = cutChecklistGate('0.4.33', '2026-12-24T00:00:00Z', new Date('2026-12-24T01:00:00Z'));
    expect(gate.ok).toBe(false);
    expect(gate.blocked).toEqual(['HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240000']);
    expect(gate.autoMoved).toEqual([]);
    expect(repairCell('auditor organ other ineffective KPI', 'AUDITOR', 'evidence', [], 0, 24, false).disposition).toBeUndefined();
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('concurrent repair callers and a dead lock holder converge on one blocking cell', async () => {
  const root = mkdtempSync(join(tmpdir(), 'auditor-kpi-race-'));
  setElanousConfigDir(root);
  try {
    setBoard({ to: '0.4.33', by: 'test', cause: 'synthetic release' });
    const config = join(import.meta.dir, '../../elanous-config-dir.ts');
    const surgery = join(import.meta.dir, 'surgery-live.ts');
    const code = `require(${JSON.stringify(config)}).setElanousConfigDir(process.argv[1]); console.log(require(${JSON.stringify(surgery)}).liveRepairGoal(process.argv[1], 'AUDITOR')('auditor organ macrophage ineffective KPI', 'still failing', new Date('2026-12-24T00:00:00Z')));`;
    const run = () => Bun.spawn(['bun', '-e', code, root], { stdout: 'pipe', stderr: 'pipe' });
    const children = [run(), run()];
    const results = await Promise.all(children.map(async child => ({ status: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() })));
    expect(results.map(r => [r.status, r.out])).toEqual([[0, 'HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240000'], [0, 'HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240000']]);
    mkdirSync(join(root, 'locks'), { recursive: true });
    writeFileSync(join(root, 'locks', 'director-catch-repair.lock'), '2147483647\n');
    const recovered = run();
    expect(await recovered.exited).toBe(0);
    expect((await new Response(recovered.stdout).text()).trim()).toBe('HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240000');
    expect(listChecklist('0.4.33').items.map(i => [i.id, i.disposition])).toEqual([['HEAL-FIX-AUDITOR-ORGAN-MACROPHAGE-INEFFECTIVE-KPI-2612240000', 'block']]);
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
