#!/usr/bin/env bun
// TSC-RADIUS (0.4.5 P0 · 대표 12-04 01:34) — the land preflight typecheck with a radius, and the per-host typecheck slot CLI.
//
//   bun scripts/land/tsc-radius.ts plan  --base <sha> [--write <tsconfig>]            (cwd = the merged tree)
//   bun scripts/land/tsc-radius.ts check --main <sha> --head <sha> [--src <repo>]     (cwd = main ⊕ PR head merge result)
//   bun scripts/land/tsc-radius.ts slot  --kind <gate-full|land-full|pwa-env|affected|isolation> [--owner <who>] -- <cmd> [args…]
//
// check: radius plan → skip (no tsc at all) · affected (changed ⊕ direct importers ⊕ ambient) · full. Head first under a slot; zero
// head diagnostics = passed with no base run. Otherwise the base result for the SAME program comes from the per-host cache keyed by
// (main sha · program hash) — one base run per key per host (single-flight lock), corrupt cache recomputed.
// Output contract = scripts/land/tsc-remote.sh: `TSC_ERR <raw>` lines then one `TSC_PREFLIGHT result=passed|failed|unmeasured …` line;
// rc 0 passed · 1 failed · 2 unmeasured (no-free-slot → the runner tries the next host).
// slot: rc of the command · 75 when no slot freed up within wait_sec (`TSC_SLOT refused … reason=no-free-slot`).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { buildOverlay } from './tsc-dts-overlay.js';
import { ensureDts } from './tsc-dts-cache.js';
import { compilerLabel, git, withFileLock, type Judge } from './tsc-radius-process.js';
import { slotWaitSec, loadLandChecksPolicy, type LandChecksPolicy } from '../../src/land-graph/land-checks-remote.js';
import { buildGraph, closureBits, naiveShards, planShards, rankChainCuts, reverseLayers, type ImportGraph } from '../../src/kit/tsc-radius/graph.js';
import {
  baseCacheKey, newDiagnostics, normalizeDiagnostics, planRadius, radiusTsconfig, readBaseCache, writeBaseCacheOk,
  compilerCrashed, slotCompiler, slotGb, SLOT_KINDS, type Compiler, type RadiusPlan, type SlotKind, type TscRadiusPolicy,
} from '../../src/kit/tsc-radius/index.js';
import { expandHome, loadTscRadiusPolicy, resolveCompiler, withTscSlot } from '../../src/kit/tsc-radius/live.js';
import tsApi from '../../src/self-implement/lazy-typescript.js';
import { reverseImportAffectedRoots, suppliesAmbientTypes } from '../../src/self-implement/pwa-import-graph.js';
import { changedPathPairs, readGitFile, requiredExportFieldsInChanges } from '../ci-typecheck-changed.js';

const EX_TEMPFAIL = 75;

/** Reserve remote execution time rather than waiting longer than the whole check for a base-cache lock. */
export function baseLockWaitSeconds(policy: TscRadiusPolicy, remote: LandChecksPolicy): number {
  const remoteBudget = Math.max(0, remote.timeoutSec.tsc - remote.sshConnectTimeoutSec);
  return Math.min(policy.baseCache.lockWaitSec, remote.slots?.waitSec ?? remoteBudget, remoteBudget);
}

