// SIM-SUPERVISORS-SHARD: per-supervisor sharding, lossless equivalence verification,
// and deterministic on-demand index generation for the `supervisors` SIM-WORLD pack & expect table.
// Per-supervisor PRs touch only their own `packs/supervisors/<slug>.yaml` + `expect/supervisors/<slug>.json`
// so two concurrent supervisor PRs merge cleanly with ZERO edits to any shared index file.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readSimWorldExpectTable } from './expect-load.js';
import { loadSimWorldPack } from './kernel.js';
import type { SimWorldExpectEntry, SimWorldExpectTable, SimWorldPack } from './types.js';

export interface ShardFsPort {
  readonly readFile?: (path: string) => string;
  readonly writeFile?: (path: string, content: string) => void;
  readonly renameFile?: (from: string, to: string) => void;
  readonly removeFile?: (path: string) => void;
}

export interface SupervisorsShardSummary {
  readonly shardCount: number;
  readonly scenarioCount: number;
  readonly expectCount: number;
  readonly shards: readonly { readonly slug: string; readonly packFile: string; readonly expectFile: string; readonly scenarioIds: readonly string[] }[];
}

export interface SupervisorsEquivalenceReport {
  readonly equivalent: boolean;
  readonly beforeScenarioCount: number;
  readonly afterScenarioCount: number;
  readonly beforeExpectCount: number;
  readonly afterExpectCount: number;
  readonly missingScenarios: readonly string[];
  readonly extraScenarios: readonly string[];
  readonly missingExpects: readonly string[];
  readonly extraExpects: readonly string[];
  readonly mismatchedExpects: readonly string[];
}

export interface SupervisorsIndexResult {
  readonly packPath: string;
  readonly expectPath: string;
  readonly packSha256: string;
  readonly expectSha256: string;
  readonly scenarioCount: number;
  readonly expectCount: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export function shardSlugForModule(modulePath: string): string {
  const base = basename(modulePath).replace(/\.ts$/u, '');
  const slug = base.toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '');
  if (!slug) throw new Error(`invalid supervisor module slug for: ${modulePath}`);
  return slug;
}

