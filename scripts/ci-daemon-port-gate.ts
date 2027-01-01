/** Ratchet for daemon port literals in non-test TypeScript source. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';

const ROOT = join(import.meta.dir, '..');
const BASELINE_FILE = 'scripts/daemon-port-baseline.txt';
const PORT = '31415';
// Match standalone port numbers or :port in addresses, not digits embedded in filenames, import paths, or IDs.
const PORT_LITERAL_RE = new RegExp(`(?<![A-Za-z0-9_.\\-/])${PORT}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_])`);

type Hit = { lineNumber: number; line: string };
type DaemonPortGateIo = {
  args?: readonly string[];
  cwd?: string;
  scan?: () => Map<string, Hit[]>;
  loadBaseline?: () => Map<string, number>;
  writeBaseline?: (entries: Map<string, number>) => void;
  log?: (message: string) => void;
  error?: (message: string) => void;
};

/** Only comment-only lines are ignored; executable code with trailing comments is counted. */
export function scanDaemonPortSource(source: string): Hit[] {
  let inBlockComment = false;
  let quote: "'" | '"' | null = null;
  const frames: Array<{ kind: 'template' } | { kind: 'expression'; depth: number }> = [];
  return source.split('\n').flatMap((line, index) => {
    let code = '';
    for (let offset = 0; offset < line.length;) {
      const char = line[offset]!;
      const next = line[offset + 1];
      const frame = frames.at(-1);
      if (frame?.kind === 'template') {
        if (char === '\\' && next !== undefined) {
          code += char + next;
          offset += 2;
        } else if (char === '$' && next === '{') {
          code += '${';
          frames.push({ kind: 'expression', depth: 0 });
          offset += 2;
        } else {
          code += char;
          if (char === '`') frames.pop();
          offset++;
        }
      } else if (inBlockComment) {
        if (char === '*' && next === '/') {
          inBlockComment = false;
          offset += 2;
        } else offset++;
      } else if (quote) {
        code += char;
        if (char === '\\' && next !== undefined) {
          code += next;
          offset += 2;
        } else {
          if (char === quote) quote = null;
          offset++;
        }
      } else if (char === '/' && next === '*') {
        inBlockComment = true;
        offset += 2;
      } else if (char === '/' && next === '/') {
        break;
      } else {
        code += char;
        if (char === "'" || char === '"') quote = char;
        else if (char === '`') frames.push({ kind: 'template' });
        else if (frame?.kind === 'expression') {
          if (char === '{') frame.depth++;
          else if (char === '}' && --frame.depth < 0) frames.pop();
        }
        offset++;
      }
    }
    quote = null;
    const trimmed = line.trim();
    return code.trim() && PORT_LITERAL_RE.test(code)
      ? [{ lineNumber: index + 1, line: trimmed }]
      : [];
  });
}

/** Mask only literal expected values of sim assertions, never the actual expression. */
function maskSimAssertionExpectations(source: string): string {
  const file = ts.createSourceFile('scene.ts', source, ts.ScriptTarget.Latest, true);
  const ranges: Array<[number, number]> = [];
  const literals = (node: ts.Expression): ts.Expression[] | null => {
    if (ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node];
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return [];
    if (ts.isParenthesizedExpression(node)) return literals(node.expression);
    if (ts.isArrayLiteralExpression(node)) {
      const children = node.elements.map(element => ts.isSpreadElement(element) ? null : literals(element));
      return children.some(child => child === null) ? null : children.flatMap(child => child!);
    }
    if (ts.isObjectLiteralExpression(node)) {
      const children = node.properties.map(property => ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) ? literals(property.initializer) : null);
      return children.some(child => child === null) ? null : children.flatMap(child => child!);
    }
    return null;
  };
  const maskCondition = (node: ts.Expression): void => {
    if (ts.isParenthesizedExpression(node)) return maskCondition(node.expression);
    if (!ts.isBinaryExpression(node)) return;
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      maskCondition(node.left);
      maskCondition(node.right);
    } else if (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && literals(node.left) === null) {
      for (const literal of literals(node.right) ?? []) ranges.push([literal.getStart(file), literal.end]);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'assert' && node.arguments[0]) {
      maskCondition(node.arguments[0]);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'assert'
      && ['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual'].includes(node.expression.name.text)) {
      const expected = node.arguments[1];
      if (expected) for (const literal of literals(expected) ?? []) ranges.push([literal.getStart(file), literal.end]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const chars = source.split('');
  for (const [start, end] of ranges) {
    for (let i = start; i < end; i++) if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
  }
  return chars.join('');
}

export function scanDaemonPorts(root = ROOT): Map<string, Hit[]> {
  const entries = new Map<string, Hit[]>();
  const src = join(root, 'src');
  if (!existsSync(src)) return entries;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.spec.ts')) {
        const source = readFileSync(path, 'utf8');
        const parts = relative(src, path).split(sep);
        const isSimScene = parts[0] === 'ux-sim' && parts[1] === 'sim-world';
        const scanned = isSimScene && source.includes(PORT) ? maskSimAssertionExpectations(source) : source;
        const lines = source.split('\n');
        const hits = scanDaemonPortSource(scanned).map(hit => ({ ...hit, line: lines[hit.lineNumber - 1]!.trim() }));
        if (hits.length) entries.set(relative(root, path), hits);
      }
    }
  };
  walk(src);
  return entries;
}

