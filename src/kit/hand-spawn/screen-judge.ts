// HAND-SCREEN-SELF-HEAL (0.4.19 P0 · 대표 12-18 «LLM 을 써야 · 정해진 텍스트를 기대하면 안 됨»).
// S: hand spawn decided «the CLI takes input» by a literal whole-line signature (`›`). agy CLI 1.6.0 changed its input line to
//    «> Auto mode: …» and added an «esc to dismiss» banner → every agy spawn refused first-run-stuck · federation agy hands 0.
// C: each CLI release can change the screen again; a literal list chases it one PR at a time.
// Q: how does a spawn read an unseen first screen with no person and no new literal, while paid/consent screens stay refused?
// A: judge = cheap-tier LLM classifier (policy `first_run.judge.llm_role` through the role router — no model in code) →
//    {ready · banner · consent · login · error · busy} ⊕ keys from the policy's allowed set · danger terms veto every key ·
//    a verdict is cached by screen hash only after the spawn it judged went through (the canary) — the cache skips a re-ask,
//    it is never the expected value. LLM timeout / failure / per-spawn call cap → structural fallback (the screen stopped
//    changing for N reads and shows no selection menu).
// 세 얼굴: 관측 = spawn step «screen judge <state> (<source>) …» · 판단 근거 = hand-tab-screen.yaml first_run.judge ⊕ the LLM verdict ⊕
//          the cache row · 수복과 인계 = login/error/unknown/danger → first-run-stuck refusal (the pane closed · the step names why).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const SCREEN_STATES = ['ready', 'banner', 'consent', 'login', 'error', 'busy'] as const;
export type ScreenState = typeof SCREEN_STATES[number];

export interface ScreenJudgePolicy {
  readonly llmRole: string;
  readonly maxCallsPerSpawn: number;
  readonly timeoutMs: number;
  readonly maxTokens: number;
  readonly allowedKeys: readonly string[];
  readonly dangerTerms: readonly string[];
  readonly stableReads: number;
}

export interface ScreenVerdict {
  readonly state: ScreenState;
  readonly keys: readonly string[];
  readonly why: string;
}
export interface JudgedScreen extends ScreenVerdict { readonly source: 'cache' | 'seed' | 'llm' | 'structural'; readonly hash: string }

