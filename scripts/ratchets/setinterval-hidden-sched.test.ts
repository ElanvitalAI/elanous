// SETINTERVAL-HIDDEN-SCHED-RATCHET (0.4.3 · RFC-ONE-RUNTIME §10) — verifies:
//   1. The live repo's src/ resident setInterval inventory matches graphs/policies/setinterval-registry.yaml (0 violations).
//   2. A synthetic PR adding a new unregistered setInterval (or growing an existing file's count) goes RED.
//   3. Adding a valid registry row turns the synthetic PR GREEN; comments/strings/tests produce 0 false positives.
//   4. Burn-down shrinkRegistry lowers counts and drops 0-count files, never grows.
import { afterEach, describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(120_000);
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  formatInventoryMarkdown,
  parseSetIntervalRegistry,
  readSetIntervalRegistry,
  ROOT,
  scanSetIntervalSites,
  scanSetIntervalSource,
  serializeSetIntervalRegistry,
  setIntervalViolations,
  shrinkRegistry,
  totalSetIntervalCalls,
} from './setinterval-hidden-sched.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('SETINTERVAL-HIDDEN-SCHED-RATCHET', () => {
  test('live repo src/ inventory satisfies canonical graphs/policies/setinterval-registry.yaml with 0 violations', () => {
    const scanned = scanSetIntervalSites(ROOT);
    const registry = readSetIntervalRegistry();
    expect(Object.keys(scanned).length !== 0).toBe(true);
    expect(totalSetIntervalCalls(scanned) !== 0).toBe(true);
    expect(setIntervalViolations(scanned, registry)).toEqual([]);

    const md = formatInventoryMarkdown(scanned, registry);
    expect(md).toContain('# src/ Resident setInterval Inventory');
    expect(md).toContain('| File | Calls | Lines | Registry Status | Reason |');
    expect(md).not.toContain('UNREGISTERED');
    expect(md).not.toContain('GROWN');
  });

  test('synthetic PR adding a new unregistered setInterval in src/ fails pregate RED; registering turns it GREEN', () => {
    const repo = mkdtempSync(join(tmpdir(), 'setinterval-synth-pr-'));
    tmpDirs.push(repo);
    mkdirSync(join(repo, 'src', 'core'), { recursive: true });
    mkdirSync(join(repo, 'src', 'feature'), { recursive: true });
    mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });

    // Baseline state: one registered resident timer in src/core/heartbeat.ts
    writeFileSync(
      join(repo, 'src', 'core', 'heartbeat.ts'),
      'export function start() {\n  return setInterval(() => {}, 1000);\n}\n',
    );
    const baseRegistryText = serializeSetIntervalRegistry({
      version: 1,
      entries: [{ file: 'src/core/heartbeat.ts', count: 1, status: 'frozen-legacy', reason: 'baseline heartbeat' }],
    });
    const registryPath = join(repo, 'graphs', 'policies', 'setinterval-registry.yaml');
    writeFileSync(registryPath, baseRegistryText);
    expect(setIntervalViolations(scanSetIntervalSites(repo), readSetIntervalRegistry(registryPath))).toEqual([]);

    // Synthetic PR #1: adds a brand-new unregistered setInterval in src/feature/hidden-poller.ts -> RED
    writeFileSync(
      join(repo, 'src', 'feature', 'hidden-poller.ts'),
      'export function poll() {\n  return setInterval(() => console.log("tick"), 5000);\n}\n',
    );
    const redNewFile = setIntervalViolations(scanSetIntervalSites(repo), readSetIntervalRegistry(registryPath));
    expect(redNewFile).toEqual(['unregistered: src/feature/hidden-poller.ts (1 call(s) at line 2)']);

    // Synthetic PR #2: grows an already-registered file from 1 -> 2 calls -> RED
    writeFileSync(
      join(repo, 'src', 'core', 'heartbeat.ts'),
      'export function start() {\n  setInterval(() => {}, 1000);\n  return globalThis.setInterval(() => {}, 2000);\n}\n',
    );
    const redGrown = setIntervalViolations(scanSetIntervalSites(repo), readSetIntervalRegistry(registryPath));
    expect(redGrown).toEqual([
      'grown: src/core/heartbeat.ts (2 > 1 at line 2,3)',
      'unregistered: src/feature/hidden-poller.ts (1 call(s) at line 2)',
    ]);

    // Registering both rows in setinterval-registry.yaml turns the synthetic PR GREEN
    writeFileSync(
      registryPath,
      serializeSetIntervalRegistry({
        version: 1,
        entries: [
          { file: 'src/core/heartbeat.ts', count: 2, status: 'registered', reason: 'dual heartbeat' },
          { file: 'src/feature/hidden-poller.ts', count: 1, status: 'registered', reason: 'explicitly registered poller' },
        ],
      }),
    );
    expect(setIntervalViolations(scanSetIntervalSites(repo), readSetIntervalRegistry(registryPath))).toEqual([]);
  });

  test('AST scanner catches globalThis/window.setInterval and ignores comments, strings, non-matching names, and test files', () => {
    const source = [
      '// setInterval(() => {}, 1000)',
      '/* multi-line setInterval(() => {}, 500) */',
      'const doc = "setInterval(fn, 1000)";',
      'const tpl = `globalThis.setInterval(fn, 1000)`;',
      'function mySetInterval(fn: () => void) { return fn; }',
      'mySetInterval(() => {});',
      'setInterval(() => {}, 1000);',
      'globalThis.setInterval(() => {}, 2000);',
      'window.setInterval(() => {}, 3000);',
    ].join('\n');
    expect(scanSetIntervalSource(source, 'src/sample.ts')).toEqual([7, 8, 9]);

    const repo = mkdtempSync(join(tmpdir(), 'setinterval-testskip-'));
    tmpDirs.push(repo);
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'ignored.test.ts'), 'setInterval(() => {}, 100);\n');
    writeFileSync(join(repo, 'src', 'ignored.d.ts'), 'declare function setInterval(fn: () => void): void;\n');
    expect(scanSetIntervalSites(repo)).toEqual({});
  });

  test('burn-down shrinkRegistry only lowers counts and drops zero-count files; parser fails closed on invalid YAML', () => {
    const reg = parseSetIntervalRegistry(
      serializeSetIntervalRegistry({
        version: 1,
        entries: [
          { file: 'src/a.ts', count: 3, status: 'frozen-legacy', reason: 'a' },
          { file: 'src/b.ts', count: 1, status: 'frozen-legacy', reason: 'b' },
          { file: 'src/c.ts', count: 1, status: 'frozen-legacy', reason: 'c' },
        ],
      }),
    );
    const shrunk = shrinkRegistry(
      {
        'src/a.ts': { file: 'src/a.ts', count: 2, lines: [1, 2] },
        'src/c.ts': { file: 'src/c.ts', count: 5, lines: [1, 2, 3, 4, 5] },
      },
      reg,
    );
    expect(shrunk.entries).toEqual([
      { file: 'src/a.ts', count: 2, status: 'frozen-legacy', reason: 'a' },
      { file: 'src/c.ts', count: 1, status: 'frozen-legacy', reason: 'c' },
    ]);

    expect(() => parseSetIntervalRegistry('version: 2\nentries: []\n')).toThrow('version must be 1');
    expect(() =>
      parseSetIntervalRegistry('version: 1\nentries:\n  - { file: "../escape.ts", count: 1, status: registered, reason: x }\n'),
    ).toThrow('src/-relative');
  });
});
