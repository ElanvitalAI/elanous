// LLM-CATALOG-ONE (CEO 12-03 05:5x) — the catalog reader: schema errors name the key · resolve(alias | route | slot) · the shipped
// catalog carries the CEO's 12-03 values · every hands.yaml row resolves through it. Expected values are literals (rule 11).
import { GLM_MODEL } from './glm-model.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogError, catalogDeprecatedAliases, catalogModelId, catalogRoute, catalogRouteModelId, loadLlmCatalog, parseLlmCatalog, resolveCatalog } from './llm-catalog.js';
import { DEFAULT_LLM } from './defaults.js';
import { expandCatalogRoutes, loadLlmPack } from './llm-pack.js';

const MINI = {
  version: 1,
  models: {
    'model-a-1': { family: 'fam', version: '1', label: 'Model A 1', aliases: ['a'], status: 'active', brain_grade: 'high', context: 1000,
      price: { input: 1, output: 2 }, routes: [{ name: 'a-sub', provider: 'p1', channel: 'cli', billing: 'subscription' },
        { name: 'a-or', provider: 'openrouter', channel: 'api', billing: 'credit', model_id: 'vendor/model-a-1', deprecated_aliases: ['a-old'] }] },
    'model-b-0': { family: 'fam', version: '0', label: 'Model B 0', status: 'retired', brain_grade: 'none', routes: [] },
  },
  defaults: { 'slot.one': 'a-or', 'slot.two': 'model-a-1' },
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe('parseLlmCatalog', () => {
  test('a valid document resolves ids, aliases, routes, deprecated aliases and slots', () => {
    const { catalog, problems } = parseLlmCatalog(MINI, 'mini.yaml');
    expect(problems).toEqual([]);
    expect(resolveCatalog('model-a-1', catalog!)?.kind).toBe('model');
    expect(resolveCatalog('a', catalog!)?.kind).toBe('alias');
    expect(resolveCatalog('a-sub', catalog!)?.route?.modelId).toBe('model-a-1');
    const old = resolveCatalog('a-old', catalog!);
    expect([old?.kind, old?.deprecated, old?.route?.name]).toEqual(['route', true, 'a-or']);
    expect(catalogRouteModelId('slot.one', catalog!)).toBe('vendor/model-a-1');
    expect(catalogModelId('slot.two', catalog!)).toBe('model-a-1');
    expect(resolveCatalog('nope', catalog!)).toBeUndefined();
    expect(() => catalogModelId('nope', catalog!)).toThrow(CatalogError);
    expect(() => catalogRoute('a', catalog!)).toThrow('names a model, not a route');
  });

  test('schema problems name the key', () => {
    const bad = clone(MINI) as Record<string, any>;
    bad.version = 2;
    bad.models['model-a-1'].status = 'live';
    bad.models['model-a-1'].brain_grade = 'super';
    bad.models['model-a-1'].routes[0].channel = 'smoke';
    bad.models['model-a-1'].routes[1].billing = 'free';
    bad.models['model-b-0'].aliases = ['a'];
    bad.defaults['slot.three'] = 'ghost';
    bad.defaults['slot.four'] = 'a-old';
    bad.defaults['slot.five'] = 'model-b-0';
    const { catalog, problems } = parseLlmCatalog(bad);
    expect(catalog).toBeNull();
    expect(problems).toEqual([
      'version: must be 1',
      'models.model-a-1.status: must be one of active · reserve · retired',
      'models.model-a-1.brain_grade: must be one of apex · high · base · none',
      'models.model-a-1.routes[0].channel: must be one of acp · api · cli · hand',
      'models.model-a-1.routes[1].billing: must be one of subscription · credit',
      'models.model-b-0.aliases: name «a» already declared at models.model-a-1.aliases',
      'defaults.slot.three: «ghost» is not a model id, alias or route in this catalog',
      'defaults.slot.four: «a-old» is a deprecated alias — name the route',
      'defaults.slot.five: «model-b-0» is retired',
    ]);
  });

  test('an active model without a route is refused', () => {
    const bad = clone(MINI) as Record<string, any>;
    bad.models['model-a-1'].routes = [];
    bad.defaults = {};
    expect(parseLlmCatalog(bad).problems).toEqual(['models.model-a-1.routes: an active model needs at least one route']);
  });
});

describe('loadLlmCatalog (file)', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; delete process.env.LLM_CATALOG_FILE; });
  test('an invalid file throws CatalogError naming the file and the key (no silent default)', () => {
    dir = mkdtempSync(join(tmpdir(), 'llm-catalog-'));
    const f = join(dir, 'catalog.yaml');
    writeFileSync(f, 'version: 1\nmodels:\n  m-1: { family: f, version: "1", label: M, status: active, brain_grade: base, routes: [] }\n');
    let err: unknown;
    try { loadLlmCatalog(f); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(CatalogError);
    expect((err as CatalogError).message).toContain(f);
    expect((err as CatalogError).problems).toEqual(['models.m-1.routes: an active model needs at least one route']);
  });
  test('duplicate YAML keys are a parse error', () => {
    dir = mkdtempSync(join(tmpdir(), 'llm-catalog-'));
    const f = join(dir, 'catalog.yaml');
    writeFileSync(f, 'version: 1\nversion: 1\nmodels: {}\n');
    expect(() => loadLlmCatalog(f)).toThrow(CatalogError);
  });
});

