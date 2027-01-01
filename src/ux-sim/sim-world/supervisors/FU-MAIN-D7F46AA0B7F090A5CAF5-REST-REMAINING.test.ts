import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRecoveryScene, simWorldScenarios } from './FU-MAIN-D7F46AA0B7F090A5CAF5-REST-REMAINING.js';
import { simWorldScenarios as proof } from './GOAL-LAND-REPAIR-63814-PROOF.js';
import { runSimWorlds } from '../kernel.js';

test('scheduled HEAL regression scene exercises the actual recovery suite', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-remaining-'));
  try {
    const id = 'FU-MAIN-D7F46AA0B7F090A5CAF5-REST-REMAINING';
    const repo = join(import.meta.dir, '../../../..');
    const pack = readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors', id + '.yaml'), 'utf8');
    const expected = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors', id + '.json'), 'utf8'));
    expect(pack).toContain('id: ' + id);
    expect(expected.entries['supervisors/' + id].expect).toBe('green');
    const events: unknown[] = [];
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never)).toEqual({ ok: true });
    expect(events).toEqual([{ focused: 1, suite: 5 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('recovery scene runs child tests in test mode even from a production process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-production-'));
  try {
    const events: unknown[] = [];
    expect(await runRecoveryScene({ universeRoot: root, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never, { ...process.env, NODE_ENV: 'production', FLEET_BATCH_WORK: 'synthetic' })).toEqual({ ok: true });
    expect(events).toEqual([{ focused: 1, suite: 5 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('repair proof runs through both world engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'repair-world-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'repair-proof', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63814-PROOF', seed: 1,
      engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240_000);

test('concurrent proof scenes do not alter the process PATH', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'proof-a-')), mkdtempSync(join(tmpdir(), 'proof-b-'))];
  const original = process.env.PATH;
  try {
    await Promise.all(roots.map(universeRoot => proof[0]!.run({ universeRoot, recorder: { event() {} } } as never)));
    expect(process.env.PATH).toBe(original);
  } finally {
    if (original === undefined) delete process.env.PATH; else process.env.PATH = original;
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test.skipIf(process.platform === 'win32')('scene runs its real recovery tests even when PATH bun is an offload shim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-shim-'));
  const path = process.env.PATH;
  try {
    const shim = join(root, 'bun');
    writeFileSync(shim, '#!/bin/sh\necho shim-refused >&2\nexit 75\n');
    chmodSync(shim, 0o755);
    process.env.PATH = root + delimiter + (path ?? '');
    const events: unknown[] = [];
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never)).toEqual({ ok: true });
    expect(events).toEqual([{ focused: 1, suite: 5 }]);
  } finally {
    if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
