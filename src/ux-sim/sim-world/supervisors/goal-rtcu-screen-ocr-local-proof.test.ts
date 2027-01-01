import { expect, test } from 'bun:test';
import { exerciseScreenOcr, simWorldScenarios } from './goal-rtcu-screen-ocr-local-proof.js';
import expected from '../../worlds/expect/supervisors/goal-rtcu-screen-ocr-local-proof.json';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { parse } from 'yaml';

test('RTCU screen OCR real entry points reduce calls and retain fallback', async () => {
  const table = await exerciseScreenOcr();
  expect(table.reduce((n, row) => n + row.visionCalls, 0)).toBe(7);
  expect(table.reduce((n, row) => n + row.baseline, 0)).toBe(8);
  expect(expected.entries['supervisors/GOAL-RTCU-SCREEN-OCR-LOCAL-PROOF'].expect).toBe('green');
  const pack = parse(readFileSync(new URL('../../worlds/packs/supervisors/goal-rtcu-screen-ocr-local-proof.yaml', import.meta.url), 'utf8'));
  expect(pack.scenarios[0].id).toBe(simWorldScenarios[0]!.id);
}, 10000);

test('registered scene walks failover, dry-run and remote-support consent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocr-scene-'));
  const events: { name: string; data: any }[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    const edge = events.find(event => event.name === 'rtcu.unexpected-screen.dryrun-live')!.data;
    expect(edge.plan).toMatchObject({ dryRun: true, executed: 0, status: 'draft' });
    expect(edge.liveRuns).toBe(1);
    expect(edge.remoteConnectionsWithoutConsent).toBe(0);
    expect(edge.attempts.map((row: { status: string }) => row.status)).toEqual(['unavailable', 'ready']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 10000);
