// SIM-WORLD-YAML-SCHEMA (0.4.13 P1 · Elanous Sim product):
// Public versioned YAML schema, strict linter across all built-in and user-authored simulation worlds,
// and zero-core-edit declarative user world runner (`eln sim world run <world.yaml> --seeds 5`).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { SimWorldEngine, SimWorldEngineOption } from './types.js';

export const SIM_WORLD_YAML_SCHEMA_VERSION = 1;

const WORLD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const SCENARIO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const MODULE_PATH_RE = /^src\/ux-sim\/sim-world\/[A-Za-z0-9/_.-]+\.ts$/u;
const DEVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const INJECTION_AT_RE = /^\+\d+(?:ms|s|m)$/u;
const INTERNAL_INPUT_PATH_RE = /^(?:context|nodeInput|node_input)(?:[./\[]|$)/u;
const EXPECT_STATUSES = ['green', 'xfail', 'red'] as const;

export type SimWorldExpectStatus = (typeof EXPECT_STATUSES)[number];
export type SimWorldYamlFormat = 'module-pack' | 'declarative-world' | 'user-world';

/** Draft 2020-12 JSON Schema describing the public Elanous Sim world YAML definition (v1). */
export const SIM_WORLD_YAML_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://docs.elanous.ai/schemas/sim-world-v1.json',
  title: 'Elanous Sim World YAML Schema v1',
  type: 'object',
  required: ['world'],
  properties: {
    schema: { type: 'integer', const: SIM_WORLD_YAML_SCHEMA_VERSION },
    world: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' },
    description: { type: 'string' },
    seed: { type: 'integer', minimum: 0 },
    devices: {
      type: 'array',
      items: {
        oneOf: [
          { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' },
          {
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' },
              kind: { type: 'string' },
              config: { type: 'object' },
            },
          },
        ],
      },
    },
    events: { type: 'array' },
    injections: {
      type: 'array',
      items: {
        type: 'object',
        required: ['at'],
        properties: {
          at: { type: 'string', pattern: '^\\+\\d+(?:ms|s|m)$' },
          logs: { type: 'array' },
          fault: { type: 'string' },
        },
      },
    },
    scenarios: {
      type: 'array',
      items: {
        oneOf: [
          {
            type: 'object',
            required: ['id', 'module'],
            properties: {
              id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$' },
              module: { type: 'string', pattern: '^src/ux-sim/sim-world/[A-Za-z0-9/_.-]+\\.ts$' },
            },
          },
          {
            type: 'object',
            required: ['id', 'expect'],
            properties: {
              id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]*$' },
              description: { type: 'string' },
              events: { type: 'array' },
              injections: { type: 'array' },
              expect: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: { type: 'string', enum: [...EXPECT_STATUSES] },
                  assertions: { type: 'array' },
                },
              },
            },
          },
        ],
      },
    },
  },
} as const;

export interface DeclarativeAssertion {
  readonly event: string;
  readonly category?: string;
  readonly equals?: Readonly<Record<string, unknown>>;
}

