// RELEASE-TAIL-DEVBUMP-B11 (0.4.4 P0) E4 verification:
// 1. `graphs/policies/review-exempt.yaml` + `versionBumpOnly` accept `integrations/acp-registry/elanous/agent.json`
//    `"package": "elanous@<semver>"` while still refusing non-elanous packages and non-version edits in package.json.
// 2. `resetNextMdForDevBump` removes shipped items AND prunes empty Korean B11 sections (e.g. `## 알려진 문제`) using
//    pure removals only (zero added lines, zero trailing blank lines) while preserving non-empty sections.
// 3. `shouldExemptNextMdGateForDevBump` fails closed when any untracked (`??`) file exists in an uncommitted worktree,
//    and passes once `release/<next>-draft.md` is staged alongside `agent.json`/`server.json`/`package.json`/`release/next.md`.
// 4. End-to-end `version-node.ts dev-bump` stages `release/<next>-draft.md` (zero untracked files before `pr land --hold`),
//    prunes empty `## 알려진 문제` so `check-node --landing` passes with 0 findings, and lands cleanly to `<next>-dev.0`.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isReleaseDevBumpPrIdentity, loadVersionBumpPolicy, versionBumpOnly } from '../../src/cli/pr-land-version-bump.js';
import { runLandGlobalChecksGate, shouldExemptNextMdGateForDevBump } from '../land-global-checks.js';
import { check as checkReleaseNotes } from '../announce-loop/check-node.js';
import { main as versionNodeMain, nextDraftSkeleton, resetNextMdForDevBump } from './version-node.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function gitExec(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Release Bot',
      GIT_AUTHOR_EMAIL: 'release@example.test',
      GIT_COMMITTER_NAME: 'Release Bot',
      GIT_COMMITTER_EMAIL: 'release@example.test',
    },
  });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

