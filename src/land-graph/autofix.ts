/**
 * LAND10-AUTOFIX-LANE — the land finisher fixes mechanical pregate REDs itself (CEO 11-27 «착지 10/h 는 정책·구조 문제»).
 *
 * S: 11-27→28 night landed 2–8/h (target ≥ 10). Of the RED receipts in PREGATE-RED, most were rules-and-ratchets
 *    (NUMGUARD «numeric-bound» without a source comment), diff-check whitespace, public-export identifiers or merge-main —
 *    each waited for the author's hand. The finisher re-ran pregate but never fixed anything.
 * C: these reds name the exact lines and the exact fix; no judgement is needed, only a deterministic edit.
 * A: a RED receipt whose every red step is mechanical → one fix commit on the PR branch (plain push, never force) →
 *    new head → the finisher's pregate lane re-measures it. Fixers:
 *      whitespace  diff-check «trailing whitespace» / «new blank line at EOF» → strip on the PR-added lines of the named files
 *      numguard    NUMGUARD «numeric-bound: <line>» → a provenance comment line above each PR-added line with that text
 *                  (`// 출처: #<PR> …` — the form test/rules-contract.test.ts sourceComment accepts)
 *      quote-key   public-export «private redaction would change code identifiers: <file>:<line> <name>» → quote that
 *                  identifier where it is a property key (object literal · interface/type member · class field · enum)
 *      merge-main  is not here: finishKindFor sends a merge-main-only RED to the SMART-MERGE refresh.
 *      resha       LAND-AUTOFIX-RESHA-ROUTES ① rules re-review «<fragment>: <rule>» after a main merge → merge main, append one
 *                  re-review line with the current source sha — only when the PR's own change on that source is the same
 *                  as when it was reviewed (graphs/policies/land-autofix.yaml)
 *      route       LAND-AUTOFIX-RESHA-ROUTES ② a PR adds a PWA page without registering it → merge main (a conflict only in
 *                  the registration files takes main's side) → maturity tier · sidebar NON_MENU · every retainedRoutes list
 *    Anything else (another failing test · a shorthand / dotted use of the identifier · a line inside a template or JSX
 *    text · no PR-added line matches) = semantic → nothing is pushed, the author gets the pregate-red card.
 * Safety: code files must stay the same program — the comment-free print of the AST before and after must be equal
 *    (whitespace · comment edits); a key quote is checked by node kind and a clean re-parse. Push only when the author is
 *    quiet (head commit ≥ AUTHOR_QUIET_MS old · or written by the land graph) and the remote branch is still at the RED head
 *    (checked after fetch and right before the push). One job per PR at a time (the smart-merge PR lock).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../git-fs/smart-run.js';
import { acquirePrLock, lockHolder } from '../kit/smart-merge/smart-refresh.js';
import { SHA40 } from '../kit/smart-merge/delta.js';
import { AUTOFIX_STEPS } from './finisher.js';

/** The author is «quiet» once the RED head is this old — before that the hand may still be pushing its own fix. */
export const AUTHOR_QUIET_MS = 30 * 60_000; // OPS-RULES «미커밋 WIP 인수 규칙» (11-27): 30분 무응답 writer 는 writer 가 아니다
/** Commit trailer on every autofix commit (the review guard and humans read what was fixed). */
export const AUTOFIX_TRAILER = 'Land-Autofix';

export type AutofixKind = 'whitespace' | 'numguard' | 'quote-key' | 'resha' | 'route';
export interface AutofixItem { kind: AutofixKind; file?: string; line?: number; text?: string; name?: string; eof?: boolean; rule?: string }
/** Kinds whose ratchet measures the tree merged with main — the lane merges origin/main before it edits. */
const MERGE_FIRST: ReadonlySet<AutofixKind> = new Set(['resha', 'route']);

// ── Policy (graphs/policies/land-autofix.yaml) ────────────────────────────────────────────────────────────────────

export interface LandAutofixPolicy {
  resha: { test: string; reviewDir: string; commitScan: number; decision: string };
  route: { tests: string[]; appDir: string; tier: string; maturityFile: string; navFile: string; navCategory: string; retainedRouteFiles: string[] };
}
export const landAutofixPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'land-autofix.yaml');

/** Parse + validate (pure). A malformed policy throws — never silently defaulted. */
export function parseLandAutofixPolicy(text: string): LandAutofixPolicy {
  const y = parseYaml(text) as Record<string, Record<string, unknown>> | null;
  if (!y || typeof y !== 'object') throw new Error('land-autofix policy: empty or not a mapping');
  const str = (o: Record<string, unknown> | undefined, k: string): string => {
    const v = o?.[k];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`land-autofix policy: ${k} must be a non-empty string`);
    return v.trim();
  };
  const list = (o: Record<string, unknown> | undefined, k: string): string[] => {
    const v = o?.[k];
    if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'string' && x.trim())) throw new Error(`land-autofix policy: ${k} must be a non-empty string list`);
    return (v as string[]).map(x => x.trim());
  };
  const r = y.resha; const p = y.route;
  const scan = r?.commit_scan;
  if (typeof scan !== 'number' || !Number.isInteger(scan) || scan < 1) throw new Error('land-autofix policy: resha.commit_scan must be an integer ≥ 1');
  return {
    resha: { test: str(r, 'test'), reviewDir: str(r, 'review_dir'), commitScan: scan, decision: str(r, 'decision') },
    route: { tests: list(p, 'tests'), appDir: str(p, 'app_dir'), tier: str(p, 'tier'), maturityFile: str(p, 'maturity_file'), navFile: str(p, 'nav_file'),
      navCategory: str(p, 'nav_category'), retainedRouteFiles: list(p, 'retained_route_files') },
  };
}
let cachedPolicy: LandAutofixPolicy | null = null;
export function loadLandAutofixPolicy(path = landAutofixPolicyPath()): LandAutofixPolicy {
  if (cachedPolicy && path === landAutofixPolicyPath()) return cachedPolicy;
  if (!existsSync(path)) throw new Error(`land-autofix policy missing: ${path}`);
  const p = parseLandAutofixPolicy(readFileSync(path, 'utf8'));
  if (path === landAutofixPolicyPath()) cachedPolicy = p;
  return p;
}
export interface AutofixPlan { items: AutofixItem[]; semantic: string[] }
export interface AppliedFix { kind: AutofixKind; file: string; line: number }

