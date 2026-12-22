import { expect, test } from 'bun:test';
import { exerciseScreenOcr, simWorldScenarios } from './goal-rtcu-screen-ocr-local-proof.js';
import expected from '../../worlds/expect/supervisors/goal-rtcu-screen-ocr-local-proof.json';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

test('RTCU screen OCR real entry points reduce calls and retain fallback', async () => {
  const table = await exerciseScreenOcr();
  expect(table.reduce((n, row) => n + row.visionCalls, 0)).toBe(7);
  expect(table.reduce((n, row) => n + row.baseline, 0)).toBe(8);
  expect(expected.entries['supervisors/GOAL-RTCU-SCREEN-OCR-LOCAL-PROOF'].expect).toBe('green');
  const pack = parse(readFileSync(new URL('../../worlds/packs/supervisors/goal-rtcu-screen-ocr-local-proof.yaml', import.meta.url), 'utf8'));
  expect(pack.scenarios[0].id).toBe(simWorldScenarios[0]!.id);
}, 10000);
