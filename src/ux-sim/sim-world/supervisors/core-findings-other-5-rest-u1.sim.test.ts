import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eventOf, loadLiaisonMap } from '../../../kit/liaison/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './core-findings-other-5-rest-u1.js';
import { simWorldScenarios as finding } from './HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2.js';

test('U1 runs the liaison finding and prior event split through the shipped loader', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'liaison-u1-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);

test('U1 records both findings and the synthetic edit', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'liaison-u1-receipt-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx = { universeRoot, seed: 1, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter(event => event.name === 'u1-liaison-checked')).toEqual([
      { name: 'u1-liaison-checked', data: { prior: 'pass', finding: 'pass', synthetic: 'U1 synthetic board' } },
    ]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);

test('U1 runs independently in two isolated universes', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'liaison-u1-first-')), mkdtempSync(join(tmpdir(), 'liaison-u1-second-'))];
  try {
    const events: string[] = [];
    const context = (universeRoot: string) => ({ universeRoot, seed: 1, recorder: { event(name: string) { events.push(name); } } }) as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context(roots[0]!))).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(context(roots[1]!))).toEqual({ ok: true });
    expect(events.filter(name => name === 'u1-liaison-checked')).toEqual(['u1-liaison-checked', 'u1-liaison-checked']);
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('U1 leaves prior incident routing intact after the synthetic board edit', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'liaison-u1-routing-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const map = loadLiaisonMap(join(universeRoot, 'liaison-map.yaml'));
    expect(map).not.toBeNull();
    expect(eventOf(map!, 'land-stall:1')?.owner).toBe('TRAIN-MANAGER');
    expect(eventOf(map!, 'rail-actor-missing:1')?.owner).toBe('RELEASE-ROCKET');
    expect(eventOf(map!, 'unregistered-liaison-scene-event:1')).toBeNull();
    expect(map?.board?.find(row => row.key === 'lands')?.label).toBe('U1 synthetic board');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);

test('U1 changes only the synthetic board label in the delivered map', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'liaison-u1-baseline-')), mkdtempSync(join(tmpdir(), 'liaison-u1-edit-'))];
  try {
    const context = (universeRoot: string) => ({ universeRoot, seed: 1, recorder: { event() {} } }) as unknown as SimWorldScenarioContext;
    expect(await finding[0]!.run(context(roots[0]!))).toEqual({ ok: true });
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { parse, stringify } = await import('yaml');
    const path = join(roots[0]!, 'liaison-map.yaml');
    const manifest = parse(readFileSync(path, 'utf8'));
    manifest.stage_imports.pop();
    writeFileSync(path, stringify(manifest));
    const baseline = loadLiaisonMap(path);
    expect(baseline).not.toBeNull();
    expect(baseline?.board?.find(row => row.key === 'lands')).toBeDefined();
    const expected = { ...baseline!, board: baseline!.board?.map(row => row.key === 'lands' ? { ...row, label: 'U1 synthetic board' } : row) };

    expect(await simWorldScenarios[0]!.run(context(roots[1]!))).toEqual({ ok: true });
    expect(loadLiaisonMap(join(roots[1]!, 'liaison-map.yaml'))).toEqual(expected);
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
}, 30_000);