// ── Raw logs ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Minimal ustar reader (PREGATE-RED/<dir>/red.tar holds <step>.raw) — no tar subprocess. Skips pax / AppleDouble entries. */
export function readTar(buf: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  const dec = new TextDecoder();
  const field = (h: Uint8Array, a: number, b: number) => dec.decode(h.subarray(a, b)).replace(/\0[\s\S]*$/, '');
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const size = parseInt(field(h, 124, 136).trim() || '0', 8);
    if (!Number.isFinite(size)) break;
    const prefix = field(h, 345, 500);
    const name = (prefix ? `${prefix}/` : '') + field(h, 0, 100);
    const type = h[156];
    off += 512;
    const base = name.replace(/^\.\//, '');
    if ((type === 0 || type === 48 /* '0' */) && !base.split('/').pop()!.startsWith('._')) out.set(base, dec.decode(buf.subarray(off, off + size)));
    off += Math.ceil(size / 512) * 512;
  }
  return out;
}

function rawFromDir(dir: string, step: string): string | null {
  const loose = join(dir, `${step}.raw`);
  try { if (existsSync(loose)) return readFileSync(loose, 'utf8'); } catch { /* fall through */ }
  try { return readTar(readFileSync(join(dir, 'red.tar'))).get(`${step}.raw`) ?? null; } catch { return null; }
}

/** `<step>.raw` of a RED receipt dir: loose file or red.tar in `dir`, else newest `<dir>-<HHMMSS>` sibling archive (`PREGATE_RED_KEPT`). */
export function redRaw(dir: string, step: string): string | null {
  const direct = rawFromDir(dir, step);
  if (direct !== null) return direct;
  try {
    const parent = dirname(dir);
    const prefix = `${basename(dir)}-`;
    const siblings = readdirSync(parent)
      .filter(name => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
      .map(name => {
        const full = join(parent, name);
        let mtimeMs = 0;
        try { mtimeMs = statSync(full).mtimeMs; } catch { /* ignore */ }
        return { name, full, mtimeMs };
      })
      .sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
    for (const s of siblings) {
      const got = rawFromDir(s.full, step);
      if (got !== null) return got;
    }
  } catch { /* unreadable parent dir → fail closed */ }
  return null;
}

// ── Parse: RED text → plan ────────────────────────────────────────────────────────────────────────────────────────

/** bun test output → failing tests with the text bun printed before each `(fail)` line (its error block). */
export function failBlocks(text: string): Array<{ name: string; body: string }> {
  const out: Array<{ name: string; body: string }> = [];
  let buf: string[] = [];
  for (const l of text.split('\n')) {
    const m = /^\(fail\) (.*?)(?: \[[\d.]+m?s\])?\s*$/.exec(l);
    if (m) { out.push({ name: m[1]!, body: buf.join('\n') }); buf = []; continue; }
    if (/^\((?:pass|skip|todo)\) /.test(l)) { buf = []; continue; }
    buf.push(l);
  }
  return out;
}

/** The `+   "…",` items of a bun toEqual([]) diff. */
function receivedItems(body: string): string[] {
  const items: string[] = [];
  for (const l of body.split('\n')) {
    const m = /^\+\s+("(?:[^"\\]|\\.)*"),?\s*$/.exec(l);
    if (!m) continue;
    try { items.push(JSON.parse(m[1]!) as string); } catch { items.push(m[1]!); }
  }
  return items;
}

const REDACTION_MSG = /private redaction would change code identifiers: (.+)$/m;
function redactionItems(text: string): AutofixItem[] | null {
  const m = REDACTION_MSG.exec(text);
  if (!m) return null;
  const items: AutofixItem[] = [];
  for (const part of m[1]!.replace(/\s*\(\+\d+ more\)\s*$/, '').split(/,\s*/)) {
    const p = /^(.+?):(\d+) ([A-Za-z_$][\w$]*)$/.exec(part.trim());
    if (p) items.push({ kind: 'quote-key', file: p[1]!, line: Number(p[2]), name: p[3]! });
  }
  return items.length ? items : null;
}

/**
 * The red steps' raw text → what the lane may fix. Fail closed: a red step it cannot read, a failing test it does not
 * know, or a known test with an item it does not know → `semantic` (then nothing is fixed at all).
 */
