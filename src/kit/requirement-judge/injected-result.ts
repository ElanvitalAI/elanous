// JUDGE-RULE-NO-INJECTED-RESULT (OP 12-11 21:3x · HAND-30 #361470 · ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03 / #44729):
// a proof scene that assigns the measured KPI / result value through a fake brain or port (`greens = 11` inside a door) is no
// proof — the KPI must be computed from the scene's inputs. graphs/policies/judging.yaml `sim_evidence.injected_result` decides
// which identifiers are KPIs; this file finds their number-literal re-assignments in a scene's source text (code only · the
// literal alone on the right-hand side).
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export interface InjectedResultPolicy { readonly kpiTokens: readonly string[]; readonly maxHits?: number }
export interface InjectedResultHit { readonly line: number; readonly token: string; readonly text: string }

const policyFile = fileURLToPath(new URL('../../../graphs/policies/judging.yaml', import.meta.url));
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** No policy → no tokens → no hits (the rule lives in the YAML only). */
export const EMPTY_INJECTED_RESULT_POLICY: InjectedResultPolicy = { kpiTokens: [] };

export function loadInjectedResultPolicy(path: string = policyFile): InjectedResultPolicy {
  try {
    const y: unknown = parse(readFileSync(path, 'utf8'));
    const s = isRecord(y) && isRecord(y.sim_evidence) && isRecord(y.sim_evidence.injected_result) ? y.sim_evidence.injected_result : null;
    if (!s) return EMPTY_INJECTED_RESULT_POLICY;
    const tokens = Array.isArray(s.kpi_tokens) ? s.kpi_tokens.filter((t): t is string => typeof t === 'string' && /^[A-Za-z_$][\w$]*$/u.test(t)) : [];
    const maxHits = typeof s.max_hits === 'number' && Number.isInteger(s.max_hits) && s.max_hits >= 1 ? s.max_hits : undefined;
    return { kpiTokens: tokens, maxHits };
  } catch { return EMPTY_INJECTED_RESULT_POLICY; }
}

/** r1 core 2: the whole source as code only — block comments (mid-line · multi-line), line comments, string bodies, regex bodies
 *  and template text are blanked; a template's `${…}` stays code. Every newline is kept, so line numbers hold. */
/** Keywords after which a `/` opens a regex (an operand is expected) — after any other word it divides. */
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

