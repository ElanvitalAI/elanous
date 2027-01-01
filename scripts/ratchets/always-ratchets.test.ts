import { afterEach, describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  ALWAYS_RATCHETS_POLICY_PATH,
  loadAlwaysRatchetPatterns,
  parseAlwaysRatchetsPolicy,
  resolveAlwaysRatchetTests,
  loadRatchetPerTestTimeoutMs,
  runAlwaysRatchetsCli,
} from './always-ratchets.js';

const REPO = resolve(import.meta.dir, '../..');
const TOOLS_DIR = join(REPO, 'seat-state', 'RES', 'tools');
const PREGATE_PY = join(TOOLS_DIR, 'pregate.py');
const ENQUEUE_REMOTE_SH = join(REPO, 'seat-state', 'OP', 'tools', 'enqueue-ratchet-remote.sh');

const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeFixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'always-ratchets-'));
  tempRoots.push(root);
  // pregate.py asks the checkout's own resolver (no Python copy) — every fixture carries it, like a real checkout.
  files = { 'scripts/ratchets/always-ratchets.ts': readFileSync(join(REPO, 'scripts/ratchets/always-ratchets.ts'), 'utf8'), ...files };
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
  return root;
}

function resolveWithPregatePython(repoRoot: string): string[] {
  const py = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location('p', ${JSON.stringify(PREGATE_PY)})`,
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'print(json.dumps(mod.resolve_always_ratchet_tests(sys.argv[1])))',
  ].join('\n');
  const res = spawnSync('python3', ['-c', py, repoRoot], { encoding: 'utf8', timeout: 60_000 }); // Source: #41245 30s python3 startup cap + the bun resolver call pregate.py now makes (12-17 PREGATE-LIGHT-RATCHET-PARITY).
  expect(res.status, `python3 stderr: ${res.stderr}`).toBe(0);
  return JSON.parse(res.stdout.trim()) as string[];
}

test('test preload removes an inherited production capsule dispatch marker', () => {
  const root = makeFixture({ 'marker.test.ts': "import { expect, test } from 'bun:test'; test('marker', () => expect(process.env.ELANOUS_CAPSULE_PROD_DISPATCH).toBeUndefined());\n" });
  const result = spawnSync('bun', ['test', '--preload', join(REPO, 'test/preload-isolation.ts'), join(root, 'marker.test.ts')], {
    cwd: root, env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: '1' }, encoding: 'utf8', timeout: 30_000,
  });
  expect(result.status, result.stderr).toBe(0);
});

describe('PREGATE-LIGHT-RATCHET-PARITY — single always-ratchets definition', () => {
  test('canonical policy resolves every required ratchet and matches pregate.py 1:1', () => {
    const patterns = loadAlwaysRatchetPatterns(REPO);
    expect(patterns).toEqual([
      'test/rules-contract.test.ts',
      'scripts/ci-isolation-hardcode-gate.test.ts',
      'src/self-implement/l8-merge-queue.test.ts',
      'scripts/ratchets/*.test.ts',
      'src/instance/*ratchet*.test.ts',
      'src/self-implement/graph-engine-map.test.ts',
      'src/self-implement/elanous-tui-spawn-identity.test.ts',
      'apps/pwa/src/components/shell/sidebar-nav-items.test.ts',
      'apps/desktop/test/electron-builder-studio-mcp.test.ts',
      'src/kit/union-spec/union-spec-ratchet.test.ts',
      'src/cli-command-tree.test.ts',
    ]);

    const tsResolved = resolveAlwaysRatchetTests(REPO);
    expect(tsResolved).toContain('test/rules-contract.test.ts');
    expect(tsResolved).toContain('scripts/ci-isolation-hardcode-gate.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/policy-constants.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/resource-facts-literals.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/gh-door-spawn.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/no-shadow-stage.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/plugin-first-supervisor.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/setinterval-hidden-sched.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/test-interference-patterns.test.ts');
    expect(tsResolved).toContain('scripts/ratchets/always-ratchets.test.ts');
    expect(tsResolved).toContain('src/self-implement/l8-merge-queue.test.ts');
    expect(tsResolved).toContain('src/instance/state-dir-provenance-ratchet.test.ts');
    expect(tsResolved).toContain('src/self-implement/graph-engine-map.test.ts');
    expect(tsResolved).toContain('src/self-implement/elanous-tui-spawn-identity.test.ts');
    expect(tsResolved).toContain('apps/pwa/src/components/shell/sidebar-nav-items.test.ts');
    expect(tsResolved).toContain('apps/desktop/test/electron-builder-studio-mcp.test.ts');

    const pyResolved = resolveWithPregatePython(REPO);
    expect(pyResolved).toEqual(tsResolved);
  });

  test('mutating graphs/policies/always-ratchets.yaml updates both TS CLI and pregate.py identically', () => {
    const root = makeFixture({
      'test/rules-contract.test.ts': 'export {};\n',
      'scripts/ratchets/alpha.test.ts': 'export {};\n',
      'scripts/ratchets/beta.test.ts': 'export {};\n',
      'scripts/ratchets/not-a-test.ts': 'export {};\n',
      [ALWAYS_RATCHETS_POLICY_PATH]: [
        'schema: 1',
        'tests:',
        '  - test/rules-contract.test.ts',
        '  - scripts/ratchets/*.test.ts',
        '',
      ].join('\n'),
    });

    const cliOut: string[] = [];
    const cliErr: string[] = [];
    expect(runAlwaysRatchetsCli(['--list'], root, { log: (l) => cliOut.push(l), error: (l) => cliErr.push(l) })).toBe(0);
    expect(cliErr).toEqual([]);
    const expected = ['test/rules-contract.test.ts', 'scripts/ratchets/alpha.test.ts', 'scripts/ratchets/beta.test.ts'];
    expect(cliOut).toEqual(expected);
    expect(resolveWithPregatePython(root)).toEqual(expected);

    // Add a new ratchet file under the existing glob and verify both pick it up immediately.
    writeFileSync(join(root, 'scripts/ratchets/gamma.test.ts'), 'export {};\n');
    const updatedExpected = [...expected, 'scripts/ratchets/gamma.test.ts'];
    expect(resolveAlwaysRatchetTests(root)).toEqual(updatedExpected);
    expect(resolveWithPregatePython(root)).toEqual(updatedExpected);
  });

  test('fails closed on invalid policy, unmatched pattern, traversal, and symlinks', () => {
    expect(() => parseAlwaysRatchetsPolicy('schema: 2\ntests:\n  - test/a.test.ts\n')).toThrow('ALWAYS_RATCHETS_POLICY_INVALID');
    expect(() => parseAlwaysRatchetsPolicy('schema: 1\ntests:\n')).toThrow('ALWAYS_RATCHETS_POLICY_INVALID');
    expect(() => parseAlwaysRatchetsPolicy('schema: 1\ntests:\n  - ../escape.test.ts\n')).toThrow('ALWAYS_RATCHETS_POLICY_INVALID');
    expect(() => parseAlwaysRatchetsPolicy('schema: 1\ntests:\n  - scripts/**/*.test.ts\n')).toThrow('ALWAYS_RATCHETS_POLICY_INVALID');

    const root = makeFixture({
      'outside.test.ts': 'export {};\n',
      [ALWAYS_RATCHETS_POLICY_PATH]: 'schema: 1\ntests:\n  - scripts/ratchets/*.test.ts\n',
    });
    expect(() => resolveAlwaysRatchetTests(root)).toThrow('ALWAYS_RATCHET_PATTERN_UNMATCHED');
    mkdirSync(join(root, 'scripts/ratchets'), { recursive: true });
    symlinkSync(join(root, 'outside.test.ts'), join(root, 'scripts/ratchets/link.test.ts'));
    expect(() => resolveAlwaysRatchetTests(root)).toThrow('ALWAYS_RATCHET_PATTERN_UNMATCHED');
  });

  test('both pregate.py and enqueue-ratchet-remote.sh consume the shared definition and pass syntax/unit tests', () => {
    const pregateSrc = readFileSync(PREGATE_PY, 'utf8');
    expect(pregateSrc).toContain("ALWAYS_RATCHETS_POLICY_PATH = 'graphs/policies/always-ratchets.yaml'");
    expect(pregateSrc).toContain('run_always_ratchets_stage(run, binding, work, rules_env, receipt)');
    expect(pregateSrc).toContain("ALWAYS_RATCHETS_RESOLVER = 'scripts/ratchets/always-ratchets.ts'");
    expect(pregateSrc).not.toContain('DEFAULT_ALWAYS_RATCHET_PATTERNS'); // no second copy of the list (12-17 drift)

    const remoteSrc = readFileSync(ENQUEUE_REMOTE_SH, 'utf8');
    expect(remoteSrc).toContain('graphs/policies/always-ratchets.yaml');
    expect(remoteSrc).toContain('bun scripts/ratchets/always-ratchets.ts --list');
    expect(remoteSrc).toContain('bun run test:deterministic "--timeout=$RATCHET_TIMEOUT_MS" "${RATCHET_FILES[@]}"');
    expect(remoteSrc).toContain('bun scripts/ratchets/always-ratchets.ts --per-test-timeout-ms');
    expect(remoteSrc).not.toContain('RATCHET_FILES=(test/'); // no built-in fallback list

    const bashCheck = spawnSync('bash', ['-n', ENQUEUE_REMOTE_SH], { encoding: 'utf8', timeout: 30_000 }); // Source: #41245 30s subprocess cap for bash -n on loaded remote gate hosts.
    expect(bashCheck.status, `bash -n stderr: ${bashCheck.stderr}`).toBe(0);

    const pyUnit = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', TOOLS_DIR, '-p', 'test_pregate_always_ratchets.py'], {
      encoding: 'utf8',
      timeout: 50_000, // Source: #41245 30s cap + 12-17 entry-point scenes (real pregate stage + real enqueue-ratchet-remote.sh · 6s on HQ) · under the 60s per_test ceiling.
    });
    expect(pyUnit.status, `pyUnit stderr: ${pyUnit.stderr}`).toBe(0);
  });

  test('per-test timeout: both runners read pregate-light.yaml ratchet.per_test_timeout_sec through the same CLI', () => {
    expect(loadRatchetPerTestTimeoutMs(REPO)).toBeGreaterThanOrEqual(5_000);
    const out: string[] = [];
    expect(runAlwaysRatchetsCli(['--per-test-timeout-ms'], REPO, { log: (l) => out.push(l), error: () => {} })).toBe(0);
    expect(out).toEqual([String(loadRatchetPerTestTimeoutMs(REPO))]);
    const root = makeFixture({ 'graphs/policies/pregate-light.yaml': 'schema: 1\nratchet:\n  timeout_sec: 300\n  per_test_timeout_sec: 42 # c\n' });
    expect(loadRatchetPerTestTimeoutMs(root)).toBe(42_000);
    const bad = makeFixture({ 'graphs/policies/pregate-light.yaml': 'schema: 1\nother:\n  per_test_timeout_sec: 42\n' });
    expect(() => loadRatchetPerTestTimeoutMs(bad)).toThrow('ALWAYS_RATCHETS_POLICY_INVALID');
    expect(() => loadRatchetPerTestTimeoutMs(makeFixture({}))).toThrow('ALWAYS_RATCHETS_POLICY_MISSING');
  });
});
