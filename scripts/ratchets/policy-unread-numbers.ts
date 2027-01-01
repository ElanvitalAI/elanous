/**
 * POLICY-UNREAD-NUMBERS — no policy YAML numeric value goes unread in product/script code.
 *
 * Scans `graphs/policies/**\/*.yaml` for leaf numeric fields (excluding metadata `schema` / `version`)
 * and checks whether each key (snake_case, kebab-case, or camelCase) is referenced in non-test
 * `src/`, `apps/`, `scripts/`, or `proprietary/` code. Existing unread keys are frozen in `policy-unread-numbers.baseline.json`
 * so the set can only shrink; any new unread numeric key fails the ratchet.
 *
 *   bun run scripts/ratchets/policy-unread-numbers.ts           # check (exit 1 on growth)
 *   bun run scripts/ratchets/policy-unread-numbers.ts --update  # re-snapshot baseline (shrink only)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'yaml';

export const ROOT = join(import.meta.dir, '..', '..');
export const BASELINE_PATH = join(import.meta.dir, 'policy-unread-numbers.baseline.json');

const SKIP_TOP_KEYS = new Set(['schema', 'version']);
const CODE_EXT = /\.(?:[cm]?tsx?|jsx?|sh|py)$/u;
const SKIP_DIRS = new Set(['node_modules', 'fixtures', '__fixtures__', 'dist', '.git']);

export interface NumericPolicyEntry {
  readonly path: string;
  readonly key: string;
  readonly value: number;
}

export function toCamelCase(key: string): string {
  return key.replace(/[-_]+([a-zA-Z0-9])/gu, (_, c: string) => c.toUpperCase());
}

/** Pure: extract all leaf numeric entries from a policy YAML document. */
export function extractNumericPolicyKeys(yamlText: string): NumericPolicyEntry[] {
  let doc: unknown;
  try { doc = parse(yamlText); } catch { return []; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return [];
  const out: NumericPolicyEntry[] = [];
  const visit = (node: unknown, pathParts: string[], lastKey: string) => {
    if (typeof node === 'number' && Number.isFinite(node)) {
      if (pathParts.length === 1 && SKIP_TOP_KEYS.has(lastKey)) return;
      if (lastKey) out.push({ path: pathParts.join('.'), key: lastKey, value: node });
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) visit(node[i], [...pathParts, String(i)], lastKey);
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        visit(v, [...pathParts, k], k);
      }
    }
  };
  visit(doc, [], '');
  return out;
}

export function tokenizeCorpus(corpus: string, into: Set<string> = new Set()): Set<string> {
  for (const token of corpus.match(/[a-zA-Z0-9_-]+/gu) ?? []) {
    into.add(token);
  }
  return into;
}

export function isKeyReferencedInTokens(key: string, tokens: ReadonlySet<string>): boolean {
  return tokens.has(key) || tokens.has(toCamelCase(key));
}

/** Pure: return the dotted paths of numeric policy keys not referenced in `tokens` (or raw corpus string). */
export function findUnreadNumericKeys(yamlText: string, tokensOrCorpus: ReadonlySet<string> | string): string[] {
  const tokens = typeof tokensOrCorpus === 'string' ? tokenizeCorpus(tokensOrCorpus) : tokensOrCorpus;
  const unread: string[] = [];
  const seen = new Set<string>();
  for (const entry of extractNumericPolicyKeys(yamlText)) {
    if (seen.has(entry.path)) continue;
    if (!isKeyReferencedInTokens(entry.key, tokens)) {
      seen.add(entry.path);
      unread.push(entry.path);
    }
  }
  return unread.sort();
}

function walkFiles(dir: string, predicate: (rel: string) => boolean, out: string[], root: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkFiles(abs, predicate, out, root);
    } else {
      const rel = relative(root, abs).replaceAll('\\', '/');
      if (predicate(rel)) out.push(abs);
    }
  }
}

export function collectCodeTokens(root = ROOT): Set<string> {
  const files: string[] = [];
  const keep = (rel: string) => {
    if (!CODE_EXT.test(rel)) return false;
    if (/\.test\.[cm]?[jt]sx?$/u.test(rel) || rel.endsWith('.d.ts')) return false;
    if (rel.startsWith('scripts/ratchets/policy-unread-numbers')) return false;
    if (rel.startsWith('src/ux-sim/')) return false;
    return true;
  };
  walkFiles(join(root, 'src'), keep, files, root);
  walkFiles(join(root, 'apps'), keep, files, root);
  walkFiles(join(root, 'scripts'), keep, files, root);
  walkFiles(join(root, 'proprietary'), keep, files, root); // the services we run read policies too
  const tokens = new Set<string>();
  for (const f of files) {
    tokenizeCorpus(readFileSync(f, 'utf8'), tokens);
  }
  return tokens;
}

export function scanRepo(root = ROOT): Record<string, string[]> {
  const tokens = collectCodeTokens(root);
  const policyFiles: string[] = [];
  walkFiles(join(root, 'graphs', 'policies'), (rel) => /\.ya?ml$/u.test(rel), policyFiles, root);
  const result: Record<string, string[]> = {};
  for (const abs of policyFiles.sort()) {
    const rel = relative(root, abs).replaceAll('\\', '/');
    const unread = findUnreadNumericKeys(readFileSync(abs, 'utf8'), tokens);
    if (unread.length > 0) result[rel] = unread;
  }
  return result;
}

export function readBaseline(path = BASELINE_PATH): Record<string, string[]> {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string[]>;
}

export function growth(now: Record<string, string[]>, baseline: Record<string, string[]>): string[] {
  const extra: string[] = [];
  for (const [file, keys] of Object.entries(now).sort(([a], [b]) => a.localeCompare(b))) {
    const allowed = new Set(baseline[file] ?? []);
    for (const key of keys) {
      if (!allowed.has(key)) extra.push(`${file}#${key}`);
    }
  }
  return extra;
}

export function shrinkBaseline(now: Record<string, string[]>, baseline: Record<string, string[]>): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [file, keys] of Object.entries(now).sort(([a], [b]) => a.localeCompare(b))) {
    const allowed = new Set(baseline[file] ?? []);
    const kept = keys.filter((k) => allowed.has(k));
    if (kept.length > 0) next[file] = kept;
  }
  return next;
}

export function runPolicyUnreadNumbersGate(opts: { cwd?: string; log?: (m: string) => void; error?: (m: string) => void } = {}): number {
  const cwd = opts.cwd ?? ROOT;
  const log = opts.log ?? ((m: string) => console.log(m));
  const error = opts.error ?? ((m: string) => console.error(m));
  const baselinePath = join(cwd, 'scripts', 'ratchets', 'policy-unread-numbers.baseline.json');
  if (!existsSync(baselinePath)) return 0;
  const extra = growth(scanRepo(cwd), readBaseline(baselinePath));
  if (extra.length === 0) {
    log('policy-unread-numbers ratchet: no new unread numeric policy values');
    return 0;
  }
  error(`policy-unread-numbers ratchet: ${extra.length} unread numeric policy value(s):`);
  for (const item of extra) error(`  ${item}`);
  return 1;
}

if (import.meta.main) {
  if (process.argv.includes('--update')) {
    const now = scanRepo(ROOT);
    const next = existsSync(BASELINE_PATH) ? shrinkBaseline(now, readBaseline(BASELINE_PATH)) : now;
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    const total = Object.values(next).reduce((a, b) => a + b.length, 0);
    console.log(`policy-unread-numbers baseline: ${total} keys across ${Object.keys(next).length} files`);
  } else {
    process.exit(runPolicyUnreadNumbersGate());
  }
}
