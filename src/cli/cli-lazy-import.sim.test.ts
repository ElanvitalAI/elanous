import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { withCliStdinFifo } from '../ux-sim/cli-stdin-fifo.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { helpCacheDir, helpCacheKey, readHelpCache, writeHelpCache } from './help-cache.js';
import { knownGithubCaller } from '../../test/known-github-caller.js';

knownGithubCaller();

/**
 * CLI-LAZY-IMPORT scene — the non-TUI light lane (graphs/policies/cli-lazy-import.yaml).
 * Each hot command runs through the real entry (bin/elanous.mjs) in an isolated universe; a Bun.plugin onLoad hook
 * records every src/ module actually loaded. The guard is an explicit forbidden list (with reasons) plus a declared
 * per-command budget — not a ratchet. Root help is served from the help cache on the second run, and a stale or
 * foreign cache file is never served.
 */
const repo = resolve(import.meta.dir, '../..');
const entry = join(repo, 'bin/elanous.mjs');
const root = mkdtempSync(join(tmpdir(), 'cli-lazy-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Forbidden { path?: string; prefix?: string; why: string }
interface HotCommand { args: string[]; budget: number; cached?: boolean; stdin?: string; env?: Record<string, string> }
const policy = parse(readFileSync(join(repo, 'graphs/policies/cli-lazy-import.yaml'), 'utf8')) as { forbidden: Forbidden[]; commands: HotCommand[] };

// The gate's own isolation markers would change the routes under test.
const { ELANOUS_CONFIG_DIR: _c, ELANOUS_FAST_ROUTER: _f, ELANOUS_TEST_FLAG_AUDIT: _a, ELANOUS_STATE_DIR: _s, ...baseEnv } = process.env;
function universe(name: string): NodeJS.ProcessEnv {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  return { ...baseEnv, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), ELANOUS_STATE_DIR: join(home, 'state'), ELANOUS_TRACK: 'CLI-LAZY-PROBE', NO_COLOR: '1' };
}

async function run(args: string[], env: NodeJS.ProcessEnv, preload: string[] = [], stdinText?: string): Promise<{ status: number; stdout: string; stderr: string; modules: string[] }> {
  const dir = mkdtempSync(join(root, 'run-'));
  const out = join(dir, 'modules.json');
  const wrapper = join(dir, 'entry.mjs');
  writeFileSync(wrapper, `import { readFileSync, writeFileSync } from 'node:fs';\n`
    + `const seen = [];\n`
    + `Bun.plugin({ name: 'count-src', setup(build) { build.onLoad({ filter: /[\\\\/]src[\\\\/].*\\.tsx?$/ }, (a) => { seen.push(a.path); return { contents: readFileSync(a.path, 'utf8'), loader: a.path.endsWith('x') ? 'tsx' : 'ts' }; }); } });\n`
    + `process.on('exit', () => writeFileSync(${JSON.stringify(out)}, JSON.stringify(seen)));\n`
    + `for (const path of ${JSON.stringify(preload)}) await import(path);\n`
    + `process.argv = [process.argv[0], ${JSON.stringify(entry)}, ...process.argv.slice(2)];\n`
    + `await import(${JSON.stringify(entry)});\n`);
  const invoke = (stdinFile?: string) => simCli(args, {
    mode: 'spawn', entrypoint: wrapper, injectTestFlag: false, cwd: repo, timeoutMs: 90_000,
    stdinFile, stateRoot: env.ELANOUS_STATE_DIR!, env: { ...env, ELANOUS_STATE_DIR: undefined },
    allowPaths: [[], ['work'], ['release', 'checklist'], ['side', 'ls'], ['git'], ['loop', 'agent'], ['loop', 'body'], ['hq', 'fence'], ['fed'], ['usage'], ['job'], ['bus'], ['self', 'utterance'], ['world', 'facts'], ['mission', 'status'], ['brain', 'status'], ['msg', 'thread'], ['cli', 'kpi']],
  });
  const r = stdinText === undefined ? await invoke() : await withCliStdinFifo(join(dir, 'stdin'), stdinText, invoke);
  let modules: string[] = [];
  try { modules = JSON.parse(readFileSync(out, 'utf8')) as string[]; } catch { /* the guard below reports an empty list */ }
  return { status: r.exitCode, stdout: r.stdout, stderr: r.stderr, modules: modules.map((p) => p.slice(repo.length + 1)) };
}

function forbiddenHits(modules: string[]): string[] {
  return modules.flatMap((m) => policy.forbidden
    .filter((f) => (f.path !== undefined && m === f.path) || (f.prefix !== undefined && m.startsWith(f.prefix)))
    .map((f) => `${m} — ${f.why}`));
}

describe('CLI-LAZY-IMPORT · hot commands stay on the light lane', () => {
  test('the policy declares reasons and budgets', () => {
    expect(policy.forbidden.length).toBeGreaterThan(10);
    for (const f of policy.forbidden) expect({ f, ok: Boolean((f.path ?? f.prefix) && f.why) }).toEqual({ f, ok: true });
    for (const c of policy.commands) expect(c.budget).toBeGreaterThan(0);
  });

  for (const command of policy.commands) {
    test(`${command.args.join(' ')} — no forbidden module · ≤ ${command.budget} src modules`, async () => {
      const env = { ...universe(`u-${command.args.slice(0, 3).join('-').replace(/[^a-z0-9]+/gi, '_')}`), ...command.env };
      let r = await run(command.args, env, [], command.stdin);
      if (command.cached) {
        // First run fills the cache through the full tree; the second run is the one users repeat.
        expect(r.modules).toContain('src/index.ts');
        const first = r.stdout;
        r = await run(command.args, env, [], command.stdin);
        expect(r.stdout).toBe(first);
      }
      console.log(`[cli-lazy] ${command.args.join(' ')} → rc ${r.status} · src modules ${r.modules.length}`);
      if (command.stdin) {
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/utterance [a-f0-9]+ 기록/);
      }
      expect(r.modules.length).toBeGreaterThan(0);
      expect(r.stderr).not.toContain('unknown command');
      expect(r.stderr).not.toContain('Cannot find module');
      expect({ args: command.args, forbidden: forbiddenHits(r.modules) }).toEqual({ args: command.args, forbidden: [] });
      expect({ args: command.args, over: r.modules.length > command.budget ? r.modules.length : 0 }).toEqual({ args: command.args, over: 0 });
    }, 120_000);
  }

  test('the guard sees a forced heavy import (detector is live)', async () => {
    const forced = await run(['work', '--help'], universe('forced'), [join(repo, 'src/hq/promote.ts')]);
    expect(forbiddenHits(forced.modules).some((hit) => hit.startsWith('src/hq/promote.ts'))).toBe(true);
    expect(forbiddenHits(forced.modules).some((hit) => hit.startsWith('src/graph-runner/runner.ts'))).toBe(true);
  }, 120_000);
});

