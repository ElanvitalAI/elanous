// HOT-FILE-SPLIT-INDEX-3614A1 — the elan-ledger entry stays one import, the responsibilities are separate files.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadElanLedgerPolicy, parsePredicate, rxRow, sweepKnobs, unmeasuredRx, type KnobRow } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const DIR = join(dirname(new URL(import.meta.url).pathname), '../../../kit/elan-ledger');
const MODULES = ['policy.ts', 'verify.ts', 'rx.ts', 'knob.ts', 'kpi.ts'] as const;
const BEFORE_LINES = 451;

function localImports(file: string): string[] {
  return [...readFileSync(join(DIR, file), 'utf8').matchAll(/from '\.\/([^']+)\.js'/gu)].map(m => m[1]!);
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const lines = Object.fromEntries(MODULES.map(name => [name, readFileSync(join(DIR, name), 'utf8').split('\n').length - 1]));
  const barrelLines = readFileSync(join(DIR, 'index.ts'), 'utf8').split('\n').length - 1;
  const graph = Object.fromEntries(MODULES.map(name => [name.replace(/\.ts$/u, ''), localImports(name).filter(n => (MODULES as readonly string[]).includes(`${n}.ts`))]));
  const cycles: string[] = [];
  const seen = new Set<string>(); const stack = new Set<string>();
  const walk = (node: string, trail: string[]): void => {
    if (stack.has(node)) { cycles.push([...trail, node].join(' → ')); return; }
    if (seen.has(node)) return;
    seen.add(node); stack.add(node);
    for (const next of graph[node] ?? []) walk(next, [...trail, node]);
    stack.delete(node);
  };
  for (const node of Object.keys(graph)) walk(node, []);

  const p = loadElanLedgerPolicy();
  const now = new Date('2026-12-18T00:00:00Z');
  const pred = parsePredicate('queue <= 3');
  const row = rxRow({ id: 'split-1', elan: 'TC', kpi: 'queue', symptom: 'waiting', actor: 'OP', door: 'd', due: now.toISOString(), verify: 'queue <= 3' }, now, p);
  const opened = unmeasuredRx([{ stage: 'land', owner: '', kpi: 'slots', measure: null }], () => null, now, p);
  const applied: KnobRow = { kind: 'knob', id: 'k1', elan: 'TC', knob: 'cap', from: 1, to: 2, clamp: [1, 4], reason: 'r', verify_at: '2026-12-17T00:00:00Z', revert_if: 'queue <= 3', status: 'applied', at: '2026-12-16T00:00:00Z' };
  const swept = sweepKnobs([applied], now, () => 1, p, () => 'OP');

  const observed = {
    present: MODULES.every(name => existsSync(join(DIR, name))),
    barrelShorter: barrelLines < BEFORE_LINES,
    modules: Object.keys(graph).length,
    cycles: cycles.length,
    pred: pred?.op ?? null,
    row: row.status,
    unmeasured: opened[0]?.actor ?? null,
    reverted: swept.rows[0]?.status ?? null,
  };
  const expected = { present: true, barrelShorter: true, modules: 5, cycles: 0, pred: '<=', row: 'open', unmeasured: 'OP', reverted: 'reverted' };
  ctx.recorder.event('sup:hot-file-split-index-3614a1', { lines, barrelLines, graph, observed, expected });
  return JSON.stringify(observed) === JSON.stringify(expected)
    ? { ok: true }
    : { ok: false, reason: 'elan-ledger split receipt', diff: JSON.stringify({ observed, expected, cycles, lines, barrelLines }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HOT-FILE-SPLIT-INDEX-3614A1', title: 'elan-ledger responsibilities split with an acyclic reference graph', run },
];
