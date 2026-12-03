// ELAN-BRAIN-VIA-ACP-ONLY: freeze direct brain access outside the resident brain door.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse, stringify } from 'yaml';

export const ROOT = join(import.meta.dir, '../..');
export const BASELINE_PATH = join(import.meta.dir, 'elan-brain-door.baseline.yaml');
export const DOOR_FILES: ReadonlySet<string> = new Set(['src/kit/elan-resident/live.ts']);
export const GUIDANCE = 'use liveElanBrain → role-llm agentVoiceLlm / acp-llm';
const SCOPES = ['src/kit/elan-resident', 'src/kit/elan-organ', 'src/kit/stall-elan', 'src/loop-agent/v5'];
const SDK = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`](?:@anthropic-ai\/sdk|openai|@google\/genai|@google\/generative-ai)(?:\/[^'"`]*)?['"`]/;
const LLM_MODULE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`](?:\.\.\/|\.\/)+(?:llm)(?:\.js|\.ts)?['"`]/;
const CALL = /\b(?:streamLLM|getProvider)\s*\(/;
const SPAWN = /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\s*\(\s*\[?\s*(['"`])(?:claude|codex|gemini|agy)(?=\1|\s)\b[^'"`]*\1/;

export interface Baseline { schema: 1; counts: Record<string, number> }

/** Remove comments while preserving string literals and line boundaries. */
function uncomment(source: string): string {
  let result = ''; let block = false; let quote = ''; let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!; const next = source[i + 1];
    if (block) {
      if (c === '*' && next === '/') { block = false; result += '  '; i++; }
      else result += c === '\n' ? '\n' : ' ';
    } else if (quote) {
      result += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) quote = '';
    } else if (c === '/' && next === '*') { block = true; result += '  '; i++; }
    else if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') { result += ' '; i++; }
      if (i < source.length) result += '\n';
    } else { result += c; if (c === "'" || c === '"' || c === '`') quote = c; }
  }
  return result;
}

/** Count offending lines once even when multiple forbidden operations share a line. */
export function countSource(source: string): number {
  return uncomment(source).split('\n').filter(line => SDK.test(line) || LLM_MODULE.test(line) || CALL.test(line) || SPAWN.test(line)).length;
}
function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && e.name.endsWith('.ts') && !/\.(?:test|spec|d)\.ts$/.test(e.name)) out.push(p);
  }
}
export function scanRepo(root = ROOT): Record<string, number> {
  const files: string[] = [];
  for (const scope of SCOPES) walk(join(root, scope), files);
  const counts: Record<string, number> = {};
  for (const f of files.sort()) {
    const rel = relative(root, f).split('\\').join('/');
    if (DOOR_FILES.has(rel)) continue;
    const n = countSource(readFileSync(f, 'utf8'));
    if (n) counts[rel] = n;
  }
  return counts;
}
export function readBaseline(path = BASELINE_PATH): Baseline {
  const base = parse(readFileSync(path, 'utf8')) as Baseline;
  if (base?.schema !== 1 || !base.counts || typeof base.counts !== 'object' || Array.isArray(base.counts) || Object.values(base.counts).some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error('invalid elan-brain-door baseline');
  return base;
}
export function growth(now: Record<string, number>, base: Record<string, number>): string[] {
  return Object.entries(now).filter(([f, n]) => n > (base[f] ?? 0)).map(([f, n]) => `${f} ${n} > ${base[f] ?? 0}`);
}
export function shrink(now: Record<string, number>, base: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [f, b] of Object.entries(base)) { const n = Math.min(b, now[f] ?? 0); if (n > 0) out[f] = n; }
  return out;
}
export const total = (c: Record<string, number>): number => Object.values(c).reduce((a, b) => a + b, 0);
if (import.meta.main) {
  const now = scanRepo(); const base = readBaseline();
  if (process.argv.includes('--update')) {
    const next: Baseline = { schema: 1, counts: shrink(now, base.counts) };
    writeFileSync(BASELINE_PATH, stringify(next));
    console.log(`elan-brain-door baseline: ${total(next.counts)} lines (was ${total(base.counts)})`);
  } else {
    const grown = growth(now, base.counts);
    console.log(`elan-brain-door: ${total(now)} lines (baseline ${total(base.counts)})`);
    if (grown.length) { for (const g of grown) console.error(`RED ${g} — ${GUIDANCE}`); process.exitCode = 1; }
  }
}
