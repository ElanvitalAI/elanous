import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './immune-spot-oscillation-antigen.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import type { SimWorldScenarioContext } from '../types.js';
import { resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('IMMUNE-SPOT-OSCILLATION-ANTIGEN passes when history drives detection and treatment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-history-gap-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext);
    expect(outcome.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test('short history receives no detection or treatment while oscillation history heals once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-history-door-'));
  try {
    const catalog = loadChaosCatalog();
    const long = await runDrill(catalog, 'fleet.spot-oscillation', {
      universe: 'test', root: join(root, 'long'), now: new Date('2026-12-20T12:00:00Z'), overrides: { history: [0, 1, 0, 1, 0] },
    });
    const short = await runDrill(catalog, 'fleet.spot-oscillation', {
      universe: 'test', root: join(root, 'short'), now: new Date('2026-12-20T12:00:00Z'), overrides: { history: [0, 1, 0] },
    });
    expect(long.detectedBy).toBe('GUARDIAN');
    expect(long.healedBy).toBe('GUARDIAN');
    expect(long.lastNote).toContain('launches=1');
    expect(short.verdict).toBe('FAIL');
    expect(short.reason).toBe('no-detect');
    expect(short.detectedBy).toBeNull();
    expect(short.healedBy).toBeNull();
    expect(short.lastNote).toContain('launches=0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test('diagnostic pack stays unlisted when expect file has no entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-history-pack-'));
  const sourceRoot = resolve(import.meta.dir, '../../worlds');
  const packRoot = join(root, 'worlds');
  mkdirSync(join(packRoot, 'packs/supervisors'), { recursive: true });
  mkdirSync(join(packRoot, 'expect/supervisors'), { recursive: true });
  copyFileSync(join(sourceRoot, 'packs/supervisors/goal-immune-spot-oscillation-antigen-proof.yaml'), join(packRoot, 'packs/supervisors/goal-immune-spot-oscillation-antigen-proof.yaml'));
  writeFileSync(join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'), '{"schema":1,"entries":{}}');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'IMMUNE-SPOT-OSCILLATION-ANTIGEN', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null, runDir: root,
    });
    expect(out.rows.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', null, 'pass', 'unlisted'],
      ['graph', null, 'pass', 'unlisted'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test('shipped scenario is listed as green on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-history-listed-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'IMMUNE-SPOT-OSCILLATION-ANTIGEN', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null, runDir: root,
    });
    expect(out.rows.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test('history-sensitive spot oscillation treats only a complete alternating history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-history-proof-'));
  try {
    const outcome = await simWorldScenarios[1]!.run({ universeRoot: root } as SimWorldScenarioContext);
    expect(outcome.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
