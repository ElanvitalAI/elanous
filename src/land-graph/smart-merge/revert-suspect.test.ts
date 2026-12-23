import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseGuard, exerciseSameLineCombine } from '../../ux-sim/sim-world/ops/smart-merge-revert-guard.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('49003: lost PR assertion is refused before push', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseGuard(root, 'case', 'expect(value).toBe(oldValue);', 'expect(value).toBe(prValue);', 'expect(value).toBe(mainValue);', 'expect(value).toBe(mainValue);');
    expect(JSON.stringify(r.verification)).toContain('revert-suspect');
    expect(r.remoteHead).toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a single main-added line lost by the resolution is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseGuard(root, 'case', 'oldValue();', 'prValue();', 'mainValue();', 'prValue();');
    expect(JSON.stringify(r.verification)).toContain('revert-suspect');
    expect(r.remoteHead).toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('50407: both additions joined on one line pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseGuard(root, 'case', 'oldValue();', 'prValue();', 'mainValue();', 'prValue(); mainValue();');
    expect(JSON.stringify(r.verification)).toContain('"verdict":"green"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('same-line independent changes combined in real merge path pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseSameLineCombine({ universeRoot: root } as SimWorldScenarioContext, 'combine', 'const x = 2; // 설명');
    expect(r.result.outcome).toBe('merged');
    expect(r.remoteHead).not.toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('same-line combination that drops main addition in real merge path is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseSameLineCombine({ universeRoot: root } as SimWorldScenarioContext, 'drop-main', 'const x = 2; // dropped');
    expect(r.result.outcome).not.toBe('merged');
    expect(r.result.detail).toContain('revert-suspect');
    expect(r.remoteHead).toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
