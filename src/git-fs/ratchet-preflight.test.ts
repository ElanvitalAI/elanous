import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { runPushRatchetPreflight } from './ratchet-preflight.js';
import { createTempGitRepo } from '../ux-sim/temp-git-repo.js';

const trailerMsg = (summary: string) =>
  `${summary}\n\nSeat: OPC\nRuntime: eln\nModel: none\nRun: ratchet-preflight-test\nHost: test-host`;

describe('runPushRatchetPreflight', () => {
  test('passes a clean working tree with no new host, model, or resource literals', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-clean',
      commits: [{
        message: trailerMsg('clean src file'),
        files: { 'src/clean.ts': "export const source = 'catalog';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(true);
      expect(result.violations).toHaveLength(0);
      expect(result.repoRoot).toBe(fixture.repo);
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses a committed hardcoded host literal with the offending file in the message', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-host',
      commits: [{
        message: trailerMsg('hardcoded host'),
        files: { 'src/bad-host.ts': "export const target = 'mba';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.startsWith('[host]') && v.includes('src/bad-host.ts'))).toBe(true);
      expect(result.message).toContain('push ratchet-preflight refused');
      expect(result.message).toContain('src/bad-host.ts');
      expect(result.message).toContain('catalog/resource-facts');
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses a committed hardcoded model literal', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-model',
      commits: [{
        message: trailerMsg('hardcoded model'),
        files: { 'src/bad-model.ts': "export const model = 'claude-opus-4-6';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.startsWith('[model]') && v.includes('src/bad-model.ts'))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses a committed hardcoded resource path literal', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-resource',
      commits: [{
        message: trailerMsg('hardcoded resource'),
        files: { 'src/bad-resource.ts': "export const root = '/elanous-hq/runs';\n" },
      }],
    });
    try {
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.startsWith('[resource]') && v.includes('src/bad-resource.ts'))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test('refuses an uncommitted working-tree file without any commit', () => {
    const fixture = createTempGitRepo({
      branch: 'feat/preflight-dirty',
      commits: [{
        message: trailerMsg('clean src file'),
        files: { 'src/clean.ts': "export const source = 'catalog';\n" },
      }],
    });
    try {
      const dirtyPath = join(fixture.repo, 'src/uncommitted-host.ts');
      writeFileSync(dirtyPath, "export const host = 'msb1';\n");
      const result = runPushRatchetPreflight(fixture.repo);
      expect(result.ok).toBe(false);
      expect(result.violations.some((v) => v.includes('src/uncommitted-host.ts'))).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test('passes a directory that is not a repository tree', () => {
    const empty = mkdtempSync(join(tmpdir(), 'ratchet-preflight-empty-'));
    try {
      const result = runPushRatchetPreflight(empty);
      expect(result.ok).toBe(true);
      expect(result.violations).toHaveLength(0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