describe('RELEASE-TAIL-DEVBUMP-B11 — policy & empty B11 section pruning', () => {
  test('review-exempt policy accepts agent.json npx package version line and rejects spoofing', () => {
    const policy = loadVersionBumpPolicy();
    expect(policy).not.toBeNull();
    const diff = [
      'diff --git a/package.json b/package.json',
      '--- a/package.json',
      '+++ b/package.json',
      '@@ -4 +4 @@',
      '-  "version": "0.4.2-dev.0",',
      '+  "version": "0.4.3-dev.0",',
      'diff --git a/server.json b/server.json',
      '--- a/server.json',
      '+++ b/server.json',
      '@@ -5 +5 @@',
      '-  "version": "0.4.2-dev.0",',
      '+  "version": "0.4.3-dev.0",',
      'diff --git a/integrations/acp-registry/elanous/agent.json b/integrations/acp-registry/elanous/agent.json',
      '--- a/integrations/acp-registry/elanous/agent.json',
      '+++ b/integrations/acp-registry/elanous/agent.json',
      '@@ -4 +4 @@',
      '-  "version": "0.4.2-dev.0",',
      '+  "version": "0.4.3-dev.0",',
      '@@ -15 +15 @@',
      '-      "package": "elanous@0.4.2-dev.0",',
      '+      "package": "elanous@0.4.3-dev.0",',
      'diff --git a/release/next.md b/release/next.md',
      '--- a/release/next.md',
      '+++ b/release/next.md',
      '@@ -7,1 +6,0 @@',
      '-- shipped line',
      'diff --git a/release/0.4.3-draft.md b/release/0.4.3-draft.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/release/0.4.3-draft.md',
      '@@ -0,0 +1,11 @@',
      '+# Elanous 0.4.3',
      '+',
      '+## What you get',
      '+',
      '+## Feat',
      '+',
      '+## Fix',
      '+',
      '+## Security',
      '+',
      '+## Known issues',
    ].join('\n');

    expect(versionBumpOnly(diff, policy!)).toEqual({
      ok: true,
      files: [
        'package.json',
        'server.json',
        'integrations/acp-registry/elanous/agent.json',
        'release/next.md',
        'release/0.4.3-draft.md',
      ],
    });
    expect(isReleaseDevBumpPrIdentity({
      diff,
      branch: 'release-version-dev-bump-1796160000000-1234',
      title: 'version: 0.4.3-dev.0',
    }, policy!)).toMatchObject({ ok: true, skipNextMdB11: true });

    // Non-elanous package string and non-semver tags (e.g. latest, partial semver) in agent.json must fail closed
    const badAgent = diff.replace('+      "package": "elanous@0.4.3-dev.0",', '+      "package": "other-pkg@0.4.3-dev.0",');
    expect(versionBumpOnly(badAgent, policy!)).toEqual({
      ok: false,
      reason: 'integrations/acp-registry/elanous/agent.json: non-version line',
    });
    for (const invalidTag of ['latest', 'v0.4.3', '0.4', '01.4.3', '0.4.3-']) {
      const taggedAgent = diff.replace('+      "package": "elanous@0.4.3-dev.0",', `+      "package": "elanous@${invalidTag}",`);
      expect(versionBumpOnly(taggedAgent, policy!)).toEqual({
        ok: false,
        reason: 'integrations/acp-registry/elanous/agent.json: non-version line',
      });
    }
    for (const validSemver of ['0.4.3', '0.4.3-rc.1+build.2']) {
      const semverAgent = diff.replace('+      "package": "elanous@0.4.3-dev.0",', `+      "package": "elanous@${validSemver}",`);
      expect(versionBumpOnly(semverAgent, policy!)).toMatchObject({ ok: true });
    }

    // "package" line is NOT allowed in package.json
    const badPkg = diff.replace('+  "version": "0.4.3-dev.0",', '+  "version": "0.4.3-dev.0",\n+  "package": "elanous@0.4.3-dev.0",');
    expect(versionBumpOnly(badPkg, policy!)).toEqual({
      ok: false,
      reason: 'package.json: non-version line',
    });
  });

  test('resetNextMdForDevBump prunes empty Korean B11 heading while keeping non-empty sections and zero trailing blank lines', () => {
    const withEmptyKorean = [
      '# Next',
      '',
      '## Feat',
      '',
      '- Shipped feature A.',
      '- Keep later feature. Target: later.',
      '',
      '## 알려진 문제',
      '',
    ].join('\n');
    const r1 = resetNextMdForDevBump(withEmptyKorean, new Set(['- Shipped feature A.']));
    expect(r1.removed).toBe(1);
    expect(r1.keptLater).toBe(1);
    expect(r1.emptyKoreanSectionsRemoved).toBe(1);
    expect(r1.text).not.toContain('알려진 문제');
    expect(r1.text).not.toMatch(/\n\n$/);

    const withNonEmptyKorean = [
      '# Next',
      '',
      '## Feat',
      '',
      '- Shipped feature A.',
      '',
      '## 알려진 문제',
      '',
      '- Active issue remains.',
      '',
    ].join('\n');
    const r2 = resetNextMdForDevBump(withNonEmptyKorean, new Set(['- Shipped feature A.']));
    expect(r2.emptyKoreanSectionsRemoved).toBe(0);
    expect(r2.text).toContain('## 알려진 문제');
    expect(r2.text).toContain('- Active issue remains.');

    // Trailing blank lines are trimmed purely even when no Hangul section is removed (e.g. last item under ## Feat removed)
    const nonKoreanTrailing = [
      '# Next',
      '',
      '## Feat',
      '',
      '- Shipped feature A.',
      '',
    ].join('\n');
    const r3 = resetNextMdForDevBump(nonKoreanTrailing, new Set(['- Shipped feature A.']));
    expect(r3.removed).toBe(1);
    expect(r3.emptyKoreanSectionsRemoved).toBe(0);
    expect(r3.text).toBe('# Next\n\n## Feat\n');
    expect(r3.text).not.toMatch(/\n\n$/);
  });

  test('shouldExemptNextMdGateForDevBump fails closed on untracked draft and passes when staged cleanly', () => {
    const repo = mkdtempSync(join(tmpdir(), 'devbump-untracked-guard-'));
    dirs.push(repo);
    gitExec(repo, 'init', '--initial-branch=main');
    mkdirSync(join(repo, 'release'), { recursive: true });
    mkdirSync(join(repo, 'integrations', 'acp-registry', 'elanous'), { recursive: true });
    writeFileSync(join(repo, 'package.json'), `${JSON.stringify({ name: 'elanous', version: '0.4.2-dev.0' }, null, 2)}\n`);
    writeFileSync(join(repo, 'server.json'), `${JSON.stringify({ version: '0.4.2-dev.0', packages: [{ version: '0.4.2-dev.0' }] }, null, 2)}\n`);
    writeFileSync(join(repo, 'integrations', 'acp-registry', 'elanous', 'agent.json'), `${JSON.stringify({ version: '0.4.2-dev.0', distribution: { npx: { package: 'elanous@0.4.2-dev.0' } } }, null, 2)}\n`);
    writeFileSync(join(repo, 'release', 'next.md'), '# Next\n\n## Feat\n\n- Shipped item.\n\n## 알려진 문제\n');
    gitExec(repo, 'add', '-A');
    gitExec(repo, 'commit', '-m', 'base');
    gitExec(repo, 'checkout', '-b', 'release-version-dev-bump-1796160000000-4242');

    writeFileSync(join(repo, 'package.json'), `${JSON.stringify({ name: 'elanous', version: '0.4.3-dev.0' }, null, 2)}\n`);
    writeFileSync(join(repo, 'server.json'), `${JSON.stringify({ version: '0.4.3-dev.0', packages: [{ version: '0.4.3-dev.0' }] }, null, 2)}\n`);
    writeFileSync(join(repo, 'integrations', 'acp-registry', 'elanous', 'agent.json'), `${JSON.stringify({ version: '0.4.3-dev.0', distribution: { npx: { package: 'elanous@0.4.3-dev.0' } } }, null, 2)}\n`);
    writeFileSync(join(repo, 'release', 'next.md'), '# Next\n\n## Feat\n\n## 알려진 문제\n');
    writeFileSync(join(repo, 'release', '0.4.3-draft.md'), nextDraftSkeleton('0.4.3'));

    const identity = {
      branch: 'release-version-dev-bump-1796160000000-4242',
      title: 'version: 0.4.3-dev.0',
      base: 'main',
    };

    // Untracked release/0.4.3-draft.md must NOT be silently ignored -> fail closed
    expect(shouldExemptNextMdGateForDevBump(repo, identity)).toEqual({
      exempt: false,
      reason: 'untracked files present in dev-bump worktree',
    });

    // Once staged explicitly, worktree has 0 untracked files and diff matches version_bump_only -> exempt
    gitExec(repo, 'add', '--', 'release/0.4.3-draft.md');
    expect(shouldExemptNextMdGateForDevBump(repo, identity)).toEqual({
      exempt: true,
      files: [
        'integrations/acp-registry/elanous/agent.json',
        'package.json',
        'release/0.4.3-draft.md',
        'release/next.md',
        'server.json',
      ],
    });

    // Adding a stray untracked file fails closed again
    writeFileSync(join(repo, 'release', 'stray-draft.md'), '# stray\n');
    expect(shouldExemptNextMdGateForDevBump(repo, identity)).toEqual({
      exempt: false,
      reason: 'untracked files present in dev-bump worktree',
    });
  });

  test('end-to-end version-node dev-bump stages next draft (0 untracked), prunes empty B11 section, and passes check-node', async () => {
    const root = mkdtempSync(join(tmpdir(), 'devbump-e2e-b11-'));
    dirs.push(root);
    const remote = join(root, 'origin.git');
    const repo = join(root, 'repo');
    const binDir = join(root, 'bin');
    const statusLog = join(root, 'hold-status.txt');
    mkdirSync(remote, { recursive: true });
    mkdirSync(join(repo, 'release'), { recursive: true });
    mkdirSync(join(repo, 'integrations', 'acp-registry', 'elanous'), { recursive: true });
    mkdirSync(binDir, { recursive: true });

    gitExec(remote, 'init', '--bare', '--initial-branch=main');
    gitExec(repo, 'init', '--initial-branch=main');
    gitExec(repo, 'remote', 'add', 'origin', remote);

    writeFileSync(join(repo, 'package.json'), `${JSON.stringify({ name: 'elanous', version: '0.4.2-dev.0' }, null, 2)}\n`);
    writeFileSync(join(repo, 'server.json'), `${JSON.stringify({ version: '0.4.2-dev.0', packages: [{ version: '0.4.2-dev.0' }] }, null, 2)}\n`);
    writeFileSync(join(repo, 'integrations', 'acp-registry', 'elanous', 'agent.json'), `${JSON.stringify({ id: 'elanous', version: '0.4.2-dev.0', distribution: { npx: { package: 'elanous@0.4.2-dev.0' } } }, null, 2)}\n`);
    writeFileSync(join(repo, 'bun.lock'), `${JSON.stringify({ workspaces: { '': { name: 'elanous', dependencies: {} } } }, null, 2)}\n`);
    writeFileSync(join(repo, 'release', 'next.md'), '# Next\n\n## Feat\n\n- Shipped 0.4.2 item.\n\n## 알려진 문제\n');
    gitExec(repo, 'add', '-A');
    gitExec(repo, 'commit', '-m', 'cut 0.4.2');
    const cutSha = gitExec(repo, 'rev-parse', 'HEAD');
    gitExec(repo, 'push', '-u', 'origin', 'main');

    const fakeBun = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const git = (...argv) => {
  const res = spawnSync('git', argv, {
    cwd: process.cwd(), encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Release Bot', GIT_AUTHOR_EMAIL: 'release@example.test', GIT_COMMITTER_NAME: 'Release Bot', GIT_COMMITTER_EMAIL: 'release@example.test' },
  });
  if (res.status !== 0) { console.error(res.stderr || res.stdout); process.exit(res.status || 1); }
  return res.stdout;
};
if (args[0] === 'install' && args[1] === '--frozen-lockfile') process.exit(0);
if (args[0] === 'bin/elanous.mjs' && args[1] === 'gh' && args[2] === 'pr' && args[3] === 'ready') process.exit(0);
if (args[0] === 'bin/elanous.mjs' && args[1] === 'pr' && args[2] === 'land') {
  const titleIdx = args.indexOf('--title');
  const title = titleIdx >= 0 ? args[titleIdx + 1] : 'version bump';
  if (args.includes('--hold')) {
    fs.writeFileSync(${JSON.stringify(statusLog)}, git('status', '--porcelain=v1', '--untracked-files=all'));
    git('add', '-A');
    git('commit', '-m', title);
    console.log('✓ upsert-ready: https://github.com/example/repo/pull/41998');
    console.log('✓ hold: https://github.com/example/repo/pull/41998');
    process.exit(0);
  }
  git('push', 'origin', 'HEAD:refs/heads/main');
  console.log('✓ merge: https://github.com/example/repo/pull/41998');
  process.exit(0);
}
console.error('unexpected bun args: ' + args.join(' '));
process.exit(2);
`;
    const bunShim = join(binDir, 'bun');
    writeFileSync(bunShim, fakeBun);
    chmodSync(bunShim, 0o755);

    const prevPath = process.env.PATH ?? '';
    process.env.PATH = `${binDir}:${prevPath}`;
    let out: ReturnType<typeof versionNodeMain>;
    try {
      out = versionNodeMain(['dev-bump', '--version', '0.4.2', '--cut', cutSha, '--json'], repo);
    } finally {
      process.env.PATH = prevPath;
    }

    expect(out.outcome, out.error).toBe('ok');
    expect(out.version).toBe('0.4.3-dev.0');

    // Before `pr land --hold`, zero untracked (`??`) files existed and `release/0.4.3-draft.md` was staged (`A `)
    const holdStatus = readFileSync(statusLog, 'utf8');
    const untrackedBeforeHold = holdStatus.split(/\r?\n/).filter((line) => line.startsWith('?? '));
    expect(untrackedBeforeHold).toEqual([]);
    expect(holdStatus).toContain('A  release/0.4.3-draft.md');

    // Resulting release/next.md passes check-node --landing with 0 B11 findings
    const landedNext = gitExec(repo, 'show', 'origin/main:release/next.md');
    expect(landedNext).not.toContain('Shipped 0.4.2 item');
    expect(landedNext).not.toContain('알려진 문제');
    const checkNextPath = join(root, 'landed-next.md');
    writeFileSync(checkNextPath, `${landedNext}\n`);
    const checked = await checkReleaseNotes(
      checkNextPath,
      [checkNextPath],
      { prState: () => 'MERGED', httpStatus: () => 200 },
      'landing',
    );
    expect(checked.ok).toBe(true);
    expect(checked.findings).toEqual([]);

    // Full landed diff (including agent.json + server.json + package.json + next.md + new draft) satisfies versionBumpOnly
    const fullDiff = gitExec(repo, 'diff', '-U0', `${cutSha}..origin/main`);
    const policy = loadVersionBumpPolicy();
    expect(policy).not.toBeNull();
    expect(versionBumpOnly(fullDiff, policy!)).toMatchObject({ ok: true });
    expect(runLandGlobalChecksGate({
      changedFiles: ['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json', 'release/next.md', 'release/0.4.3-draft.md'],
      cwd: repo,
      log: () => {},
      error: () => {},
      runTests: () => ({ status: 0, output: '' }),
      prIdentity: {
        branch: 'release-version-dev-bump-1796160000000-4242',
        title: 'version: 0.4.3-dev.0',
        diff: fullDiff,
      },
    })).toBe(true);
  });
});
