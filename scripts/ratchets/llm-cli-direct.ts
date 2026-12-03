/**
 * LLM-CLI-DIRECT ratchet (GRAPH-SCRIPT-LOGIC-RATCHET · 0.4.5 P0 · 대표 12-04 00:13 «그래프 러너는 코드 노드도 있고 판단 노드나 LLM
 * 노드가 있습니다. 이러한 요소를 다 써야 합니다»).
 *
 * S: scripts, ops tools and Elan packs can shell out to an LLM CLI in prompt mode (`claude -p`, `codex exec`, `gemini -p`,
 *    `agy -p`). That call has no graph node, no run ledger, no budget and no brain-layer pacing.
 * C: nothing refused a new one.
 * A: per file, count the non-comment lines that start an LLM CLI in prompt mode (CLIs, prompt-mode args, scopes and the token
 *    window are graphs/policies/llm-cli-direct.yaml). Today's counts are frozen in llm-cli-direct.baseline.yaml; a file may only
 *    go down (`--update` shrinks, never grows). The RED line names the door: a graph prompt / agent / decision node, or the
 *    Elanous brain layer for Elans.
 * Next (same cell, later slice): multi-step branching logic in scripts that should be graph decision nodes.
 *
 *   bun run scripts/ratchets/llm-cli-direct.ts            # check (exit 1 on growth)
 *   bun run scripts/ratchets/llm-cli-direct.ts --update   # re-snapshot (only ever lowers counts)
 */
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { parse, stringify } from 'yaml';

export const ROOT = join(import.meta.dir, '..', '..');
export const POLICY_PATH = join(ROOT, 'graphs', 'policies', 'llm-cli-direct.yaml');
export const BASELINE_PATH = join(import.meta.dir, 'llm-cli-direct.baseline.yaml');

export interface LlmCliPolicy {
  readonly scopes: readonly string[];
  readonly extensions: readonly string[];
  readonly skipNameMarkers: readonly string[];
  readonly clis: Readonly<Record<string, readonly string[]>>;
  readonly flagWindow: number;
  readonly door: string;
}

export interface Baseline { schema: 1; counts: Record<string, number> }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strList = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()) ? (v as string[]) : null);

/** Parse the policy; every missing or malformed key is listed (policy = null when any). */
export function parsePolicy(text: string): { policy: LlmCliPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let raw: unknown;
  try { raw = parse(text); } catch (e) { return { policy: null, errors: [`policy YAML: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(raw)) return { policy: null, errors: ['policy: a mapping is required'] };
  const scopes = strList(raw.scopes); if (!scopes) errors.push('scopes: a non-empty string list is required');
  const extensions = strList(raw.extensions); if (!extensions) errors.push('extensions: a non-empty string list is required');
  const skip = strList(raw.skip_name_markers); if (!skip) errors.push('skip_name_markers: a non-empty string list is required');
  const clis: Record<string, string[]> = {};
  if (!isObj(raw.clis) || !Object.keys(raw.clis).length) errors.push('clis: a mapping of cli → prompt-mode args is required');
  else for (const [cli, args] of Object.entries(raw.clis)) {
    const list = strList(args);
    if (!list) errors.push(`clis.${cli}: a non-empty string list is required`); else clis[cli] = list;
  }
  const flagWindow = typeof raw.flag_window === 'number' && Number.isInteger(raw.flag_window) && raw.flag_window > 0 ? raw.flag_window : null;
  if (flagWindow === null) errors.push('flag_window: a positive integer is required');
  const door = typeof raw.door === 'string' && raw.door.trim() ? raw.door.trim() : null;
  if (!door) errors.push('door: a sentence naming the door is required');
  if (errors.length) return { policy: null, errors };
  return { policy: { scopes: scopes!, extensions: extensions!, skipNameMarkers: skip!, clis, flagWindow: flagWindow!, door: door! }, errors };
}

export function loadPolicy(path = POLICY_PATH): LlmCliPolicy {
  const { policy, errors } = parsePolicy(readFileSync(path, 'utf8'));
  if (!policy) throw new Error(`llm-cli-direct policy ${path}: ${errors.join(' · ')}`);
  return policy;
}

function isCommentLine(line: string): boolean {
  const t = line.trim();
  return t.startsWith('#') || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

/** Split a code line into argv-like tokens: quotes, brackets, commas and parentheses are separators. */
function tokens(line: string): string[] {
  return line.replace(/['"`[\](),;{}]/g, ' ').split(/\s+/).filter(Boolean);
}

/** Pure: the number of lines in `source` that start an LLM CLI in prompt mode. */
export function countSource(source: string, policy: Pick<LlmCliPolicy, 'clis' | 'flagWindow'>): number {
  let n = 0;
  for (const line of source.split('\n')) {
    if (isCommentLine(line)) continue;
    const t = tokens(line);
    const hit = t.some((tok, i) => {
      const cli = tok.includes('/') ? tok.slice(tok.lastIndexOf('/') + 1) : tok;
      const args = Object.hasOwn(policy.clis, cli) ? policy.clis[cli]! : null;
      if (!args) return false;
      return t.slice(i + 1, i + 1 + policy.flagWindow).some((a) => args.includes(a));
    });
    if (hit) n++;
  }
  return n;
}

function walk(root: string, dir: string, policy: LlmCliPolicy, out: string[]): void {
  const abs = join(root, dir);
  if (!existsSync(abs) || lstatSync(abs).isSymbolicLink()) return;
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const child = join(dir, e.name);
    if (e.isDirectory()) walk(root, child, policy, out);
    else if (e.isFile() && policy.extensions.some((x) => e.name.endsWith(x)) && !policy.skipNameMarkers.some((m) => basename(e.name).includes(m))) out.push(child);
  }
}

export function scanRepo(root = ROOT, policy = loadPolicy()): Record<string, number> {
  const files: string[] = [];
  for (const scope of policy.scopes) walk(root, scope, policy, files);
  const counts: Record<string, number> = {};
  for (const f of files.sort()) {
    const n = countSource(readFileSync(join(root, f), 'utf8'), policy);
    if (n > 0) counts[relative(root, join(root, f)).split('\\').join('/')] = n;
  }
  return counts;
}

export function readBaseline(path = BASELINE_PATH): Baseline {
  const base = parse(readFileSync(path, 'utf8')) as Baseline | null;
  if (!base || base.schema !== 1 || !isObj(base.counts) || Object.values(base.counts).some((n) => !Number.isSafeInteger(n) || n <= 0)) {
    throw new Error(`llm-cli-direct baseline ${path}: schema 1 with counts {file: positive integer} is required`);
  }
  return base;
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
  const policy = loadPolicy();
  const now = scanRepo(ROOT, policy);
  const base = readBaseline();
  if (process.argv.includes('--update')) {
    const next: Baseline = { schema: 1, counts: shrink(now, base.counts) };
    writeFileSync(BASELINE_PATH, stringify(next));
    console.log(`llm-cli-direct baseline: ${Object.keys(next.counts).length} files · ${total(next.counts)} lines (was ${total(base.counts)})`);
    process.exit(0);
  }
  const grown = growth(now, base.counts);
  console.log(`llm-cli-direct: ${Object.keys(now).length} files · ${total(now)} prompt-mode LLM CLI lines (baseline ${total(base.counts)})`);
  if (grown.length) {
    for (const g of grown) console.error(`RED ${g} — use ${policy.door}`);
    process.exit(1);
  }
}
