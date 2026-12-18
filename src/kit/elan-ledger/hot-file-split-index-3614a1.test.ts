// HOT-FILE-SPLIT-INDEX-3614A1 — structure receipt for the elan-ledger split.
// Responsibility modules (policy · verify · rx · knob · kpi) must exist beside the barrel,
// the barrel must be shorter than the pre-split file, the reference graph among the
// responsibility modules must be acyclic, and the public entry must keep its behavior.
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/hot-file-split-index-3614a1.js';
import { loadElanLedgerPolicy, parsePredicate, rxRow, sweepRx, unmeasuredRx } from './index.js';

const DIR = dirname(new URL(import.meta.url).pathname);
const BEFORE_LINES = 451; // src/kit/elan-ledger/index.ts on origin/main before this split
const MODULES = ['policy.ts', 'verify.ts', 'rx.ts', 'knob.ts', 'kpi.ts'] as const;

function localImports(file: string): string[] {
  const text = readFileSync(join(DIR, file), 'utf8');
  return [...text.matchAll(/from '\.\/([^']+)\.js'/gu)].map(m => m[1]!);
}

test('elan-ledger responsibilities live in separate modules with an acyclic reference graph', () => {
  for (const name of MODULES) expect(existsSync(join(DIR, name))).toBe(true);
  const barrel = readFileSync(join(DIR, 'index.ts'), 'utf8');
  const barrelLines = barrel.split('\n').length - 1;
  expect(barrelLines).toBeLessThan(BEFORE_LINES);
  // the barrel re-exports; it no longer owns the row builders
  expect(barrel).not.toContain('export function rxRow(');
  expect(barrel).not.toContain('export function sweepKnobs(');
  expect(barrel).not.toContain('export function parseElanLedgerPolicy(');

  const graph = Object.fromEntries(MODULES.map(name => [name.replace(/\.ts$/u, ''), localImports(name)]));
  const seen = new Set<string>();
  const stack = new Set<string>();
  const cycles: string[] = [];
  const walk = (node: string, trail: string[]): void => {
    if (stack.has(node)) { cycles.push([...trail, node].join(' → ')); return; }
    if (seen.has(node)) return;
    seen.add(node); stack.add(node);
    for (const next of graph[node] ?? []) if (graph[next]) walk(next, [...trail, node]);
    stack.delete(node);
  };
  for (const node of Object.keys(graph)) walk(node, []);
  expect(cycles).toEqual([]);
  expect(localImports('index.ts').sort()).toEqual(['knob', 'kpi', 'policy', 'rx', 'verify']);
});

test('the public entry keeps policy, prescription and unmeasured behavior', () => {
  const p = loadElanLedgerPolicy();
  expect(parsePredicate('queue <= 3')).toEqual({ kpi: 'queue', op: '<=', value: 3 });
  const now = new Date('2026-12-18T00:00:00Z');
  const row = rxRow({ id: 'r1', elan: 'TC', kpi: 'queue', symptom: 'waiting', actor: 'OP', door: 'd', due: now.toISOString(), verify: 'queue <= 3' }, now, p);
  expect(row.status).toBe('open');
  const stepped = sweepRx([{ ...row, due: '2026-12-17T00:00:00Z' }], now, () => 9, p);
  expect(stepped[0]?.to).toBe('handoff');
  const opened = unmeasuredRx([{ stage: 'land', owner: 'OP', kpi: 'slots', measure: null }], () => null, now, p);
  expect(opened.map(r => r.id)).toEqual(['unmeasured:slots:2026-12-18']);
});

test('supervisors scenario proves the split on the real entry point', async () => {
  expect(await simWorldScenarios[0]!.run({ recorder: { event: () => {} } } as never)).toEqual({ ok: true });
});
