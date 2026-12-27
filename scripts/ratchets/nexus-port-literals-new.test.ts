// NEXUS-PORT-LITERAL-LINT — new literals for the retired Nexus port (graphs/policies/nexus-ports.yaml production.retired)
// fail in src/, scripts/, or *.plist* files unless in comments, tests, fixtures, or sim-world data.
import { expect, test, setDefaultTimeout } from 'bun:test';
setDefaultTimeout(60_000);
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exempt, newNexusPortLiterals, retiredNexusPorts, retiredPortPattern, runNexusPortLiteralsGate } from './nexus-port-literals-new.js';

const diff = (file: string, lines: string[]) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,0 +10,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;

test('added code lines introducing the retired port in src, scripts, or plist fail with file:line', () => {
  expect(newNexusPortLiterals(diff('src/nexus/foo.ts', ['const ok = 31415;', 'const bad = 31416;']))).toEqual([
    { file: 'src/nexus/foo.ts', line: 11, text: 'const bad = 31416;' },
  ]);
  expect(newNexusPortLiterals(diff('scripts/ops/start.sh', ['eln nexus run --port 31416']))).toEqual([
    { file: 'scripts/ops/start.sh', line: 10, text: 'eln nexus run --port 31416' },
  ]);
  expect(newNexusPortLiterals(diff('release/com.elanous.nexus.plist', ['  <string>31416</string>']))).toEqual([
    { file: 'release/com.elanous.nexus.plist', line: 10, text: '<string>31416</string>' },
  ]);
  expect(newNexusPortLiterals(diff('src/nexus/install/templates/launchd.plist.tmpl', ['  <string>31416</string>']))).toEqual([
    { file: 'src/nexus/install/templates/launchd.plist.tmpl', line: 10, text: '<string>31416</string>' },
  ]);
});

test('comments, tests, fixtures, sim-world data, non-matching digits, and out-of-scope files pass', () => {
  expect(newNexusPortLiterals(diff('src/nexus/foo.ts', [
    '// retired port 31416 incident note',
    '  # shell comment 31416',
    'const larger = 314160;',
    'const prefix = 131416;',
    'const port = 31415; // retired 31416',
  ]))).toEqual([]);
  expect(newNexusPortLiterals(diff('release/com.elanous.nexus.plist', [
    '<!-- retired 31416 -->',
    '<string>31415</string> <!-- was 31416 -->',
  ]))).toEqual([]);
  expect(newNexusPortLiterals(diff('src/nexus/foo.test.ts', ['const p = 31416;']))).toEqual([]);
  expect(newNexusPortLiterals(diff('scripts/foo.test.ts', ['const p = 31416;']))).toEqual([]);
  expect(newNexusPortLiterals(diff('src/nexus/fixtures/sample.ts', ['const p = 31416;']))).toEqual([]);
  expect(newNexusPortLiterals(diff('src/ux-sim/sim-world/ops/sample.ts', ['const p = 31416;']))).toEqual([]);
  expect(newNexusPortLiterals(diff('docs/runbooks/x.md', ['old port 31416']))).toEqual([]);
  expect(exempt('docs/runbooks/x.md')).toBe(true);
  expect(exempt('test/fixtures/com.elanous.nexus.plist')).toBe(true);
});

test('retired port list is loaded from graphs/policies/nexus-ports.yaml', () => {
  expect(retiredNexusPorts()).toContain(31416);
  expect(retiredPortPattern([31416])?.test('http://127.0.0.1:31416/v1/health')).toBe(true);
  expect(retiredPortPattern([])).toBeNull();
});

test('this tree adds no retired nexus port literal against its merge base', () => {
  const log: string[] = [];
  expect(runNexusPortLiteralsGate({ log: (m) => log.push(m) })).toBe(0);
});

test('runNexusPortLiteralsGate rejects committed and untracked additions in an isolated git repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-port-lint-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'existing.ts'), 'export const legacy = 31416;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'pr');

    // Existing literal on base is not a failure (not a ratcheting cap).
    expect(runNexusPortLiteralsGate({ cwd: dir, base: 'main', log: () => {} })).toBe(0);

    // Adding a new literal in a plist file fails.
    writeFileSync(join(dir, 'service.plist'), '<plist><string>31416</string></plist>\n');
    const logs: string[] = [];
    expect(runNexusPortLiteralsGate({ cwd: dir, base: 'main', log: (m) => logs.push(m) })).toBe(1);
    expect(logs.join('\n')).toContain('service.plist:1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
