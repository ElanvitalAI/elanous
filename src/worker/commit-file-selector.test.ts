import { expect, test } from 'bun:test';
import { keyFileName, selectCommitFiles, selectCommitPaths, topLeftovers } from './commit-file-selector.js';

test('the key file of a running app and names with a backslash stay out, at any depth', () => {
  const left = selectCommitPaths(['desktop-secret-812.json', 'a/desktop-secret-7.json', 'C:\\Users\\x.txt', 'src/a.ts']);
  expect(left.paths).toEqual(['desktop-secret-812.json', 'a/desktop-secret-7.json', 'C:\\Users\\x.txt']);
  expect(left.pathspecs[0]).toBe(':(top,exclude,literal)desktop-secret-812.json');
});

test('only staged exclusions are reset, while untracked exclusions are still reported', () => {
  const selected = selectCommitFiles(args => args.includes('--cached') ? 'desktop-secret-7.json\0' :
    args[0] === 'ls-files' ? 'C:\\leftover.txt\0' : '');
  expect(selected.resetPaths).toEqual(['desktop-secret-7.json']);
  expect(selected.paths).toEqual(['desktop-secret-7.json', 'C:\\leftover.txt']);
  expect(selected.excluded).toHaveLength(2);
});

test('files of the repository with a similar name are committed', () => {
  expect(selectCommitPaths(['src/ux-sim/worlds/expect/desktop/desktop-secret-vault.json',
    'src/ux-sim/worlds/expect/supervisors/desktop-secret-left-by-a-dead-app-fu.json', 'src/boot/desktop-secret.ts']).paths).toEqual([]);
});

test('what is new at the top ships only when the goal names it', () => {
  const added = ['A-GOAL.pr.md', 'A-GOAL.evidence.md', '.scene-baseline-X1/a.json', '.scene-baseline-X1/b/c.json', 'src/new/x.ts', 'package.json', 'docs/a.md'];
  const left = topLeftovers(added, ['src', 'docs'], 'A-GOAL: add package.json at the top.');
  expect(left.names).toEqual(['A-GOAL.pr.md', 'A-GOAL.evidence.md', '.scene-baseline-X1/']);
  expect(left.paths).toEqual(['A-GOAL.pr.md', 'A-GOAL.evidence.md', '.scene-baseline-X1/a.json', '.scene-baseline-X1/b/c.json']);
  // no goal given: the step has no list, so nothing is left out
  expect(topLeftovers(added, ['src', 'docs'], undefined)).toEqual({ names: [], paths: [] });
  // a folder the goal names ships with everything in it
  expect(topLeftovers(['tools-new/a.sh'], ['src'], 'put the scripts into tools-new/').paths).toEqual([]);
});

test('a log of the work folder stays out, a folder of that name elsewhere does not', () => {
  expect(selectCommitPaths(['log/latest', 'log/a/b.log', 'widgets/log/view.ts', 'docs/log.md', 'logs/a']).paths).toEqual(['log/latest', 'log/a/b.log']);
});

test('a file named like a key or a sign-in stays out, at any depth; the repository\'s own files of such a name do not', () => {
  for (const name of ['.env', '.env.local', 'apps/pwa/.env.production', 'made-up.pem', 'a/AuthKey_MADEUP.p8', 'a/b.key', 'x.p12', 'home/.ssh/id_ed25519', 'auth.json', 'tmp/.credentials.json',
    'src/tokens.json', 'client_secret_1.json', 'my-service-account.json', '.npmrc']) expect([name, keyFileName(name), selectCommitPaths([name]).excluded[0]]).toEqual([name, true, `"${name}": named like a key or a sign-in`]);
  for (const name of ['.env.example', 'catalog/signing/catalog-signing-public.pem', 'packs/cloud-expansion/content/secrets.json', 'skills/bookforge/styles/tokens.json',
    'src/ux-sim/worlds/expect/desktop/auth.json', 'src/auth.ts', 'graphs/policies/secret-ssot.yaml', 'src/a/token-counter.ts', 'docs/credentials.md', 'src/key.ts', 'id_rsa.pub']) expect([name, keyFileName(name)]).toEqual([name, false]);
});

test('the run folder of a scene stays out, a folder that only looks like it does not', () => {
  expect(selectCommitPaths(['.tmp-promise-1/a.json', 'evidence/simkit-20270101123456-7/x.json', '.tmpl/a', 'src/.tmp-x/a.ts', 'src/simkit-notes/a.ts']).paths)
    .toEqual(['.tmp-promise-1/a.json', 'evidence/simkit-20270101123456-7/x.json']);
});