export function codeOnlySource(src: string): string {
  type Frame = { kind: 'code'; braces: number } | { kind: 'tpl' };
  const stack: Frame[] = [{ kind: 'code', braces: 0 }];
  const blank = (t: string): string => t.replace(/[^\n]/gu, ' ');
  // r2: the token before a `/` decides regex vs division — prev = last significant char · prev2 = the one before it (adjacent ++/--)
  // · word = the identifier/number that ends at prev (whitespace between words starts a new one)
  let out = ''; let prev = ''; let prev2 = ''; let word = ''; let gap = false; let i = 0;
  const regexHere = (): boolean => {
    if (prev === '') return true;
    if (/[\w$]/u.test(prev)) return REGEX_AFTER_WORD.has(word); // identifier · number · keyword
    if (prev === ')' || prev === ']') return false;
    if ((prev === '+' || prev === '-') && prev2 === prev) return false; // postfix ++ / --
    return '(,=:[!&|?{};+-*%<>~^'.includes(prev);
  };
  while (i < src.length) {
    const c = src[i]!; const d = src[i + 1];
    const top = stack[stack.length - 1]!;
    if (top.kind === 'tpl') {
      if (c === '\\') { out += blank(src.slice(i, i + 2)); i += 2; continue; }
      if (c === '`') { out += c; stack.pop(); prev2 = ''; prev = ')'; word = ''; i++; continue; } // a template is an operand
      if (c === '$' && d === '{') { out += '${'; stack.push({ kind: 'code', braces: 0 }); prev2 = ''; prev = '{'; word = ''; i += 2; continue; }
      out += c === '\n' ? c : ' '; i++; continue;
    }
    if (c === '/' && d === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; out += blank(src.slice(i, end)); i = end; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; out += blank(src.slice(i, end)); i = end; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      const end = src[j] === c ? j + 1 : j;
      out += c + blank(src.slice(i + 1, src[j] === c ? j : end)) + (src[j] === c ? c : ''); prev2 = ''; prev = ')'; word = ''; i = end; continue; // a string is an operand
    }
    if (c === '`') { out += c; stack.push({ kind: 'tpl' }); i++; continue; }
    // a `/` where an operand is expected opens a regex literal (its body may hold quotes or `//`)
    if (c === '/' && regexHere()) {
      let j = i + 1; let cls = false;
      while (j < src.length && src[j] !== '\n' && (cls || src[j] !== '/')) { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
      if (src[j] === '/') { out += '/' + blank(src.slice(i + 1, j)) + '/'; prev2 = ''; prev = ')'; word = ''; i = j + 1; continue; } // a regex is an operand
    }
    if (c === '{' && top.kind === 'code') top.braces++;
    if (c === '}' && top.kind === 'code') {
      if (top.braces === 0 && stack.length > 1) { stack.pop(); out += c; prev = c; i++; continue; } // closes a template `${`
      top.braces--;
    }
    out += c;
    if (/\s/u.test(c)) gap = true;
    else {
      word = /[\w$]/u.test(c) ? (gap || !/[\w$]/u.test(prev) ? c : word + c) : '';
      prev2 = gap ? '' : prev; prev = c; gap = false;
    }
    i++;
  }
  return out;
}

/** A number literal (sign · hex/bin/oct · decimal/exponent · separators · bigint) — the whole right-hand side of an injection. */
const NUMBER = String.raw`-?\s*(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?`;

/** Pure: the lines of `source` that set a KPI token to a number literal and nothing else (`x = 11` · `o.x = 11` · `x += 8`).
 *  r1 core 1: the right-hand side must be the literal alone (`;` `,` `)` `}` `]` or end of line follows) — a computed value
 *  (`greens = 2 * inputs.length` · `greens = 10 + n`) is the scene measuring, never a hit. A `let/const/var` declaration is the
 *  scene's input and never a hit; a comparison (`==` · `===`) never is. Comments, strings and template text are not code. */
export function injectedResultHits(source: string, policy: InjectedResultPolicy = loadInjectedResultPolicy()): InjectedResultHit[] {
  if (!source || !policy.kpiTokens.length) return [];
  const alt = policy.kpiTokens.map(t => t.replace(/\$/gu, '\\$')).join('|');
  const assign = new RegExp(`(^|[^\\w$])((?:let|const|var)\\s+)?(${alt})\\s*(?:[+\\-*/]=|=(?![=>]))\\s*${NUMBER}\\s*(?=[;,)}\\]]|$)`, 'gu');
  const raw = source.split('\n');
  const hits: InjectedResultHit[] = [];
  codeOnlySource(source).split('\n').forEach((code, i) => {
    for (const m of code.matchAll(assign)) {
      if (m[2]) continue;
      hits.push({ line: i + 1, token: m[3]!, text: (raw[i] ?? '').trim().slice(0, 160) });
    }
  });
  return hits;
}

/** The refusal line for a scene with hits (null = the scene computes its KPI). */
export function injectedResultWhy(scene: string, file: string, hits: readonly InjectedResultHit[], policy: InjectedResultPolicy): string | null {
  if (!hits.length) return null;
  const shown = hits.slice(0, policy.maxHits ?? hits.length).map(h => `${file}:${h.line} assigns ${h.token}`).join(' · ');
  return `Scene ${scene} injects its measured KPI through a fake brain or port (JUDGE-RULE-NO-INJECTED-RESULT). Compute the KPI from scene inputs: ${shown}`;
}

/** Read a scene module file (repo-relative) and return its hits · unreadable → []. */
export function sceneFileInjectedHits(absPath: string, policy: InjectedResultPolicy = loadInjectedResultPolicy()): InjectedResultHit[] {
  try { return existsSync(absPath) ? injectedResultHits(readFileSync(absPath, 'utf8'), policy) : []; } catch { return []; }
}
