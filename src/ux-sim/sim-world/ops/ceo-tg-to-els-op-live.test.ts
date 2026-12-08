import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './ceo-tg-to-els-op-live.js';
import type { SimWorldScenarioContext } from '../types.js';
import { lintSimWorldYaml } from '../world-yaml-schema.js';

const PACK = resolve(import.meta.dir, '../../worlds/packs/ops/ceo-tg-to-els-op-live.yaml');
const EXPECT = resolve(import.meta.dir, '../../worlds/expect/ops/ceo-tg-to-els-op-live.json');

const ctxFor = (root: string): SimWorldScenarioContext =>
  ({ universeRoot: root, recorder: { event: () => {} } }) as unknown as SimWorldScenarioContext;

test('pack yaml declares the three seeds, passes the world yaml linter, and the module exports them', () => {
  const text = readFileSync(PACK, 'utf8');
  const lint = lintSimWorldYaml(text, 'packs/ops/ceo-tg-to-els-op-live.yaml');
  expect(lint.ok).toBe(true);
  expect(lint.format).toBe('module-pack');
  expect(lint.world).toBe('ops');
  expect(lint.scenarioCount).toBe(3);
  for (const id of ['CEO-TG-ELS-OP-1', 'CEO-TG-ELS-OP-2', 'CEO-TG-ELS-OP-3']) expect(text).toContain(`id: ${id}`);
  expect(text).toContain('module: src/ux-sim/sim-world/ops/ceo-tg-to-els-op-live.ts');
  expect(simWorldScenarios.map(scenario => scenario.id)).toEqual(['CEO-TG-ELS-OP-1', 'CEO-TG-ELS-OP-2', 'CEO-TG-ELS-OP-3']);
});

test('expect table declares the round trip and the inactive-channel failure receipts green', () => {
  const table = JSON.parse(readFileSync(EXPECT, 'utf8')) as {
    entries: Record<string, { expect?: string; greenSince?: string; reason?: string; redReason?: string }>;
  };
  const row1 = table.entries['ops/CEO-TG-ELS-OP-1'];
  const row2 = table.entries['ops/CEO-TG-ELS-OP-2'];
  const row3 = table.entries['ops/CEO-TG-ELS-OP-3'];
  expect(row1?.expect).toBe('green');
  expect(row1?.reason).toContain('from=CEO');
  expect(row2?.expect).toBe('green');
  expect(row2?.reason).toContain('answer-send-failed');
  expect(row2?.reason).toContain('outbox-retried');
  expect(row3?.expect).toBe('green');
  expect(row3?.reason).toContain('answer-send-failed');
});

test('seed 1: the CEO telegram round trip runs the whole door without throwing', async () => {
  const root = mkdtempSync('/tmp/ceo-tg-els-op-1-');
  try {
    const outcome = await simWorldScenarios[0]!.run(ctxFor(root));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.diff);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90000);

test('seeds 2+3: the inactive channel keeps the failure as a durable receipt, not a throw', async () => {
  const root = mkdtempSync('/tmp/ceo-tg-els-op-23-');
  try {
    for (const scenario of simWorldScenarios.slice(1)) {
      const outcome = await scenario.run(ctxFor(root));
      expect(outcome.ok, outcome.ok ? undefined : `${scenario.id}: ${outcome.reason} · ${outcome.diff}`).toBe(true);
      if (!outcome.ok) throw new Error(outcome.diff);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90000);
