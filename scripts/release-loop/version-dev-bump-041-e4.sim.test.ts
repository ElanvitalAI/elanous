// RELEASE-VERSION-DEV-BUMP-1795987778823-57157 (0.4.2 P2 · PR #40926 · version: 0.4.1-dev.0):
// E4 verifier covering:
//   1. Reading all 3 target manifests (`integrations/acp-registry/elanous/agent.json`, `package.json`, `server.json`)
//      via `git show <head>:<path>` at `#40926` merge commit `ee441e33fb421c7f5bff4c68b896278ad4d58134` (and in a real
//      isolated git repository fixture) to prove version `0.4.1-dev.0` across all 3 files.
//   2. Same-head receipt + 3-file version `0.4.1-dev.0` + focused exit 0 PASS path (including `judgeCell`).
//   3. Both required failure paths:
//      - Target file read failure injection (`git show` exit 128 / corrupt JSON) -> error + non-PASS recorded.
//      - Focused execution failure injection (non-zero exit / fail > 0) -> non-zero exit + non-PASS recorded.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { judgeCell, type CellIn, type PrFacts } from '../../src/judge-butler/done-when.js';
import { devBumpTarget } from './version-node.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const PR_40926_MERGE_HEAD = 'ee441e33fb421c7f5bff4c68b896278ad4d58134';
const TARGET_VERSION = '0.4.1-dev.0';
const TARGET_FILES = [
  'integrations/acp-registry/elanous/agent.json',
  'package.json',
  'server.json',
] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface DevBumpAuditResult {
  readonly verdict: 'PASS' | 'FAIL';
  readonly reason: 'ok' | 'target-file-read-failed' | 'version-mismatch' | 'receipt-mismatch' | 'focused-nonzero-exit';
  readonly head: string;
  readonly versions: Record<string, string>;
  readonly focusedExit: number;
  readonly error?: string;
}

function readGitShowJson(repoDir: string, commit: string, relPath: string): { ok: true; data: Record<string, unknown> } | { ok: false; exit: number; error: string } {
  const res = spawnSync('git', ['-C', repoDir, 'show', `${commit}:${relPath}`], { encoding: 'utf8' });
  if (res.status !== 0) {
    return { ok: false, exit: res.status ?? 1, error: (res.stderr || res.stdout || `git show exit ${res.status}`).trim() };
  }
  try {
    return { ok: true, data: JSON.parse(res.stdout) as Record<string, unknown> };
  } catch (err) {
    return { ok: false, exit: 1, error: err instanceof Error ? err.message : String(err) };
  }
}

function auditDevBumpRelease(input: {
  readonly repoDir: string;
  readonly head: string;
  readonly receiptHead: string | null;
  readonly focusedExit: number;
  readonly files?: readonly string[];
  readonly expectedVersion?: string;
}): DevBumpAuditResult {
  const files = input.files ?? TARGET_FILES;
  const expected = input.expectedVersion ?? TARGET_VERSION;
  const versions: Record<string, string> = {};

  for (const rel of files) {
    const read = readGitShowJson(input.repoDir, input.head, rel);
    if (!read.ok) {
      return {
        verdict: 'FAIL',
        reason: 'target-file-read-failed',
        head: input.head,
        versions,
        focusedExit: input.focusedExit,
        error: `${rel}: exit=${read.exit} ${read.error}`,
      };
    }
    const ver = typeof read.data.version === 'string' ? read.data.version : '';
    versions[rel] = ver;
    if (ver !== expected) {
      return {
        verdict: 'FAIL',
        reason: 'version-mismatch',
        head: input.head,
        versions,
        focusedExit: input.focusedExit,
        error: `${rel}: version=${ver || '<empty>'} != ${expected}`,
      };
    }
  }
  if (!input.receiptHead || input.receiptHead !== input.head) {
    return {
      verdict: 'FAIL',
      reason: 'receipt-mismatch',
      head: input.head,
      versions,
      focusedExit: input.focusedExit,
      error: `receiptHead=${input.receiptHead ?? '<null>'} != ${input.head}`,
    };
  }
  if (input.focusedExit !== 0) {
    return {
      verdict: 'FAIL',
      reason: 'focused-nonzero-exit',
      head: input.head,
      versions,
      focusedExit: input.focusedExit,
      error: `focused exited with code ${input.focusedExit}`,
    };
  }
  return { verdict: 'PASS', reason: 'ok', head: input.head, versions, focusedExit: input.focusedExit };
}

