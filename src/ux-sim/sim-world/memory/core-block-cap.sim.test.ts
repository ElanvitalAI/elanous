// MEMORY-CORE-BLOCK — runs memory/MX3-CORE-BLOCK-CAP across both engines (legacy · graph) × seeds 1–5,
// verifies worlds/expect/memory.json is green, and verifies YAML cap policy wiring in crown-directives.yaml.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './contract-scenarios.js';

setDefaultTimeout(60_000); // 출처: graphs/policies/sim-at-land.yaml (5 seeds x 2 engines)

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('worlds/expect/memory.json marks memory/MX3-CORE-BLOCK-CAP green and crown-directives.yaml defines core block caps', () => {
  const expectPath = resolve(import.meta.dir, '../../worlds/expect/memory.json');
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string; greenSince?: string; redReason?: string }>;
  };
  const row = table.entries['memory/MX3-CORE-BLOCK-CAP'];
  expect(row?.expect).toBe('green');
  expect(row?.redReason).toBeUndefined();

  const policyPath = resolve(import.meta.dir, '../../../../graphs/policies/crown-directives.yaml');
  const policy = parseYaml(readFileSync(policyPath, 'utf8')) as {
    memory?: { turn_max_cards?: number; turn_max_chars?: number; turn_card_chars?: number };
  };
  expect(policy.memory?.turn_max_cards).toBe(15);
  expect(policy.memory?.turn_max_chars).toBe(1500);
  expect(policy.memory?.turn_card_chars).toBe(70);
});

test('MX3-CORE-BLOCK-CAP · seeds 1–5 × legacy/graph green (pinned→newest · YAML caps · zero superseded & expired)', async () => {
  const scene = simWorldScenarios.find((s) => s.id === 'MX3-CORE-BLOCK-CAP');
  expect(scene).toBeDefined();
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-mx3-core-${engine}-${seed}-`));
      dirs.push(universeRoot);
      const ctx = {
        world: 'memory',
        scenarioId: 'MX3-CORE-BLOCK-CAP',
        seed,
        engine,
        universeRoot,
        recorder: { event: () => {} },
        random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const result = await scene!.run(ctx);
      out.push(`${engine}:${seed}:${result.ok ? 'ok' : `${(result as { reason?: string }).reason} ${(result as { diff?: string }).diff}`}`);
    }
  }
  expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
});