export function planAutofix(red: ReadonlyArray<{ step: string; text: string | null }>, policy: LandAutofixPolicy = loadLandAutofixPolicy()): AutofixPlan {
  const items: AutofixItem[] = [];
  const semantic: string[] = [];
  for (const { step, text } of red) {
    if (!AUTOFIX_STEPS.has(step)) { semantic.push(`${step}: not a mechanical step`); continue; }
    if (text === null) { semantic.push(`${step}: raw log unreadable`); continue; }
    if (step === 'diff-check') {
      let n = 0;
      for (const l of text.split('\n')) {
        const m = /^(.+?):(\d+): (trailing whitespace|new blank line at EOF)\.\s*$/.exec(l);
        if (m) { items.push({ kind: 'whitespace', file: m[1]!, line: Number(m[2]), ...(m[3] === 'new blank line at EOF' ? { eof: true } : {}) }); n++; }
        else if (/^.+?:\d+: .+\.\s*$/.test(l) && !l.startsWith('+')) semantic.push(`diff-check: ${l.trim().slice(0, 120)}`);
      }
      if (!n && !semantic.some(s => s.startsWith('diff-check'))) semantic.push('diff-check: no whitespace item found');
      continue;
    }
    const redaction = redactionItems(text);
    const fails = failBlocks(text);
    if (!fails.length && !redaction) { semantic.push(`${step}: red without a failing test or a redaction message`); continue; }
    if (redaction) items.push(...redaction);
    // bun prints every failing test twice: once with its error block, once more in the «N tests failed:» summary
    // (empty body). One entry per name, bodies joined — else the summary copy reads as an unknown red.
    const byName = new Map<string, string>();
    for (const f of fails) byName.set(f.name, `${byName.get(f.name) ?? ''}\n${f.body}`);
    for (const [name, body] of byName) {
      if (REDACTION_MSG.test(body)) continue; // its items are above
      const got = [...new Set(receivedItems(body))];
      if (/\bNUMGUARD\b/.test(name) && got.length && got.every(x => x.startsWith('numeric-bound: '))) {
        for (const x of got) items.push({ kind: 'numguard', text: x.slice('numeric-bound: '.length) });
        continue;
      }
      // ① the rules re-review names «<fragment>: <rule>» pairs (a fragment-less PR names a placeholder → semantic)
      const pairs = got.map(x => /^(\.rules\/reviews\/[^\s:]+\.md): (\.rules\/[A-Za-z0-9._/-]+\.md)$/.exec(x));
      if (name.includes(policy.resha.test) && got.length && pairs.every(Boolean)) {
        for (const m of pairs) items.push({ kind: 'resha', file: m![1]!, rule: m![2]! });
        continue;
      }
      // ② a page the route lists do not know — the routes come from the PR's added pages, not from the message
      if (policy.route.tests.some(t => name.includes(t))) {
        if (!items.some(i => i.kind === 'route')) items.push({ kind: 'route' });
        continue;
      }
      semantic.push(`${step}: ${name.slice(0, 140)}`);
    }
  }
  return { items, semantic };
}

// ── Fixers (pure: text in, text out) ──────────────────────────────────────────────────────────────────────────────

const CODE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const scriptKind = (file: string) => /\.(?:tsx|jsx)$/i.test(file) ? ts.ScriptKind.TSX : /\.(?:js|mjs|cjs)$/i.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
// setParentNodes: fixQuoteKey reads node.parent to tell a property key from any other use of the name
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file)) as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
const PRINTER = ts.createPrinter({ removeComments: true });

/** Same program: no new parse error and the comment-free print is identical (catches template / JSX text edits). */
export function sameProgram(file: string, before: string, after: string): boolean {
  if (!CODE_FILE.test(file)) return true;
  const a = parse(file, before); const b = parse(file, after);
  if (b.parseDiagnostics.length > a.parseDiagnostics.length) return false;
  return PRINTER.printFile(a) === PRINTER.printFile(b);
}

/** Strip trailing blanks on the given 1-based lines (and trailing blank lines at EOF when `eof`). null = not the same program. */
export function fixWhitespace(file: string, text: string, lines: ReadonlySet<number>, eof: boolean): { text: string; fixed: number[] } | null {
  const ls = text.split('\n');
  const fixed: number[] = [];
  for (const n of lines) {
    const i = n - 1;
    if (i < 0 || i >= ls.length) continue;
    const s = ls[i]!.replace(/[ \t]+$/, '');
    if (s !== ls[i]) { ls[i] = s; fixed.push(n); }
  }
  let out = ls.join('\n');
  if (eof) { const t = out.replace(/(?:\n[ \t]*)+$/, '\n'); if (t !== out) { out = t; fixed.push(ls.length); } }
  if (!fixed.length) return { text, fixed };
  return sameProgram(file, text, out) ? { text: out, fixed: fixed.sort((a, b) => a - b) } : null;
}

/** A provenance comment line above each given 1-based line (same indent). null = not the same program (template · JSX text). */
export function fixNumguard(file: string, text: string, lines: ReadonlySet<number>, pr: number): { text: string; fixed: number[] } | null {
  const ls = text.split('\n');
  const out: string[] = [];
  const fixed: number[] = [];
  ls.forEach((l, i) => {
    if (lines.has(i + 1)) {
      const prev = out[out.length - 1] ?? '';
      // already carries a source comment right above (an earlier autofix): leave it
      if (!/(?:\/\/|\/\*)\s*(?:출처|근거|source)\s*[:：]/i.test(prev)) {
        out.push(`${/^\s*/.exec(l)![0]}// 출처: #${pr} — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)`);
        fixed.push(i + 1);
      }
    }
    out.push(l);
  });
  const t = out.join('\n');
  if (!fixed.length) return { text, fixed };
  return sameProgram(file, text, t) ? { text: t, fixed } : null;
}

