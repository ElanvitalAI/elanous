import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { checkTickResult, simWorldScenarios } from './OP-ELAN-DECIDES-FIRST.js';

test('supervisors/OP-ELAN-DECIDES-FIRST sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/OP-ELAN-DECIDES-FIRST.yaml'), 'utf8')).toContain('id: OP-ELAN-DECIDES-FIRST');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/OP-ELAN-DECIDES-FIRST.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/OP-ELAN-DECIDES-FIRST']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['OP-ELAN-DECIDES-FIRST']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-op-elan-decides-first-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'OP-ELAN-DECIDES-FIRST', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); }, seam: () => {}, step: () => {} },
      random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('TICK check rejects a door call to another recipient whose body merely mentions GATE-DESK', () => {
  const row = {
    heal: { orders: [{ decide: true }] },
    rc: 0,
    routed: [{ symptom: 'tests-gates', named: 'GATE-DESK', cell: 'HQ-LOCAL-CHECKS-MOVE-OFF' }],
  };
  const baseSent: string[][] = [
    ['git', '-C', '/hq/seats/OP', 'worktree', 'remove', '/hq/seats/OP/.claude/wt/landed-b'],
    ['git', '-C', '/hq/seats/OP', 'worktree', 'remove', '/hq/seats/OP/.claude/wt/landed-a'],
    ['msg', 'post', '--to', 'OP', '--body', '[OP decision report] summary'],
  ];
  const otherMsg = checkTickResult(row, [...baseSent, ['msg', 'post', '--to', 'OTHER', '--body', 'GATE-DESK tests-gates mention only in body']]);
  expect(otherMsg?.ok).toBe(false);
  const otherCell = checkTickResult(row, [...baseSent, ['release', 'checklist', 'add', 'OTHER-CELL', 'other', '--owner', 'OTHER', '--body', 'GATE-DESK']]);
  expect(otherCell?.ok).toBe(false);
  const realRouted = checkTickResult(row, [...baseSent, ['release', 'checklist', 'add', 'HQ-LOCAL-CHECKS-MOVE-OFF', 'GATE-DESK cannot act on tests-gates: build the act', '--owner', 'TC', '--body', 'tests-gates']]);
  expect(realRouted).toBeNull();
  const directRow = { ...row, routed: [{ symptom: 'tests-gates', named: 'GATE-DESK', to: 'GATE-DESK', act: 'tests-gates-offload' }] };
  const realDirect = checkTickResult(directRow, [...baseSent, ['msg', 'post', '--to', 'GATE-DESK', '--body', 'tests-gates']]);
  expect(realDirect).toBeNull();
});
