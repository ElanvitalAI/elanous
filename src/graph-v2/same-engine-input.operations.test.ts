import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { describe, expect, test } from 'bun:test';
import { canonicalGraphJson } from '../self-implement/graph-yaml.js';
import { checkWeaveFiles, operationsGraphFiles, weaveFromOldForm } from './from-old-form.js';
import { lowerGraphV2 } from './lower.js';
import { parseOldForm, sameEngineInput } from './same-engine-input.js';

const SOURCE_FILE_NAME_FIELDS = new Set(['file', 'filename', 'fileName', 'source_file', 'sourceFile']);

const OPERATIONS_MOVES = [
  ['e8e3fa23c144', 'judiciary-intake', 'tab-utilization'],
  ['6892b6329229', 'brain-supply', 'guardian-pod-pool-gate', 'harness-gc'],
  ['8f1c4a5067b1', 'cos-capacity', 'res-patrol'],
  ['f490e91571f3', 'codex-mirror-ops', 'direct-land', 'docs-publish', 'fed-observe', 'guardian', 'ops-script-census', 'rail'],
] as const;

function stripV2<T extends { v2?: unknown }>(template: T): Omit<T, 'v2'> {
  const { v2: _v2, ...rest } = template;
  return rest;
}

function mutateFirstEngineValue(text: string): string {
  const graph = parse(text) as Record<string, unknown>;
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];

  for (const node of nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const input = (node as Record<string, unknown>).input ?? (node as Record<string, unknown>).with;
    if (!input || typeof input !== 'object' || Array.isArray(input)) continue;
    const entry = Object.entries(input as Record<string, unknown>).find(
      ([key, value]) => !SOURCE_FILE_NAME_FIELDS.has(key) && typeof value !== 'object',
    );
    if (!entry) continue;
    const [key, value] = entry;
    (input as Record<string, unknown>)[key] = typeof value === 'number' ? value + 1 : `${String(value)}-mutated`;
    return stringify(graph);
  }

  for (const node of nodes) {
    if (node && typeof node === 'object' && typeof (node as Record<string, unknown>).max_visits === 'number') {
      (node as Record<string, number>).max_visits += 1;
      return stringify(graph);
    }
  }

  throw new Error('operations graph has no engine value to mutate');
}

describe('WEAVE-SAME-ENGINE-INPUT operations graphs', () => {
  const files = operationsGraphFiles(['graphs/ops']);

  test('every operations graph keeps identical canonical engine input after a move', () => {
    const verdicts = checkWeaveFiles(files, { trustedRecipes: true, ignoreValidationErrors: true });
    expect(files.length).toBeGreaterThan(0);
    expect(verdicts.every((verdict) => verdict.status === 'same')).toBe(true);

    for (const file of files) {
      const before = readFileSync(file, 'utf8');
      const afterMove = weaveFromOldForm(before).text;
      expect(sameEngineInput(before, afterMove, { trustedRecipes: true, ignoreValidationErrors: true }), file).toEqual([]);
    }

    const mapped = OPERATIONS_MOVES.flatMap(([commit, ...names]) =>
      names.map((name) => ({ commit, file: `graphs/ops/${name}.yaml` })),
    );
    for (const { commit, file } of mapped) {
      expect(files).toContain(file);
      try {
        execFileSync('git', ['cat-file', '-e', `${commit}^:${file}`], { stdio: 'ignore' });
      } catch {
        continue; // packed or shallow checkout without historical move commits
      }
      const oldText = execFileSync('git', ['show', `${commit}^:${file}`], { encoding: 'utf8' });
      const movedText = execFileSync('git', ['show', `${commit}:${file}`], { encoding: 'utf8' });
      const curText = readFileSync(file, 'utf8');
      // Subsequent deliberate changes: #60952 (shared PR metadata), #61208 (avoid redundant fetch).
      const baselineText = file === 'graphs/ops/direct-land.yaml'
        ? execFileSync('git', ['show', `9eab9af011dcc8bae6d809415fdb4a5726c13f01:${file}`], { encoding: 'utf8' })
        : movedText;
      expect(sameEngineInput(oldText, movedText, { trustedRecipes: true }), `${file}@${commit}`).toEqual([]);
      expect(sameEngineInput(baselineText, curText, { trustedRecipes: true }), `${file}@cur`).toEqual([]);
      const oldT = parseOldForm(oldText, '<old>', { trustedRecipes: true }).template!;
      const movedT = lowerGraphV2(movedText, { label: '<moved>', trustedRecipes: true }).template!;
      const baselineT = lowerGraphV2(baselineText, { label: '<baseline>', trustedRecipes: true }).template!;
      const curT = lowerGraphV2(curText, { label: '<cur>', trustedRecipes: true }).template!;
      expect(canonicalGraphJson(stripV2(movedT)), `${file}@${commit}`).toBe(canonicalGraphJson(stripV2(oldT)));
      expect(canonicalGraphJson(stripV2(curT)), `${file}@cur`).toBe(canonicalGraphJson(stripV2(baselineT)));
    }
  });

  test('changing a moved-file engine value is RED, never silently ignored', () => {
    for (const file of files) {
      const before = readFileSync(file, 'utf8');
      const moved = weaveFromOldForm(before).text;
      const mutated = mutateFirstEngineValue(moved);
      const red = sameEngineInput(before, mutated, { trustedRecipes: true, ignoreValidationErrors: true });
      expect(red, file).not.toEqual([]);
      // red because an engine value differs, not because the mutated text stopped parsing
      expect(red.some((difference) => difference.message?.startsWith('no engine input')), file).toBe(false);
      const beforeT = lowerGraphV2(before, { label: file, trustedRecipes: true }).template!;
      const mutatedT = lowerGraphV2(mutated, { label: file, trustedRecipes: true }).template!;
      expect(canonicalGraphJson(stripV2(mutatedT)), file).not.toBe(canonicalGraphJson(stripV2(beforeT)));
    }
  });

  test('a nested file field is engine input, and unparseable text is never compared as raw YAML', () => {
    const file = files.find((candidate) => /\n\s+file:/.test(readFileSync(candidate, 'utf8')));
    if (file) {
      const before = readFileSync(file, 'utf8');
      const mutated = before.replace(/(\n\s+file:\s*)(\S+)/, '$1$2-mutated');
      expect(mutated).not.toBe(before);
      expect(sameEngineInput(before, mutated, { trustedRecipes: true, ignoreValidationErrors: true }), file).not.toEqual([]);
    }
    const text = readFileSync(files[0]!, 'utf8');
    const broken = sameEngineInput(text, `${text}\n: : not yaml [`, { trustedRecipes: true, ignoreValidationErrors: true });
    expect(broken).not.toEqual([]);
  });
});