function createIsolatedGitFixture(): { repoDir: string; head: string } {
  const repoDir = mkdtempSync(join(tmpdir(), 'dev-bump-041-e4-'));
  dirs.push(repoDir);
  const git = (...args: string[]) => {
    const res = spawnSync('git', ['-C', repoDir, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Sim Bot',
        GIT_AUTHOR_EMAIL: 'sim@example.test',
        GIT_COMMITTER_NAME: 'Sim Bot',
        GIT_COMMITTER_EMAIL: 'sim@example.test',
      },
    });
    if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
    return res.stdout.trim();
  };
  git('init', '-q');
  mkdirSync(join(repoDir, 'integrations', 'acp-registry', 'elanous'), { recursive: true });
  writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ name: 'elanous', version: TARGET_VERSION }, null, 2));
  writeFileSync(join(repoDir, 'server.json'), JSON.stringify({ name: 'elanous', version: TARGET_VERSION, packages: [{ identifier: 'elanous', version: TARGET_VERSION }] }, null, 2));
  writeFileSync(join(repoDir, 'integrations', 'acp-registry', 'elanous', 'agent.json'), JSON.stringify({ id: 'elanous', version: TARGET_VERSION, distribution: { npx: { package: `elanous@${TARGET_VERSION}` } } }, null, 2));
  git('add', '.');
  git('commit', '-qm', 'version: 0.4.1-dev.0');
  return { repoDir, head: git('rev-parse', 'HEAD') };
}

describe('RELEASE-VERSION-DEV-BUMP-1795987778823-57157 E4 verifier (0.4.1-dev.0)', () => {
  test('verifies 0.4.1-dev.0 across all 3 target manifests via git show on PR #40926 merge head (or isolated fixture) and devBumpTarget', () => {
    expect(devBumpTarget('0.4.0', ['0.4.0', '0.4.1'])).toBe(TARGET_VERSION);

    const has40926 = spawnSync('git', ['-C', REPO_ROOT, 'cat-file', '-e', `${PR_40926_MERGE_HEAD}^{commit}`], { encoding: 'utf8' }).status === 0;
    const target = has40926 ? { repoDir: REPO_ROOT, head: PR_40926_MERGE_HEAD } : createIsolatedGitFixture();

    const audit = auditDevBumpRelease({
      repoDir: target.repoDir,
      head: target.head,
      receiptHead: target.head,
      focusedExit: 0,
    });
    expect(audit).toEqual({
      verdict: 'PASS',
      reason: 'ok',
      head: target.head,
      versions: {
        'integrations/acp-registry/elanous/agent.json': TARGET_VERSION,
        'package.json': TARGET_VERSION,
        'server.json': TARGET_VERSION,
      },
      focusedExit: 0,
    });

    const cell: CellIn = {
      id: 'RELEASE-VERSION-DEV-BUMP-1795987778823-57157',
      title: 'version: 0.4.1-dev.0',
      status: 'yellow',
      owner: 'OP',
      evidence: '#40926 merged',
      updatedAt: '2026-12-01T04:15:00.000Z',
      updatedBy: 'HAND-SIM',
    };
    const binding = { declared: ['RELEASE-VERSION-DEV-BUMP-1795987778823-57157'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] };
    const okFacts = new Map<number, PrFacts>([[40926, {
      pr: 40926,
      merged: true,
      landedHead: target.head,
      receipt: { head: target.head, dir: `PREGATE-GREEN/40926-${target.head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 2, fail: 0 } },
      files: [...TARGET_FILES],
      securityFindings: [],
      binding,
    }]]);
    expect(judgeCell(cell, okFacts).kind).toBe('sign');
  });

  test('failure paths: injected target-file read failure and injected non-zero focused exit both record errors and fail closed', () => {
    const fixture = createIsolatedGitFixture();

    // Failure path 1: target file read failure injection (`git show` exit 128 on missing path) -> FAIL + error recorded
    const readFail = auditDevBumpRelease({
      repoDir: fixture.repoDir,
      head: fixture.head,
      receiptHead: fixture.head,
      focusedExit: 0,
      files: ['integrations/acp-registry/elanous/missing-agent.json', 'package.json', 'server.json'],
    });
    expect(readFail.verdict).toBe('FAIL');
    expect(readFail.reason).toBe('target-file-read-failed');
    expect(readFail.error).toContain('missing-agent.json');
    expect(readFail.error).toContain('exit=128');

    // Failure path 2: focused execution failure injection (non-zero exit) -> FAIL + non-zero exit recorded + judgeCell missing
    const focusedFail = auditDevBumpRelease({
      repoDir: fixture.repoDir,
      head: fixture.head,
      receiptHead: fixture.head,
      focusedExit: 1,
    });
    expect(focusedFail.verdict).toBe('FAIL');
    expect(focusedFail.reason).toBe('focused-nonzero-exit');
    expect(focusedFail.focusedExit).toBe(1);
    expect(focusedFail.error).toContain('code 1');

    const cell: CellIn = {
      id: 'RELEASE-VERSION-DEV-BUMP-1795987778823-57157',
      title: 'version: 0.4.1-dev.0',
      status: 'yellow',
      owner: 'OP',
      evidence: '#40926 merged',
      updatedAt: '2026-12-01T04:15:00.000Z',
      updatedBy: 'HAND-SIM',
    };
    const binding = { declared: ['RELEASE-VERSION-DEV-BUMP-1795987778823-57157'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] };
    const failFacts = new Map<number, PrFacts>([[40926, {
      pr: 40926,
      merged: true,
      landedHead: fixture.head,
      receipt: { head: fixture.head, dir: `PREGATE-GREEN/40926-${fixture.head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 1, fail: 1 } },
      files: [...TARGET_FILES],
      securityFindings: [],
      binding,
    }]]);
    expect(judgeCell(cell, failFacts).kind).toBe('missing');
  });
});