function atomicWrite(path: string, content: string, fsPort?: ShardFsPort): void {
  const write = fsPort?.writeFile ?? ((p: string, c: string) => writeFileSync(p, c, 'utf8'));
  const rename = fsPort?.renameFile ?? renameSync;
  const remove = fsPort?.removeFile ?? ((p: string) => rmSync(p, { force: true }));
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    write(tmp, content);
    rename(tmp, path);
  } catch (error) {
    try { remove(tmp); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

function formatPackYaml(world: 'supervisors', scenarios: readonly { readonly id: string; readonly module: string }[]): string {
  const lines = [
    'schema: 1',
    `world: ${world}`,
    'scenarios:',
    ...scenarios.map((row) => `  - { id: ${row.id}, module: ${row.module} }`),
  ];
  return `${lines.join('\n')}\n`;
}

function formatExpectJson(entries: Readonly<Record<string, SimWorldExpectEntry>>): string {
  const sorted: Record<string, SimWorldExpectEntry> = {};
  for (const key of Object.keys(entries).sort()) {
    sorted[key] = entries[key]!;
  }
  return `${JSON.stringify({ schema: 1, entries: sorted }, null, 2)}\n`;
}

/** Split a supervisors world pack + expectation table into independent per-supervisor/module shard files. */
export function shardSupervisorsWorld(opts: {
  readonly sourcePackRoot: string;
  readonly sourceExpectFile?: string;
  readonly targetPackRoot: string;
  readonly fs?: ShardFsPort;
}): SupervisorsShardSummary {
  const expectFile = opts.sourceExpectFile ?? join(opts.sourcePackRoot, 'sim-world-expect.json');
  if (opts.fs?.readFile) {
    // Allow injected read failure testing before touching any output file.
    const probePath = existsSync(join(opts.sourcePackRoot, 'sim-world-supervisors.yaml'))
      ? join(opts.sourcePackRoot, 'sim-world-supervisors.yaml')
      : expectFile;
    opts.fs.readFile(probePath);
  }
  const pack = loadSimWorldPack('supervisors', opts.sourcePackRoot);
  if (pack.scenarios.length === 0) {
    throw new Error(`cannot shard empty supervisors pack from ${opts.sourcePackRoot}`);
  }
  const fullExpect = readSimWorldExpectTable(expectFile);
  const supervisorExpects: Record<string, SimWorldExpectEntry> = {};
  for (const [key, entry] of Object.entries(fullExpect.entries)) {
    if (key.startsWith('supervisors/')) supervisorExpects[key] = entry;
  }
  if (Object.keys(supervisorExpects).length === 0) {
    throw new Error(`cannot shard empty supervisors expectation table from ${expectFile}`);
  }

  const bySlug = new Map<string, { scenarios: { id: string; module: string }[]; expects: Record<string, SimWorldExpectEntry> }>();
  const scenarioToSlug = new Map<string, string>();
  for (const row of pack.scenarios) {
    const slug = shardSlugForModule(row.module);
    scenarioToSlug.set(row.id, slug);
    let bucket = bySlug.get(slug);
    if (!bucket) {
      bucket = { scenarios: [], expects: {} };
      bySlug.set(slug, bucket);
    }
    bucket.scenarios.push({ id: row.id, module: row.module });
  }

  const orphanExpects: Record<string, SimWorldExpectEntry> = {};
  for (const [key, entry] of Object.entries(supervisorExpects)) {
    const rawId = key.slice('supervisors/'.length);
    const baseId = rawId.includes('@') ? rawId.slice(0, rawId.indexOf('@')) : rawId;
    const slug = scenarioToSlug.get(baseId);
    if (slug) {
      bySlug.get(slug)!.expects[key] = entry;
    } else {
      orphanExpects[key] = entry;
    }
  }

  const packShardDir = join(opts.targetPackRoot, 'packs', 'supervisors');
  const expectShardDir = join(opts.targetPackRoot, 'expect', 'supervisors');
  const shards: { slug: string; packFile: string; expectFile: string; scenarioIds: string[] }[] = [];

  for (const slug of [...bySlug.keys()].sort()) {
    const bucket = bySlug.get(slug)!;
    const sortedScenarios = [...bucket.scenarios].sort((a, b) => a.id.localeCompare(b.id));
    const packFile = join(packShardDir, `${slug}.yaml`);
    const expectShardFile = join(expectShardDir, `${slug}.json`);
    atomicWrite(packFile, formatPackYaml('supervisors', sortedScenarios), opts.fs);
    if (Object.keys(bucket.expects).length !== 0) {
      atomicWrite(expectShardFile, formatExpectJson(bucket.expects), opts.fs);
    }
    shards.push({
      slug,
      packFile,
      expectFile: expectShardFile,
      scenarioIds: sortedScenarios.map((s) => s.id),
    });
  }

  if (Object.keys(orphanExpects).length !== 0) {
    atomicWrite(join(expectShardDir, '_unmatched-expects.json'), formatExpectJson(orphanExpects), opts.fs);
  }

  return {
    shardCount: shards.length,
    scenarioCount: pack.scenarios.length,
    expectCount: Object.keys(supervisorExpects).length,
    shards,
  };
}

/** Verify lossless scenario + expectation equivalence between monolithic and sharded supervisors worlds. */
export function verifySupervisorsShardEquivalence(
  before: { readonly pack: SimWorldPack; readonly expect: SimWorldExpectTable },
  after: { readonly pack: SimWorldPack; readonly expect: SimWorldExpectTable },
): SupervisorsEquivalenceReport {
  const beforeScen = new Map(before.pack.scenarios.map((s) => [s.id, s.module]));
  const afterScen = new Map(after.pack.scenarios.map((s) => [s.id, s.module]));
  const missingScenarios: string[] = [];
  const extraScenarios: string[] = [];
  for (const [id, mod] of beforeScen) {
    if (afterScen.get(id) !== mod) missingScenarios.push(id);
  }
  for (const [id, mod] of afterScen) {
    if (beforeScen.get(id) !== mod) extraScenarios.push(id);
  }

  const beforeExp = Object.entries(before.expect.entries).filter(([k]) => k.startsWith('supervisors/'));
  const afterExp = Object.entries(after.expect.entries).filter(([k]) => k.startsWith('supervisors/'));
  const beforeExpMap = new Map(beforeExp);
  const afterExpMap = new Map(afterExp);
  const missingExpects: string[] = [];
  const extraExpects: string[] = [];
  const mismatchedExpects: string[] = [];
  for (const [k, v] of beforeExpMap) {
    const other = afterExpMap.get(k);
    if (!other) missingExpects.push(k);
    else if (JSON.stringify(v) !== JSON.stringify(other)) mismatchedExpects.push(k);
  }
  for (const [k] of afterExpMap) {
    if (!beforeExpMap.has(k)) extraExpects.push(k);
  }

  const equivalent = missingScenarios.length === 0
    && extraScenarios.length === 0
    && missingExpects.length === 0
    && extraExpects.length === 0
    && mismatchedExpects.length === 0;

  return {
    equivalent,
    beforeScenarioCount: beforeScen.size,
    afterScenarioCount: afterScen.size,
    beforeExpectCount: beforeExpMap.size,
    afterExpectCount: afterExpMap.size,
    missingScenarios: missingScenarios.sort(),
    extraScenarios: extraScenarios.sort(),
    missingExpects: missingExpects.sort(),
    extraExpects: extraExpects.sort(),
    mismatchedExpects: mismatchedExpects.sort(),
  };
}

/** Deterministically generate a combined supervisors pack + expect index on demand (atomic write · never edited by PRs). */
export function generateSupervisorsIndex(opts: {
  readonly sourcePackRoot: string;
  readonly sourceExpectFile?: string;
  readonly outDir: string;
  readonly fs?: ShardFsPort;
}): SupervisorsIndexResult {
  const expectFile = opts.sourceExpectFile ?? join(opts.sourcePackRoot, 'sim-world-expect.json');
  const pack = loadSimWorldPack('supervisors', opts.sourcePackRoot);
  if (pack.scenarios.length === 0) {
    throw new Error(`cannot generate supervisors index from empty pack: ${opts.sourcePackRoot}`);
  }
  const fullExpect = readSimWorldExpectTable(expectFile);
  const supervisorExpects: Record<string, SimWorldExpectEntry> = {};
  for (const [key, entry] of Object.entries(fullExpect.entries)) {
    if (key.startsWith('supervisors/')) supervisorExpects[key] = entry;
  }
  if (Object.keys(supervisorExpects).length === 0) {
    throw new Error(`cannot generate supervisors index from empty expect table: ${expectFile}`);
  }

  const sortedScenarios = [...pack.scenarios].sort((a, b) => a.id.localeCompare(b.id));
  const packContent = formatPackYaml('supervisors', sortedScenarios);
  const expectContent = formatExpectJson(supervisorExpects);
  const packPath = join(opts.outDir, 'sim-world-supervisors.generated.yaml');
  const expectPath = join(opts.outDir, 'supervisors.generated.json');

  atomicWrite(packPath, packContent, opts.fs);
  atomicWrite(expectPath, expectContent, opts.fs);

  return {
    packPath,
    expectPath,
    packSha256: sha256(packContent),
    expectSha256: sha256(expectContent),
    scenarioCount: sortedScenarios.length,
    expectCount: Object.keys(supervisorExpects).length,
  };
}
