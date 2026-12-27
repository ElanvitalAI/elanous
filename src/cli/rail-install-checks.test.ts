import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRailRows } from '../kit/stage-ledger/rail.js';
import { settleRail, type ConductorDeps } from '../kit/fleet-conductor/graph-nodes.js';
import { lastInstallChecks } from '../kit/stage-ledger/rail-install-checks.js';
import { railLedgerRun } from './rail-ledger-cli.js';

test('the rail saves the baseline before invoking the install', async () => {
  const root = mkdtempSync(join(tmpdir(), 'install-check-door-'));
  const sha = 'a'.repeat(40), now = new Date('2026-12-26T00:00:00Z');
  try {
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: sha, checkedAt: now.toISOString() }));
    writeFileSync(join(root, 'land-graph/head-moves-tick.json'), JSON.stringify({ at: now.toISOString(), listAt: now.toISOString(), waiting: 379 }));
    let baseline: unknown;
    const rc = await railLedgerRun(['fixture'], { stateRoot: root, now: () => now, out: () => {}, err: () => {},
      env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'test' },
      spawn: () => { baseline = readRailRows(root).find(r => r.meta?.installChecksStart)?.meta?.installChecksStart; return 0; } });
    expect(rc).toBe(0);
    expect(baseline).toMatchObject({ sha, before: 379 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the fleet turn answers an install that a newer one replaced', async () => {
  const root = mkdtempSync(join(tmpdir(), 'install-check-turn-')), now = new Date('2026-12-26T00:00:00Z'), later = new Date('2026-12-26T00:10:00Z');
  const install = async (sha: string, at: Date) => {
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: sha, checkedAt: at.toISOString() }));
    return railLedgerRun(['fixture'], { stateRoot: root, now: () => at, out: () => {}, err: () => {}, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'test' }, spawn: () => 0 });
  };
  try {
    expect([await install('a'.repeat(40), now), await install('b'.repeat(40), later)]).toEqual([0, 0]);
    await settleRail({ dir: join(root, 'fleet', 'conductor'), now: later } as ConductorDeps);
    expect(lastInstallChecks(readRailRows(root)).map(r => [r.sha[0], r.landing])).toEqual([['a', 'replaced']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
