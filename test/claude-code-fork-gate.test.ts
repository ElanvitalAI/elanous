import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FORBIDDEN_FORK_MARKER,
  HISTORICAL_FORK_PRODUCT_COUNT,
  PROVENANCE_RECORD_RELATIVE_PATH,
  SIMKIT_SCENE_METADATA_PATHS,
  gitGrepProductForkTraces,
  scanDirectoryForForkTraces,
  validateProvenanceRecord,
} from '../scripts/ratchets/oss-cleanroom-fork-gate.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('OSS-CLEANROOM-CLAUDE-CODE-FORK gate', () => {
  test('git grep finds 0 claude-code-fork traces in src/ and apps/ product files', () => {
    expect(gitGrepProductForkTraces(REPO_ROOT)).toEqual([]);
  }, 120_000); // 출처: fleet harvest 1213 — 26 of 82 fleet draft pregate-light REDs (msb1 heavy-slot 2–4/8) failed only on bun's 5000 ms default here (directory scan 7.4–16.1 s · git grep 5.0 s · .rules probe 5.0 s · PUBLIC-EXPORT-IDENTIFIERS 5.0 s) · 120 s = the PLUGIN-ONLY / PUBLIC-EXPORT blocks' loaded-host bound

  test('directory scan finds 0 case-insensitive traces in src/ and apps/ product files', () => {
    expect(scanDirectoryForForkTraces(REPO_ROOT)).toEqual([]);
  }, 120_000); // 출처: fleet harvest 1213 — 26 of 82 fleet draft pregate-light REDs (msb1 heavy-slot 2–4/8) failed only on bun's 5000 ms default here (directory scan 7.4–16.1 s · git grep 5.0 s · .rules probe 5.0 s · PUBLIC-EXPORT-IDENTIFIERS 5.0 s) · 120 s = the PLUGIN-ONLY / PUBLIC-EXPORT blocks' loaded-host bound

  test('SimKit metadata files only carry the scene identifier and no other traces', () => {
    const markerLower = FORBIDDEN_FORK_MARKER.toLowerCase();
    const sceneIdLower = ['oss-cleanroom', FORBIDDEN_FORK_MARKER].join('-');
    for (const relPath of SIMKIT_SCENE_METADATA_PATHS) {
      const lines = readFileSync(join(REPO_ROOT, relPath), 'utf8').split(/\r?\n/u);
      const matchingLines = lines.filter((line) => line.toLowerCase().includes(markerLower));
      expect(matchingLines).toHaveLength(1);
      expect(matchingLines[0]!.toLowerCase().includes(sceneIdLower)).toBe(true);
    }
  });

  test('gate catches any new case-insensitive trace introduced in src/ or apps/ and ignores tests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cleanroom-fork-gate-'));
    try {
      mkdirSync(join(dir, 'src/sub'), { recursive: true });
      mkdirSync(join(dir, 'apps/pwa/src'), { recursive: true });

      // Test files may reference the literal as a guard input and must not trigger product failure.
      writeFileSync(join(dir, 'src/sub/guard.test.ts'), `const m = '${FORBIDDEN_FORK_MARKER}';\n`);
      writeFileSync(join(dir, 'src/sub/clean.ts'), 'export const ok = true;\n');
      expect(scanDirectoryForForkTraces(dir)).toEqual([]);

      // Introducing any case-insensitive trace in src/ or apps/ fails the gate immediately.
      writeFileSync(join(dir, 'src/sub/regression.ts'), `// ported from ${FORBIDDEN_FORK_MARKER.toUpperCase()}\n`);
      writeFileSync(join(dir, 'apps/pwa/src/app.tsx'), '// ref: Claude-Code-Fork\n');

      const hits = scanDirectoryForForkTraces(dir);
      expect(hits.map((h) => h.file)).toEqual([
        'apps/pwa/src/app.tsx',
        'src/sub/regression.ts',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('provenance record backs all 56 resolved historical product files', () => {
    const recordPath = join(REPO_ROOT, PROVENANCE_RECORD_RELATIVE_PATH);
    const markdown = readFileSync(recordPath, 'utf8');

    // Pregate hosts check out from a blobless partial clone (filter=blob:none). Grepping a
    // historical tree there lazily fetches every blob over the network (8s+ on mbp, or a
    // credential prompt failure), which blew the 5s test budget and turned every PR's
    // rules-and-ratchets stage RED. Never lazy-fetch: a clone without the historical blobs
    // falls back to the schema-only validation below, exactly like a shallow clone.
    const gitEnv = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
    let historicalFiles: string[] | undefined;
    try {
      execFileSync('git', ['--no-lazy-fetch', 'cat-file', '-e', '5b0beaffc9~1^{commit}'], {
        cwd: REPO_ROOT,
        env: gitEnv,
        stdio: 'ignore',
        timeout: 10_000,
      });
      const out = execFileSync(
        'git',
        ['--no-lazy-fetch', 'grep', '-il', FORBIDDEN_FORK_MARKER, '5b0beaffc9~1', '--', 'src', 'apps'],
        { cwd: REPO_ROOT, encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 },
      );
      historicalFiles = out
        .trim()
        .split(/\r?\n/u)
        .map((line) => line.replace(/^[^:]+:/u, ''))
        .filter((f) => !/\.(?:test|spec)\.[^./]+$/iu.test(f))
        .sort();
      expect(historicalFiles).toHaveLength(HISTORICAL_FORK_PRODUCT_COUNT);
    } catch {
      // Shallow clones without 5b0beaffc9~1 still validate the 56-row provenance table schema.
    }

    const result = validateProvenanceRecord(markdown, historicalFiles);
    expect(result.duplicates).toEqual([]);
    expect(result.invalid).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.entries).toHaveLength(HISTORICAL_FORK_PRODUCT_COUNT);
    expect(result.ok).toBe(true);
  }, 30_000);
});