export function readDaemonPortBaseline(text: string): Map<string, number> {
  const baseline = new Map<string, number>();
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const match = /^(\d+)\t(src\/[^\t]+\.ts)$/.exec(line);
    if (!match) throw new Error(`Invalid daemon port baseline row: ${line}`);
    baseline.set(match[2]!, Number(match[1]));
  }
  return baseline;
}

export function renderDaemonPortBaseline(entries: Map<string, number>): string {
  const lines = [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([file, count]) => `${count}\t${file}`);
  const total = [...entries.values()].reduce((sum, count) => sum + count, 0);
  return [
    '# Daemon port literal baseline: non-comment lines in non-test src/**/*.ts, per file.',
    '# New files and increases fail. Migrate callers to the daemon endpoint resolver, then --update.',
    `# total=${total} files=${entries.size}`,
    ...lines,
    '',
  ].join('\n');
}

export function runDaemonPortGate(io: DaemonPortGateIo = {}): number {
  const args = io.args ?? process.argv.slice(2);
  const log = io.log ?? console.log;
  const error = io.error ?? console.error;
  const root = io.cwd ?? ROOT;
  if (args.some(arg => arg !== '--update')) {
    error('[daemon-port-gate] FAIL — only --update is supported; the gate always scans all source files.');
    return 1;
  }
  const current = io.scan ? io.scan() : scanDaemonPorts(root);
  const count = [...current.values()].reduce((sum, hits) => sum + hits.length, 0);
  log(`[daemon-port-gate] observed ${count} line(s) in ${current.size} file(s).`);
  const baselinePath = join(root, BASELINE_FILE);
  if (args.includes('--update')) {
    const counts = new Map([...current].map(([file, hits]) => [file, hits.length]));
    (io.writeBaseline ?? ((entries) => writeFileSync(baselinePath, renderDaemonPortBaseline(entries))))(counts);
    log(`[daemon-port-gate] baseline updated: ${count} line(s) in ${current.size} file(s).`);
    return 0;
  }
  if (!io.loadBaseline && !existsSync(baselinePath)) {
    error(`[daemon-port-gate] FAIL — missing baseline: ${baselinePath}; run --update to measure it.`);
    return 1;
  }
  const baseline = io.loadBaseline ? io.loadBaseline() : readDaemonPortBaseline(readFileSync(baselinePath, 'utf8'));
  let violations = 0;
  for (const [file, hits] of current) {
    const allowed = baseline.get(file) ?? 0;
    if (hits.length <= allowed) continue;
    violations++;
    error(`  ${file}: ${allowed} → ${hits.length} (+${hits.length - allowed} daemon port line(s))`);
    for (const hit of hits) error(`    ${file}:${hit.lineNumber}: ${hit.line.slice(0, 160)}`);
  }
  if (violations) {
    error('[daemon-port-gate] FAIL — replace new daemon port literals with resolveDaemonEndpoint (src/nexus/daemon-endpoint.ts).');
    return 1;
  }
  log('[daemon-port-gate] PASS — no new daemon port literals.');
  return 0;
}

if (import.meta.main) process.exit(runDaemonPortGate());