export function withBaseCacheLock<T>(path: string, policy: TscRadiusPolicy, remote: LandChecksPolicy, body: () => T): T | { lockTimeout: true } {
  return withFileLock(path, baseLockWaitSeconds(policy, remote), body);
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
/** A changed module that augments the global scope / declares an ambient module, or a script file (no import/export) — AST, not text
 *  (a comment saying «declare global» is not an augmentation). */
export function suppliesAmbient(file: string, source: string): boolean {
  return suppliesAmbientTypes(tsApi.createSourceFile(file, source, tsApi.ScriptTarget.Latest, true));
}

export function planInTree(cwd: string, base: string, policy: TscRadiusPolicy): RadiusPlan {
  const changed = git(cwd, ['diff', '--name-only', '--no-renames', base, 'HEAD']).split('\n').filter(Boolean);
  const listed = git(cwd, ['ls-files', '--', ...policy.radius.landRootPrefixes]).split('\n').filter((p) => /\.ts$/.test(p)).length;
  const runner = (command: string, args: string[], options: Parameters<typeof execFileSync>[2]) => execFileSync(command, args, { ...options, cwd });
  return planRadius({
    changed,
    listedSources: listed,
    affectedRoots: (ts) => {
      const r = reverseImportAffectedRoots(cwd, ts);
      return r.failure !== undefined || !r.roots ? { failure: r.failure ?? 'no roots' } : { roots: r.roots };
    },
    ambientChanged: (ts) => [...ts].filter((file) => existsSync(join(cwd, file)) && suppliesAmbient(file, readFileSync(join(cwd, file), 'utf8'))),
    promotions: (ts) => {
      const check = requiredExportFieldsInChanges(new Set([...ts].filter((f) => existsSync(join(cwd, f)))), base, changedPathPairs(base, runner),
        (ref, path) => readGitFile(ref, path, runner), (file) => readFileSync(join(cwd, file), 'utf8'));
      if (check.failure) return [`check-failed:${check.failure.slice(0, 80)}`];
      return [
        ...check.fields.map((f) => `${f.typeName}.${f.fieldName}`),
        ...(check.removedSymbols ?? []).map((s) => `removed ${s.name}`),
        ...(check.parameterIncreases ?? []).map((p) => `${p.name}(${p.from}→${p.to})`),
      ];
    },
  }, policy.radius);
}

// The train's short wait applies to the first compiler of this check only: once work ran here, leaving for another host wastes it.
let firstWait: 'required' | number = slotWaitSec(process.env) ?? 'required';
const slotWait = () => { const wait = firstWait; firstWait = 'required'; return wait; };

function withRemoteSlotMarker<T>(fn: () => T): T {
  const slotId = process.env.LAND_TSC_SLOT_ID;
  if (!slotId || !/^[a-z0-9-]+$/i.test(slotId)) return fn();
  const dir = join(homedir(), '.cache', 'op-enqueue-tsc', 'slots');
  const marker = join(dir, slotId);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(marker, `${process.pid}\n`);
  } catch { /* best-effort marker */ }
  try { return fn(); } finally {
    try { unlinkSync(marker); } catch { /* already gone */ }
  }
}

type TscOut = { rc: number | null; out: string; refused?: string };
/** Run the judge (its script from the PR tree — base and head always share one compiler) on `config` in `tree`, under a slot. */
function runTsc(tree: string, config: string, kind: SlotKind, owner: string, policy: TscRadiusPolicy, judge: Judge): TscOut {
  if (!existsSync(judge.script)) return { rc: null, out: `${judge.compiler.name}-missing` };
  const gb = slotGb(policy.slots, slotCompiler(judge.compiler), kind);
  const r = withTscSlot(kind, owner, () => withRemoteSlotMarker(() => spawnSync(process.execPath, [judge.script, '--noEmit', '--pretty', 'false', '-p', config], {
    cwd: tree, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: `${(process.env.NODE_OPTIONS ?? '').replace(/--max-old-space-size(?:=|\s+)\d+/g, '')} --max-old-space-size=${Math.round(gb * 1024 * 1.5)}`.trim() },
  })), undefined, slotCompiler(judge.compiler), slotWait());
  if ('refused' in r) return { rc: null, out: '', refused: r.refused };
  return { rc: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function pruneCache(dir: string, keepHours: number): void {
  const cutoff = Date.now() - keepHours * 3600_000;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try { if (statSync(path).mtimeMs < cutoff) rmSync(path, { recursive: true, force: true }); } catch { /* raced */ }
  }
}

/** A source program also reads files the declaration run never judged: only the files asked about count. */
export const diagnosticsIn = (files: readonly string[], keys: readonly string[]): string[] => keys.filter((key) => files.some((file) => key.startsWith(`${file}: `)));

function rawErrorsFor(keys: readonly string[], out: string, trees: readonly string[] = []): string[] {
  const want = new Set(keys);
  const raw: string[] = [];
  let first: string | undefined; let block: string | undefined;
  const flush = () => { if (block !== undefined && want.has(normalizeDiagnostics(block, trees)[0] ?? '')) raw.push(first!); block = undefined; };
  for (const line of out.split(/\r?\n/)) {
    if (/^\S.*: error TS\d+:/.test(line)) { flush(); block = line; first = line; continue; }
    if (block !== undefined && /^\s+/.test(line)) { block += ` | ${line.replace(/^\s+/, '')}`; continue; }
    flush();
  }
  flush();
  return raw;
}

