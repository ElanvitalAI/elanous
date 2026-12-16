// Read-only worker. A timeout can discard a plan without leaving half a repair in the index.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import * as ts from 'typescript';
import { addedTestLines, changedRules, parseSources, ruleFiles } from '../../scripts/ratchets/changed-rules.js';
import { scanSource, judge, parseAllowlist, type Violation } from '../../scripts/ratchets/test-interference-patterns.js';
import { countSource, growth, readBaseline, isPolicySource } from '../../scripts/ratchets/policy-constants.js';
import { handRatchetPolicy } from './ratchet-preflight.js';

export interface Plan {
  edits: { file: string; before: string | null; after: string }[];
  notes: string[];
}

// Preserve local bindings (including aliases) by replacing only the awaited expression.
function hoist(file: string, text: string, fresh: Violation[], added: Set<number>): string {
  const hits = fresh.filter(v => v.form === 'body-dynamic-import' && added.has(v.line));
  if (!hits.length) return text;
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const imports = new Map<string, string>();
  const replacements: ts.AwaitExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isAwaitExpression(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      const arg = call.arguments[0];
      const line = tree.getLineAndCharacterOfPosition(call.getStart()).line + 1;
      if (call.expression.kind === ts.SyntaxKind.ImportKeyword && call.arguments.length === 1
        && ts.isStringLiteral(arg) && hits.some(h => h.line === line && h.text === call.getText())) {
        const key = arg.getText();
        let name = 'handModule' + imports.size;
        while (text.includes(name) || [...imports.values()].includes(name)) name += '_';
        if (!imports.has(key)) imports.set(key, name);
        replacements.push(node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  for (const node of replacements.reverse()) {
    const key = (node.expression as ts.CallExpression).arguments[0].getText();
    text = text.slice(0, node.getStart()) + imports.get(key) + text.slice(node.end);
  }
  const at = tree.statements.find(s => !ts.isImportDeclaration(s)
    && !(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)))?.getStart() ?? text.length;
  return text.slice(0, at) + [...imports].map(([key, name]) => `import * as ${name} from ${key};\n`).join('') + text.slice(at);
}

export function planHandRatchets(root: string, base: string, branch: string): Plan {
  const policy = handRatchetPolicy();
  root = realpathSync(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const changed = new Set(git('diff', '--cached', '--no-renames', '--name-only', '-z', base).split('\0').filter(Boolean));
  const added = addedTestLines(git('diff', '--cached', '--no-color', '--unified=0', base, '--', 'src', 'apps', 'test', 'scripts'));
  const plan: Plan = { edits: [], notes: [] };
  const read = (file: string) => {
    const path = join(root, file);
    if (!existsSync(path)) return null;
    if (!path.startsWith(root + '/') || realpathSync(path) !== path) throw new Error('symlink in changed source');
    return readFileSync(path, 'utf8');
  };
  const allowText = read(policy.allowlist);
  if (!existsSync(join(root, policy.baseline))) plan.notes.push('skip missing POLICY-CONSTANTS baseline · checking without exemptions');
  const allow = parseAllowlist(allowText ?? '');
  if (allowText === null) plan.notes.push('skip missing interference allowlist · checking without exemptions');
  const baseline = readBaseline(join(root, policy.baseline));
  for (const file of changed) {
    if (!/\.tsx?$/.test(file)) continue;
    const before = read(file);
    if (before === null) continue;
    let after = before;
    const lines = added.get(file) ?? new Set<number>();
    if (lines.size) {
      const source = before.split('\n');
      const violations = () => changedRules.numericGuardViolations(source.map((line, i) => lines.has(i + 1) ? line : '\u0001CTX:' + line));
      const bounds = violations();
      // Normalize an existing citation only. Never invent a source for a threshold.
      source.forEach((line, i) => {
        if (!lines.has(i + 1) || !bounds.includes('numeric-bound: ' + line.trim())) return;
        const cited = /^(\s*\/\/\s*)((?:#\d{4,}|docs\/|\.rules\/|R-[A-Z]+\d+).*)$/.exec(source[i - 1] ?? '');
        if (cited) source[i - 1] = cited[1] + 'source: ' + cited[2];
      });
      after = source.join('\n');
      if (after !== before) plan.notes.push('auto-fix NUMGUARD source · ' + file);
      if (violations().length) plan.notes.push('manual NUMGUARD · supply source in ' + file);
    }
    if (/\.test\.tsx?$/.test(file)) {
      const fresh = () => judge(scanSource(after, file), allow).fresh;
      const fixed = hoist(file, after, fresh(), lines);
      if (fixed !== after) plan.notes.push('auto-fix body-dynamic-import · ' + file);
      after = fixed;
      for (const hit of fresh()) plan.notes.push(`manual ${hit.form} · ${file}:${hit.line}`);
    } else if (isPolicySource(file) && growth(countSource(file, before), baseline).length) {
      // Keep importers valid. Move only explicitly named, self-contained fixture data.
      const target = join(dirname(file), policy.fixtureDir, basename(file));
      const dataOnly = before.trim().split(/\r?\n/).every(line => /^export const [A-Z_][A-Z_0-9]*\s*=\s*\d[\d_]*;?$/.test(line.trim()));
      if (/[.-]fixtures?\.ts$/.test(file) && dataOnly && !existsSync(join(root, target))) {
        plan.edits.push({ file: target, before: null, after: before });
        after = `export * from './${policy.fixtureDir}/${basename(file, '.ts')}.js';\n`;
        plan.notes.push('auto-fix POLICY-CONSTANTS · ' + target);
      } else plan.notes.push('manual POLICY-CONSTANTS · ' + file);
    }
    if (after !== before) plan.edits.push({ file, before, after });
  }
  const review = changedRules.ruleReviewFragmentPath(branch);
  const original = read(review);
  let appendix = original ?? '';
  let previous = '';
  if (git('ls-tree', '--name-only', base, '--', review).trim()) previous = git('show', base + ':' + review);
  if (!appendix.startsWith(previous)) {
    plan.notes.push('manual rule-review · restore append-only history in ' + review);
    return plan;
  }
  for (const path of ruleFiles(join(root, policy.rules))) {
    const rule = relative(root, path);
    const sources = parseSources(read(rule)!).map(s => s.split('#')[0]).filter(s => changed.has(s));
    if (!sources.length) continue;
    const hashes = new Map(sources.map(s => {
      const content = plan.edits.find(e => e.file === s)?.after ?? read(s);
      return [s, content === null ? 'deleted' : 'sha256:' + createHash('sha256').update(content).digest('hex')];
    }));
    if (!changedRules.unreviewedRules([{ path: rule, sources }], changed, review, appendix.slice(previous.length), hashes).length) continue;
    if (appendix && !appendix.endsWith('\n')) appendix += '\n';
    appendix += `- rule: ${rule} | sources: ${sources.map(s => s + '@' + hashes.get(s)).join(', ')} | decision: automated source hash check, wording requires reviewer confirmation\n`;
    plan.notes.push('auto-fix rule-review fragment · verify wording for ' + rule);
  }
  if (appendix !== (original ?? '')) plan.edits.push({ file: review, before: original, after: appendix });
  return plan;
}

if (import.meta.main) {
  const [root, base, branch] = process.argv.slice(2);
  process.stdout.write(JSON.stringify(planHandRatchets(root, base, branch)));
}
