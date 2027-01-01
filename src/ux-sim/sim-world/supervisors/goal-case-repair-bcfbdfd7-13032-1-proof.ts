import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changedSince, securityResultRefusal } from '../../../worker/capsule-security-result.js';
import type { SimWorldScenario } from '../types.js';

export function exerciseLargeListing(root: string): void {
  const repo = join(root, 'large-listing');
  mkdirSync(repo, { recursive: true });
  const git = (args: string[], input?: string) => execFileSync('git', args, {
    cwd: repo, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' },
  }).trim();
  git(['init', '-q']);
  git(['commit', '-q', '--allow-empty', '-m', 'base']);
  const base = git(['rev-parse', 'HEAD']);
  const blob = git(['hash-object', '-w', '--stdin'], 'contents');
  const paths = Array.from({ length: 9000 }, (_, i) => `src/auth/${String(i).padStart(5, '0')}-${'x'.repeat(120)}.ts`);
  const entries = paths.map(path => `100644 ${blob}\t${path}\0`).join('');
  assert.ok(Buffer.byteLength(paths.join('\0') + '\0') > 1048576);
  git(['update-index', '-z', '--index-info'], entries);
  git(['commit', '-q', '-m', 'changes']);

  // Exercise the actual gate with the buffer fix removed, in a private copy, then the unchanged production module below.
  const source = readFileSync(new URL('../../../worker/capsule-security-result.ts', import.meta.url), 'utf8');
  const fixed = "{ cwd, stdio: ['ignore', fd, 'pipe'], timeout: 30_000,";
  assert.equal(source.split(fixed).length, 2, 'the production buffer fix is present exactly once');
  const judgeUrl = new URL('../../../judge-butler/done-when.ts', import.meta.url).href;
  const mutant = source.replace(fixed, "{ cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,")
    .replace('../judge-butler/done-when.js', judgeUrl);
  const mutantPath = join(root, 'security-result-without-fix.ts');
  writeFileSync(mutantPath, mutant);
  const policyPath = fileURLToPath(new URL('../../../../graphs/policies/security4-paths.yaml', import.meta.url));
  const script = `import { securityResultRefusal } from ${JSON.stringify(pathToFileURL(mutantPath).href)}; console.log(JSON.stringify(securityResultRefusal(${JSON.stringify(repo)}, ${JSON.stringify(base)}, 'HEAD', { commitOnly: true, policyPath: ${JSON.stringify(policyPath)} })));`;
  const mutantRefusal = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 60000 }));
  assert.match(mutantRefusal, /changed files could not be judged:.*ENOBUFS/, 'removing the fix makes the large-listing gate fail');
  assert.equal(securityResultRefusal(repo, base, 'HEAD', { commitOnly: true })?.includes('security files changed:'), true, 'large listing reaches security classification');
  assert.deepEqual(changedSince(repo, base, 'HEAD', true), paths);
  const refusal = securityResultRefusal(repo, base, 'HEAD', { commitOnly: true });
  assert.ok(refusal?.includes('security files changed: auth:src/auth/00000-'));
  assert.ok(refusal?.endsWith(' and 8995 more'));
  const failed = securityResultRefusal(repo, 'not-a-real-commit', 'HEAD', { commitOnly: true });
  assert.ok(failed?.includes('changed files could not be judged:'));
  assert.equal(securityResultRefusal(repo, 'HEAD', 'HEAD', { commitOnly: true }), null);
  // A successful but truncated external listing must not be treated as a complete answer.
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(join(fakeBin, 'git'), '#!/bin/sh\nprintf "src/auth/incomplete"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = `${fakeBin}:${oldPath}`;
    const incomplete = securityResultRefusal(repo, base, 'HEAD', { commitOnly: true });
    assert.ok(incomplete?.includes('changed files could not be judged: Error: incomplete Git path listing'));
  } finally { process.env.PATH = oldPath; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-BCFBDFD7-13032-1-PROOF',
  title: 'Security gate judges complete large Git listings',
  async run(ctx) {
    exerciseLargeListing(ctx.universeRoot);
    return { ok: true };
  },
}];