function check(args: string[]): number {
  const cwd = process.cwd();
  const main = arg(args, '--main'); const head = arg(args, '--head') ?? 'HEAD';
  const candidates = process.env.ELN_LAND_SRC_DIRS ?? '';
  const src = arg(args, '--src') ?? candidates.split(':').filter(Boolean).map(d => join(process.env.HOME ?? '', d)).find(d => { try { return statSync(d).isDirectory(); } catch { return false; } }) ?? '';
  const say = (line: string) => console.log(line);
  const unm = (reason: string) => { say(`TSC_PREFLIGHT result=unmeasured main=${main} head=${head} reason=${reason}${src ? ` src=${src}` : ''}`); return 2; };
  if (!main || !/^[0-9a-f]{40}$/.test(main)) return unm('bad-args');
  if (!src || !existsSync(src) || !statSync(src).isDirectory()) return unm(`no-source-tree:${candidates}`);
  const policy = loadTscRadiusPolicy();
  const integ = git(cwd, ['rev-parse', 'HEAD']).trim();
  let plan: RadiusPlan;
  try { plan = planInTree(cwd, main, policy); }
  catch (cause) { plan = { mode: 'full', reason: `plan-failed:${String(cause).slice(0, 80)}`, changed: -1 }; }
  say(`TSC_RADIUS mode=${plan.mode} changed=${plan.changed} roots=${plan.mode === 'affected' ? plan.roots.length : plan.mode === 'full' ? plan.roots ?? 'all' : 0} reason=${plan.reason}`);
  const tail = `main=${main} head=${head} integ=${integ} radius=${plan.mode} src=${src}`;
  if (plan.mode === 'skip') { say(`TSC_PREFLIGHT result=passed ${tail} new_errors=0 reason=${plan.reason} baseCache=none`); return 0; }
  const kind: SlotKind = plan.mode === 'affected' ? 'affected' : 'land-full';
  // Match changed-tsc on full promotions too. Keep unrelated desktop packages out of the program.
  const desktop = plan.mode === 'full'
    ? git(cwd, ['diff', '--name-only', '--diff-filter=AM', '--no-renames', main, 'HEAD', '--', 'apps/desktop/src/'])
      .split('\n').filter(file => file.endsWith('.ts'))
    : [];
  const primary = resolveCompiler(cwd, policy);
  const tscJudge: Judge = { compiler: { name: 'tsc', fallback: 'tsgo-crashed' }, script: join(cwd, 'node_modules/typescript/bin/tsc') };
  const first = judgeWith(primary);
  if (first !== 'crash') return first;
  if (primary.compiler.name !== 'tsgo') return unm('tsc-crashed');
  say('TSC_COMPILER fallback=tsc reason=tsgo-crashed (this run only · recorded)');
  const second = judgeWith(tscJudge);
  return second === 'crash' ? unm('tsc-crashed-after-tsgo-crash') : second;

  /** One verdict with one compiler for head and base. 'crash' = the compiler gave no verdict (the caller retries with tsc). */
  function judgeWith(judge: Judge): number | 'crash' {
    const label = compilerLabel(judge.compiler);
    const compilerTail = judge.compiler.name === 'tsgo' ? `compiler=${label}` : `compiler=tsc fallback=${judge.compiler.fallback.replace(/\s+/g, '_')}`;
    // Affected programs read every non-root module as a .d.ts of the main (hit · reuse · emit once per main) — no cache = whole source.
    const dts = plan.mode === 'affected' ? ensureDts(main!, cwd, src, judge, policy, say) : null;
    const dtsTail = plan.mode === 'affected' ? ` dts=${dts ? `${dts.kind}:${dts.main.slice(0, 12)}+${dts.extraRoots.length}` : 'none'}` : '';
    const runProgram = (tree: string, roots: string[] | null, owner: string, fromSource = false): { run: TscOut; trees: string[] } => {
      if (roots === null && !desktop.length) return { run: runTsc(tree, policy.radius.landConfig, kind, owner, policy, judge), trees: [tree, realpathSync(tree)] };
      if (dts && roots && !fromSource) {
        const ov = buildOverlay(tree, dts, roots, policy);
        try { return { run: runTsc(ov.dir, ov.config, kind, owner, policy, judge), trees: [tree, realpathSync(tree), ov.dir, realpathSync(ov.dir)] }; }
        finally { rmSync(ov.dir, { recursive: true, force: true }); }
      }
      const config = `tsconfig.radius.${process.pid}.json`;
      writeFileSync(join(tree, config), roots
        ? radiusTsconfig({ mode: 'affected', reason: '', changed: 0, roots }, policy.radius)
        : JSON.stringify({ extends: `./${policy.radius.landConfig}`, files: desktop.filter(file => existsSync(join(tree, file))) }));
      try { return { run: runTsc(tree, config, kind, owner, policy, judge), trees: [tree, realpathSync(tree)] }; }
      finally { rmSync(join(tree, config), { force: true }); }
    };
    let headProgram = runProgram(cwd, plan.mode === 'affected' ? plan.roots : null, `land:${head.slice(0, 12)}`);
    let headRun = headProgram.run;
    if (headRun.refused) return unm(`no-free-slot (${headRun.refused.replace(/\s+/g, '_').slice(0, 120)})`);
    if (headRun.rc === null && headRun.out.endsWith('-missing')) return judge.compiler.name === 'tsgo' ? 'crash' : unm('typescript-missing');
    if (compilerCrashed(headRun.rc, headRun.out)) return 'crash';
    const headKeys = normalizeDiagnostics(headRun.out, headProgram.trees);
    if (headKeys.length === 0) { say(`TSC_PREFLIGHT result=passed ${tail} new_errors=0 head_rc=0 baseCache=skipped ${compilerTail}${dtsTail}`); return 0; }

    // Base side — same program and compiler, cached per (main · program · compiler) on this host, computed once (single-flight).
    const dir = expandHome(policy.baseCache.dir);
    mkdirSync(dir, { recursive: true });
    const program = desktop.length ? { ...plan, mode: 'affected' as const, roots: desktop } : plan;
    const key = `${desktop.length ? 'full-' : ''}${baseCacheKey(main!, program)}-${label}${dts ? `-dts-${dts.main.slice(0, 12)}` : ''}`;
    const body = join(dir, `${key}.diag`); const ok = join(dir, `${key}.ok`);
    const read = () => readBaseCache(existsSync(body) ? readFileSync(body, 'utf8') : null, existsSync(ok) ? readFileSync(ok, 'utf8') : null);
    let baseCache = 'hit';
    let baseKeys = read();
    if (!baseKeys) {
      const got = withBaseCacheLock(join(dir, `${key}.lock`), policy, loadLandChecksPolicy(), () => {
        const again = read();
        if (again) return { keys: again, how: 'hit-after-wait' };
        const bt = join(dir, `base-wt-${main!.slice(0, 12)}-${process.pid}`);
        try {
          git(src, ['worktree', 'add', '-q', '--detach', bt, main!]);
          const depChanged = git(cwd, ['diff', '--name-only', main!, 'HEAD']).split('\n').some((p) => /(^|\/)(package\.json|bun\.lockb?)$/.test(p));
          if (depChanged) { const i = spawnSync('bun', ['install', '--frozen-lockfile'], { cwd: bt, encoding: 'utf8' }); if (i.status !== 0) return { error: 'base-install-failed' }; }
          else symlinkSync(join(cwd, 'node_modules'), join(bt, 'node_modules'));
          const baseProgram = runProgram(bt, plan.mode === 'affected' ? plan.roots.filter((r) => existsSync(join(bt, r))) : null, `land-base:${main!.slice(0, 12)}`);
          const run = baseProgram.run;
          if (run.refused) return { error: `no-free-slot (${run.refused.replace(/\s+/g, '_').slice(0, 120)})` };
          if (compilerCrashed(run.rc, run.out)) return { crash: true as const };
          const keys = normalizeDiagnostics(run.out, baseProgram.trees);
          const text = keys.join('\n');
          writeFileSync(body, text);
          writeFileSync(ok, writeBaseCacheOk(text, run.rc!));
          pruneCache(dir, policy.baseCache.keepHours);
          return { keys, how: 'miss' };
        } finally {
          try { git(src, ['worktree', 'remove', '--force', bt]); } catch { rmSync(bt, { recursive: true, force: true }); }
        }
      });
      if ('lockTimeout' in got) return unm('base-cache-lock-timeout');
      if ('crash' in got) return 'crash';
      if ('error' in got) return unm(got.error!);
      baseKeys = got.keys!; baseCache = got.how!;
    }
    let added = newDiagnostics(headKeys, baseKeys);
    // TSC-RED-FROM-SOURCE: a .d.ts can show an error the source does not have. Only the files with a new error are read again from
    // source; what is not there is not this head's. A source run without a verdict keeps the errors.
    if (added.length && dts && plan.mode === 'affected') {
      const files = [...new Set(rawErrorsFor(added, headRun.out, headProgram.trees).map((line) => /^([^\s(][^(]*)\(\d+,/.exec(line)?.[1] ?? ''))].filter((f) => f && existsSync(join(cwd, f)));
      const source = files.length ? runProgram(cwd, files, `land:${head.slice(0, 12)}`, true) : null;
      if (source && !source.run.refused && !compilerCrashed(source.run.rc, source.run.out)) {
        const real = newDiagnostics(diagnosticsIn(files, normalizeDiagnostics(source.run.out, source.trees)), baseKeys);
        say(`TSC_NOTE from-source files=${files.length} declaration_errors=${added.length} source_errors=${real.length}`);
        if (!real.length) added = []; else { added = real; headRun = source.run; headProgram = source; }
      }
    }
    if (added.length) {
      for (const line of rawErrorsFor(added, headRun.out, headProgram.trees).slice(0, 30)) say(`TSC_ERR ${line}`);
      say(`TSC_PREFLIGHT result=failed ${tail} new_errors=${added.length} head_rc=${headRun.rc} baseCache=${baseCache} ${compilerTail}${dtsTail}`);
      return 1;
    }
    say(`TSC_PREFLIGHT result=passed ${tail} new_errors=0 head_rc=${headRun.rc} baseCache=${baseCache} ${compilerTail}${dtsTail}`);
    return 0;
  }
}

function slot(args: string[]): number {
  const sep = args.indexOf('--');
  const kind = arg(args, '--kind') as SlotKind | undefined;
  if (!kind || !SLOT_KINDS.includes(kind) || sep < 0 || sep === args.length - 1) {
    console.error(`usage: tsc-radius.ts slot --kind <${SLOT_KINDS.join('|')}> [--owner <who>] -- <cmd> [args…]`);
    return 2;
  }
  const owner = arg(args, '--owner') ?? `${hostname()}:${process.ppid}`;
  const r = withTscSlot(kind, owner, () => withRemoteSlotMarker(() => spawnSync(args[sep + 1]!, args.slice(sep + 2), { stdio: 'inherit' })), undefined, undefined, slotWait());
  if ('refused' in r) return EX_TEMPFAIL;
  return r.status ?? 1;
}

function plan(args: string[]): number {
  const base = arg(args, '--base');
  if (!base) { console.error('usage: tsc-radius.ts plan --base <sha> [--write <tsconfig>]'); return 2; }
  const policy = loadTscRadiusPolicy();
  const p = planInTree(process.cwd(), base, policy);
  console.log(`TSC_RADIUS mode=${p.mode} changed=${p.changed} roots=${p.mode === 'affected' ? p.roots.length : p.mode === 'full' ? p.roots ?? 'all' : 0} reason=${p.reason}`);
  const write = arg(args, '--write');
  if (write && p.mode === 'affected') writeFileSync(write, radiusTsconfig(p, policy.radius));
  return 0;
}

/** The land program's import graph via ts.preProcessFile (imports · re-exports · literal dynamic imports — relative specifiers). */
export function landGraph(cwd: string, policy: TscRadiusPolicy): ImportGraph {
  const files = git(cwd, ['ls-files', '--', ...policy.radius.landRootPrefixes]).split('\n')
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts') && !/\.test\.tsx?$/.test(f));
  const known = new Set(files);
  return buildGraph(files, (file) => {
    const targets: string[] = [];
    for (const ref of tsApi.preProcessFile(readFileSync(join(cwd, file), 'utf8'), true, true).importedFiles) {
      if (!ref.fileName.startsWith('.')) continue;
      const base = normalize(join(dirname(file), ref.fileName)).replace(/\.(?:js|mjs|cjs|jsx)$/, '');
      const hit = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find((c) => known.has(c));
      if (hit) targets.push(hit);
    }
    return targets;
  });
}

/** `graph [--changed f …] [--shards 1,4,8] [--cuts 10]` — stats, shard plans (closure-aware vs naive) and the chain-cut ranking.
 * The TSC_GRAPH line (largestScc · closure p50 · p75 · mean) is the import-tangle measurement — an informational report, not a gate. */
function graph(args: string[]): number {
  const policy = loadTscRadiusPolicy();
  const t0 = Date.now();
  const g = landGraph(process.cwd(), policy);
  const buildMs = Date.now() - t0;
  const cb = closureBits(g);
  const sizes = g.files.map((f) => cb.sizeOfFile(f)).sort((a, b) => a - b);
  console.log(`TSC_GRAPH files=${g.files.length} edges=${g.out.reduce((a, o) => a + o.length, 0)} buildMs=${buildMs} closureMs=${Date.now() - t0 - buildMs} sccs=${cb.scc.size.length} largestScc=${Math.max(...cb.scc.size)} closure p50=${sizes[sizes.length >> 1]} p75=${sizes[Math.floor(sizes.length * 0.75)]} mean=${Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length)} p90=${sizes[Math.floor(sizes.length * 0.9)]} max=${sizes.at(-1)}`);
  const changed: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '--changed') while (args[i + 1] && !args[i + 1]!.startsWith('--')) changed.push(args[++i]!);
  if (changed.length) {
    const layers = reverseLayers(g, changed, 1);
    const roots = [...layers.keys()];
    console.log(`TSC_GRAPH changed=${changed.length} roots(depth≤1)=${roots.length} rootsAllDepths=${reverseLayers(g, changed).size}`);
    for (const n of (arg(args, '--shards') ?? '1,4,8').split(',').map(Number)) {
      const smart = planShards(g, roots, n, 1.25, cb); const naive = naiveShards(g, roots, n, cb);
      console.log(`TSC_SHARDS n=${n} closure-aware programFiles=[${smart.programFiles}] max=${Math.max(...smart.programFiles)} total=${smart.totalLoaded} · naive programFiles=[${naive.programFiles}] max=${Math.max(...naive.programFiles)} total=${naive.totalLoaded} · union=${smart.unionFiles}`);
    }
  }
  // --why <file>: its closure, whether it sits in the largest SCC, and each direct import's closure (which edge drags the tangle in).
  const why = arg(args, '--why');
  if (why) {
    const i = g.index.get(why);
    if (i === undefined) { console.error(`TSC_WHY ${why} not in the land program`); return 2; }
    const big = cb.scc.size.indexOf(Math.max(...cb.scc.size));
    console.log(`TSC_WHY ${why} closure=${cb.sizeOfFile(why)} inLargestScc=${cb.scc.comp[i] === big} fanIn=${g.inn[i]!.length} fanOut=${g.out[i]!.length}`);
    for (const w of g.out[i]!) console.log(`TSC_WHY_EDGE ${why} → ${g.files[w]} closure=${cb.sizeOfFile(g.files[w]!)} inLargestScc=${cb.scc.comp[w] === big}`);
  }
  const cuts = Number(arg(args, '--cuts') ?? 0);
  for (const [i, c] of rankChainCuts(g, cuts, 150).entries()) console.log(`TSC_CUT ${i + 1} ${c.file} fanIn=${c.fanIn} fanOut=${c.fanOut} largestScc ${c.before} → ${c.after} (−${c.before - c.after})`);
  return 0;
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const rc = command === 'check' ? check(rest) : command === 'slot' ? slot(rest) : command === 'plan' ? plan(rest) : command === 'graph' ? graph(rest)
    : (console.error('usage: tsc-radius.ts <plan|check|slot> …'), 2);
  process.exit(rc);
}
