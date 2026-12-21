// SMART-MERGE-HUNK-FIRST (12-17) — the smart-merge door brain resolves block by block at the policy threshold, falls back to the
// whole file when a block answer keeps markers (r1 m1), and the ARG observe-llm guard keeps working on the new resolver tag.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adaptPlan, parseSmartMergeGraphPolicy, type LedgerRow } from './plan.js';
import { doorResolveWith } from './live.js';

const policy = parseSmartMergeGraphPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/smart-merge-graph.yaml'), 'utf8'));
const filler = (p: string, n: number) => Array.from({ length: n }, (_, i) => `export const ${p}${i} = ${i}; // ${'x'.repeat(40)}`).join('\n');
const big = [filler('mainOnly', 120), '<<<<<<< HEAD', 'export const shared = "pr";', '=======', 'export const shared = "main";', '>>>>>>> origin/main', filler('tail', 20), ''].join('\n');
const resolved = big.replace(/<<<<<<< HEAD\n[\s\S]*?>>>>>>> origin\/main/, 'export const shared = "pr+main";');

test('policy: hunk-2 resolver · block-first threshold is a policy value under the file sizes that failed', () => {
  expect(policy.llm.resolver).toBe('hunk-2');
  expect(Number.isSafeInteger(policy.llm.hunkFirstMinChars)).toBe(true);
  expect(big.length).toBeGreaterThan(policy.llm.hunkFirstMinChars);
});

test('door: at the threshold the brain sees only the block · every byte outside it survives', async () => {
  const calls: string[] = [];
  const door = doorResolveWith(policy, { complete: async (system, user) => { calls.push(system); return { text: 'export const shared = "pr+main";', model: 'm' }; } });
  expect(await door('src/big.ts', big, undefined, 'The previous resolution of this file was refused (difficulty=one-side)')).toBe(resolved);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('one git merge conflict block');
});

test('door: a block answer that keeps markers falls back to the whole-file prompt (r1 m1)', async () => {
  const systems: string[] = [];
  const door = doorResolveWith(policy, { complete: async (system) => {
    systems.push(system);
    return systems.length === 1 ? { text: '<<<<<<< HEAD\nstill\n=======\nconflicted\n>>>>>>> origin/main', model: 'm' } : { text: resolved, model: 'm' };
  } });
  expect(await door('src/big.ts', big)).toBe(resolved);
  expect(systems).toHaveLength(2);
  expect(systems[1]).toContain('complete resolved file');
});

test('door: a small file below the threshold keeps the whole-file prompt', async () => {
  const small = ['a', '<<<<<<< HEAD', 'o', '=======', 't', '>>>>>>> origin/main', 'b', ''].join('\n');
  const systems: string[] = [];
  const door = doorResolveWith(policy, { complete: async (system) => { systems.push(system); return { text: 'a\nm\nb\n', model: 'm' }; } });
  expect(await door('s.ts', small)).toBe('a\nm\nb\n');
  expect(systems[0]).toContain('complete resolved file');
});

test('ARG: hunk-2 failures still trigger observe-llm · intent-1 failures (the dead whole-file window) do not', () => {
  const now = Date.parse('2026-12-17T03:00:00Z');
  const row = (resolver: string): LedgerRow => ({ at: now - 10 * 60_000, pr: 1, outcome: 'card', conflictFiles: [], resolutions: [{ type: 'llm', ok: false }], resolver });
  expect(adaptPlan(Array.from({ length: 6 }, () => row('hunk-2')), policy, [], now).lowLlmSuccess).toBe(true);
  expect(adaptPlan(Array.from({ length: 30 }, () => row('intent-1')), policy, [], now).lowLlmSuccess).toBe(false);
});
