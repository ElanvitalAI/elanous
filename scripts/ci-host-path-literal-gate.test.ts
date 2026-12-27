// HOST-PATH-LITERALS-TO-CFG — the literal gate: a new host home literal fails, comments / tokens / the allowlist pass.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHostPathBaseline, renderHostPathBaseline, runHostPathLiteralGate, scanHostPathSource } from './ci-host-path-literal-gate.js';

const MAC = ['', 'Users', 'joosung'].join('/');
const LINUX = ['', 'home', 'ubuntu'].join('/');

describe('scan', () => {
  test('home-shaped literals on code lines are hits', () => {
    expect(scanHostPathSource(`const repo = '${MAC}/elanous-hq/latest';`).length).toBe(1);
    expect(scanHostPathSource(`  RROOT="${LINUX}/elanous-hq-standby"`).length).toBe(1);
  });
  test('the bare home itself is a literal (terra r1)', () => {
    expect(scanHostPathSource(`const home = '${LINUX}';`).length).toBe(1);
    expect(scanHostPathSource(`HOME=${MAC} run`).length).toBe(1);
  });
  test('two literals on one line count twice (terra r1)', () => {
    expect(scanHostPathSource(`cp '${MAC}/a' '${LINUX}/b'`).length).toBe(2);
  });
  test('comments, tokens, ~ and word lists are not', () => {
    expect(scanHostPathSource(`// was ${MAC}/elanous-hq/latest`)).toEqual([]);
    expect(scanHostPathSource(`# ${LINUX}/x/`)).toEqual([]);
    expect(scanHostPathSource("const repo = '${hq.root}/latest'; const c = '~/.codex/';")).toEqual([]);
    expect(scanHostPathSource("description: 'one of: g/G/home/end/pageup'")).toEqual([]);
  });
});

describe('scene: lint fails on a new literal', () => {
  const run = (files: Record<string, string>, baseline: Map<string, number>) => {
    const err: string[] = [];
    const scan = () => new Map(Object.entries(files).map(([f, src]) => [f, scanHostPathSource(src)] as const).filter(([, h]) => h.length > 0));
    const rc = runHostPathLiteralGate({ scan, loadBaseline: () => baseline, log: () => {}, error: (m) => err.push(m) });
    return { rc, err };
  };
  test('a new file with a literal fails and names the line', () => {
    const r = run({ 'src/x.ts': `export const R = '${MAC}/elanous-hq/latest';` }, new Map());
    expect(r.rc).toBe(1);
    expect(r.err.join('\n')).toContain('src/x.ts:1');
  });
  test('allowlisted debt passes; one more on the same file fails', () => {
    const one = `a('${LINUX}/a/');`;
    expect(run({ 'scripts/y.sh': one }, new Map([['scripts/y.sh', 1]])).rc).toBe(0);
    expect(run({ 'scripts/y.sh': `${one}\n${one}` }, new Map([['scripts/y.sh', 1]])).rc).toBe(1);
  });
  test('the tree as committed passes (the allowlist only ever shrinks)', () => {
    expect(runHostPathLiteralGate({ log: () => {}, error: () => {} })).toBe(0);
  });
  test('--update refuses growth; --init alone may seed (terra r1)', () => {
    const err: string[] = [];
    let wrote = false;
    const scan = () => new Map([['src/x.ts', scanHostPathSource(`a('${MAC}/a'); b('${MAC}/b');`)]]);
    const base = { scan, loadBaseline: () => new Map([['src/x.ts', 1]]), writeBaseline: () => { wrote = true; }, log: () => {}, error: (m: string) => err.push(m) };
    expect(runHostPathLiteralGate({ ...base, args: ['--update'] })).toBe(1);
    expect(wrote).toBe(false);
    expect(err.join('\n')).toContain('src/x.ts: 2 > allowlist 1');
    expect(runHostPathLiteralGate({ ...base, args: ['--update', '--init'] })).toBe(0);
    expect(wrote).toBe(true);
  });
  test('a changed-files run against the real gate fails on a bare home literal', () => {
    const root = mkdtempSync(join(tmpdir(), 'hp-gate-'));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src/y.ts'), `export const home = '${LINUX}';\n`);
      expect(runHostPathLiteralGate({ cwd: root, args: ['--changed-files', 'src/y.ts'], log: () => {}, error: () => {} })).toBe(1);
      writeFileSync(join(root, 'src/y.ts'), "export const repo = '${hq.root}/latest';\n");
      expect(runHostPathLiteralGate({ cwd: root, args: ['--changed-files', 'src/y.ts'], log: () => {}, error: () => {} })).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('simulation fixtures are data; product paths still fail in both scan modes', () => {
    const root = mkdtempSync(join(tmpdir(), 'hp-sim-'));
    try {
      const files = ['src/ux-sim/sim-world/demo/scene.ts', 'src/ux-sim/worlds/packs/demo/scene.yaml', 'src/worker/contract.sim.fixtures.ts'];
      for (const file of files) {
        mkdirSync(join(root, file, '..'), { recursive: true });
        writeFileSync(join(root, file), `value: '${LINUX}/synthetic'\n`);
      }
      const gate = (args: string[]) => runHostPathLiteralGate({ cwd: root, args, log: () => {}, error: () => {} });
      expect(gate([])).toBe(0);
      expect(gate(['--changed-files', ...files])).toBe(0);
      const product = 'src/ux-sim/runtime.ts';
      writeFileSync(join(root, product), `const home = '${LINUX}/actual';\n`);
      expect(gate([])).toBe(1);
      expect(gate(['--changed-files', ...files, product])).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('baseline round-trips', () => {
    const m = new Map([['src/a.ts', 2], ['scripts/b.sh', 1]]);
    expect(readHostPathBaseline(renderHostPathBaseline(m))).toEqual(m);
  });
});