/** Quote identifier `name` on the given 1-based lines where it names a property. Any other use → null (semantic). */
export function fixQuoteKey(file: string, text: string, lines: ReadonlySet<number>, name: string): { text: string; fixed: number[] } | null {
  if (!CODE_FILE.test(file)) return null;
  const sf = parse(file, text);
  const spans: Array<{ start: number; end: number; line: number }> = [];
  let bad = false;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (lines.has(line)) {
        const p = node.parent;
        const isKey = !!p && (ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p)
          || ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isEnumMember(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p)) && p.name === node;
        const isBindingKey = !!p && ts.isBindingElement(p) && p.propertyName === node;
        if (isKey || isBindingKey) spans.push({ start: node.getStart(sf), end: node.getEnd(), line });
        else bad = true; // shorthand · dotted access · a variable — renaming it changes the program
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (bad || !spans.length) return null;
  let out = text;
  for (const s of [...spans].sort((a, b) => b.start - a.start)) out = `${out.slice(0, s.start)}'${name}'${out.slice(s.end)}`;
  if (parse(file, out).parseDiagnostics.length > sf.parseDiagnostics.length) return null;
  return { text: out, fixed: [...new Set(spans.map(s => s.line))].sort((a, b) => a - b) };
}

// ── LAND-AUTOFIX-RESHA-ROUTES ① resha (pure) ─────────────────────────────────────────────────────────────────────

/** `sources:` front matter paths of a .rules file (the reading test/rules-contract.test.ts parseSources does). */
export function ruleSources(text: string): string[] {
  const end = text.indexOf('\n---', 4);
  if (!text.startsWith('---\n') || end === -1) return [];
  const fm = text.slice(4, end);
  const at = fm.indexOf('\nsources:');
  if (at === -1) return [];
  const out: string[] = [];
  for (const line of fm.slice(at + 1).split('\n').slice(1)) {
    const m = /^\s+-\s+(\S+)/.exec(line);
    if (!m) break;
    out.push(m[1]!.split('#')[0]!);
  }
  return out;
}

/** `- rule: <rule> | sources: a@sha256:…, b@… | decision: …` lines of a review fragment. */
export function reviewRecords(text: string): Array<{ rule: string; sources: string[] }> {
  const out: Array<{ rule: string; sources: string[] }> = [];
  for (const line of text.split('\n')) {
    const m = /^- rule: (\.rules\/[A-Za-z0-9._/-]+\.md) \| sources: ([^|]+) \| decision: .+$/.exec(line.trim());
    if (m) out.push({ rule: m[1]!, sources: m[2]!.split(',').map(x => x.trim()).filter(Boolean) });
  }
  return out;
}

/** The added / removed lines of a unified diff, trimmed — a change without its context or its line numbers. */
export function changedLinesOf(diff: string): string {
  return diff.split('\n').filter(l => /^[+-]/.test(l) && !/^(?:\+\+\+|---) /.test(l)).map(l => `${l[0]}${l.slice(1).trim()}`).join('\n');
}

export const sha256Of = (text: string | Uint8Array): string => `sha256:${createHash('sha256').update(text).digest('hex')}`;

/** The fragment path rules-contract derives from a work-item (branch) name. */
export const reviewFragmentPath = (reviewDir: string, branch: string): string => `${reviewDir}/${encodeURIComponent(branch.trim())}.md`;

// ── LAND-AUTOFIX-RESHA-ROUTES ② route (pure) ─────────────────────────────────────────────────────────────────────

/** Added page files under `appDir` → their App Router routes (route groups dropped). A dynamic segment → semantic. */
export function pageRoutes(added: readonly string[], appDir: string): { routes: string[] } | { semantic: string } {
  const routes: string[] = [];
  const prefix = `${appDir.replace(/\/+$/, '')}/`;
  for (const f of added) {
    if (!f.startsWith(prefix)) continue;
    const rest = f.slice(prefix.length).split('/');
    if (!/^page\.(?:ts|tsx|js|jsx)$/.test(rest.at(-1) ?? '')) continue;
    const segs = rest.slice(0, -1).filter(x => !/^\(.+\)$/.test(x));
    if (segs.some(x => x.startsWith('[') || x.startsWith('@') || x.startsWith('_'))) return { semantic: `route: ${f} is a dynamic / parallel / private segment — a human registers it` };
    routes.push(`/${segs.join('/')}`);
  }
  return { routes: [...new Set(routes)].sort() };
}

/** Insert `route` into the one-line `const retainedRoutes = [...]` list in sorted place. null = no such list. */
export function addRetainedRoute(text: string, route: string): string | null {
  const m = /^(const retainedRoutes = \[)([^\]\n]*)(\];)$/m.exec(text);
  if (!m) return null;
  const items = [...m[2]!.matchAll(/'([^']*)'/g)].map(x => x[1]!);
  if (items.includes(route)) return text;
  const next = [...items, route].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return text.slice(0, m.index) + m[1] + next.map(x => `'${x}'`).join(', ') + m[3] + text.slice(m.index + m[0].length);
}

