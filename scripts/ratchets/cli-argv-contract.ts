// CLI-ARGV-CONTRACT ratchet (CLI-ARGV-CONTRACT-LINT · 0.4.4 P0 · 대표 12-02 17:0x «초록 판정 실패» — #42055 CAPSULE-DOOR-ARGV 일반화).
//
// S: 12-01 22:01Z → 12-02 07:48Z every review/judge scale-out capsule died «error: unknown option '--remote'» — the caller built an
//    `eln` argv the receiving commander program never accepted, and the caller's unit test compared that argv to a literal copy of
//    itself. Ten hours, 200/200 failures, nobody saw it.
// C: every place that builds an `eln` argv (spawnElanous* calls in src · `eln …` command strings and argv arrays in graphs/**/*.yaml)
//    is a contract with the CLI parser, and nothing checked it.
// A: this scanner — extract each literal argv (TypeScript AST · YAML values) → walk it through the REAL commander program the way
//    commander dispatches (parseOptions per level · subcommand by name/alias) → an unknown subcommand or an unknown option is a
//    violation. Dynamic tokens are placeholders (never judged as a command name); a spread stops the scan (the prefix is still
//    checked). The ratchet: violations may not grow over the frozen baseline (scripts/ratchets/cli-argv-contract.baseline.json).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import ts from 'typescript';
import { parse } from 'yaml';
import type { Command } from 'commander';

export const REPO = join(import.meta.dir, '../..');
export const BASELINE_PATH = join(import.meta.dir, 'cli-argv-contract.baseline.json');
export const DYN = '«dyn»';
const SPAWNERS = new Set(['spawnElanous', 'spawnElanousSync', 'spawnElanousBun']);
// root flags src/cli/remote-resolve.ts strips before commander sees the argv (leading only) — the same grammar
const ROOT_TAKES_VALUE = new Set(['--remote', '--config-dir', '--name', '--tui', '--provider', '--model']);
const ROOT_BARE = new Set(['--local', '-r']);

export interface ArgvSite { readonly file: string; readonly line: number; readonly argv: readonly string[]; readonly partial: boolean }
export interface WalkResult { readonly path: readonly string[]; readonly unknownOptions: readonly string[]; readonly unknownCommand: string | null }

type Internals = { _exitCallback?: unknown; _outputConfiguration?: unknown };
/** parseOptions without side effects: commander exits the process on an option error (missing argument …) — route it to a throw and
 *  silence its stderr for this one call, then put the command back as it was (the program object is shared by the test process). */
function safeParseOptions(cmd: Command, args: string[]): { operands: string[]; unknown: string[]; error: string | null } {
  const c = cmd as unknown as Internals;
  const saved = { exit: c._exitCallback, out: c._outputConfiguration };
  try {
    cmd.exitOverride(e => { throw e; });
    cmd.configureOutput({ writeErr: () => {}, writeOut: () => {}, outputError: () => {} });
    const r = cmd.parseOptions(args);
    return { operands: r.operands, unknown: r.unknown, error: null };
  } catch (e) {
    return { operands: [], unknown: [], error: (e as { code?: string }).code ?? (e instanceof Error ? e.message : String(e)) };
  } finally { c._exitCallback = saved.exit; c._outputConfiguration = saved.out; }
}

/** Walk argv through `root` like commander's dispatch. Leading root flags are stripped first (remote-resolve grammar). */
export function walkArgv(root: Command, argv: readonly string[]): WalkResult {
  let args = [...argv];
  for (;;) {
    if (ROOT_TAKES_VALUE.has(args[0] ?? '')) { args = args.slice(2); continue; }
    if (ROOT_BARE.has(args[0] ?? '')) { args = args.slice(1); continue; }
    break;
  }
  // the root level is never parseOptions'd: commander's root `--version` prints and exits inside it. Root options left after the
  // remote-resolve strip (`--version` · `--help` · …) end the walk as a known terminal argv; else the first word must be a command.
  if ((args[0] ?? '').startsWith('-')) return { path: [], unknownOptions: [], unknownCommand: null };
  const first = args[0];
  if (first === undefined || first === DYN) return { path: [], unknownOptions: [], unknownCommand: null };
  const top = root.commands.find(c => c.name() === first || c.aliases().includes(first));
  if (!top) return { path: [], unknownOptions: [], unknownCommand: first };
  let cmd = top; const path: string[] = [top.name()]; args = args.slice(1);
  for (;;) {
    const parsed = safeParseOptions(cmd, args);
    if (parsed.error) return { path, unknownOptions: [`(${parsed.error})`], unknownCommand: null };
    const next = parsed.operands[0];
    const sub = next === undefined || next === DYN ? undefined : cmd.commands.find(c => c.name() === next || c.aliases().includes(next));
    if (!sub) {
      const c = cmd as unknown as { _allowUnknownOption?: boolean; _actionHandler?: unknown };
      const expectsSub = cmd.commands.length > 0 && !c._actionHandler;
      const unknownCommand = expectsSub && next !== undefined && next !== DYN && !next.startsWith('-') ? next : null;
      // the help flag lives outside cmd.options (commander keeps it apart) — it is known on every command
      const unknownOptions = c._allowUnknownOption ? [] : parsed.unknown.filter(t => t.startsWith('-') && t !== '--help' && t !== '-h');
      return { path, unknownOptions, unknownCommand };
    }
    path.push(sub.name()); cmd = sub; args = [...parsed.operands.slice(1), ...parsed.unknown];
  }
}