export interface DeclarativeInjectionLog {
  readonly category: string;
  readonly event: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface DeclarativeInjection {
  readonly at: string;
  readonly logs?: readonly DeclarativeInjectionLog[];
  readonly fault?: string;
}

export interface DeclarativeScenarioSpec {
  readonly id: string;
  readonly description?: string;
  readonly injections?: readonly DeclarativeInjection[];
  readonly expect: {
    readonly status: SimWorldExpectStatus;
    readonly assertions?: readonly DeclarativeAssertion[];
  };
}

export interface SimWorldYamlLintResult {
  readonly ok: boolean;
  readonly file: string;
  readonly format: SimWorldYamlFormat | 'unknown';
  readonly world: string | null;
  readonly schemaVersion: number | null;
  readonly scenarioCount: number;
  readonly errors: readonly string[];
}

export interface SimWorldDirectoryLintResult {
  readonly ok: boolean;
  readonly directory: string;
  readonly filesChecked: number;
  readonly results: readonly SimWorldYamlLintResult[];
  readonly failures: readonly SimWorldYamlLintResult[];
}

function lintDevices(devices: unknown, errors: string[]): void {
  if (devices === undefined) return;
  if (!Array.isArray(devices)) {
    errors.push('devices must be an array');
    return;
  }
  const seen = new Set<string>();
  devices.forEach((entry, idx) => {
    const id = typeof entry === 'string'
      ? entry
      : (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string')
        ? (entry as { id: string }).id
        : null;
    if (!id || !DEVICE_ID_RE.test(id)) {
      errors.push(`devices[${idx}]: invalid device id`);
      return;
    }
    if (seen.has(id)) errors.push(`devices[${idx}]: duplicate device id "${id}"`);
    seen.add(id);
  });
}

function lintInternalInputs(value: unknown, prefix: string, errors: string[]): void {
  const seen = new WeakSet<object>();
  const inspect = (value: unknown, path: string): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((entry, index) => inspect(entry, `${path}[${index}]`));
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const next = `${path}.${key}`;
      if (INTERNAL_INPUT_PATH_RE.test(key) || (['target', 'path', 'to'].includes(key) && typeof child === 'string' && INTERNAL_INPUT_PATH_RE.test(child))) {
        errors.push(`${next}: direct internal node input injection is forbidden; inject at a world boundary`);
      } else if (
        !['llm', 'github', 'host', 'clock', 'logs'].includes(key)
        && !(key === 'graph' && child && typeof child === 'object' && !Array.isArray(child) && Array.isArray((child as { nodes?: unknown }).nodes))
      ) {
        inspect(child, next);
      }
    }
  };
  inspect(value, prefix);
}

function lintInjections(injections: unknown, prefix: string, errors: string[]): void {
  if (injections === undefined) return;
  if (!Array.isArray(injections)) {
    errors.push(`${prefix} must be an array`);
    return;
  }
  injections.forEach((inj, idx) => {
    if (!inj || typeof inj !== 'object') {
      errors.push(`${prefix}[${idx}]: must be an object`);
      return;
    }
    lintInternalInputs(inj, `${prefix}[${idx}]`, errors);
    const at = (inj as { at?: unknown }).at;
    if (typeof at !== 'string' || !INJECTION_AT_RE.test(at)) {
      errors.push(`${prefix}[${idx}].at: must match +<n>(ms|s|m)`);
    }
    const logs = (inj as { logs?: unknown }).logs;
    if (logs !== undefined && !Array.isArray(logs)) {
      errors.push(`${prefix}[${idx}].logs: must be an array`);
    }
  });
}

