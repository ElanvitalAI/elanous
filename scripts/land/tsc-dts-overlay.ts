// TSC-RADIUS .d.ts overlay plumbing — shared by the land preflight (scripts/land/tsc-radius.ts check) and the pregate changed-tsc gate
// (scripts/ci-typecheck-changed.ts). Decisions are pure in src/kit/tsc-radius/dts.ts; numbers in graphs/policies/tsc-radius.yaml `dts:`.
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { compilerCrashed, type Compiler, type TscRadiusPolicy } from '../../src/kit/tsc-radius/index.js';
import { chooseDtsSource, dtsToPrune, type DtsCache } from '../../src/kit/tsc-radius/dts.js';
import { expandHome, pidAlive, withTscSlot } from '../../src/kit/tsc-radius/live.js';

export type Judge = { compiler: Compiler; script: string };

export function git(cwd: string, args: string[]): string {
  const env = { ...process.env }; delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_COMMON_DIR;
  return execFileSync('git', args, { cwd, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

export const compilerLabel = (c: Compiler) => (c.name === 'tsgo' ? `tsgo-${c.version}` : 'tsc');

// ── .d.ts overlay plumbing (TSC-RADIUS · src/kit/tsc-radius/dts.ts decides · numbers = YAML `dts:`) ─────────────────────────────

export type Dts = { dir: string; main: string; kind: 'hit' | 'reuse' | 'emit'; extraRoots: string[]; ms: number };
const DEP_OR_CONFIG = /(^|\/)(package\.json|bun\.lockb?|tsconfig[^/]*\.json|bunfig\.toml)$|\.d\.ts$|^types\//;

function countFiles(dir: string): number {
  let n = 0;
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else n++; } };
  walk(dir);
  return n;
}
function validDtsCaches(root: string): DtsCache[] {
  if (!existsSync(root)) return [];
  const now = Date.now();
  const out: DtsCache[] = [];
  for (const name of readdirSync(root)) {
    const m = /^([0-9a-f]{40})\.ok$/.exec(name);
    if (!m) continue;
    try {
      const ok = JSON.parse(readFileSync(join(root, name), 'utf8')) as { label?: string; files?: number };
      if (typeof ok.label === 'string' && typeof ok.files === 'number' && existsSync(join(root, m[1]!))) out.push({ main: m[1]!, label: ok.label, ageMs: now - statSync(join(root, name)).mtimeMs });
    } catch { /* unreadable .ok = no cache */ }
  }
  return out;
}

/** The declaration cache for `main` (hit · reuse of an ancestor · single-flight emit). null = no overlay this run (logged). */
export function ensureDts(main: string, tree: string, src: string, judge: Judge, policy: TscRadiusPolicy, say: (l: string) => void): Dts | null {
  const t0 = Date.now();
  const root = expandHome(policy.dts.dir);
  mkdirSync(root, { recursive: true });
  const label = compilerLabel(judge.compiler);
  const landTs = (p: string) => policy.radius.landRootPrefixes.some((x) => p.startsWith(x)) && /\.tsx?$/.test(p) && !p.endsWith('.d.ts');
  const ancestry = (cand: string) => {
    try {
      if (spawnSync('git', ['-C', tree, 'merge-base', '--is-ancestor', cand, main]).status !== 0) return { commitsBehind: null, changedLandTs: [], depChanged: false };
      const behind = Number(git(tree, ['rev-list', '--count', `${cand}..${main}`]).trim());
      const changed = git(tree, ['diff', '--name-only', '--no-renames', cand, main]).split('\n').filter(Boolean);
      return { commitsBehind: behind, changedLandTs: changed.filter((p) => landTs(p) && existsSync(join(tree, p))), depChanged: changed.some((p) => DEP_OR_CONFIG.test(p)) };
    } catch { return { commitsBehind: null, changedLandTs: [], depChanged: false }; }
  };
  type Resolved = { kind: 'hit' | 'reuse' | 'emit'; main: string; extraRoots: string[] };
  const choose = (): Resolved | null => { const c = chooseDtsSource(main, label, validDtsCaches(root), ancestry, policy.dts); return c.kind === 'emit' ? null : { kind: c.kind, main: c.main, extraRoots: c.extraRoots }; };
  let used = choose();
  if (!used) {
    const got = withFileLock(join(root, `${main}.lock`), policy.dts.lockWaitSec, (): Resolved | null => {
      const again = choose();
      if (again) return again;
      const bt = join(root, `emit-wt-${main.slice(0, 12)}-${process.pid}`);
      const tmp = join(root, `${main}.tmp-${process.pid}`);
      try {
        git(src, ['worktree', 'add', '-q', '--detach', bt, main]);
        symlinkSync(join(tree, 'node_modules'), join(bt, 'node_modules'));
        const gb = judge.compiler.name === 'tsgo' ? policy.slots.gbTsgo['land-full'] : policy.slots.gb['land-full'];
        const r = withTscSlot('land-full', `dts-emit:${main.slice(0, 12)}`, () => spawnSync(process.execPath, [judge.script, '--declaration', '--emitDeclarationOnly', '--noEmit', 'false', '--pretty', 'false', '--outDir', tmp, '-p', policy.radius.landConfig], {
          cwd: bt, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
          env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${Math.round(gb * 1024 * 1.5)}` },
        }), undefined, judge.compiler.name);
        if ('refused' in r) { say(`TSC_DTS emit-refused no-free-slot (${r.refused.slice(0, 100)})`); return null; }
        if (compilerCrashed(r.status, `${r.stdout}${r.stderr}`) || !existsSync(tmp)) { say(`TSC_DTS emit-failed rc=${r.status}`); rmSync(tmp, { recursive: true, force: true }); return null; }
        rmSync(join(root, main), { recursive: true, force: true });
        renameSync(tmp, join(root, main));
        writeFileSync(join(root, `${main}.ok`), `${JSON.stringify({ label, files: countFiles(join(root, main)) })}\n`);
        for (const old of dtsToPrune(validDtsCaches(root), new Set([main]), policy.dts)) { rmSync(join(root, old), { recursive: true, force: true }); rmSync(join(root, `${old}.ok`), { force: true }); }
        return { kind: 'emit', main, extraRoots: [] };
      } finally {
        rmSync(tmp, { recursive: true, force: true });
        try { git(src, ['worktree', 'remove', '--force', bt]); } catch { rmSync(bt, { recursive: true, force: true }); }
      }
    });
    if (got === null || 'lockTimeout' in got) { say(`TSC_DTS none reason=${got === null ? 'emit-failed' : 'lock-timeout'} — whole-source affected program`); return null; }
    used = got;
  }
  // A cache whose file count no longer matches its .ok is corrupt → drop it and fall back to the whole-source program this run.
  const ok = JSON.parse(readFileSync(join(root, `${used.main}.ok`), 'utf8')) as { files: number };
  if (countFiles(join(root, used.main)) !== ok.files) {
    say(`TSC_DTS corrupt main=${used.main.slice(0, 12)} — removed · whole-source affected program this run`);
    rmSync(join(root, used.main), { recursive: true, force: true }); rmSync(join(root, `${used.main}.ok`), { force: true });
    return null;
  }
  const dts: Dts = { dir: join(root, used.main), main: used.main, kind: used.kind, extraRoots: used.extraRoots, ms: Date.now() - t0 };
  say(`TSC_DTS kind=${dts.kind} base=${dts.main.slice(0, 12)} extraRoots=${dts.extraRoots.length} ms=${dts.ms}`);
  return dts;
}

/**
 * A scratch tree: the cached .d.ts (hardlinked), the tree's non-TS files and authored .d.ts (json/asset imports and ambient types still
 * resolve), the source of every root (its stale .d.ts removed), tsconfig*.json, node_modules → the tree's. Paths inside = tree paths.
 */
export function buildOverlay(tree: string, dts: Dts, roots: readonly string[], policy: TscRadiusPolicy,
  opts: { extendsConfig?: string; sourcePrefixes?: readonly string[]; extraInclude?: readonly string[] } = {}): { dir: string; config: string } {
  const dir = join(expandHome(policy.dts.dir), `overlay-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const cp = spawnSync('cp', ['-al', `${dts.dir}/.`, dir]);
  if (cp.status !== 0) spawnSync('cp', ['-a', `${dts.dir}/.`, dir]);
  // Desktop is outside the land declaration program, but gate roots (including tests) can import it.
  // Preserve its sources and package-local dependencies without making them extra program entries.
  const sourcePrefixes = [...(opts.sourcePrefixes ?? []), 'apps/desktop/', 'apps/pwa/'];
  const tracked = git(tree, ['ls-files', '--', ...policy.radius.landRootPrefixes, 'types', ...sourcePrefixes]).split('\n').filter(Boolean);
  const authored: string[] = [];
  const place = (file: string) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); rmSync(join(dir, file), { force: true }); try { linkSync(join(tree, file), join(dir, file)); } catch { copyFileSync(join(tree, file), join(dir, file)); } };
  for (const file of tracked) {
    if (!existsSync(join(tree, file))) continue;
    if (file.endsWith('.d.ts')) { authored.push(file); place(file); }
    // Outside the cached program (test/ for the gate): every file stays SOURCE, so imports from roots still resolve.
    else if (!/\.tsx?$/.test(file) || sourcePrefixes.some((x) => file.startsWith(x))) place(file);
  }
  const sources = [...new Set([...roots, ...dts.extraRoots])].filter((f) => existsSync(join(tree, f)));
  for (const file of sources) { place(file); rmSync(join(dir, file.replace(/\.tsx?$/, '.d.ts')), { force: true }); }
  // Only the ROOTS are program entries. A reused cache's extra roots (land files changed since its main) are placed as source so an
  // import resolves to the .ts instead of the stale .d.ts, but they join the program only when something imports them — listing
  // them made every changed test file a root of the PWA env pass (Next's ProcessEnv: 62 false TS2345, #42590 aws2 12-04).
  const entries = [...new Set(roots)].filter((f) => existsSync(join(tree, f)));
  for (const name of readdirSync(tree)) if (/^tsconfig[^/]*\.json$/.test(name)) copyFileSync(join(tree, name), join(dir, name));
  symlinkSync(join(tree, 'node_modules'), join(dir, 'node_modules'));
  for (const app of ['desktop', 'pwa']) {
    const appModules = join(tree, `apps/${app}/node_modules`);
    if (existsSync(appModules)) {
      mkdirSync(join(dir, `apps/${app}`), { recursive: true });
      symlinkSync(appModules, join(dir, `apps/${app}/node_modules`));
    }
  }
  // An authored .d.ts joins the overlay only when the extended config's own program has it: types/next-process-env-mirror.d.ts
  // belongs to tsconfig.pwa-env.json alone, and in the root pass it made NODE_ENV required (62 false TS2345 on a test root, #42590).
  const extendsConfig = opts.extendsConfig ?? policy.radius.landConfig;
  const inProgram = configProgramFiles(tree, extendsConfig);
  const included = inProgram ? authored.filter((f) => inProgram.has(f)) : authored;
  writeFileSync(join(dir, 'tsconfig.overlay.json'), `${JSON.stringify({ extends: `./${extendsConfig}`, include: [...included, ...(opts.extraInclude ?? [])], files: entries }, null, 2)}\n`);
  return { dir, config: 'tsconfig.overlay.json' };
}

/** Tree-relative files of `config`'s program (include/exclude/extends resolved by TypeScript). null = unreadable → caller keeps all. */
function configProgramFiles(tree: string, config: string): Set<string> | null {
  try {
    const read = ts.readConfigFile(join(tree, config), ts.sys.readFile);
    if (read.error) return null;
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, tree, undefined, join(tree, config));
    return new Set(parsed.fileNames.map((f) => relative(tree, f).split('\\').join('/')));
  } catch { return null; }
}

export /** Single-flight O_EXCL lock with a wait; a lock whose holder pid is gone is broken. */
function withFileLock<T>(path: string, waitSec: number, body: () => T): T | { lockTimeout: true } {
  const deadline = Date.now() + waitSec * 1000;
  for (;;) {
    try { closeSync(openSync(path, 'wx')); writeFileSync(path, String(process.pid)); break; }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
      try { const holder = Number(readFileSync(path, 'utf8').trim()); if (holder > 0 && !pidAlive(holder)) unlinkSync(path); } catch { /* raced */ }
      if (Date.now() >= deadline) return { lockTimeout: true };
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
  try { return body(); } finally { try { unlinkSync(path); } catch { /* gone */ } }
}
