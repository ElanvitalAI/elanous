// RELEASE-CUT-VERSION-ANCHOR (0.4.5 cut hard stop 12-05): the cut bump rewrites only the manifests' own version fields.
// The unanchored `X.Y.Z-dev.N` rewrite turned "@typescript/native-preview": "7.0.0-dev.20260707.2" into "0.4.5.2" and
// `bun install --frozen-lockfile` failed. Literal expectations (rule 11) · real perl on temp files · no network.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseCutVersionBumpCommand } from './release-graph-exec.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'release-cut-bump-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

test('package.json: version 0.4.5-dev.0 → 0.4.5 · dev-tagged dependency 7.0.0-dev.20260707.2 untouched', () => {
  const pkg = join(root, 'package.json');
  writeFileSync(pkg, [
    '{',
    '  "name": "elanous",',
    '  "version": "0.4.5-dev.0",',
    '  "devDependencies": {',
    '    "@typescript/native-preview": "7.0.0-dev.20260707.2"',
    '  }',
    '}',
    '',
  ].join('\n'));
  execFileSync('sh', ['-c', releaseCutVersionBumpCommand('0.4.5', [pkg])]);
  expect(readFileSync(pkg, 'utf8')).toBe([
    '{',
    '  "name": "elanous",',
    '  "version": "0.4.5",',
    '  "devDependencies": {',
    '    "@typescript/native-preview": "7.0.0-dev.20260707.2"',
    '  }',
    '}',
    '',
  ].join('\n'));
});

test('server.json and agent.json: every own version field and the elanous@ package pin move; stale dev version tolerated', () => {
  const server = join(root, 'server.json'); const agent = join(root, 'agent.json');
  writeFileSync(server, '{\n  "version": "0.4.4-dev.3",\n  "packages": [{ "identifier": "elanous", "version": "0.4.4-dev.3" }]\n}\n');
  writeFileSync(agent, '{\n  "version": "0.4.5-dev.0",\n  "distribution": { "npx": { "package": "elanous@0.4.5-dev.0" } }\n}\n');
  execFileSync('sh', ['-c', releaseCutVersionBumpCommand('0.4.5', [server, agent])]);
  expect(readFileSync(server, 'utf8')).toBe('{\n  "version": "0.4.5",\n  "packages": [{ "identifier": "elanous", "version": "0.4.5" }]\n}\n');
  expect(readFileSync(agent, 'utf8')).toBe('{\n  "version": "0.4.5",\n  "distribution": { "npx": { "package": "elanous@0.4.5" } }\n}\n');
});

test('zero match (only a dev-tagged dependency, no own dev version) → RELEASE_CUT_ZERO_MATCH · non-zero exit', () => {
  const pkg = join(root, 'package.json');
  const body = '{\n  "version": "0.4.5",\n  "devDependencies": { "@typescript/native-preview": "7.0.0-dev.20260707.2" }\n}\n';
  writeFileSync(pkg, body);
  const out = execFileSync('sh', ['-c', `${releaseCutVersionBumpCommand('0.4.5', [pkg])} 2>&1; echo "rc=$?"`], { encoding: 'utf8' });
  expect(out).toContain('RELEASE_CUT_ZERO_MATCH: no X.Y.Z-dev.N version found in cut manifests');
  expect(out).not.toContain('rc=0');
  expect(readFileSync(pkg, 'utf8')).toBe(body);
});