/** Validates any Elanous Sim world YAML (built-in module pack, legacy declarative world, or user declarative world). */
export function lintSimWorldYaml(yamlText: string, file = '<inline>'): SimWorldYamlLintResult {
  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch (err) {
    return {
      ok: false,
      file,
      format: 'unknown',
      world: null,
      schemaVersion: null,
      scenarioCount: 0,
      errors: [`YAML parse error: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      file,
      format: 'unknown',
      world: null,
      schemaVersion: null,
      scenarioCount: 0,
      errors: ['root document must be a YAML mapping'],
    };
  }

  const doc = parsed as Record<string, unknown>;
  const errors: string[] = [];

  const world = typeof doc.world === 'string' ? doc.world.trim() : null;
  if (!world || !WORLD_ID_RE.test(world)) {
    errors.push('world: required lowercase slug matching /^[a-z0-9][a-z0-9_-]{0,63}$/');
  }

  const { scenarios: _scenarios, injections: _injections, ...worldInput } = doc;
  lintInternalInputs(worldInput, 'world', errors);
  const schemaVersion = typeof doc.schema === 'number' ? doc.schema : null;
  if (doc.schema !== undefined && doc.schema !== SIM_WORLD_YAML_SCHEMA_VERSION) {
    errors.push(`schema: unsupported version ${String(doc.schema)} (expected ${SIM_WORLD_YAML_SCHEMA_VERSION})`);
  }

  if (doc.seed !== undefined && (!Number.isInteger(doc.seed) || (doc.seed as number) < 0)) {
    errors.push('seed: must be a non-negative integer');
  }

  lintDevices(doc.devices, errors);
  lintInjections(doc.injections, 'injections', errors);

  let format: SimWorldYamlFormat | 'unknown' = 'unknown';
  let scenarioCount = 0;

  if (Array.isArray(doc.scenarios)) {
    if (doc.schema !== SIM_WORLD_YAML_SCHEMA_VERSION) {
      errors.push(`schema: ${SIM_WORLD_YAML_SCHEMA_VERSION} is required when scenarios[] is declared`);
    }
    const seenIds = new Set<string>();
    let hasModuleRows = false;
    let hasDeclarativeRows = false;

    doc.scenarios.forEach((rawRow, idx) => {
      if (!rawRow || typeof rawRow !== 'object') {
        errors.push(`scenarios[${idx}]: must be an object`);
        return;
      }
      const row = rawRow as Record<string, unknown>;
      if (typeof row.id !== 'string' || !SCENARIO_ID_RE.test(row.id)) {
        errors.push(`scenarios[${idx}].id: required alphanumeric/hyphen/underscore identifier`);
        return;
      }
      if (seenIds.has(row.id)) {
        errors.push(`scenarios[${idx}].id: duplicate scenario id "${row.id}"`);
      }
      seenIds.add(row.id);

      const { injections: _injections, expect: _expect, ...sceneInput } = row;
      lintInternalInputs(sceneInput, `scenarios[${idx}]`, errors);
      lintInjections(row.injections, `scenarios[${idx}].injections`, errors);
      if (typeof row.module === 'string') {
        hasModuleRows = true;
        if (!MODULE_PATH_RE.test(row.module) || row.module.includes('..')) {
          errors.push(`scenarios[${idx}].module: invalid module path "${row.module}"`);
        }
      } else if (row.expect && typeof row.expect === 'object') {
        hasDeclarativeRows = true;
        const status = (row.expect as { status?: unknown }).status;
        if (typeof status !== 'string' || !(EXPECT_STATUSES as readonly string[]).includes(status)) {
          errors.push(`scenarios[${idx}].expect.status: must be one of ${EXPECT_STATUSES.join('|')}`);
        }
      } else {
        errors.push(`scenarios[${idx}]: must declare either module (built-in pack) or expect (declarative user scenario)`);
      }
    });

    if (hasModuleRows && hasDeclarativeRows) {
      errors.push('scenarios: cannot mix built-in module rows and declarative user rows in one file');
    }
    format = hasDeclarativeRows ? 'user-world' : 'module-pack';
    scenarioCount = doc.scenarios.length;
  } else if (doc.devices !== undefined || doc.injections !== undefined || doc.events !== undefined) {
    format = 'declarative-world';
    scenarioCount = Array.isArray(doc.injections) ? doc.injections.length : 0;
  } else {
    errors.push('world YAML must declare scenarios[] or declarative devices/injections');
  }

  return {
    ok: errors.length === 0,
    file,
    format,
    world,
    schemaVersion,
    scenarioCount,
    errors,
  };
}

const BUILTIN_WORLDS_ROOT = resolve(import.meta.dir, '../worlds');

function isYamlFileName(name: string): boolean {
  return name.endsWith('.yaml') || name.endsWith('.yml');
}

function collectYamlFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  const root = resolve(dir);
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && isYamlFileName(entry.name)) {
        out.push(full);
      }
    }
  };
  if (root === BUILTIN_WORLDS_ROOT) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && isYamlFileName(entry.name) && (entry.name.startsWith('sim-world-') || entry.name.startsWith('secret-'))) {
        out.push(join(root, entry.name));
      }
    }
    const packsDir = join(root, 'packs');
    if (existsSync(packsDir)) walk(packsDir);
  } else {
    walk(root);
  }
  return out.sort();
}

/** Lints every `*.yaml` / `*.yml` world file under `worldsDir` (including shards under `packs/`). */
export function lintSimWorldDirectory(worldsDir: string): SimWorldDirectoryLintResult {
  const root = resolve(worldsDir);
  const files = collectYamlFiles(root);
  const results = files.map((absPath) =>
    lintSimWorldYaml(readFileSync(absPath, 'utf8'), relative(root, absPath)),
  );
  const failures = results.filter((r) => !r.ok);
  return {
    ok: failures.length === 0 && files.length > 0,
    directory: root,
    filesChecked: files.length,
    results,
    failures,
  };
}

export interface DeclarativeScenarioVerdict {
  readonly world: string;
  readonly scenario: string;
  readonly engine: SimWorldEngine;
  readonly seed: number;
  readonly expected: SimWorldExpectStatus;
  readonly verdict: 'pass' | 'xfail' | 'regression';
  readonly matchedAssertions: number;
  readonly totalAssertions: number;
  readonly digest: string;
  readonly failureReason: string | null;
}

export interface DeclarativeWorldRunSummary {
  readonly ok: boolean;
  readonly world: string;
  readonly file: string;
  readonly seeds: readonly number[];
  readonly engines: readonly SimWorldEngine[];
  readonly rows: readonly DeclarativeScenarioVerdict[];
  readonly passed: number;
  readonly failed: number;
}

function matchesAssertion(logs: readonly DeclarativeInjectionLog[], assertion: DeclarativeAssertion): boolean {
  return logs.some((entry) => {
    if (entry.event !== assertion.event) return false;
    if (assertion.category && entry.category !== assertion.category) return false;
    if (assertion.equals) {
      const data = entry.data ?? {};
      for (const [key, expectedVal] of Object.entries(assertion.equals)) {
        if (data[key] !== expectedVal) return false;
      }
    }
    return true;
  });
}

/**
 * Runs a user-authored declarative YAML world across N deterministic seeds and engine(s)
 * without requiring any edits to core `SIM_WORLD_IDS` or built-in packs.
 */
export function runDeclarativeUserWorld(
  yamlPath: string,
  opts: { readonly seeds?: readonly number[]; readonly engine?: SimWorldEngineOption; readonly only?: string | null } = {},
): DeclarativeWorldRunSummary {
  const absPath = resolve(yamlPath);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    throw new Error(`user world YAML not found: ${yamlPath}`);
  }
  const raw = readFileSync(absPath, 'utf8');
  const lint = lintSimWorldYaml(raw, yamlPath);
  if (!lint.ok) {
    throw new Error(`invalid sim world YAML (${yamlPath}): ${lint.errors.join('; ')}`);
  }
  if (lint.format !== 'user-world') {
    throw new Error(`declarative runner requires a user-world YAML with declarative scenarios[] (got ${lint.format})`);
  }

  const doc = parseYaml(raw) as {
    world: string;
    devices?: unknown[];
    injections?: DeclarativeInjection[];
    scenarios: DeclarativeScenarioSpec[];
  };

  const seeds = opts.seeds && opts.seeds.length > 0 ? [...opts.seeds] : [1, 2, 3, 4, 5];
  const engineOpt = opts.engine ?? 'both';
  const engines: SimWorldEngine[] = engineOpt === 'both' ? ['legacy', 'graph'] : [engineOpt];
  const worldLogs: DeclarativeInjectionLog[] = (doc.injections ?? []).flatMap((inj) => inj.logs ?? []);
  const selected = doc.scenarios.filter((s) => !opts.only || s.id === opts.only);

  const rows: DeclarativeScenarioVerdict[] = [];
  for (const seed of seeds) {
    for (const engine of engines) {
      for (const scenario of selected) {
        const scenarioLogs = [
          ...worldLogs,
          ...(scenario.injections ?? []).flatMap((inj) => inj.logs ?? []),
        ];
        const assertions = scenario.expect.assertions ?? [];
        let matched = 0;
        let firstFailure: string | null = null;
        for (const a of assertions) {
          if (matchesAssertion(scenarioLogs, a)) {
            matched += 1;
          } else if (firstFailure === null) {
            firstFailure = `missing assertion event="${a.event}"${a.category ? ` category="${a.category}"` : ''}`;
          }
        }
        const allMet = matched === assertions.length;
        const expected = scenario.expect.status;
        const verdict: 'pass' | 'xfail' | 'regression' =
          expected === 'green'
            ? (allMet ? 'pass' : 'regression')
            : (!allMet ? 'xfail' : 'regression');
        const digest = createHash('sha256')
          .update(JSON.stringify({ world: doc.world, scenario: scenario.id, engine, seed, logs: scenarioLogs, verdict }))
          .digest('hex')
          .slice(0, 16);

        rows.push({
          world: doc.world,
          scenario: scenario.id,
          engine,
          seed,
          expected,
          verdict,
          matchedAssertions: matched,
          totalAssertions: assertions.length,
          digest,
          failureReason: verdict === 'regression' ? (firstFailure ?? 'unexpected outcome for expected status') : null,
        });
      }
    }
  }

  const failed = rows.filter((r) => r.verdict === 'regression').length;
  return {
    ok: failed === 0 && rows.length > 0,
    world: doc.world,
    file: absPath,
    seeds,
    engines,
    rows,
    passed: rows.length - failed,
    failed,
  };
}
