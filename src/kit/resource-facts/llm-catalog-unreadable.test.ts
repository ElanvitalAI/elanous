// CHOSEN-MODEL-IS-USED — three model tables add the catalog's newer Claude models while their modules load. Without the file the
// written rows stay and one line is logged; the program starts.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SRC = resolve(import.meta.dir, '../..');
const PROBE = `
const { resolveModelAlias } = await import(${JSON.stringify(join(SRC, 'intelligence-map/model-alias.ts'))});
const { BUILTIN_CATALOG } = await import(${JSON.stringify(join(SRC, 'intelligence-map/model-catalog.ts'))});
const { BEDROCK_MODELS } = await import(${JSON.stringify(join(SRC, 'llm/bedrock.ts'))});
const { debug } = await import(${JSON.stringify(join(SRC, 'debug/log.ts'))});
console.log('PROBE' + JSON.stringify({
  opus: resolveModelAlias('opus'), newer: resolveModelAlias('sonnet-5-6'),
  models: BUILTIN_CATALOG.models.length, bedrock: BEDROCK_MODELS.length,
  logged: debug.events(500).filter((e) => e.category === 'llm.catalog' && e.event === 'unreadable-at-start').length,
}));`;

function load(catalog: string | undefined, home: string) {
  const { LLM_CATALOG_FILE: _drop, ...env } = process.env;
  const run = Bun.spawnSync([process.execPath, '-e', PROBE], { env: { ...env, ELANOUS_HOME: home, HOME: home, ...(catalog ? { LLM_CATALOG_FILE: catalog } : {}) } });
  const line = run.stdout.toString().split('\n').find((l) => l.startsWith('PROBE'));
  if (!line) throw new Error(`the modules did not load: ${run.stderr.toString().slice(0, 600)}`);
  return JSON.parse(line.slice(5)) as { opus: string; newer: string; models: number; bedrock: number; logged: number };
}

test('a missing or broken catalog leaves the written tables and one log line; the modules load', () => {
  const dir = mkdtempSync(join(tmpdir(), 'llm-catalog-unreadable-'));
  try {
    const whole = load(undefined, dir);
    expect(whole).toMatchObject({ opus: 'claude-opus-5-5', newer: 'claude-sonnet-5-6', logged: 0 });
    writeFileSync(join(dir, 'broken.yaml'), 'version: 1\nmodels: [');
    for (const file of ['absent.yaml', 'broken.yaml']) {
      const without = load(join(dir, file), dir);
      expect(without).toMatchObject({ opus: 'claude-opus-5-5', newer: 'sonnet-5-6', logged: 1 });
      expect(without.models).toBeGreaterThan(20);
      expect(without.models).toBeLessThan(whole.models);
      expect(without.bedrock).toBeGreaterThan(3);
      expect(without.bedrock).toBeLessThan(whole.bedrock);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
