import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanChangedHostPaths, scanHostPathSource, scanHostPaths } from './ci-host-path-literal-gate.js';
import { findHostPathLiterals } from './ratchets/host-path-literals.js';

const home = ['', 'home', 'example', 'repo'].join('/');

test('absolute counts exclude inline and multiline comments but preserve quoted code and line numbers', () => {
  const code = `const a = '${home}'; // ${home}\n/* note\n${home}\n*/ const b = '${home}';`;
  expect(scanHostPathSource(code, 'src/a.ts').map(hit => hit.lineNumber)).toEqual([1, 4]);
  expect(scanHostPathSource(`echo '${home}#x' # ${home}`, 'scripts/a.sh')).toHaveLength(1);
  expect(scanHostPathSource(`path: "${home}#x" # ${home}`, 'graphs/a.yaml')).toHaveLength(1);
});

test('test fixtures stay out of both walks while product paths remain counted', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-fixture-'));
  try {
    mkdirSync(join(root, 'scripts'));
    const fixture = 'scripts/example.test-fixture.ts';
    const product = 'scripts/example.ts';
    for (const file of [fixture, product]) writeFileSync(join(root, file), `const path = '${home}';`);
    expect([...scanHostPaths(root).keys()]).toEqual([product]);
    expect([...scanChangedHostPaths(root, [fixture, product]).keys()]).toEqual([product]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('relative ratchet ignores documentation and inline comments without trading away code', () => {
  const files = {
    'docs/example.md': { before: '', after: 'Example ~/demo' },
    'scripts/example.sh': { before: 'echo ok # ~/demo', after: 'echo "$HOME/demo" # ~/other' },
    'graphs/example.yaml': { before: '', after: 'path: "~/real#part" # ~/comment' },
    'src/example.ts': { before: '', after: '// ~/note\nconst a = "~/code";' },
  };
  const found = findHostPathLiterals('', [], files);
  expect(found.map(hit => [hit.file, hit.line])).toEqual([
    ['scripts/example.sh', 1], ['graphs/example.yaml', 1], ['src/example.ts', 2],
  ]);
});