describe('CLI-LAZY-IMPORT · help cache invalidation', () => {
  function fakePackage(): string {
    const pkg = mkdtempSync(join(root, 'pkg-'));
    mkdirSync(join(pkg, 'bin'));
    mkdirSync(join(pkg, 'src/cli'), { recursive: true });
    mkdirSync(join(pkg, '.git'));
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '0.4.5' }));
    writeFileSync(join(pkg, 'bin/elanous.mjs'), '// entry\n');
    writeFileSync(join(pkg, 'src/index.ts'), 'export {};\n');
    writeFileSync(join(pkg, 'src/cli/work-cli.ts'), "export const help = 'a';\n");
    writeFileSync(join(pkg, '.git/HEAD'), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n');
    return pkg;
  }
  const shape = { args: ['--help'], env: { LANG: 'C' }, stdout: { isTTY: false } } as const;

  test('every code or output-shape change is a miss; the same inputs hit', () => {
    const pkg = fakePackage();
    const state = mkdtempSync(join(root, 'state-'));
    const key = helpCacheKey({ packageRoot: pkg, ...shape });
    writeHelpCache(state, key, 'HELP v1\n');
    expect(readHelpCache(state, helpCacheKey({ packageRoot: pkg, ...shape }))).toBe('HELP v1\n');

    const later = new Date(Date.now() + 5_000);
    utimesSync(join(pkg, 'src/cli/work-cli.ts'), later, later); // an uncommitted registrar edit
    const afterEdit = helpCacheKey({ packageRoot: pkg, ...shape });
    expect(afterEdit).not.toBe(key);
    expect(readHelpCache(state, afterEdit)).toBeUndefined();

    writeFileSync(join(pkg, '.git/HEAD'), 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'); // a pull / checkout
    const afterPull = helpCacheKey({ packageRoot: pkg, ...shape });
    expect(afterPull).not.toBe(afterEdit);

    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '0.4.6' })); // a reinstall
    expect(helpCacheKey({ packageRoot: pkg, ...shape })).not.toBe(afterPull);

    writeFileSync(join(pkg, 'src/cli/new-cli.ts'), 'export {};\n'); // a new registrar file
    const withNew = helpCacheKey({ packageRoot: pkg, ...shape });
    expect(helpCacheKey({ packageRoot: pkg, ...shape, stdout: { isTTY: true, columns: 120 } })).not.toBe(withNew);
    expect(helpCacheKey({ packageRoot: pkg, ...shape, args: ['--help-all'] })).not.toBe(withNew);
  });

  test('a file whose key line does not match is never served (corrupt / foreign)', () => {
    const pkg = fakePackage();
    const state = mkdtempSync(join(root, 'state-'));
    const key = helpCacheKey({ packageRoot: pkg, ...shape });
    mkdirSync(helpCacheDir(state), { recursive: true });
    writeFileSync(join(helpCacheDir(state), `${key}.txt`), '#elanous-help-cache 0000\nSTALE HELP\n');
    expect(readHelpCache(state, key)).toBeUndefined();
    writeFileSync(join(helpCacheDir(state), `${key}.txt`), 'garbage');
    expect(readHelpCache(state, key)).toBeUndefined();
  });

  test('scene: a stale cache file left by older code is not printed by the real entry', async () => {
    const env = universe('stale-help');
    const stateRoot = env.ELANOUS_STATE_DIR!;
    // An older build wrote its help under its own key — and someone even dropped a mismatched file under every name.
    mkdirSync(helpCacheDir(stateRoot), { recursive: true });
    writeFileSync(join(helpCacheDir(stateRoot), 'deadbeefdeadbeefdeadbeefdeadbeef.txt'), '#elanous-help-cache deadbeefdeadbeefdeadbeefdeadbeef\nSTALE HELP\n');
    const r = await run(['--help'], env);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('STALE HELP');
    expect(r.stdout).toContain('Usage: elanous');
    expect(r.modules).toContain('src/index.ts'); // a miss rebuilt it from the real tree
    const files = readdirSync(helpCacheDir(stateRoot)).filter((f) => f.endsWith('.txt'));
    expect(files.length).toBe(2); // the fresh key was written beside the stale one
  }, 120_000);
});
