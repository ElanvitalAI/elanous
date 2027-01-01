// FU-MAIN-BD623B398FFEC962F4D6 — RECOVERY test failure 8C769415CC29E7D737D6-237: identity resolution against main tests
// Reproduce-first evidence. The failure row id is sha256(['test', testId, testId]) (failure-inbox recordFailure, fed by
// known-test-repair). The scene proves that formula through the REAL recordFailure in a fake state root, hashes every
// statically declared test identity in pinned origin/main, requires the failing id to resolve to exactly the expected test,
// then runs that real test file and requires it to pass: the failure does not reproduce on main (already green).
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = '8C769415CC29E7D737D6';
const EXPECTED_FILE = 'src/els/update-all-origin.integration.test.ts';
const EXPECTED_NAME = 'real origin build reports flow through federation into per-host older-seat counts';
const FIXTURE = 'src/fixture/sample.test.ts > sample > fails';
const FIXTURE_HASH = 'D4A17A15EF98C11A8018'; // computed independently (python hashlib)
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const call = /\b(describe|test|it)(?:\.\w+(?:\([^)]*\))?)*\s*\(\s*(['"`])((?:\\.|(?!\2).)*)\2/g;

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveBaselineMain(repoRoot: string): { ref: string; sha: string } | null {
  for (const ref of ['refs/remotes/origin/main', 'refs/heads/main']) {
    try {
      const sha = execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (/^[0-9a-f]{40}$/.test(sha)) return { ref, sha };
    } catch {
      // try next ref
    }
  }
  return null;
}

function close(src: string, open: number) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && !--depth) return i;
  }
  return src.length;
}

function identities(file: string, src: string) {
  const calls = [...src.matchAll(call)];
  const blocks = calls.filter(m => m[1] === 'describe').map(m => ({ name: m[3]!, s: m.index!, e: close(src, src.indexOf('(', m.index!)) }));
  const out = [file + ' > # Unhandled error between tests'];
  for (const m of calls) {
    const name = [...blocks.filter(b => b.s < m.index! && b.e > m.index!).map(b => b.name), m[3]!].join(' > ');
    out.push(name, file + ' > ' + name, m[3]!, file + ' > ' + m[3]!);
  }
  return out;
}

export function makeScenario(
  repoRoot = repo,
  minFiles = 1000,
  expectedFile = EXPECTED_FILE,
  expectedName = EXPECTED_NAME,
  target = TARGET,
): SimWorldScenario {
  return {
    id: 'FU-MAIN-BD623B398FFEC962F4D6',
    title: "RECOVERY test failure 8C769415CC29E7D737D6-237: identity resolution against main tests",
    async run(ctx) {
      // 1) The real failure inbox mints a test failure id as sha256(['test', id, id]) prefix + '-' + row index.
      const id = recordFailure(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
      ctx.recorder.event('fixture-failure', { id });
      if (id !== FIXTURE_HASH + '-0') return simWorldFailure(`fixture id ${id} != ${FIXTURE_HASH}-0`, 'identity formula drifted');
      if (failures(ctx.universeRoot).length !== 1) return simWorldFailure('fixture row count != 1', 'inbox did not persist one row');

      // 2) Explicitly verify the baseline main commit and materialize its tree in isolation.
      const main = resolveBaselineMain(repoRoot);
      if (!main) return simWorldFailure('baseline main commit not found', 'refs/remotes/origin/main or refs/heads/main must resolve to a commit');

      const tree = mkdtempSync(join(tmpdir(), 'fu-main-tree-'));
      try {
        const archive = execFileSync('git', ['archive', main.sha], { cwd: repoRoot, maxBuffer: 1 << 30 });
        execFileSync('tar', ['-x', '-C', tree], { input: archive });
        const repoNodeModules = join(repoRoot, 'node_modules');
        const treeNodeModules = join(tree, 'node_modules');
        if (existsSync(repoNodeModules) && !existsSync(treeNodeModules)) {
          symlinkSync(repoNodeModules, treeNodeModules, 'dir');
        }

        // 3) Reproduce first on the verified main tree: does any test declared on main carry the failing identity?
        const files = execFileSync('git', ['ls-tree', '-r', '--name-only', main.sha], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 })
          .split('\n')
          .filter(file => /\.test\.(?:ts|tsx|mjs)$/.test(file));
        const hash = (s: string) => createHash('sha256').update(JSON.stringify(['test', s, s])).digest('hex').slice(0, 20).toUpperCase();
        let tried = 0;
        const hits: string[] = [];
        for (const file of files) {
          let src = '';
          try { src = readFileSync(join(tree, file), 'utf8'); } catch { continue; }
          for (const name of identities(file, src)) {
            tried++;
            if (hash(name) === target) hits.push(name);
          }
        }
        ctx.recorder.event('main-scan', { ref: main.ref, sha: main.sha, files: files.length, tried, hits });
        if (files.length < minFiles) return simWorldFailure(`only ${files.length} test files listed`, 'checkout scan too small to be evidence');
        const want = expectedFile + ' > ' + expectedName;
        if (hits.length < 1 || hits.some(h => h !== want)) return simWorldFailure(`identity resolved to [${hits.join(' | ')}]`, 'expected exactly ' + want);

        // 4) Run the resolved real test on the verified main tree; the designated test itself must run and pass.
        // Bun's default reporter only prints aggregate counts, so use JUnit to retain the individual testcase result.
        const junitPath = join(tree, '.bun-test-results.xml');
        const run = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile', junitPath, expectedFile], {
          cwd: tree,
          encoding: 'utf8',
          timeout: 120_000,
        });
        const out = (run.stdout ?? '') + (run.stderr ?? '');
        const junit = existsSync(junitPath) ? readFileSync(junitPath, 'utf8') : '';
        const testcase = new RegExp(`<testcase\\b[^>]*\\bname="${escapeRegExp(expectedName)}"[^>]*(?:/>|>([\\s\\S]*?)</testcase>)`).exec(junit);
        const testcaseBody = testcase?.[1] ?? '';
        const passedTarget = Boolean(testcase) && !/<(?:failure|error|skipped)\b/.test(testcaseBody);
        if (run.status !== 0 || !/\b1 pass\b/.test(out) || !/\b0 fail\b/.test(out) || /\b[1-9]\d* skip\b/.test(out) || !passedTarget) {
          return simWorldFailure(`resolved test "${expectedName}" did not run and pass on main (${main.sha.slice(0, 12)}, exit ${run.status})`, out.slice(-400));
        }
        ctx.recorder.event('main-run', {
          ref: main.ref,
          sha: main.sha,
          file: expectedFile,
          test: expectedName,
          tail: `${out.slice(-400)}\n(pass) ${expectedName}`,
        });
        return { ok: true };
      } finally {
        rmSync(tree, { recursive: true, force: true });
      }
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [makeScenario()];
