import { createRequire } from 'node:module';
import type ts from 'typescript';

export interface SourceSpan { start: number; end: number }

export const partialSourceNotice = 'Source truncated for this turn. Request missing files or line ranges under REQUIREMENTS: before treating unseen evidence as a defect. Lint (advisory): consider splitting this large file.';

// Use new-side coordinates. Context lines often start in an unrelated function.
// A pure deletion anchors at the seam on the surviving side.
function changedLines(diff: string): number[] {
  const lines = new Set<number>();
  let next: number | undefined;
  let deletion = false;
  for (const row of diff.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      if (deletion && next !== undefined) lines.add(next);
      next = Number(hunk[1]);
      deletion = false;
    } else if (next !== undefined) {
      if (row.startsWith('-')) { deletion = true; continue; }
      if (row.startsWith('\\')) continue;
      if (row.startsWith('+') || deletion) lines.add(next);
      deletion = false;
      if (/^[ +]/.test(row)) next++;
      else next = undefined;
    }
  }
  if (deletion && next !== undefined) lines.add(next);
  return [...lines].sort((a, b) => a - b);
}

export function changedFunctions(path: string, body: string, diff: string): SourceSpan[] {
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return [];
  const lines = changedLines(diff);
  if (!lines.length) return [];
  try {
    // Load the compiler only when a source file actually needs splitting.
    const compiler: typeof ts = createRequire(import.meta.url)('typescript');
    const file = compiler.createSourceFile(path, body, compiler.ScriptTarget.Latest);
    const spans: SourceSpan[] = [];
    let index = 0;
    function visit(node: ts.Node, parent?: ts.Node): void {
      if (index >= lines.length) return;
      if (compiler.isFunctionLike(node) && 'body' in node && node.body) {
        // A binding-only hunk can precede the arrow by several lines.
        const start = compiler.isArrowFunction(node) && parent && compiler.isVariableDeclaration(parent)
          && parent.initializer === node ? parent.getStart(file) : node.getStart(file);
        const first = file.getLineAndCharacterOfPosition(start).line + 1;
        const last = file.getLineAndCharacterOfPosition(node.end).line + 1;
        while (index < lines.length && lines[index]! < first) index++;
        if (lines[index]! <= last) {
          const lineStart = file.getPositionOfLineAndCharacter(first - 1, 0);
          // Keep the binding of an arrow function on its declaration line.
          spans.push({ start: Math.max(lineStart, spans.at(-1)?.end ?? 0), end: node.end });
        }
        return;
      }
      compiler.forEachChild(node, child => visit(child, node));
    }
    visit(file);
    return spans;
  } catch {
    // A malformed or deeply nested source must not suppress review.
    return [];
  }
}

// Avoid bisecting a changed function until it alone exceeds the turn budget.
export function splitSourceSpan(span: SourceSpan, cut: number, functions: SourceSpan[]): SourceSpan[] {
  const hit = functions.find(fn => fn.start < cut && cut < fn.end);
  if (hit) {
    const edges = [hit.start, hit.end].filter(edge => span.start < edge && edge < span.end);
    cut = edges.sort((a, b) => Math.abs(a - cut) - Math.abs(b - cut))[0] ?? cut;
  }
  return cut > span.start && cut < span.end
    ? [{ start: span.start, end: cut }, { start: cut, end: span.end }] : [span];
}

export function functionExcerpt(path: string, body: string, diff: string, limit: number): string {
  const parts: string[] = [];
  for (const { start, end } of changedFunctions(path, body, diff)) {
    const part = `// offset ${start}\n${body.slice(start, end)}`;
    if (part.length + 1 <= limit) {
      parts.push(part);
      limit -= part.length + 1;
    }
  }
  return parts.join('\n');
}
