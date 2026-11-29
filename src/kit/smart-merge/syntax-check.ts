/**
 * SMART-MERGE-APPEND-UNION-CORRUPT (11-29 · P0): every file the ladder writes (structural · LLM · rerere) must still parse
 * before anything is pushed. The revert guard only sees removed lines; #39653 (entry-input-line-repaint-pty.test.ts) and
 * #40165 (search-bench.test.ts) were pushed unparsable / with a statement torn out of its test block.
 *   JS/TS family → Bun.Transpiler (the runtime that runs them · catches «"a" has already been declared» too)
 *   JSON / YAML  → validStructured (parse · unique keys)
 *   anything else → no parser here (true): the tests decide after the push.
 * Fail-closed: no Bun.Transpiler in this runtime → a code file counts as unparsable (the next ladder step / card).
 */
import { validStructured } from './structured-merge.js';

const CODE = /\.(?:[cm]?[jt]sx?)$/i;
export const codePath = (path: string): boolean => CODE.test(path);

type Loader = 'ts' | 'tsx' | 'js' | 'jsx';
const loaderFor = (path: string): Loader => /\.tsx$/i.test(path) ? 'tsx' : /\.[cm]?ts$/i.test(path) ? 'ts' : /\.jsx$/i.test(path) ? 'jsx' : 'js';
type Transpiler = { transformSync(code: string): string };
const transpilers = new Map<Loader, Transpiler>();

/** The first parse error of a code file · null = it parses (or the path is not code). */
export function codeParseError(path: string, text: string): string | null {
  if (!codePath(path)) return null;
  const B = (globalThis as { Bun?: { Transpiler?: new (o: { loader: Loader }) => Transpiler } }).Bun;
  if (!B?.Transpiler) return 'no parser in this runtime (Bun.Transpiler missing) — fail-closed';
  const loader = loaderFor(path);
  let t = transpilers.get(loader);
  if (!t) { t = new B.Transpiler({ loader }); transpilers.set(loader, t); }
  try { t.transformSync(text); return null; } catch (e) {
    const errs = (e as { errors?: Array<{ message?: string; position?: { line?: number } }> }).errors;
    const first = errs?.[0];
    return first ? `${first.message ?? 'parse error'}${first.position?.line ? ` (line ${first.position.line})` : ''}` : String(e).slice(0, 160);
  }
}

/** JSON / YAML parse ⊕ JS/TS parse — the ladder's push gate for one resolved file. */
export function validSyntax(path: string, text: string): boolean {
  return validStructured(path, text) && codeParseError(path, text) === null;
}
