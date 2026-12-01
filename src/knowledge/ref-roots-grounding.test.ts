// REF-ROOTS-GROUNDING (0.4.9 P1):
// Verifies config `knowledge.refRoots` (and default user ref dir) across Grep, Glob, DocsSearch (`scope: "ref" | "both"`),
// canonical `ref:<repo>/<path>` citations for research grounding, non-public reference exclusion,
// strict-policy protection, and graceful multi-host availability when configured ref roots vary across machines.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  citeRefSourcePath,
  inspectRefRootsAvailability,
  resolveRefSearchRoots,
} from './search-roots.js';
import { buildGlobTool, dispatchGlob } from '../skills/tools/glob.js';
import { buildGrepTool, dispatchGrep } from '../skills/tools/grep.js';
import { dispatchDocsSearch } from '../skills/tools/docs-search.js';
import { localRefGroundingDigest } from '../agent/ref-grounding.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRefFixture() {
  const base = makeTempDir('ref-roots-grounding-');
  const fakeHome = join(base, 'home');
  const defaultRefRoot = join(fakeHome, 'alt-roots', 'ref');
  const missingHostRoot = join(base, 'other-host-unmounted', 'ref');

  mkdirSync(join(defaultRefRoot, 'ouroboros', 'src'), { recursive: true });
  mkdirSync(join(defaultRefRoot, 'lazycodex', 'docs'), { recursive: true });
  mkdirSync(join(defaultRefRoot, 'claude-code-fork', 'src'), { recursive: true });

  writeFileSync(
    join(defaultRefRoot, 'ouroboros', 'README.md'),
    '# Ouroboros\n\nDeterministic starlingloop scheduler reference.\n',
  );
  writeFileSync(
    join(defaultRefRoot, 'ouroboros', 'src', 'scheduler.ts'),
    'export function starlingloopTick(step: number): number {\n  return step + 1;\n}\n',
  );
  writeFileSync(
    join(defaultRefRoot, 'lazycodex', 'docs', 'architecture.md'),
    '# LazyCodex Architecture\n\nUses starlingloop checkpoints for replay.\n',
  );
  writeFileSync(
    join(defaultRefRoot, 'claude-code-fork', 'src', 'secret.ts'),
    'export const starlingloopSecret = "must-not-leak";\n',
  );

  const workRepo = join(base, 'work-repo');
  mkdirSync(join(workRepo, 'docs'), { recursive: true });
  writeFileSync(
    join(workRepo, 'docs', 'LOCAL.md'),
    '# Local Repo\n\nMentions starlingloop locally.\n',
  );

  const noEnv = {} as NodeJS.ProcessEnv;
  const multiHostConfig = {
    knowledge: {
      refRoots: [missingHostRoot, defaultRefRoot],
    },
  };

  return {
    base,
    fakeHome,
    defaultRefRoot,
    missingHostRoot,
    workRepo,
    noEnv,
    multiHostConfig,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore cleanup errors */ }
  }
});

