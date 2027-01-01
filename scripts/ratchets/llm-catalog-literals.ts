/**
 * LLM-CATALOG-LITERALS ratchet (LLM-CATALOG-ONE · 0.4.4 P0 · CEO 12-03 05:5x «LLM 하드코딩된 곳은 문제이니 제거 · 그래야 카탈로그를
 * 흡수 에이전트로 업그레이드 가능 · 흩어져 있고 하드코딩이면 불가능한 구조») — no NEW model id string in src/ or graphs/ outside
 * the one catalog (graphs/policies/llm/catalog.yaml).
 *
 * S: model ids (gpt-6.1-terra · claude-haiku-4-5 · gpt-5.6-sol · glm-5.3 …) were written into ~130 non-test files.
 * C: a new model release meant hunting strings; an absorbing elan could not upgrade one file and have every path follow.
 * A: count, per file, the non-comment lines of non-test src/** and graphs/** sources (ts · tsx · js · mjs · cjs · json · yaml · yml)
 *    that carry a model id of the families below. The catalog itself is exempt. Today's counts are frozen per file in
 *    llm-catalog-literals.baseline.json; a file may only go down (burn-down: name a catalog slot / route instead —
 *    catalogModelId('claude.flagship') · catalogRouteModelId('terra') · hands.yaml `{ route: … }` — then `--update`).
 *
 *   bun run scripts/ratchets/llm-catalog-literals.ts            # check (exit 1 on growth, with the door to use)
 *   bun run scripts/ratchets/llm-catalog-literals.ts --update   # re-snapshot (only ever lowers counts)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const ROOT = join(import.meta.dir, '..', '..');
export const BASELINE_PATH = join(import.meta.dir, 'llm-catalog-literals.baseline.json');
/** The one place model ids live. */
export const EXEMPT_FILES: ReadonlySet<string> = new Set(['graphs/policies/llm/catalog.yaml']);
export const GUIDANCE = '모델 id 문자열 금지 — graphs/policies/llm/catalog.yaml 에 두고 src/kit/resource-facts/llm-catalog.ts 의 catalogModelId(<슬롯>) · catalogRouteModelId(<경로>) · 정책 YAML 은 { route: <경로> } 로';

/** The model id families we run (the CEO's list, 12-03). One match per line is one count. */
export const MODEL_ID = /gpt-6\.1-sol|gpt-6\.1-terra|gpt-6-luna|gpt-6-astra|gemini-4-|glm-5\.[3-9]|grok-4\.7|claude-(?:opus|haiku|sonnet)|opus-4|gpt-5\./;

export interface Baseline { schema: 1; counts: Record<string, number> }

export function isCommentLine(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('#');
}

/** Pure: lines that carry a model id in one source (comment lines do not count; a trailing comment does). */
export function countSource(source: string): number {
  let n = 0;
  for (const line of source.split('\n')) if (!isCommentLine(line) && MODEL_ID.test(line)) n++;
  return n;
}

const SOURCE = /\.(?:tsx?|m?js|cjs|json|ya?ml)$/;
const NOT_SOURCE = /(?:\.test\.[cm]?[tj]sx?|\.d\.ts|\.fixture\.[tj]s)$/;
const SKIP_DIRS = new Set(['node_modules', 'fixtures', '__fixtures__', '__tests__', 'test-fixtures']);

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && SOURCE.test(e.name) && !NOT_SOURCE.test(e.name)) out.push(p);
  }
}

export function scanRepo(root = ROOT): Record<string, number> {
  const files: string[] = [];
  walk(join(root, 'src'), files);
  walk(join(root, 'graphs'), files);
  const counts: Record<string, number> = {};
  for (const f of files.sort()) {
    const rel = relative(root, f).split('\\').join('/');
    if (EXEMPT_FILES.has(rel)) continue;
    const n = countSource(readFileSync(f, 'utf8'));
    if (n > 0) counts[rel] = n;
  }
  return counts;
}

export function readBaseline(path = BASELINE_PATH): Baseline {
  return JSON.parse(readFileSync(path, 'utf8')) as Baseline;
}

/** Pure: «file n > allowed» for every file over its baseline (a file absent from the baseline is allowed 0). */
export function growth(now: Record<string, number>, base: Record<string, number>): string[] {
  return Object.entries(now).filter(([f, n]) => n > (base[f] ?? 0)).map(([f, n]) => `${f} ${n} > ${base[f] ?? 0}`);
}

/** Pure: the shrunk baseline (min of current and baseline; files that reached 0 drop out). */
export function shrink(now: Record<string, number>, base: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [f, b] of Object.entries(base)) { const n = Math.min(b, now[f] ?? 0); if (n > 0) out[f] = n; }
  return out;
}

export const total = (c: Record<string, number>): number => Object.values(c).reduce((a, b) => a + b, 0);

if (import.meta.main) {
  const now = scanRepo();
  if (process.argv.includes('--init')) {   // first snapshot only (the PR that introduced the ratchet)
    writeFileSync(BASELINE_PATH, `${JSON.stringify({ schema: 1, counts: now }, null, 2)}\n`);
    console.log(`llm-catalog-literals baseline: ${Object.keys(now).length} files · ${total(now)} lines`);
    process.exit(0);
  }
  const base = readBaseline();
  if (process.argv.includes('--update')) {
    const next: Baseline = { schema: 1, counts: shrink(now, base.counts) };
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`llm-catalog-literals baseline: ${Object.keys(next.counts).length} files · ${total(next.counts)} lines (was ${total(base.counts)})`);
    process.exit(0);
  }
  const grown = growth(now, base.counts);
  console.log(`llm-catalog-literals: ${Object.keys(now).length} files · ${total(now)} model-id lines (baseline ${total(base.counts)})`);
  if (grown.length) {
    for (const g of grown) console.error(`RED ${g} — ${GUIDANCE}`);
    process.exit(1);
  }
}
