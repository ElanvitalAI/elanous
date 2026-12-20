// LLM-CURVE-BYPASS-PATHS — the static check: every selection site in graphs/policies/llm/curve-door.yaml calls the usage-curve
// door inside its named function. bypass = sites without the door (must be 0) · missing = sites whose file or function is gone.
//   bun scripts/ratchets/llm-curve-door.ts          # lists every site · exit 1 on a bypass or a missing site
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const ROOT = join(import.meta.dir, '../..');
export const REGISTRY = join(ROOT, 'graphs/policies/llm/curve-door.yaml');

export interface Site { readonly file: string; readonly fn: string; readonly chooses: string }
export interface Registry { readonly door: RegExp; readonly sites: readonly Site[] }
export interface Verdict { readonly site: Site; readonly state: 'door' | 'bypass' | 'missing' }

export function readRegistry(path = REGISTRY): Registry {
  const y = parse(readFileSync(path, 'utf8')) as { version?: number; door?: string; sites?: Site[] };
  if (y.version !== 1 || typeof y.door !== 'string' || !Array.isArray(y.sites) || !y.sites.length) throw new Error(`${path}: version 1 · door · sites[] required`);
  return { door: new RegExp(y.door), sites: y.sites };
}

/** Comments become spaces (line breaks kept) — a door named in a comment is not a call. Strings are left alone: a regex literal with
 *  a quote in it would otherwise swallow real code, and a door name inside a string literal is not a pattern this repo writes. */
export function codeOnly(source: string): string {
  let out = ''; let i = 0; let quote = '';
  while (i < source.length) {
    const c = source[i]!; const n = source[i + 1];
    if (quote) { out += c; if (c === '\\') { out += n ?? ''; i += 2; continue; } if (c === quote || (c === '\n' && quote !== '`')) quote = ''; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < source.length && source[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && n === '*') { out += '  '; i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) { out += source[i] === '\n' ? '\n' : ' '; i++; } out += '  '; i += 2; continue; }
    out += c; i++;
  }
  return out;
}

/** The text of a named top-level function (declaration · `const fn = (…) =>`), from its head to its closing brace in column 0
 *  — a return type like `): { a: string }` cannot end it early · comments blanked · null = not found. */
export function functionBody(source: string, fn: string): string | null {
  const code = codeOnly(source);
  const head = new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function\\s+${fn}\\b|(?:const|let)\\s+${fn}\\s*=)`, 'm').exec(code);
  if (!head) return null;
  // the closing brace alone on its line (`}` / `};`) — a multi-line return type closes with `} {` and does not end the body
  const end = /\n\};?[ \t]*(?:\n|$)/.exec(code.slice(head.index));
  return end ? code.slice(head.index, head.index + end.index + 2) : null;
}

export function checkSites(reg: Registry, root = ROOT): Verdict[] {
  return reg.sites.map((site) => {
    const path = join(root, site.file);
    const body = existsSync(path) ? functionBody(readFileSync(path, 'utf8'), site.fn) : null;
    return { site, state: body === null ? 'missing' : reg.door.test(body) ? 'door' : 'bypass' };
  });
}

if (import.meta.main) {
  const verdicts = checkSites(readRegistry());
  for (const v of verdicts) console.log(`${v.state === 'door' ? 'ok    ' : v.state === 'bypass' ? 'BYPASS' : 'MISSING'} ${v.site.file} ${v.site.fn} — ${v.site.chooses}`);
  const bad = verdicts.filter((v) => v.state !== 'door');
  console.log(`llm-curve-door: ${verdicts.length} sites · bypass ${verdicts.filter((v) => v.state === 'bypass').length} · missing ${verdicts.filter((v) => v.state === 'missing').length}`);
  if (bad.length) { console.error('call the usage-curve door (kit/resource-facts/llm-mix.ts curveFactorFor · curveAllows · livePayerCurve) in each named function'); process.exit(1); }
}
