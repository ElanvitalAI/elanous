import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import ts from 'typescript';
import { isHostPathDocumentation, maskHostPathComments } from '../host-path-comments.js';

export interface HostPathViolation { file: string; line: number; text: string }

type FileImages = Record<string, { before: string; after: string }>;

function literals(file: string, source: string) {
  if (isHostPathDocumentation(file)) return [];
  const lineAt = (position: number) => source.slice(0, position).split('\n').length;
  const found: { key: string; line: number; text: string; start: number; end: number }[] = [];
  const scan = (text: string, offset: number) => {
    for (const match of text.matchAll(/(?:^|[\s"'\x60=:(\[,\-])((?:~|\$HOME)\/[\w.-]+(?:\/[^\s"'\x60,;)\]}]*)?)/gm)) {
      const path = match[1]!;
      const start = offset + match.index! + match[0].length - path.length;
      found.push({ key: path, text: path, start, end: start + path.length,
        line: lineAt(start) });
    }
  };
  if (!/\.[cm]?[jt]sx?$/i.test(file)) {
    const body = maskHostPathComments(source, file);
    scan(body, 0);
    // Shell and graph steps can embed JavaScript inside quoted commands.
    for (const match of body.matchAll(/\b(?:join|resolve)\s*\(\s*(?:os\.)?homedir\s*\(\s*\)\s*,\s*(['"\x60])([^'"\x60\r\n]+)\1/g)) {
      const start = match.index!;
      const end = start + match[0].length;
      found.push({ key: match[2]!, text: match[2]!, start, end,
        line: lineAt(end - 1) });
    }
    return found;
  }
  // Parsed only here: the TypeScript parser throws on valid text of other languages (Swift «{ @MainActor in await f() }»).
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) scan(node.getText(tree), node.getStart(tree));
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        (node.expression.text === 'join' || node.expression.text === 'resolve')) {
      const [home, path] = node.arguments;
      if (home && path && ts.isCallExpression(home) && home.arguments.length === 0 &&
          ((ts.isIdentifier(home.expression) && home.expression.text === 'homedir') ||
           (ts.isPropertyAccessExpression(home.expression) && ts.isIdentifier(home.expression.expression) &&
            home.expression.expression.text === 'os' && home.expression.name.text === 'homedir')) &&
          (ts.isStringLiteral(path) || ts.isNoSubstitutionTemplateLiteral(path))) {
        found.push({ key: path.text, line: lineAt(path.getStart(tree)),
          text: path.getText(tree), start: node.getStart(tree), end: path.getEnd() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** Compare complete syntax trees so existing literals and non-code examples remain baseline. */
export function findHostPathLiterals(diff: string, allowed: readonly string[] = [], files?: FileImages): HostPathViolation[] {
  if (!files) return findInHunks(diff, allowed);
  const violations: HostPathViolation[] = [];
  // A legacy path may move into the single layout policy only when the same
  // literal disappeared elsewhere in this diff. It is not allowed in callers.
  const removed = new Map<string, number>();
  const normalize = (key: string) => key.replace(/^\$HOME\//, '~/');
  for (const [file, { before, after }] of Object.entries(files)) {
    if (file === 'graphs/policies/elan-workdir.yaml' || /\.test\.tsx?$/.test(file) ||
        /(^|\/)(fixtures|__fixtures__|testdata)\//.test(file) || file.startsWith('src/ux-sim/sim-world/')) continue;
    const counts = new Map<string, number>();
    for (const item of literals(file, before)) counts.set(normalize(item.key), (counts.get(normalize(item.key)) ?? 0) + 1);
    for (const item of literals(file, after)) counts.set(normalize(item.key), (counts.get(normalize(item.key)) ?? 0) - 1);
    for (const [key, count] of counts) if (count > 0) removed.set(key, (removed.get(key) ?? 0) + count);
  }
  for (const [file, { before, after }] of Object.entries(files)) {
    if (/\.test\.tsx?$/.test(file) || /(^|\/)(fixtures|__fixtures__|testdata)\//.test(file) ||
        file.startsWith('src/ux-sim/sim-world/')) continue;
    const baseline = new Map<string, number>();
    for (const call of literals(file, before)) baseline.set(call.key, (baseline.get(call.key) ?? 0) + 1);
    for (const call of literals(file, after)) {
      const count = baseline.get(call.key) ?? 0;
      if (count) { baseline.set(call.key, count - 1); continue; }
      const top = call.key.replace(/^(~|\$HOME)\//, '').split('/')[0]!;
      if (top && !allowed.includes(top)) {
        let moved = false;
        if (file === 'graphs/policies/elan-workdir.yaml') {
          try {
            const current = parse(after)?.host_layout?.current;
            const line = after.split('\n')[call.line - 1] ?? '';
            const row = /^    ([\w/-]+):\s+(~\/[^\s#]+)\s*$/.exec(line);
            const key = normalize(call.key);
            if (row && current?.[row[1]!] === key && row[2] === key && (removed.get(key) ?? 0) > 0) {
              removed.set(key, removed.get(key)! - 1);
              moved = true;
            }
          } catch { /* malformed policy is not a migration */ }
        }
        if (!moved) violations.push({ file, line: call.line, text: call.text });
      }
    }
  }
  return violations;
}

/** Inspect changed expressions in each post-image hunk, preserving context. */
function findInHunks(diff: string, allowed: readonly string[]): HostPathViolation[] {
  const violations: HostPathViolation[] = [];
  let file = '';
  let line = 0;
  let lines: { text: string; line: number; added: boolean }[] = [];
  const flush = () => {
    if (!file || /\.test\.tsx?$/.test(file) || /(^|\/)(fixtures|__fixtures__|testdata)\//.test(file) ||
        file.startsWith('src/ux-sim/sim-world/')) { lines = []; return; }
    let source = '';
    const spans = lines.map(item => {
      const start = source.length;
      source += item.text + '\n';
      return { ...item, start, end: source.length };
    });
    for (const literal of literals(file, source)) {
      const top = literal.key.replace(/^(~|\$HOME)\//, '').split('/')[0]!;
      if (!top || allowed.includes(top)) continue;
      const changed = spans.find(item => item.added && item.start < literal.end && item.end > literal.start);
      if (changed) violations.push({ file, line: changed.line, text: changed.text.trim() });
    }
    lines = [];
  };
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) { flush(); file = raw.slice(4).replace(/^b\//, ''); continue; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk) { flush(); line = Number(hunk[1]); continue; }
    if (!file || raw.startsWith('---')) continue;
    if (raw.startsWith('+') || raw.startsWith(' ')) {
      lines.push({ text: raw.slice(1), line: line++, added: raw.startsWith('+') });
    }
  }
  flush();
  return violations;
}

/** Home top-level names a new literal may use: host_layout.root ⊕ tool_dotdirs (elan-workdir.yaml). */
export function allowedHomeTops(policy: unknown): string[] {
  const layout = (policy as { host_layout?: { root?: unknown; tool_dotdirs?: unknown } } | null)?.host_layout;
  if (typeof layout?.root !== 'string' || !layout.root.startsWith('~/')) throw new Error('invalid host_layout.root');
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    .map(value => value.replace(/^~\//, '').split('/')[0]!).filter(Boolean);
  return [layout.root.slice(2).split('/')[0]!, ...names(layout.tool_dotdirs)];
}

/** A picture or an icon file is no text: its bytes can spell `~/q` by chance (an .icns did, #60495). */
const textOf = (path: string): string => { const bytes = readFileSync(path); return bytes.includes(0) ? '' : bytes.toString('utf8'); };

export function runHostPathLiteralsGate(options: { cwd?: string; base?: string; diff?: string; files?: FileImages; log?: (line: string) => void } = {}): number {
  const cwd = options.cwd ?? join(import.meta.dir, '../..');
  const log = options.log ?? console.log;
  let diff = options.diff;
  let allowed: string[] = [];
  let files = options.files;
  if (diff === undefined) {
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }); // graph-nodes.ts passed 1 MB on 12-31, the size Node stops at by itself
    try {
      const ref = options.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
      const base = git('merge-base', ref, 'HEAD').trim();
      allowed = allowedHomeTops(parse(git('show', `${base}:graphs/policies/elan-workdir.yaml`)));
      const roots = ['src', 'scripts', 'apps', 'graphs'];
      diff = '';
      files = {};
      const changed = git('diff', '--name-only', '--no-renames', '-z', base, '--', ...roots);
      for (const file of changed.split('\0').filter(Boolean)) {
        const exists = git('ls-tree', '--name-only', base, '--', file).trim() === file;
        const before = exists ? git('show', `${base}:${file}`) : '';
        let after = '';
        try { after = textOf(join(cwd, file)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        files[file] = { before, after };
      }
      const untracked = git('ls-files', '--others', '--exclude-standard', '-z', '--', ...roots);
      for (const file of untracked.split('\0').filter(Boolean)) {
        const content = textOf(join(cwd, file));
        files[file] = { before: '', after: content };
      }
    } catch (error) {
      log(`host-path-literals: cannot read baseline: ${String(error)}`);
      return 1;
    }
  }
  const violations = findHostPathLiterals(diff, allowed, files);
  if (violations.length) {
    for (const violation of violations) log(`host-path-literals: ${violation.file}:${violation.line}: ${violation.text} — use hostPath`);
    return 1;
  }
  log('host-path-literals: ok');
  return 0;
}

if (import.meta.main) process.exitCode = runHostPathLiteralsGate();