/** The literal argv of every spawnElanous*(<array literal>, …) call in one TypeScript source. */
export function extractTsSites(file: string, text: string): ArgvSite[] {
  if (!/spawnElanous/u.test(text)) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: ArgvSite[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && SPAWNERS.has(n.expression.text) && n.arguments[0] && ts.isArrayLiteralExpression(n.arguments[0])) {
      const argv: string[] = []; let partial = false; let leading = true;
      for (const el of n.arguments[0].elements) {
        if (ts.isSpreadElement(el)) { if (leading) continue; partial = true; break; } // a leading spread = optional root flags (--config-dir …)
        leading = false;
        argv.push(ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el) ? el.text : DYN);
      }
      if (argv.length) out.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, argv, partial });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const ELN = /^(?:eln|elanous)$/u;
/** YAML keys whose values are names or prose, never an eln call (a binary/process list · a namespace list · a measurement source). */
const DATA_KEYS = /^(?:source|reserved_namespaces|processes)$/u;
/** Shell words of one `eln …` command string up to the first operator · `$…` words and `<placeholder>` are placeholders · an
 *  unquoted non-ASCII word ends the command (prose follows: «eln rail ledger 의 마지막 줄과 …»). */
export function shellWords(s: string): { words: string[]; partial: boolean } {
  const words: string[] = []; let cur = ''; let q: string | null = null; let had = false;
  const done = (partial: boolean) => ({ words: words.map(w => (w.includes('$') ? DYN : w)), partial });
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; had = true; continue; }
    if (ch === '<' && !cur) { const m = /^<[^<>\s]+>/u.exec(s.slice(i)); if (m) { cur = DYN; i += m[0].length - 1; continue; } }
    if (/\s/u.test(ch)) {
      if (!had && /[^\x00-\x7f]/u.test(cur) && cur !== DYN) return done(true);
      if (cur || had) words.push(cur); cur = ''; had = false; continue;
    }
    if ('|;&<>`'.includes(ch) || (ch === '$' && s[i + 1] === '(')) { if (cur || had) words.push(cur); return done(true); }
    cur += ch;
  }
  if (!had && /[^\x00-\x7f]/u.test(cur) && cur !== DYN) return done(true);
  if (cur || had) words.push(cur);
  return done(false);
}

/** `eln …` command strings and argv arrays ([…/eln, …]) anywhere in one YAML document. */
export function extractYamlSites(file: string, text: string): ArgvSite[] {
  if (!/\b(?:eln|elanous)\b/u.test(text)) return [];
  let doc: unknown;
  try { doc = parse(text); } catch { return []; }
  const lines = text.split('\n');
  const lineOf = (needle: string): number => { const i = lines.findIndex(l => l.includes(needle)); return i < 0 ? 0 : i + 1; };
  const out: ArgvSite[] = [];
  const walk = (v: unknown, key = ''): void => {
    if (DATA_KEYS.test(key)) return;
    if (typeof v === 'string') {
      const m = /^\s*(?:eln|elanous)\s+([a-z-][\s\S]*)$/u.exec(v);   // a command starts lower-case («eln OP 침묵 …» is prose)
      if (m && !/\n/u.test(v.trim())) { const { words, partial } = shellWords(m[1]!); if (words.length) out.push({ file, line: lineOf(v.trim().slice(0, 40)), argv: words, partial }); }
      return;
    }
    if (Array.isArray(v)) {
      // Executable lookup candidates are paths, not a command and its arguments.
      if (key === 'candidates') return;
      if (typeof v[0] === 'string' && ELN.test(basename(v[0]))) {
        out.push({ file, line: lineOf(String(v[1] ?? v[0])), argv: v.slice(1).map(x => (typeof x === 'string' && !x.includes('$') ? x : DYN)), partial: false });
        return;
      }
      for (const x of v) walk(x, key);
      return;
    }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(doc);
  return out;
}

function files(dir: string, ext: RegExp, skip: RegExp): string[] {
  const out: string[] = [];
  const rec = (d: string): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n === 'node_modules' || n.startsWith('.')) continue;
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) rec(p); else if (ext.test(n) && !skip.test(p)) out.push(p);
    }
  };
  rec(dir);
  return out.sort();
}

/** Every literal eln argv in the repo (src/**\/*.ts without tests · graphs/**\/*.yaml). */
export function scanSites(repo = REPO): ArgvSite[] {
  const ts0 = files(join(repo, 'src'), /\.tsx?$/u, /\.test\.tsx?$|\/__tests__\//u).flatMap(f => extractTsSites(relative(repo, f), readFileSync(f, 'utf8')));
  const y = files(join(repo, 'graphs'), /\.ya?ml$/u, /$^/u).flatMap(f => extractYamlSites(relative(repo, f), readFileSync(f, 'utf8')));
  return [...ts0, ...y];
}

/** One violation key per bad site (line-free so unrelated edits above it do not churn the baseline). */
export function violationKey(s: ArgvSite, w: WalkResult): string | null {
  const why = [w.unknownCommand ? `unknown command ${w.unknownCommand}` : '', w.unknownOptions.length ? `unknown option ${w.unknownOptions.join(' ')}` : ''].filter(Boolean).join(' · ');
  return why ? `${s.file} :: eln ${s.argv.join(' ')} :: ${why}` : null;
}
export function scanViolations(root: Command, repo = REPO): { keys: string[]; sites: number } {
  const sites = scanSites(repo);
  const keys = sites.flatMap(s => { const k = violationKey(s, walkArgv(root, s.argv)); return k ? [k] : []; });
  return { keys: [...new Set(keys)].sort(), sites: sites.length };
}

export interface Baseline { readonly schema: 1; readonly _why?: string; readonly violations: readonly string[] }
export function readBaseline(path = BASELINE_PATH): Baseline { return JSON.parse(readFileSync(path, 'utf8')) as Baseline; }
/** Violations not in the frozen baseline (the only failure). */
export function fresh(now: readonly string[], base: readonly string[]): string[] { const b = new Set(base); return now.filter(k => !b.has(k)); }