describe('the shipped catalog (CEO 12-03 values)', () => {
  test('opus 5.5 · haiku 5.5 are the Claude defaults', () => {
    expect(catalogModelId('claude.flagship')).toBe('claude-opus-5-5');
    expect(catalogModelId('claude.cheap')).toBe('claude-haiku-5-5');
  });
  test('or-neon is a deprecated alias of or-hydrogen, which runs google/gemini-4-hydrogen', () => {
    const r = resolveCatalog('or-neon');
    expect([r?.deprecated, r?.route?.name, r?.route?.modelId, r?.model.id]).toEqual([true, 'or-hydrogen', 'google/gemini-4-hydrogen', 'gemini-4-hydrogen']);
    expect(catalogDeprecatedAliases()).toEqual({ 'or-neon': 'or-hydrogen' });
  });
  test('gemini-4-neon is the apex reserve', () => {
    const m = resolveCatalog('gemini-4-neon')!.model;
    expect([m.status, m.brainGrade]).toEqual(['reserve', 'apex']);
  });
  test('the brain-grade route ids #42144 asked for exist', () => {
    expect(catalogRouteModelId('sol-default')).toBe('gpt-6.1-sol');
    expect(catalogRouteModelId('claude-haiku-acp')).toBe('haiku');
    expect(catalogRouteModelId('glm-flash-plan')).toBe('glm-5.3-flash');
    expect(catalogRouteModelId('gemini-neon-openrouter')).toBe('google/gemini-4-neon');
  });
  test('codex ladder last-resort slots', () => {
    expect(['budget', 'balanced', 'better', 'best', 'loaded'].map(t => catalogModelId(`tier.${t}`))).toEqual(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra']);
  });
});

describe('the llm pack resolves hands.yaml rows through the catalog', () => {
  test('every shipped hands.yaml model row has provider ⊕ model after expansion', () => {
    const { raw, errors } = loadLlmPack();
    expect(errors).toEqual([]);
    const models = raw!.hands.models as Record<string, { provider: string; model: string }>;
    expect(models['or-hydrogen']).toEqual({ provider: 'openrouter', model: 'google/gemini-4-hydrogen' });
    expect(models.terra).toEqual({ provider: 'openai-codex', model: 'gpt-6.1-terra' });
    expect(models.glm).toEqual({ provider: 'glm', model: GLM_MODEL, accounts: 'zai', uses: { review: false } } as never);
    expect(Object.values(models).every(m => typeof m.provider === 'string' && typeof m.model === 'string')).toBe(true);
  });
  test('an unknown route is a pack error naming the file and key · a deprecated key is renamed', () => {
    const { catalog } = parseLlmCatalog(MINI);
    const errors: string[] = [];
    const out = expandCatalogRoutes({ models: { x: { route: 'ghost' }, 'a-old': { route: 'a-or', uses: { review: false } } }, tiers: { hard: ['a-old', 'x'] } }, 'hands.yaml', () => catalog!, errors);
    expect(errors).toEqual(['hands.yaml models.x.route: «ghost» is not a model id, alias, route or defaults slot']);
    expect(out.models).toEqual({ 'a-or': { provider: 'openrouter', model: 'vendor/model-a-1', uses: { review: false } } });
    expect(out.tiers).toEqual({ hard: ['a-or', 'x'] });
  });
});

describe('resource-facts routes agree with the catalog (until FU moves defaults.ts onto it)', () => {
  test('a DEFAULT_LLM route the catalog also names runs the same model id', () => {
    const drift: string[] = [];
    for (const [name, r] of Object.entries(DEFAULT_LLM.routes)) {
      const c = resolveCatalog(name);
      if (c?.route && c.route.modelId !== r.model) drift.push(`${name}: defaults.ts ${r.model} ≠ catalog ${c.route.modelId}`);
    }
    expect(drift).toEqual([]);
  });
});
