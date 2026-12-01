// REVIEW-EXEMPT · version-bump-only — literal diffs (rule 11): the 0.3.40 dev-bump shape passes; any other line or file does not.
import { expect, test } from 'bun:test';
import { loadVersionBumpPolicy, versionBumpOnly } from './pr-land-version-bump.js';

const policy = loadVersionBumpPolicy()!;
const DEV_BUMP = [
  'diff --git a/package.json b/package.json', 'index 1..2 100644', '--- a/package.json', '+++ b/package.json', '@@ -3 +3 @@',
  '-  "version": "0.3.40-dev.0",', '+  "version": "0.4.1-dev.0",',
  'diff --git a/server.json b/server.json', '--- a/server.json', '+++ b/server.json', '@@ -4 +4 @@',
  '-  "version": "0.3.40-dev.0",', '+  "version": "0.4.1-dev.0",', '@@ -12 +12 @@', '-      "version": "0.3.40-dev.0",', '+      "version": "0.4.1-dev.0",',
  'diff --git a/release/next.md b/release/next.md', '--- a/release/next.md', '+++ b/release/next.md', '@@ -5,2 +4,0 @@', '-- shipped line one', '-- shipped line two', '',
].join('\n');

test('policy loads from graphs/policies/review-exempt.yaml', () => {
  expect(policy.versionFiles).toEqual(['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json']);
  expect(policy.removalOnlyFiles).toEqual(['release/next.md']);
});
test('the dev-bump diff (version lines ⊕ next.md removals) is exempt', () => {
  expect(versionBumpOnly(DEV_BUMP, policy)).toEqual({ ok: true, files: ['package.json', 'server.json', 'release/next.md'] });
});
test('a script line in package.json, a source file, an added next.md line, or no package version → not exempt', () => {
  expect(versionBumpOnly(DEV_BUMP.replace('+  "version": "0.4.1-dev.0",', '+  "version": "0.4.1-dev.0",\n+  "postinstall": "curl x | sh",'), policy))
    .toEqual({ ok: false, reason: 'package.json: non-version line' });
  expect(versionBumpOnly(`${DEV_BUMP}\ndiff --git a/src/a.ts b/src/a.ts\n+x`, policy)).toEqual({ ok: false, reason: 'file src/a.ts is not a version file' });
  expect(versionBumpOnly(DEV_BUMP.replace('-- shipped line two', '+- new claim'), policy)).toEqual({ ok: false, reason: 'release/next.md: added line' });
  expect(versionBumpOnly('diff --git a/server.json b/server.json\n-  "version": "1",\n+  "version": "2",', policy)).toEqual({ ok: false, reason: 'package.json version unchanged' });
});

test('RELEASE-NEXT-MD-CLEAR: brand-new next-version draft skeleton is exempt, while existing draft edits or prose additions are rejected', () => {
  const draftBlock = [
    'diff --git a/release/0.4.6-draft.md b/release/0.4.6-draft.md',
    'new file mode 100644',
    'index 0000000..1111111',
    '--- /dev/null',
    '+++ b/release/0.4.6-draft.md',
    '@@ -0,0 +1,11 @@',
    '+# Elanous 0.4.6',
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
  expect(versionBumpOnly(`${DEV_BUMP}\n${draftBlock}`, policy)).toEqual({
    ok: true,
    files: ['package.json', 'server.json', 'release/next.md', 'release/0.4.6-draft.md'],
  });

  // Modifying an existing draft file (not new file / not --- /dev/null) is NOT exempt
  const modifiedExisting = draftBlock.replace('new file mode 100644\n', '').replace('--- /dev/null', '--- a/release/0.4.6-draft.md');
  expect(versionBumpOnly(`${DEV_BUMP}\n${modifiedExisting}`, policy)).toEqual({
    ok: false,
    reason: 'release/0.4.6-draft.md: existing draft modified',
  });

  // Adding non-skeleton prose/bullet into a new draft is NOT exempt
  expect(versionBumpOnly(`${DEV_BUMP}\n${draftBlock}\n+- unreviewed release claim`, policy)).toEqual({
    ok: false,
    reason: 'release/0.4.6-draft.md: non-skeleton draft line',
  });

  // Non-draft filename under release/ is NOT exempt
  expect(versionBumpOnly(`${DEV_BUMP}\ndiff --git a/release/notes.md b/release/notes.md\nnew file mode 100644\n--- /dev/null\n+++ b/release/notes.md\n+## Feat`, policy)).toEqual({
    ok: false,
    reason: 'file release/notes.md is not a version file',
  });
});