/** Add `'<route>': { pwa: '<tier>' }` as the last entry of FEATURE_MATURITY.pwaRoute. null = block not found. */
export function addMaturityRoute(text: string, route: string, tier: string, note: string): string | null {
  if (text.includes(`'${route}': {`)) return text;
  const ls = text.split('\n');
  const open = ls.findIndex(l => /^\s*pwaRoute:\s*\{\s*$/.test(l));
  if (open < 0) return null;
  const indent = /^\s*/.exec(ls[open]!)![0];
  const close = ls.findIndex((l, i) => i > open && l === `${indent}},`);
  if (close < 0) return null;
  ls.splice(close, 0, `${indent}  // ${note}`, `${indent}  '${route}': { pwa: '${tier}' },`);
  return ls.join('\n');
}

/** Add `{ href, category, reason }` as the last NON_MENU_SIDEBAR_ROUTES entry. null = list not found. */
export function addNavRoute(text: string, route: string, category: string, reason: string): string | null {
  if (text.includes(`{ href: '${route}',`)) return text;
  const ls = text.split('\n');
  const open = ls.findIndex(l => /^export const NON_MENU_SIDEBAR_ROUTES\b.*=\s*\[\s*$/.test(l));
  if (open < 0) return null;
  const close = ls.findIndex((l, i) => i > open && l === '];');
  if (close < 0) return null;
  ls.splice(close, 0, `  { href: '${route}', category: '${category}', reason: '${reason.replace(/'/g, '’')}' },`);
  return ls.join('\n');
}

/** What editsFor needs for the merge-first kinds (resha · route) — the lane builds it on the tree merged with main. */
export interface AutofixCtx {
  policy: LandAutofixPolicy;
  branch: string;
  /** Paths the merged tree changes vs main · paths the PR adds (status A vs main). */
  changed: ReadonlySet<string>;
  newFiles: readonly string[];
  /** main's content of a path (null = absent). */
  baseRead(file: string): string | null;
  /** The PR's own change on `file` now equals its own change at the commit whose `file` hashed to `reviewedHash`. */
  ownChangeSame(file: string, reviewedHash: string): boolean;
}

// ── PR-added lines ────────────────────────────────────────────────────────────────────────────────────────────────

/** `git diff -U0 base head` → file → 1-based head line numbers the PR added. */
export function addedLines(diff: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  let file = '';
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) { file = l.startsWith('+++ b/') ? l.slice(6) : ''; continue; }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h && file) {
      const start = Number(h[1]); const count = h[2] === undefined ? 1 : Number(h[2]);
      const set = out.get(file) ?? new Set<number>();
      for (let k = 0; k < count; k++) set.add(start + k);
      out.set(file, set);
    }
  }
  return out;
}

/**
 * Plan → concrete edits on the head tree. `read(file)` = head content (null = missing). Returns the new contents and
 * what was fixed, or a semantic reason (nothing is written then).
 */
