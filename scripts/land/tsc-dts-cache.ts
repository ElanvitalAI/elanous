// Declaration cache selection, validation, and emission for a land base.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilerCrashed, slotCompiler, slotGb, type TscRadiusPolicy } from '../../src/kit/tsc-radius/index.js';
import { chooseDtsSource, dtsToPrune, type DtsCache } from '../../src/kit/tsc-radius/dts.js';
import { expandHome, withTscSlot, type WithTscSlotDeps } from '../../src/kit/tsc-radius/live.js';
import { compilerLabel, git, withFileLock, type Judge } from './tsc-radius-process.js';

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
export function ensureDts(main: string, tree: string, src: string, judge: Judge, policy: TscRadiusPolicy, say: (l: string) => void, slotDeps?: WithTscSlotDeps): Dts | null {
  // `bun check` writes no declarations, and reads the whole source in the seconds a cache would save.
  if (slotCompiler(judge.compiler) === 'bun') return null;
  const t0 = Date.now();
  const root = expandHome(policy.dts.dir);
  mkdirSync(root, { recursive: true });
  const label = compilerLabel(judge.compiler);
  const landTs = (p: string) => policy.radius.landRootPrefixes.some((x) => p.startsWith(x)) && /\.tsx?$/.test(p) && !p.endsWith('.d.ts');
  const ancestry = (cand: string) => {
    try {
      // A cache may be of a commit this clone never had. In a partial clone git then asks the remote for it, and that ask ran for an hour
      // (msb1 12-23: 14 pushes behind it). Not here = not a donor. git before 2.44 knows only the protocol rule, so the time limit stays.
      const known = spawnSync('git', ['-C', tree, 'merge-base', '--is-ancestor', cand, main], { timeout: 10_000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' } });
      if (known.status !== 0) return { commitsBehind: null, changedLandTs: [], depChanged: false };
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
        const gb = slotGb(policy.slots, judge.compiler.name, 'land-full');
        const r = withTscSlot('land-full', `dts-emit:${main.slice(0, 12)}`, () => spawnSync(process.execPath, [judge.script, '--declaration', '--emitDeclarationOnly', '--noEmit', 'false', '--pretty', 'false', '--outDir', tmp, '-p', policy.radius.landConfig], {
          cwd: bt, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
          env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${Math.round(gb * 1024 * 1.5)}` },
        }), undefined, judge.compiler.name, 'optional', { ...slotDeps, policy });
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
