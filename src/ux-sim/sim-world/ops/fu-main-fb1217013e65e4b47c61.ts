// FU-MAIN-FB1217013E65E4B47C61 — RECOVERY test failure 92C6BEDAB606CE417CCE-113: identity resolution & runner probe
// 1) Proves the failure-inbox recordFailure hash formula through the real product entrypoint.
// 2) Discovers test identities through the real bun test runner (handling parens in describe() and parameterized test.each).
// 3) Verifies pinned main revision inspection (rejects PR head checkout and treats missing/read failures as failures).
// 4) Leaves the unresolved target failure 92C6BEDAB606CE417CCE-113 as red (original failure report needed) with no green claim.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = '92C6BEDAB606CE417CCE';
const FIXTURE = 'src/fixture/sample.test.ts > sample > fails';
const FIXTURE_HASH = 'D4A17A15EF98C11A8018'; // computed independently (python hashlib)

export function hashTestIdentity(identity: string): string {
  return createHash('sha256').update(JSON.stringify(['test', identity, identity])).digest('hex').slice(0, 20).toUpperCase();
}

export function discoverTestIdentitiesViaRunner(testFile: string): string[] {
  const res = spawnSync('bun', ['test', testFile], { encoding: 'utf8', timeout: 30_000 });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`bun test failed (status=${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const identities: string[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const match = /^\((?:pass|fail|skip|todo)\)\s+(.+?)(?:\s+\[\d+(?:\.\d+)?m?s\])?$/.exec(rawLine.trim());
    if (match?.[1]) identities.push(match[1]);
  }
  if (identities.length === 0) {
    throw new Error('bun test runner produced zero test identities');
  }
  return identities;
}

export function verifyMainCheckout(repoDir: string, expectedMainSha: string): void {
  const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
  if (branch !== 'main') {
    throw new Error(`checkout is ${branch}, expected main`);
  }
  const head = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
  if (head !== expectedMainSha) {
    throw new Error(`HEAD ${head} does not match pinned main ${expectedMainSha}`);
  }
}

export function listAndReadAtPinnedRevision(
  repoDir: string,
  pinnedSha: string,
  readBlob: (rev: string, file: string) => string = (rev, file) =>
    execFileSync('git', ['show', `${rev}:${file}`], { cwd: repoDir, encoding: 'utf8', maxBuffer: 1 << 26 }),
): Array<{ file: string; content: string }> {
  const mainRefSha = execFileSync('git', ['rev-parse', '--verify', 'refs/heads/main'], { cwd: repoDir, encoding: 'utf8' }).trim();
  if (pinnedSha !== mainRefSha) {
    throw new Error(`pinned revision ${pinnedSha} does not match refs/heads/main ${mainRefSha}`);
  }
  const listed = execFileSync('git', ['ls-tree', '-r', '--name-only', pinnedSha], {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  })
    .split('\n')
    .filter((file) => /\.test\.(?:ts|tsx|mjs)$/.test(file));
  if (listed.length === 0) {
    throw new Error(`no test files found at pinned main revision ${pinnedSha}`);
  }
  return listed.map((file) => {
    const content = readBlob(pinnedSha, file);
    if (!content) throw new Error(`empty or missing blob for ${pinnedSha}:${file}`);
    return { file, content };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-FB1217013E65E4B47C61',
    title: 'RECOVERY test failure 92C6BEDAB606CE417CCE-113: identity resolution & runner probe',
    async run(ctx) {
      // 1) Real failure-inbox entrypoint: verify sha256(['test', id, id]) formula.
      const id = recordFailure(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
      ctx.recorder.event('fixture-failure', { id });
      if (id !== FIXTURE_HASH + '-0') return simWorldFailure(`fixture id ${id} != ${FIXTURE_HASH}-0`, 'identity formula drifted');
      if (failures(ctx.universeRoot).length !== 1) return simWorldFailure('fixture row count != 1', 'inbox did not persist one row');

      // 2) Real test runner path: discover suite with unbalanced ')' in string and parameterized test.each.
      const probeFile = join(ctx.universeRoot, 'runner-probe.test.ts');
      writeFileSync(
        probeFile,
        [
          "import { describe, expect, test } from 'bun:test';",
          "describe('suite)', () => {",
          "  test.each([['alpha'], ['beta']])('param %s', (v) => {",
          '    expect(v).toBeTruthy();',
          '  });',
          '});',
          '',
        ].join('\n'),
      );
      let discovered: string[];
      try {
        discovered = discoverTestIdentitiesViaRunner(probeFile);
      } catch (err) {
        return simWorldFailure('runner discovery failed', String(err));
      }
      const parenSuiteFound = discovered.includes('suite) > param alpha');
      const parameterizedFound = discovered.includes('suite) > param beta');
      ctx.recorder.event('runner-discovery', {
        file: probeFile,
        identities: discovered,
        parenSuiteFound,
        parameterizedFound,
      });
      if (!parenSuiteFound || !parameterizedFound) {
        return simWorldFailure('runner discovery missed expected identity', `got: ${discovered.join(', ')}`);
      }
      const runnerHits = discovered.filter((name) => hashTestIdentity(name) === TARGET);
      if (runnerHits.length !== 0) {
        return simWorldFailure(`runner discovered target ${runnerHits.join(' | ')}`, 'target identity found — run it');
      }

      // 3) Pinned main revision check: reject PR head checkout and reject missing/read failures.
      const repoDir = join(ctx.universeRoot, 'pinned-main-repo');
      mkdirSync(repoDir, { recursive: true });
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
          cwd: repoDir,
          encoding: 'utf8',
        }).trim();
      git('init', '-q', '-b', 'main');
      writeFileSync(join(repoDir, 'alpha.test.ts'), "import { test, expect } from 'bun:test';\ntest('ok', () => expect(1).toBe(1));\n");
      git('add', '.');
      git('commit', '-q', '-m', 'main base');
      const mainSha = git('rev-parse', 'HEAD');

      git('checkout', '-q', '-b', 'pr-head');
      writeFileSync(join(repoDir, 'pr-only.test.ts'), "import { test, expect } from 'bun:test';\ntest('pr', () => expect(1).toBe(1));\n");
      git('add', '.');
      git('commit', '-q', '-m', 'pr head');

      let prHeadRejected = false;
      try {
        verifyMainCheckout(repoDir, mainSha);
      } catch {
        prHeadRejected = true;
      }
      if (!prHeadRejected) {
        return simWorldFailure('pr-head checkout accepted as main', 'verifyMainCheckout must reject non-main checkout');
      }

      const mainFiles = listAndReadAtPinnedRevision(repoDir, mainSha);
      if (mainFiles.length !== 1 || mainFiles[0]?.file !== 'alpha.test.ts') {
        return simWorldFailure('pinned main scan mismatch', `unexpected files: ${mainFiles.map((f) => f.file).join(', ')}`);
      }

      let readFailureRejected = false;
      try {
        listAndReadAtPinnedRevision(repoDir, mainSha, () => {
          throw new Error('simulated read failure');
        });
      } catch {
        readFailureRejected = true;
      }
      if (!readFailureRejected) {
        return simWorldFailure('read failure silently skipped', 'listAndReadAtPinnedRevision must fail on read error');
      }

      ctx.recorder.event('main-revision-check', {
        mainSha,
        filesChecked: mainFiles.length,
        prHeadRejected,
        readFailureRejected,
      });

      // 4) Unresolved target: cannot restore original test identity from hash 92C6BEDAB606CE417CCE alone.
      return simWorldFailure(
        'original failure report needed',
        'original test identity for failure 92C6BEDAB606CE417CCE-113 cannot be restored; unresolved',
      );
    },
  },
];
