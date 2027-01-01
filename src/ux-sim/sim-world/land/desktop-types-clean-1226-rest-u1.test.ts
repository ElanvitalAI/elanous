import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldScenarios } from './desktop-types-clean-1226-rest-u1.js';
import type { SimWorldScenarioContext } from '../types.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const initialCwd = process.cwd();
afterEach(() => process.chdir(initialCwd));

test('preload scene uses product roots regardless of the working directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-cwd-'));
  const repo = process.cwd();
  try {
    process.chdir(root);
    const ctx = {
      universeRoot: root,
      readProduct: (path: string) => readFileSync(resolve(repo, path), 'utf8'),
      recorder: { event: () => {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    process.chdir(repo);
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test('desktop preload scene preserves module isolation and both bridge checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'land', seed: 1, engine: 'legacy', only: 'DESKTOP-TYPES-CLEAN-1226-REST-U1', expectBaseFile: null, stateRoot: root, runId: 'preload', isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test('supervisor exercises the repaired land scene and preload bridges', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-supervisor-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'REBUILD-PR-58777-PROOF', expectBaseFile: null, stateRoot: root, runId: 'preload-supervisor', isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test('preload scene checks a single snapshot of each product source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-snapshot-'));
  const repo = process.cwd();
  const reads: Record<string, number> = {};
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot: root,
      readProduct: (path: string) => {
        reads[path] = (reads[path] ?? 0) + 1;
        if (reads[path] !== 1) throw new Error(`source was read twice: ${path}`);
        return readFileSync(resolve(repo, path), 'utf8');
      },
      recorder: { event: () => {} },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(reads).toEqual({ 'apps/desktop/src/member-preload.ts': 1, 'apps/desktop/src/credit-redeem/preload.ts': 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test('preload scene builds the product-context source, not the checkout source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'preload-product-context-'));
  const repo = process.cwd();
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot: root,
      readProduct: (path: string) => {
        const source = readFileSync(resolve(repo, path), 'utf8');
        return path === 'apps/desktop/src/member-preload.ts'
          ? `${source}\nif (typeof globalThis.__missingProductContextDependency === 'function') require('./missing-product-context-dependency');\n`
          : source;
      },
      recorder: { event: () => {} },
    } as unknown as SimWorldScenarioContext);
    if (result.ok) throw new Error('the scene passed without the source of the product context');
    expect(result.diff).toContain('preload build failed: apps/desktop/src/member-preload.ts');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
