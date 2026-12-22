import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { parseBoothStrings } from '../apps/desktop/src/booth-studio/booth-strings.js';
import { officeCatalog, type OfficeCatalog } from '../apps/desktop/src/office/i18n.js';

export interface OfficeLintIssue { file: string; line: number; code: string }
export const officeRoot = resolve(import.meta.dir, '..');
const catalogPath = 'graphs/policies/office-ui-strings.yaml';
const adapterPath = 'apps/desktop/src/office/i18n.ts';
// Match directory or filename boundaries, including newly arriving cell surfaces.
export function isOfficeSurface(path: string): boolean {
  return /^(apps\/(desktop|pwa)\/src|src\/(ui|display|expression))\//.test(path)
    && /(?:^|[\/._-])(office|rollout|helpdesk)(?:[\/._-]|$)/i.test(path)
    && /\.(?:[cm]?[jt]sx?|html)$/.test(path)
    && !/\.(test|spec)\./.test(path) && path !== adapterPath;
}

const catalogKey = /^(?:office|rollout|helpdesk)(?:\.[A-Za-z][\w-]*)+$/;
// DOM plumbing a person never reads. Everything not listed here (aria-label, title, alt, textContent …) stays rejected.
const plumbingAttributes = /^(?:role|href|id|class|type|data-[a-z0-9-]+)$/;
const plumbingProperties = new Set(['type', 'className', 'id']);

/** A literal in a DOM-plumbing position: tag name, attribute name, role/href/data value, CSS, comparison, URL scheme test. */
function isPlumbing(node: ts.Expression): boolean {
  const parent = node.parent;
  if (ts.isCallExpression(parent)) {
    const callee = ts.isPropertyAccessExpression(parent.expression) ? parent.expression.name.text
      : ts.isIdentifier(parent.expression) ? parent.expression.text : '';
    const index = parent.arguments.indexOf(node);
    if (index === 0) return ['createElement', 'element', 'setAttribute', 'startsWith'].includes(callee);
    const name = parent.arguments[0];
    return index === 1 && callee === 'setAttribute' && !!name && ts.isStringLiteralLike(name) && plumbingAttributes.test(name.text);
  }
  if (!ts.isBinaryExpression(parent)) return false;
  if ([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind)) return true;
  if (parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken || parent.right !== node || !ts.isPropertyAccessExpression(parent.left)) return false;
  const target = parent.left;
  return plumbingProperties.has(target.name.text)
    || (ts.isPropertyAccessExpression(target.expression) && target.expression.name.text === 'style');
}

// State names, event types and ids: lower-case machine tokens, or the empty string.
const machineToken = /^(?:[a-z0-9]+(?:[-_.:/][a-z0-9]+)*)?$/;
const displayNames = /^(?:text|textContent|innerText|innerHTML|title|alt|label|placeholder|ariaLabel|aria-label|message|heading|description|caption)$/;

/** Whether a value ends up where a person reads it: JSX, a display attribute/property, or a node's text argument. */
function isDisplaySink(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)
    || (ts.isConditionalExpression(parent) && parent.condition !== node)
    || (ts.isBinaryExpression(parent) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.PlusToken]
      .includes(parent.operatorToken.kind))) return isDisplaySink(parent);
  if (ts.isJsxExpression(parent)) return !ts.isJsxAttribute(parent.parent) || isDisplaySink(parent);
  if (ts.isJsxAttribute(parent)) return !plumbingAttributes.test(parent.name.getText());
  if (ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) return displayNames.test(parent.name.getText().replace(/['"]/g, ''));
  if (ts.isBinaryExpression(parent)) return ts.isPropertyAccessExpression(parent.left) && displayNames.test(parent.left.name.text);
  if (!ts.isCallExpression(parent)) return false;
  const callee = ts.isPropertyAccessExpression(parent.expression) ? parent.expression.name.text
    : ts.isIdentifier(parent.expression) ? parent.expression.text : '';
  return ['element', 'setAttribute', 'createTextNode', 'append', 'replaceChildren', 'alert', 'confirm'].includes(callee);
}

/** UI boundary: a literal must be a catalog key, DOM plumbing or a machine token; copy goes through the catalog.
 * Diagnostics contain coordinates/codes only, never the rejected customer text. */
export function lintOfficeSource(file: string, source: string, strings: OfficeCatalog): OfficeLintIssue[] {
  const issues: OfficeLintIssue[] = [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
    file.endsWith('.html') || file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const report = (node: ts.Node, code: string) => issues.push({ file,
    line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1, code });
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxText(node) && node.text.trim()) report(node, 'literal');
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const parent = node.parent;
      const isName = (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node;
      const isKey = ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)
        && parent.expression.text === 'officeText' && parent.arguments[1] === node;
      if (ts.isStringLiteralLike(node) && (isKey || catalogKey.test(node.text))) {
        for (const locale of ['en', 'ko'] as const) {
          if (!Object.hasOwn(strings.locales[locale], node.text) || !strings.locales[locale][node.text]?.trim()) {
            report(node, `missing-${locale}`);
          }
        }
      } else if (!isName && !isPlumbing(node)
        && !(ts.isStringLiteralLike(node) && machineToken.test(node.text) && !isDisplaySink(node))
        && !(ts.isTemplateExpression(node) && ![node.head, ...node.templateSpans.map(s => s.literal)].some(s => s.text.trim()))) {
        report(node, 'literal');
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'officeText'
      && (!node.arguments[1] || !ts.isStringLiteralLike(node.arguments[1]))) report(node, 'dynamic-key');
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return issues;
}

export function runOfficeI18nLint(root = officeRoot, strings?: OfficeCatalog): OfficeLintIssue[] {
  const issues: OfficeLintIssue[] = [];
  let pack: OfficeCatalog;
  try {
    pack = strings ?? Bun.YAML.parse(readFileSync(join(root, catalogPath), 'utf8')) as OfficeCatalog;
    parseBoothStrings(pack); // Reuse the desktop key parity, blank and placeholder checks.
  } catch {
    issues.push({ file: catalogPath, line: 1, code: 'catalog-invalid' });
    // Partial catalogs still get source diagnostics; malformed shapes fail closed above.
    pack = strings ?? officeCatalog;
  }
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || ['node_modules', '.git', 'dist'].includes(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const file = relative(root, full).replaceAll('\\', '/');
        if (isOfficeSurface(file)) issues.push(...lintOfficeSource(file, readFileSync(full, 'utf8'), pack));
      }
    }
  }
  for (const folder of ['apps', 'src']) walk(join(root, folder));
  return issues;
}

if (import.meta.main) {
  const issues = runOfficeI18nLint();
  console.log(JSON.stringify({ ok: issues.length === 0, issues }));
  process.exitCode = issues.length ? 1 : 0;
}