describe('REF-ROOTS-GROUNDING (0.4.9 P1): multi-host refRoots resolution & citations', () => {
  test('probes default user ref directory when unconfigured and formats container hits as ref:<repo>/<path>', () => {
    const f = makeRefFixture();
    const resolved = resolveRefSearchRoots({ env: f.noEnv, configRaw: {}, defaultRoots: [f.defaultRefRoot] });
    expect(resolved.usedDefault).toBe(true);
    expect(resolved.available.map((s) => s.path)).toEqual([f.defaultRefRoot]);
    expect(resolved.missing).toEqual([]);

    const cite = citeRefSourcePath(
      join(f.defaultRefRoot, 'ouroboros', 'src', 'scheduler.ts'),
      resolved.available,
    );
    expect(cite).toBe('ref:ouroboros/src/scheduler.ts');

    const digest = localRefGroundingDigest('inspect ouroboros scheduler', [f.defaultRefRoot]);
    expect(digest).toContain('ref:ouroboros/README.md');
  });

  test('multi-host availability partitions missing and present refRoots and excludes non-public repos', () => {
    const f = makeRefFixture();
    const report = inspectRefRootsAvailability({
      env: f.noEnv,
      configRaw: f.multiHostConfig,
      defaultRoots: [f.defaultRefRoot],
    });
    expect(report.origin).toBe('config');
    expect(report.usedDefault).toBe(false);
    expect(report.availableCount).toBe(1);
    expect(report.missingCount).toBe(1);
    expect(report.roots).toEqual([
      { id: 'ref', path: f.missingHostRoot, available: false, repos: [] },
      { id: 'ref-2', path: f.defaultRefRoot, available: true, repos: ['lazycodex', 'ouroboros'] },
    ]);
  });

  test('Grep scope="ref" reads knowledge.refRoots, cites ref:<repo>/<path>, filters non-public refs, and enforces strict policy', async () => {
    const f = makeRefFixture();
    const spec = buildGrepTool();
    const props = (spec.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.scope!.enum).toEqual(['repo', 'ref', 'both']);

    const filesRes = await dispatchGrep(
      { pattern: 'starlingloop', scope: 'ref', output_mode: 'files_with_matches' },
      { sourcesOpts: { env: f.noEnv, configRaw: f.multiHostConfig, defaultRoots: [f.defaultRefRoot] } },
    );
    expect([...(filesRes.citations ?? [])].sort()).toEqual([
      'ref:lazycodex/docs/architecture.md',
      'ref:ouroboros/README.md',
      'ref:ouroboros/src/scheduler.ts',
    ]);
    expect(filesRes.output).toContain('[ref-roots unavailable on this host:');
    expect(filesRes.output).not.toContain('claude-code-fork');

    const contentRes = await dispatchGrep(
      { pattern: 'starlingloopTick', scope: 'ref', output_mode: 'content', '-n': true, path: 'ouroboros' },
      { sourcesOpts: { env: f.noEnv, configRaw: f.multiHostConfig, defaultRoots: [f.defaultRefRoot] } },
    );
    expect(contentRes.citations).toEqual(['ref:ouroboros/src/scheduler.ts']);
    expect(contentRes.output).toContain('ref:ouroboros/src/scheduler.ts:1:export function starlingloopTick');

    const countRes = await dispatchGrep(
      { pattern: 'starlingloop', scope: 'ref', output_mode: 'count', path: 'ouroboros' },
      { sourcesOpts: { env: f.noEnv, configRaw: f.multiHostConfig, defaultRoots: [f.defaultRefRoot] } },
    );
    expect(countRes.numFiles).toBe(2);
    expect(countRes.numMatches).toBe(2);
    expect(countRes.output).toContain('ref:ouroboros/src/scheduler.ts:1');

    // Traversal outside ref root returns 0 matches gracefully without leaking parent files.
    const traversalRes = await dispatchGrep(
      { pattern: 'starlingloop', scope: 'ref', path: '../..' },
      { sourcesOpts: { env: f.noEnv, configRaw: f.multiHostConfig, defaultRoots: [f.defaultRefRoot] } },
    );
    expect(traversalRes.numFiles).toBe(0);

    // Strict remote surface policy blocks scope="ref".
    await expect(
      dispatchGrep(
        { pattern: 'starlingloop', scope: 'ref' },
        { pathPolicy: 'strict', sourcesOpts: { env: f.noEnv, configRaw: f.multiHostConfig, defaultRoots: [f.defaultRefRoot] } },
      ),
    ).rejects.toThrow('not permitted under strict path policy');
  });

  test('Glob scope="ref" reads knowledge.refRoots, cites ref:<repo>/<path>, and degrades cleanly when no ref roots exist', async () => {
    const f = makeRefFixture();
    const spec = buildGlobTool();
    const props = (spec.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.scope!.enum).toEqual(['repo', 'ref', 'both']);

    const res = await dispatchGlob(
      { pattern: '**/*.ts', scope: 'ref' },
      { sourcesOpts: { env: f.noEnv, configRaw: f.multiHostConfig, defaultRoots: [f.defaultRefRoot] } },
    );
    expect(res.numFiles).toBe(1);
    expect(res.citations).toEqual(['ref:ouroboros/src/scheduler.ts']);
    expect(res.output).toContain('ref:ouroboros/src/scheduler.ts');
    expect(res.output).not.toContain('claude-code-fork');

    const emptyHostHome = makeTempDir('empty-home-');
    const unavailable = await dispatchGlob(
      { pattern: '*.md', scope: 'ref' },
      { sourcesOpts: { env: f.noEnv, configRaw: { knowledge: { refRoots: [f.missingHostRoot] } }, defaultRoots: [join(emptyHostHome, 'missing-default')] } },
    );
    expect(unavailable.numFiles).toBe(0);
    expect(unavailable.citations).toEqual([]);
    expect(unavailable.output).toContain('No reference roots available on this host');
  });

  test('DocsSearch scope="ref" reads knowledge.refRoots and cites ref:<repo>/<path> without non-public leaks', async () => {
    const f = makeRefFixture();
    const res = await dispatchDocsSearch(
      { query: 'starlingloop', scope: 'ref' },
      {
        sourcesOpts: { env: f.noEnv, configRaw: f.multiHostConfig, defaultRoots: [f.defaultRefRoot] },
        indexSearch: null,
      },
    );
    expect(res.hits.map((h) => h.cite).sort()).toEqual([
      'ref:lazycodex/docs/architecture.md',
      'ref:ouroboros/README.md',
    ]);
    expect(res.output).toContain('[ref-roots unavailable on this host:');
    expect(res.output).not.toContain('claude-code-fork');
  });
});