export function editsFor(plan: AutofixPlan, pr: number, added: ReadonlyMap<string, ReadonlySet<number>>, read: (file: string) => string | null, ctx?: AutofixCtx):
  { files: Map<string, string>; applied: AppliedFix[] } | { semantic: string } {
  if (plan.semantic.length) return { semantic: plan.semantic.join(' · ') };
  if (!plan.items.length) return { semantic: 'no mechanical item in the RED' };
  const files = new Map<string, string>();
  const applied: AppliedFix[] = [];
  const cur = (f: string) => files.get(f) ?? read(f);
  // whitespace: every PR-added line of a named file (diff --check flags exactly those) · EOF when named
  const ws = new Map<string, { eof: boolean }>();
  for (const it of plan.items) if (it.kind === 'whitespace' && it.file) ws.set(it.file, { eof: (ws.get(it.file)?.eof ?? false) || !!it.eof });
  for (const [file, o] of ws) {
    const text = cur(file);
    if (text === null) return { semantic: `whitespace: ${file} missing on the head` };
    const r = fixWhitespace(file, text, new Set(added.get(file) ?? []), o.eof);
    if (!r) return { semantic: `whitespace: ${file} — the edit would change the program (inside a template / JSX text)` };
    if (!r.fixed.length) return { semantic: `whitespace: ${file} — nothing to strip on the PR's lines` };
    files.set(file, r.text); applied.push(...r.fixed.map(line => ({ kind: 'whitespace' as const, file, line })));
  }
  // numguard: PR-added lines whose trimmed text is the violation text (the ratchet names text, not a place)
  const ng = plan.items.filter(it => it.kind === 'numguard').map(it => it.text ?? '');
  if (ng.length) {
    const want = new Set(ng);
    const hit = new Set<string>();
    for (const [file, set] of added) {
      if (!/^(?:src|apps|scripts|test)\//.test(file)) continue;
      const text = cur(file);
      if (text === null) continue;
      const ls = text.split('\n');
      const lines = new Set([...set].filter(n => want.has((ls[n - 1] ?? '').trim())));
      if (!lines.size) continue;
      const r = fixNumguard(file, text, lines, pr);
      if (!r) return { semantic: `numguard: ${file} — a comment line there would change the program (template / JSX text)` };
      for (const n of lines) hit.add((ls[n - 1] ?? '').trim());
      files.set(file, r.text); applied.push(...r.fixed.map(line => ({ kind: 'numguard' as const, file, line })));
    }
    const missing = [...want].filter(x => !hit.has(x));
    if (missing.length) return { semantic: `numguard: no PR-added line reads «${missing[0]!.slice(0, 80)}»` };
  }
  // quote-key: the named identifier on PR-added lines of the named file
  const qk = new Map<string, Set<string>>();
  for (const it of plan.items) if (it.kind === 'quote-key' && it.file && it.name) qk.set(it.file, (qk.get(it.file) ?? new Set()).add(it.name));
  for (const [file, names] of qk) {
    let text = cur(file);
    if (text === null) return { semantic: `quote-key: ${file} missing on the head` };
    const lines = new Set(added.get(file) ?? []);
    for (const name of names) {
      const r = fixQuoteKey(file, text, lines, name);
      if (!r) return { semantic: `quote-key: ${file} uses «${name}» as more than a property key on the PR's lines (or not on them)` };
      text = r.text; applied.push(...r.fixed.map(line => ({ kind: 'quote-key' as const, file, line })));
    }
    files.set(file, text);
  }
  if (plan.items.some(it => MERGE_FIRST.has(it.kind)) && !ctx) return { semantic: 'resha / route need the tree merged with main' };
  // ① resha: one appended re-review line per (fragment, rule) — every affected source at its merged-tree sha
  const rs = plan.items.filter(it => it.kind === 'resha');
  if (rs.length && ctx) {
    const want = reviewFragmentPath(ctx.policy.resha.reviewDir, ctx.branch);
    for (const it of rs) {
      const frag = it.file!; const rule = it.rule!;
      if (frag !== want) return { semantic: `resha: ${frag} is not this branch's fragment (${want})` };
      const current = cur(frag);
      if (current === null) return { semantic: `resha: ${frag} missing` };
      const base = ctx.baseRead(frag) ?? '';
      if (!current.startsWith(base)) return { semantic: `resha: ${frag} is not append-only over main` };
      const ruleText = cur(rule);
      if (ruleText === null) return { semantic: `resha: ${rule} missing` };
      const affected = ruleSources(ruleText).filter(x => ctx.changed.has(x));
      if (!affected.length) return { semantic: `resha: ${rule} names no source this PR changes` };
      const reviewed = reviewRecords(current.slice(base.length)).filter(r => r.rule === rule).flatMap(r => r.sources);
      if (!reviewed.length) return { semantic: `resha: no earlier review of ${rule} in ${frag} — the first review is the author's` };
      const now: string[] = [];
      let stale = 0;
      for (const src of affected) {
        const text = cur(src);
        if (text === null) return { semantic: `resha: ${src} deleted — the author re-reviews it` };
        const hash = sha256Of(text);
        now.push(`${src}@${hash}`);
        if (reviewed.includes(`${src}@${hash}`)) continue;
        const prev = [...reviewed].reverse().find(x => x.startsWith(`${src}@sha256:`));
        if (!prev) return { semantic: `resha: ${src} was never reviewed under ${rule}` };
        if (!ctx.ownChangeSame(src, prev.slice(src.length + 1))) return { semantic: `resha: the PR's own change on ${src} differs from the reviewed one — the author re-reviews it` };
        stale++;
      }
      if (!stale) continue;
      const line = `- rule: ${rule} | sources: ${now.join(', ')} | decision: ${ctx.policy.resha.decision}`;
      const before = files.get(frag) ?? current;
      files.set(frag, `${before}${before.endsWith('\n') || !before ? '' : '\n'}${line}\n`);
      applied.push({ kind: 'resha', file: frag, line: (files.get(frag)!.split('\n').length - 1) });
    }
    if (!applied.some(a => a.kind === 'resha')) return { semantic: 'resha: every affected source is already reviewed at its merged sha' };
  }
  // ② route: register each page the PR adds that the maturity table does not know yet
  if (plan.items.some(it => it.kind === 'route') && ctx) {
    const rp = ctx.policy.route;
    const pages = pageRoutes(ctx.newFiles, rp.appDir);
    if ('semantic' in pages) return pages;
    const maturity = cur(rp.maturityFile);
    if (maturity === null) return { semantic: `route: ${rp.maturityFile} missing` };
    const routes = pages.routes.filter(r => !maturity.includes(`'${r}': {`));
    if (!routes.length) return { semantic: 'route: the PR adds no unregistered page — not this shape' };
    const note = (r: string) => `#${pr} — ${r} 새 PWA 화면 (착지 자동 등록 · LAND-AUTOFIX-RESHA-ROUTES)`;
    const edit = (file: string, fn: (t: string, r: string) => string | null, optional = false): { semantic: string } | null => {
      let t = cur(file);
      if (t === null) return optional ? null : { semantic: `route: ${file} missing` };
      const before = t;
      for (const r of routes) { const n = fn(t, r); if (n === null) return { semantic: `route: ${file} has no list to register ${r} in` }; t = n; }
      if (t === before) return null;
      if (CODE_FILE.test(file) && parse(file, t).parseDiagnostics.length > parse(file, before).parseDiagnostics.length) return { semantic: `route: registering in ${file} breaks its parse` };
      files.set(file, t); applied.push({ kind: 'route', file, line: 0 });
      return null;
    };
    const bad = edit(rp.maturityFile, (t, r) => addMaturityRoute(t, r, rp.tier, note(r)))
      ?? edit(rp.navFile, (t, r) => addNavRoute(t, r, rp.navCategory, note(r)))
      ?? rp.retainedRouteFiles.map(f => edit(f, addRetainedRoute, true)).find(Boolean) ?? null;
    if (bad) return bad;
  }
  return { files, applied };
}

// ── Apply on the PR branch ────────────────────────────────────────────────────────────────────────────────────────

export type AutofixResult =
  | { result: 'fixed'; newHead: string; applied: AppliedFix[]; pushed: boolean }
  | { result: 'semantic'; why: string }
  | { result: 'author-active'; why: string }
  | { result: 'head-moved' | 'closed' | 'busy' | 'error'; why: string };

export interface AutofixInput {
  repo: string; pr: number; head: string; branch: string;
  /** The red steps' raw text (planAutofix input). */
  red: ReadonlyArray<{ step: string; text: string | null }>;
  lockDir?: string;
  /** false = compute and verify, do not push (sim / dry). */
  push?: boolean;
  nowMs?: number;
  stillOpen?: () => boolean;
  gitFor?: (cwd: string) => GitRun;
  /** graphs/policies/land-autofix.yaml (default: the repo's). */
  policy?: LandAutofixPolicy;
}

const sha = (r: { status: number | null; stdout: string }): string | null => { const s = r.stdout.trim().toLowerCase(); return r.status === 0 && SHA40.test(s) ? s : null; };
const kindCount = (a: readonly AppliedFix[]) => (['whitespace', 'numguard', 'quote-key', 'resha', 'route'] as const).filter(k => k === 'whitespace' || k === 'numguard' || k === 'quote-key' || a.some(x => x.kind === k)).map(k => `${k} ${a.filter(x => x.kind === k).length}`).join(' · ');

export function autofixPr(o: AutofixInput): AutofixResult {
  const policy = o.policy ?? loadLandAutofixPolicy();
  const plan = planAutofix(o.red, policy);
  if (plan.semantic.length) return { result: 'semantic', why: plan.semantic.join(' · ').slice(0, 400) };
  if (!plan.items.length) return { result: 'semantic', why: 'no mechanical item in the RED' };
  const lockDir = o.lockDir ?? join(tmpdir(), 'git-smart-locks');
  const release = acquirePrLock(lockDir, o.pr);
  if (!release) return { result: 'busy', why: `another smart-merge / autofix holds #${o.pr} (${lockHolder(lockDir, o.pr) ?? '?'})` };
  const mk = o.gitFor ?? ((cwd: string) => gitAt(cwd));
  const repo = mk(o.repo);
  let dir = '';
  let wt = '';
  try {
    const remoteRef = `refs/remotes/origin/${o.branch}`;
    const fetch = repo(['fetch', '-q', 'origin', 'main', `+refs/heads/${o.branch}:${remoteRef}`]);
    if (fetch.status !== 0) return { result: 'error', why: `fetch failed: ${fetch.stderr.trim().slice(0, 120)}` };
    const head = sha(repo(['rev-parse', '--verify', `${remoteRef}^{commit}`]));
    if (!head || head !== o.head.toLowerCase()) return { result: 'head-moved', why: `branch ${o.branch} is at ${head?.slice(0, 12) ?? '?'} (RED was ${o.head.slice(0, 12)})` };
    // The author is quiet: the RED head is old enough, or the land graph wrote it (a smart-merge / earlier autofix).
    const who = repo(['log', '-1', '--format=%ct %ce', head]).stdout.trim().split(' ');
    const ageMs = (o.nowMs ?? Date.now()) - Number(who[0]) * 1000;
    const byLandGraph = who[1] === SMART_MERGE_IDENTITY[3]!.replace('user.email=', '');
    if (!byLandGraph && !(ageMs >= AUTHOR_QUIET_MS)) return { result: 'author-active', why: `head pushed ${Math.max(0, Math.round(ageMs / 60_000))} min ago — the author may still be fixing it` };
    const main = sha(repo(['rev-parse', '--verify', 'origin/main^{commit}']));
    const base = main ? sha(repo(['merge-base', main, head])) : null;
    if (!base) return { result: 'error', why: 'merge-base with origin/main unreadable' };
    const diff = repo(['diff', '-U0', '--no-color', '--no-ext-diff', base, head]);
    if (diff.status !== 0) return { result: 'error', why: 'PR diff unreadable' };
    dir = mkdtempSync(join(tmpdir(), `land-autofix-${o.pr}-`));
    wt = join(dir, 'wt');
    if (repo(['worktree', 'add', '-q', '--detach', wt, head]).status !== 0) return { result: 'error', why: 'worktree add failed' };
    const read = (f: string): string | null => { try { return readFileSync(join(wt, f), 'utf8'); } catch { return null; } };
    const w = mk(wt);
    // LAND-AUTOFIX-RESHA-ROUTES: resha / route are measured on the tree merged with main (pregate merge-main) — merge it
    // first. A conflict only in the route registration files takes main's side (the registration is redone below);
    // any other conflict belongs to the smart-merge refresh.
    let ctx: AutofixCtx | undefined;
    let prDiff = diff.stdout;
    const merged = plan.items.some(it => MERGE_FIRST.has(it.kind)) && main !== base;
    if (plan.items.some(it => MERGE_FIRST.has(it.kind))) {
      if (merged) {
        const mg = w([...SMART_MERGE_IDENTITY, 'merge', '--no-commit', '--no-ff', '-q', main!]);
        if (mg.status !== 0) {
          const conflicted = w(['diff', '--name-only', '--diff-filter=U']).stdout.split('\n').filter(Boolean);
          const rp = policy.route;
          const takeMain = new Set([rp.maturityFile, rp.navFile, ...rp.retainedRouteFiles]);
          const ok = conflicted.length > 0 && plan.items.some(it => it.kind === 'route') && conflicted.every(f => takeMain.has(f));
          if (!ok) { w(['merge', '--abort']); return { result: 'semantic', why: `merging main conflicts in ${conflicted.slice(0, 4).join(', ') || '?'} — the refresh lane owns it` }; }
          if (w(['checkout', '--theirs', '--', ...conflicted]).status !== 0 || w(['add', '--', ...conflicted]).status !== 0) { w(['merge', '--abort']); return { result: 'error', why: 'taking main\'s side of the registration files failed' }; }
        }
      }
      const vsMain = (args: string[]) => w(['diff', ...args, main!]).stdout;
      prDiff = vsMain(['-U0', '--no-color', '--no-ext-diff']);
      const ownNow = (file: string) => changedLinesOf(w(['diff', '--no-color', '--no-ext-diff', main!, '--', file]).stdout);
      ctx = {
        policy, branch: o.branch,
        changed: new Set(vsMain(['--name-only']).split('\n').filter(Boolean)),
        newFiles: vsMain(['--name-only', '--diff-filter=A']).split('\n').filter(Boolean),
        baseRead: (f) => { const r = repo(['show', `${main}:${f}`]); return r.status === 0 ? r.stdout : null; },
        ownChangeSame: (file, reviewedHash) => {
          const commits = repo(['rev-list', `--max-count=${policy.resha.commitScan}`, head, `^${main}`]).stdout.split('\n').filter(Boolean);
          for (const c of commits) {
            const blob = repo(['show', `${c}:${file}`]);
            if (blob.status !== 0 || sha256Of(blob.stdout) !== reviewedHash) continue;
            const mb = sha(repo(['merge-base', c, main!]));
            if (!mb) return false;
            return changedLinesOf(repo(['diff', '--no-color', '--no-ext-diff', mb, c, '--', file]).stdout) === ownNow(file);
          }
          return false;
        },
      };
    }
    const e = editsFor(plan, o.pr, addedLines(prDiff), read, ctx);
    if ('semantic' in e) { if (merged) w(['merge', '--abort']); return { result: 'semantic', why: e.semantic.slice(0, 400) }; }
    for (const [f, t] of e.files) writeFileSync(join(wt, f), t);
    if (w(['add', '--', ...e.files.keys()]).status !== 0) return { result: 'error', why: 'git add failed' };
    // own edits must not add whitespace errors either (after a merge: the edited files vs main, not main's own change)
    const check = merged ? w(['diff', '--cached', '--check', main!, '--', ...e.files.keys()]) : w(['diff', '--cached', '--check']);
    if (check.status !== 0) return { result: 'semantic', why: 'the autofix edit itself fails diff --check' };
    const msg = `autofix(land): mechanical pregate RED on #${o.pr} — ${kindCount(e.applied)}${merged ? ` (merged origin/main ${main!.slice(0, 12)} first)` : ''}\n\n`
      + `The land graph's autofix lane (LAND10-AUTOFIX-LANE) fixed only the lines the ratchets named:\n`
      + e.applied.map(a => `- ${a.kind} ${a.file}:${a.line}`).slice(0, 40).join('\n') + '\n\n'
      + `${AUTOFIX_TRAILER}: ${kindCount(e.applied)}`;
    const cm = w([...SMART_MERGE_IDENTITY, 'commit', '-q', '--no-verify', '-m', msg]);
    if (cm.status !== 0) return { result: 'error', why: `commit failed: ${(cm.stderr || cm.stdout).trim().slice(0, 120)}` };
    const newHead = sha(w(['rev-parse', 'HEAD']));
    if (!newHead) return { result: 'error', why: 'new head unreadable' };
    if (o.push === false) return { result: 'fixed', newHead, applied: e.applied, pushed: false };
    if (o.stillOpen && !o.stillOpen()) return { result: 'closed', why: `PR #${o.pr} closed during the autofix — nothing pushed` };
    const ls = repo(['ls-remote', 'origin', `refs/heads/${o.branch}`]);
    if (ls.status !== 0) return { result: 'error', why: `ls-remote failed: ${ls.stderr.trim().slice(0, 120)} — nothing pushed` };
    const now = ls.stdout.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (now !== head) return { result: 'head-moved', why: `branch moved to ${now.slice(0, 12) || '?'} during the autofix — nothing pushed` };
    // plain push: a fast-forward of the branch (never force)
    const push = repo(['push', '-q', 'origin', `${newHead}:refs/heads/${o.branch}`]);
    if (push.status !== 0) return { result: 'error', why: `push refused: ${push.stderr.trim().slice(0, 120)}` };
    return { result: 'fixed', newHead, applied: e.applied, pushed: true };
  } finally {
    if (wt) repo(['worktree', 'remove', '--force', wt]);
    if (dir) rmSync(dir, { recursive: true, force: true });
    release();
  }
}
