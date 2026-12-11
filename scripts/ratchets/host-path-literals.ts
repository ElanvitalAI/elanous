import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import ts from 'typescript';

export interface HostPathViolation { file: string; line: number; text: string }

type FileImages = Record<string, { before: string; after: string }>;

function calls(file: string, source: string): { key: string; line: number; text: string }[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { key: string; line: number; text: string }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        (node.expression.text === 'join' || node.expression.text === 'resolve')) {
      const [home, path] = node.arguments;
      if (home && path && ts.isCallExpression(home) && home.arguments.length === 0 &&
          ((ts.isIdentifier(home.expression) && home.expression.text === 'homedir') ||
           (ts.isPropertyAccessExpression(home.expression) && ts.isIdentifier(home.expression.expression) &&
            home.expression.expression.text === 'os' && home.expression.name.text === 'homedir')) &&
          (ts.isStringLiteral(path) || ts.isNoSubstitutionTemplateLiteral(path))) {
        found.push({ key: path.text, line: tree.getLineAndCharacterOfPosition(path.getStart(tree)).line + 1,
          text: path.getText(tree) });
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
  for (const [file, { before, after }] of Object.entries(files)) {
    if (/\.test\.tsx?$/.test(file) || /(^|\/)(fixtures|__fixtures__|testdata)\//.test(file) ||
        file.startsWith('src/ux-sim/sim-world/')) continue;
    const baseline = new Map<string, number>();
    for (const call of calls(file, before)) baseline.set(call.key, (baseline.get(call.key) ?? 0) + 1);
    for (const call of calls(file, after)) {
      const count = baseline.get(call.key) ?? 0;
      if (count) { baseline.set(call.key, count - 1); continue; }
      const top = call.key.split('/')[0]!;
      if (top && !allowed.includes(top)) violations.push({ file, line: call.line, text: call.text });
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
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
      file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
          (node.expression.text === 'join' || node.expression.text === 'resolve')) {
        const [home, path] = node.arguments;
        if (home && path && ts.isCallExpression(home) && home.arguments.length === 0 &&
            ((ts.isIdentifier(home.expression) && home.expression.text === 'homedir') ||
             (ts.isPropertyAccessExpression(home.expression) && ts.isIdentifier(home.expression.expression) &&
              home.expression.expression.text === 'os' && home.expression.name.text === 'homedir')) &&
            (ts.isStringLiteral(path) || ts.isNoSubstitutionTemplateLiteral(path))) {
          const top = path.text.split('/')[0]!;
          if (top && !allowed.includes(top)) {
            const start = node.getStart(tree);
            const end = path.getEnd();
            const changed = spans.find(item => item.added && item.start < end && item.end > start);
            if (changed) violations.push({ file, line: changed.line, text: changed.text.trim() });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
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

/** Home top-level names a new literal may use: host_layout.root ⊕ tool_dotdirs ⊕ federation_roots (elan-workdir.yaml). */
export function allowedHomeTops(policy: unknown): string[] {
  const layout = (policy as { host_layout?: { root?: unknown; tool_dotdirs?: unknown; federation_roots?: unknown } } | null)?.host_layout;
  if (typeof layout?.root !== 'string' || !layout.root.startsWith('~/')) throw new Error('invalid host_layout.root');
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    .map(value => value.replace(/^~\//, '').split('/')[0]!).filter(Boolean);
  return [layout.root.slice(2).split('/')[0]!, ...names(layout.tool_dotdirs), ...names(layout.federation_roots)];
}

export function runHostPathLiteralsGate(options: { cwd?: string; base?: string; diff?: string; files?: FileImages; log?: (line: string) => void } = {}): number {
  const cwd = options.cwd ?? join(import.meta.dir, '../..');
  const log = options.log ?? console.log;
  let diff = options.diff;
  let allowed: string[] = [];
  let files = options.files;
  if (diff === undefined) {
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const ref = options.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
      const base = git('merge-base', ref, 'HEAD').trim();
      allowed = allowedHomeTops(parse(git('show', `${base}:graphs/policies/elan-workdir.yaml`)));
      diff = git('diff', '--no-ext-diff', '--no-color', '--unified=3', base, '--', 'src', 'scripts', 'apps');
      files = {};
      const changed = git('diff', '--name-only', '--no-renames', '-z', base, '--', 'src', 'scripts', 'apps');
      for (const file of changed.split('\0').filter(Boolean)) {
        const exists = git('ls-tree', '--name-only', base, '--', file).trim() === file;
        const before = exists ? git('show', `${base}:${file}`) : '';
        let after = '';
        try { after = readFileSync(join(cwd, file), 'utf8'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        files[file] = { before, after };
      }
      const untracked = git('ls-files', '--others', '--exclude-standard', '-z', '--', 'src', 'scripts', 'apps');
      for (const file of untracked.split('\0').filter(Boolean)) {
        const content = readFileSync(join(cwd, file), 'utf8');
        files[file] = { before: '', after: content };
        diff += `\n+++ b/${file}\n@@ -0,0 +1 @@\n${content.split('\n').map(line => `+${line}`).join('\n')}\n`;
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
