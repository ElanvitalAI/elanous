import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { cliDoorCase, launchWindowCases, simWorldScenarios, staleHeadScene } from './PREGATE-STALE-HEAD-AUTOCANCEL.js';

test('supervisors/PREGATE-STALE-HEAD-AUTOCANCEL sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/PREGATE-STALE-HEAD-AUTOCANCEL.yaml'), 'utf8')).toContain('id: PREGATE-STALE-HEAD-AUTOCANCEL');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/PREGATE-STALE-HEAD-AUTOCANCEL.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/PREGATE-STALE-HEAD-AUTOCANCEL']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['PREGATE-STALE-HEAD-AUTOCANCEL']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pregate-stale-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'PREGATE-STALE-HEAD-AUTOCANCEL', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.type)).toEqual(['pregate.stale-head.autocancel']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('R1 · repair off (cancel_stale_head removed) → the old jobs stay and the scene goes RED', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-pregate-stale-off-'));
  try {
    const on = await staleHeadScene(dir);
    expect(on.fails).toEqual([]);
    expect(on.observed['C1 old A stale-cancelled · superseded B C · D kept']).toEqual(['cancelled', 'cancelled', 'cancelled', 'queued', 'queued']);
    expect(on.observed['C1 old A B C cancelled · D kept']).toEqual(['cancelled', 'cancelled', 'cancelled', 'queued', 'queued']);
    const off = await staleHeadScene(dir, { repairOn: false });
    expect(off.observed.cancelStaleHead).toBe(false);
    expect(off.observed['C1 old A B C cancelled · D kept']).toEqual(['running', 'cancelled', 'cancelled', 'queued', 'queued']);
    expect(off.observed['C1 old A stale-cancelled · superseded B C · D kept']).toEqual(['running', 'cancelled', 'cancelled', 'queued', 'queued']);
    expect(off.fails).not.toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

// R2 · R3 — mutation RED, pinned: the product module with one repair line removed, loaded beside the original (same relative imports).
async function mutant<T>(rel: string, cut: string, replaceWith = ''): Promise<{ mod: T; drop: () => void }> {
  const root = resolve(import.meta.dir, '../../../..');
  const src = readFileSync(join(root, rel), 'utf8');
  if (!src.includes(cut)) throw new Error(`mutation anchor missing in ${rel}: ${cut.slice(0, 60)}`);
  const file = join(root, rel.replace(/\.ts$/u, `.mutant-${process.pid}-${Date.now()}.ts`));
  writeFileSync(file, src.replace(cut, replaceWith));
  const drop = () => rmSync(file, { force: true });
  try { return { mod: (await import(file)) as T, drop }; } catch (e) { drop(); throw e; }
}

test('R2 · the desk launch-orphan kill removed → C8 manual · C10 re-ask runners stay (RED) · the product signals them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-pregate-stale-r2-'));
  const m = await mutant<typeof import('../../../kit/gate-desk/index.js')>('src/kit/gate-desk/index.ts',
    "if (pid !== null && (!cur || cur.attempt !== j.attempt || cur.status !== 'running')) { try { deps.kill(pid); } catch { /* already gone */ } return false; } // launch-orphan-kill",
    "if (pid !== null && (!cur || cur.attempt !== j.attempt || cur.status !== 'running')) { return false; } // launch-orphan-kill");
  try {
    const on = launchWindowCases(dir);
    expect([on.manual[1], on.reask[2]]).toEqual([[4242], [4242]]);
    const off = launchWindowCases(dir, m.mod);
    expect([off.manual[1], off.reask[2]]).toEqual([[], []]);
  } finally { m.drop(); rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

test('R3 · cli.ts submit unwired from liveSubmitAsk → C5 old head stays (RED) · the product cancels it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-pregate-stale-r3-'));
  const m = await mutant<typeof import('../../../kit/gate-desk/cli.js')>('src/kit/gate-desk/cli.ts',
    'const { answered: known, submitted } = liveSubmitAsk(store, kinds, effectiveInstanceRoot(), { kind: o.kind, by: o.by, params: input }, nowMs);',
    "const known = null as null | { job: Job; receipt: string; why: string }; const submitted = (require('./index.js') as typeof import('./index.js')).submit(store, kinds, { kind: o.kind, by: o.by, params: input }, nowMs);");
  try {
    expect((await cliDoorCase(dir)).got).toEqual(['queued', 'cancelled', 'queued', 'gate-desk']);
    expect((await cliDoorCase(dir, m.mod.registerJobCommands)).got).toEqual(['queued', 'running', 'queued', null]);
  } finally { m.drop(); rmSync(dir, { recursive: true, force: true }); }
}, 120_000);