export interface ScreenJudgePorts {
  /** Cheap-tier classifier · throws or returns null on failure (the caller falls back). */
  classify?(system: string, user: string): Promise<string | null>;
  cache?: { get(hash: string): ScreenVerdict | null; put(hash: string, v: ScreenVerdict): void };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [];

export function parseScreenJudgePolicy(raw: unknown): ScreenJudgePolicy {
  if (!isObj(raw)) throw new Error('hand-tab-screen: first_run.judge missing');
  const num = (k: string): number => { const v = raw[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`hand-tab-screen: first_run.judge.${k} invalid`); return v; };
  if (typeof raw.llm_role !== 'string' || !raw.llm_role) throw new Error('hand-tab-screen: first_run.judge.llm_role invalid');
  return {
    llmRole: raw.llm_role, maxCallsPerSpawn: num('max_calls_per_spawn'), timeoutMs: num('timeout_ms'), maxTokens: num('max_tokens'),
    allowedKeys: strs(raw.allowed_keys), dangerTerms: strs(raw.danger_terms), stableReads: Math.max(2, num('stable_reads')),
  };
}

/** The screen's cache key: trimmed non-empty lines, inner runs of spaces collapsed. */
export function screenHash(screen: string): string {
  const norm = screen.split(/\r?\n/).map(l => l.trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n');
  return createHash('sha256').update(norm).digest('hex').slice(0, 32);
}

export const dangerIn = (screen: string, p: ScreenJudgePolicy): string | null => {
  const low = screen.toLowerCase();
  return p.dangerTerms.find(t => low.includes(t.toLowerCase())) ?? null;
};

const SYSTEM = [
  'You classify the first screen of a terminal coding-agent CLI that was just launched.',
  'Answer ONE JSON object only: {"state": one of ready|banner|consent|login|error|busy, "keys": [key names], "why": short reason}.',
  'ready = the CLI waits for a typed prompt (an input line is visible). banner = an informational notice that does not block typing',
  '(keys [] when typing still works). consent = a dialog that needs a key to continue. login = sign-in needed. error = the CLI failed.',
  'busy = still loading. keys = keys to press to move on, only from the allowed list; [] when none.',
  'Never choose keys that accept payment, credits, upgrades, or turn on data collection.',
].join('\n');

/** Pure: an LLM answer → a verdict inside the policy · null = unusable (the caller falls back). */
export function parseVerdict(text: string | null | undefined, p: ScreenJudgePolicy): ScreenVerdict | null {
  if (!text) return null;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o: unknown; try { o = JSON.parse(m[0]); } catch { return null; }
  return checkedVerdict(o, p);
}

/** SECURITY-FU-47898: every verdict that can reach `els pane send-keys` passes here — a fresh LLM answer AND a cache row.
 *  A cache row is a local file written by an earlier spawn (or anyone with the state dir): it may predate a narrower
 *  allowed_keys, or carry `keys` as a string (spread into send-keys = one key per character). Off-policy → null (no keys). */
export function checkedVerdict(o: unknown, p: ScreenJudgePolicy): ScreenVerdict | null {
  if (!isObj(o) || !(SCREEN_STATES as readonly unknown[]).includes(o.state)) return null;
  if (o.keys !== undefined && !Array.isArray(o.keys)) return null;
  const raw = (o.keys ?? []) as unknown[];
  const keys = strs(raw);
  if (keys.length !== raw.length || keys.some(k => !p.allowedKeys.includes(k))) return null;
  return { state: o.state as ScreenState, keys, why: typeof o.why === 'string' ? o.why.slice(0, 160) : '' };
}

/** Per-spawn judge: seed (the legacy whole-line prompt signatures) → cache → LLM (capped) → null (structural fallback is the caller's). */
export class ScreenJudge {
  private calls = 0;
  private readonly asked = new Map<string, ScreenVerdict>();
  constructor(private readonly p: ScreenJudgePolicy, private readonly ports: ScreenJudgePorts, private readonly seeds: readonly string[]) {}
  get llmCalls(): number { return this.calls; }
  async judge(screen: string): Promise<JudgedScreen | null> {
    const hash = screenHash(screen);
    const lines = screen.split(/\r?\n/).map(l => l.trim());
    if (lines.some(l => this.seeds.includes(l))) return { state: 'ready', keys: [], why: 'seed prompt line', source: 'seed', hash };
    const row = this.ports.cache?.get(hash);
    const hit = row ? checkedVerdict(row, this.p) : null;  // an off-policy row is ignored (re-asked), never sent
    if (hit) return { ...hit, source: 'cache', hash };
    const seen = this.asked.get(hash);
    if (seen) return { ...seen, source: 'llm', hash };
    if (!this.ports.classify || this.calls >= this.p.maxCallsPerSpawn) return null;
    this.calls++;
    let text: string | null = null;
    try { text = await this.ports.classify(SYSTEM, `Allowed keys: ${this.p.allowedKeys.join(', ')}\n--- screen ---\n${screen}`); } catch { text = null; }
    const v = parseVerdict(text, this.p);
    if (!v) return null;
    this.asked.set(hash, v);
    return { ...v, source: 'llm', hash };
  }
  /** The canary passed (the first prompt was typed): every LLM verdict of this spawn becomes a cache row. */
  promote(): number {
    if (!this.ports.cache) return 0;
    for (const [h, v] of this.asked) this.ports.cache.put(h, v);
    return this.asked.size;
  }
}

/** The file cache (one JSON map · state root) · a broken file reads empty. */
export function fileVerdictCache(path: string, max = 500): NonNullable<ScreenJudgePorts['cache']> {
  const read = (): Record<string, ScreenVerdict & { at?: string }> => {
    try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, ScreenVerdict> : {}; } catch { return {}; }
  };
  return {
    get: (h) => {
      const v = read()[h];
      if (!v || !(SCREEN_STATES as readonly string[]).includes(v.state) || (v.keys !== undefined && !Array.isArray(v.keys))) return null;
      return { state: v.state, keys: strs(v.keys), why: typeof v.why === 'string' ? v.why : '' };
    },
    put: (h, v) => {
      const all = read(); all[h] = { ...v, at: new Date().toISOString() } as ScreenVerdict;
      const keep = Object.entries(all).slice(-max);
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp-${process.pid}`; writeFileSync(tmp, JSON.stringify(Object.fromEntries(keep), null, 1)); renameSync(tmp, path);
    },
  };
}
