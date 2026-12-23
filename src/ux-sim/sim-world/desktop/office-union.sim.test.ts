import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../kernel.js';
import { packScenesWithoutExpect } from '../pack-expect-check.js';
import { checkOfficeReceipt, officeCases, officeBlocked, simWorldScenarios } from './office-union.js';

const root = resolve(import.meta.dir, '../../worlds');
const pack = join(root, 'packs/desktop/office-union.yaml');
const expectFile = join(root, 'expect/desktop/office-union.json');

test('office pack pins five L1 journeys, two L2 edges each, and the contract proof', () => {
  const rows = parse(readFileSync(pack, 'utf8')).scenarios as { id: string }[];
  expect(rows.map(row => row.id)).toEqual(simWorldScenarios.map(row => row.id));
  expect(officeCases.filter(row => row.level === 'L1')).toHaveLength(5);
  for (const scene of new Set(officeCases.map(row => row.scene))) {
    expect(officeCases.filter(row => row.scene === scene && row.level === 'L2')).toHaveLength(2);
  }
  const keys = new Set<string>(Object.keys(JSON.parse(readFileSync(expectFile, 'utf8')).entries));
  expect(packScenesWithoutExpect([pack], keys)).toEqual([]);
  // Negative control: removing ANY expectation must trigger the real ratchet checker.
  for (const key of keys) {
    expect(packScenesWithoutExpect([pack], new Set([...keys].filter(k => k !== key))))
      .toEqual([expect.stringContaining(key)]);
  }
});

test('receipt checker accepts a complete relay and an interrupted install', () => {
  expect(() => checkOfficeReceipt({ scene: 'RELAY', level: 'L1', event: 'none', targetRefs: [],
    stages: ['excel-com', 'browser-approval', 'chat-card'] }, {
    status: 'done', reason: 'none', completed: ['excel-com', 'browser-approval', 'chat-card'], cardCount: 1,
  })).not.toThrow();
  expect(() => checkOfficeReceipt({ scene: 'INSTALL', level: 'L2', event: 'secure-desktop', targetRefs: [],
    stages: ['install', 'doctor', 'first-screen', 'receipt'] }, {
    status: 'needs-human', reason: 'secure-desktop', completed: ['install', 'doctor'], cardCount: 1,
  })).not.toThrow();
});

test('receipt checker rejects an always-success mutant on all ten L2 edges', () => {
  for (const row of officeCases.filter(row => row.level === 'L2')) {
    expect(() => checkOfficeReceipt({ ...row, targetRefs: [] }, {
      status: 'done', reason: 'none', completed: row.stages, cardCount: 1,
    })).toThrow('Office result must reflect the injected event');
  }
  // These are checker controls, NOT a fix-off mutation of the missing production entry.
});

test('real SimKit kernel reports all unbound office scenes as blocked, never GREEN', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'office-union-'));
  try {
    const packRoot = join(dir, 'worlds');
    mkdirSync(join(packRoot, 'packs/desktop'), { recursive: true });
    copyFileSync(pack, join(packRoot, 'packs/desktop/office-union.yaml'));
    const result = await runSimWorlds({ worldId: 'desktop', packRoot, expectFile, expectBaseFile: null,
      engine: 'both', seed: 1, only: null, stateRoot: dir, runId: 'office-union', isolate: 'inline' });
    expect(result.scenarios).toHaveLength(32);
    for (const scene of result.scenarios) {
      expect(scene, scene.diffFirstLine ?? undefined).toMatchObject({ actual: 'fail', verdict: 'xfail' });
      expect(scene.diffFirstLine).toBe(officeBlocked);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
