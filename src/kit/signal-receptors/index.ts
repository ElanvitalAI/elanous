// SIGNAL-TICK-EXTERNAL-RECEPTORS (P0 · A=GUARDIAN · TC co-owner for toolchain · 대표 12-09 19:1x «신호 생성 tick 을 외부 검색까지»).
// One signal tick for every declared receptor (graphs/policies/signal-receptors.yaml): adapter → items → rule extract →
// normalized signal rows on ONE ledger (<stateRoot>/signals/external.jsonl) · elans read it with freshness via readPerception.
// No per-agent code: a new receptor is a YAML block. Adapters = an interface; built-ins `feed` (atom/rss, 0 credits) and
// `cli-json` (one configured command → JSON between markers). omni-crawl is the HQ instance of cli-json (policy only) —
// the product never depends on a user skill: an unlocatable command = that receptor fails → its freshness breaches → «unmeasured».
//
// 세 얼굴: 관측 = the ledger (signal · run · unmeasured · refused rows) ⊕ `bun src/kit/signal-receptors/index.ts tick|read --json`
//          / 판단 근거 = the policy (severity regex · budget · SLO · routes) · evidence_url only from adapter output (no invented URL)
//          / 수복과 인계 = adapter failure → run row ok:false → SLO breach → unmeasured row routed to owner ⊕ GUARDIAN (silence ≠ fine).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';
import { parseDenylist, scanForNames } from '../customer-name-guard/index.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { evaluatePerceptionFreshness } from '../../perception/freshness-contract.js';

export type Severity = 'high' | 'low' | 'info' | 'warn';
export interface SourceDecl { readonly adapter: string; readonly entity: string; readonly url?: string; readonly query?: string; readonly vars?: Record<string, string | number> }
export interface ReceptorDecl {
  readonly id: string; readonly kind: 'internal' | 'external'; readonly topic: string; readonly routes: readonly string[];
  readonly cadence_min: number; readonly freshness_slo_min?: number; readonly credits_per_day?: number;
  readonly lookback_h?: number; readonly max_new_per_run?: number;
  /** Title regex of items that are never signals (pre-releases · noise) — the cheap filter before any judge. */
  readonly exclude?: string;
  readonly sources: readonly SourceDecl[]; readonly severity: readonly { match: string; level: Severity }[];
}
export interface AdapterDecl {
  readonly kind: 'feed' | 'cli-json' | string; readonly timeout_s?: number; readonly credits_per_call?: number;
  readonly locate?: readonly ({ env: string } | { path: string })[]; readonly cmd?: readonly string[];
  readonly begin?: string; readonly end?: string; readonly items?: string;
}
export interface ReceptorPolicy {
  readonly schema: string; readonly ledger: string; readonly budget: { total_credits_per_day: number };
  readonly privacy?: { denylist_env?: string; denylist_path?: string }; readonly defaults: { lookback_h: number; max_new_per_run: number; freshness_slo_min: number; invest_perception_window_min?: number };
  readonly adapters: Record<string, AdapterDecl>; readonly receptors: readonly ReceptorDecl[];
  readonly judge?: JudgeDecl;
}
/** One item an adapter returns — the only place a URL may come from. */
export interface RawItem { readonly url: string; readonly title: string; readonly text: string; readonly published: string | null; readonly id?: string }
export interface AdapterResult { readonly ok: boolean; readonly items: readonly RawItem[]; readonly credits: number; readonly error?: string }
export type Adapter = (decl: AdapterDecl, src: SourceDecl) => Promise<AdapterResult>;

export interface SignalRow {
  readonly t: 'signal'; readonly key: string; readonly at: string; readonly receptor: string; readonly topic: string; readonly entity: string;
  readonly change: string; readonly severity: Severity; readonly evidence_url: string | null; readonly confidence: number;
  readonly routes: readonly string[]; readonly published: string | null;
  /** Structured goal-post fields are emitted when an external item declares a goal post. */
  readonly goal?: string; readonly deadline?: string; readonly kpi?: { readonly name: string; readonly target: number };
  readonly roles?: readonly { readonly role: string; readonly verbs?: readonly string[]; readonly domains?: readonly string[]; readonly kpis?: readonly string[]; readonly doors?: readonly string[] }[];
}
export interface RunRow { readonly t: 'run'; readonly at: string; readonly receptor: string; readonly ok: boolean; readonly credits: number; readonly items: number; readonly fresh: number; readonly errors: readonly string[] }
export interface NoteRow { readonly t: 'refused' | 'budget-capped'; readonly at: string; readonly receptor: string; readonly why: string }
/** Think-lane verdict on one signal (slice 3): may keep or LOWER a rule severity, never raise it · quote must be in the row's change. */
export interface JudgmentRow { readonly t: 'judgment'; readonly at: string; readonly key: string; readonly verdict: Severity; readonly why: string; readonly quote: string; readonly model: string }
export type LedgerRow = SignalRow | RunRow | NoteRow | JudgmentRow;
export interface JudgeDecl { readonly lane: 'think'; readonly role: string; readonly levels: readonly Severity[]; readonly max_per_run: number; readonly timeout_s: number; readonly max_tokens: number; readonly context: string;
  /** Receptors whose highs this judge may weigh — its context fits only them (12-09 live: a macro headline judged by the toolchain context was lowered). */
  readonly receptors: readonly string[] }

export function loadPolicy(path: string): ReceptorPolicy {
  const p = parseYaml(readFileSync(path, 'utf8')) as ReceptorPolicy;
  if (p?.schema !== 'signal-receptors/1') throw new Error(`${path}: schema signal-receptors/1 required`);
  const ids = new Set<string>();
  for (const r of p.receptors ?? []) {
    if (ids.has(r.id)) throw new Error(`receptor ${r.id} declared twice`);
    ids.add(r.id);
    if (!r.routes?.length) throw new Error(`receptor ${r.id}: routes required (a signal without a consumer is an orphan)`);
    for (const s of r.sources ?? []) if (!p.adapters?.[s.adapter]) throw new Error(`receptor ${r.id}: unknown adapter ${s.adapter}`);
  }
  return p;
}

const rx = (m: string): RegExp => (m.startsWith('(?i)') ? new RegExp(m.slice(4), 'i') : new RegExp(m));
const sha = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);
const day = (iso: string): string => iso.slice(0, 10);

export function readLedger(path: string): LedgerRow[] {
  if (!existsSync(path)) return [];
  const out: LedgerRow[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line) as LedgerRow); } catch { /* torn line */ } }
  return out;
}
const append = (path: string, row: LedgerRow): void => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); };

/** Rule extract (no LLM): first matching severity rule wins · confidence = 0.9 when a non-catch-all rule matched, else 0.5. */
export function classify(r: ReceptorDecl, text: string): { level: Severity; confidence: number } {
  for (const s of r.severity) if (rx(s.match).test(text)) return { level: s.level, confidence: s.match === '.' ? 0.5 : 0.9 };
  return { level: 'info', confidence: 0.5 };
}

/** No invented URL: the row's evidence must be one of the adapter's own item URLs (http/https). */
export const urlInResults = (url: string, items: readonly RawItem[]): boolean => /^https?:\/\//u.test(url) && items.some(i => i.url === url);

export interface TickDeps {
  readonly stateRoot: string; readonly policy: ReceptorPolicy; readonly now: Date;
  readonly adapters?: Record<string, Adapter>; readonly denylist?: readonly string[]; readonly only?: string; readonly force?: boolean;
}
export interface TickReport { readonly ran: string[]; readonly skipped: string[]; readonly signals: SignalRow[]; readonly unmeasured: string[]; credits: number; readonly notes: NoteRow[] }

export async function tick(d: TickDeps): Promise<TickReport> {
  const path = join(d.stateRoot, d.policy.ledger);
  const nowIso = d.now.toISOString();
  const rows = readLedger(path);
  const seen = new Set(rows.filter((r): r is SignalRow => r.t === 'signal').map(r => r.key));
  const runs = rows.filter((r): r is RunRow => r.t === 'run');
  const spentToday = (rid?: string): number => runs.filter(r => day(r.at) === day(nowIso) && (!rid || r.receptor === rid)).reduce((a, r) => a + r.credits, 0);
  const adapters = { ...builtinAdapters, ...(d.adapters ?? {}) };
  const rep: TickReport = { ran: [], skipped: [], signals: [], unmeasured: [], credits: 0, notes: [] };
  const note = (row: NoteRow): void => { append(path, row); rep.notes.push(row); };

  for (const r of d.policy.receptors) {
    if (d.only && r.id !== d.only) continue;
    const last = runs.filter(x => x.receptor === r.id).at(-1);
    if (!d.force && last && d.now.getTime() - Date.parse(last.at) < r.cadence_min * 60_000) { rep.skipped.push(r.id); continue; }
    const hit = r.sources.map(s => s.query ?? '').find(q => q && scanForNames({ title: q, added: [] }, d.denylist ?? []).length > 0);
    if (hit !== undefined) { note({ t: 'refused', at: nowIso, receptor: r.id, why: 'privacy: query names a denylisted customer' }); continue; }
    const plannedCost = r.sources.reduce((a, s) => a + (d.policy.adapters[s.adapter]?.credits_per_call ?? 0), 0);
    if (plannedCost > 0 && (spentToday(r.id) + rep.credits + plannedCost > (r.credits_per_day ?? 0) || spentToday() + rep.credits + plannedCost > d.policy.budget.total_credits_per_day)) {
      note({ t: 'budget-capped', at: nowIso, receptor: r.id, why: `planned ${plannedCost} > left (receptor ${(r.credits_per_day ?? 0) - spentToday(r.id)} · total ${d.policy.budget.total_credits_per_day - spentToday()})` });
      continue;
    }
    const lookbackMs = (r.lookback_h ?? d.policy.defaults.lookback_h) * 3_600_000;
    const cap = r.max_new_per_run ?? d.policy.defaults.max_new_per_run;
    let credits = 0; let items = 0; const errors: string[] = []; const fresh: SignalRow[] = [];
    for (const s of r.sources) {
      const a = adapters[d.policy.adapters[s.adapter]!.kind];
      const res: AdapterResult = a ? await a(d.policy.adapters[s.adapter]!, s).catch((e: unknown) => ({ ok: false, items: [], credits: 0, error: String(e) })) : { ok: false, items: [], credits: 0, error: `no adapter kind ${d.policy.adapters[s.adapter]!.kind}` };
      credits += res.credits; items += res.items.length;
      if (!res.ok) { errors.push(`${s.entity}: ${res.error ?? 'failed'}`.slice(0, 200)); continue; }
      for (const it of res.items) {
        if (it.published && d.now.getTime() - Date.parse(it.published) > lookbackMs) continue;
        if (!urlInResults(it.url, res.items)) continue;
        if (r.exclude && rx(r.exclude).test(it.title)) continue;
        const key = `${r.id}:${s.entity}:${sha(it.id ?? it.url)}`;
        if (seen.has(key)) continue;
        const { level, confidence } = classify(r, `${it.title}\n${it.text}`);
        const change = `${it.title} — ${it.text.replace(/\s+/gu, ' ').slice(0, 220)}`.slice(0, 300);
        const goal = /roles=([^;]+);\s*kpi=([^;]+);\s*deadline=([^;\s]+)/u.exec(it.text);
        const goalFields = goal ? { goal: `move ${goal[2]!.trim()}`, deadline: new Date(goal[3]!).toISOString(), kpi: { name: goal[2]!.trim(), target: 1 },
          roles: goal[1]!.split(',').map(role => ({ role: role.trim(), verbs: ['rx'], domains: ['ops'], kpis: [goal[2]!.trim()], doors: ['rx.open'] })) } : {};
        fresh.push({ t: 'signal', key, at: nowIso, receptor: r.id, topic: goal ? 'goal-post' : r.topic, entity: s.entity, change,
          severity: level, evidence_url: it.url, confidence, routes: r.routes, published: it.published, ...goalFields });
        seen.add(key);
      }
    }
    // Highest severity first under the per-run cap; the remainder waits for the next run (not marked seen on the ledger).
    const order: Record<Severity, number> = { high: 0, warn: 1, info: 2, low: 3 };
    const kept = fresh.sort((x, y) => order[x.severity] - order[y.severity]).slice(0, cap);
    for (const s of kept) { append(path, s); rep.signals.push(s); }
    const ok = errors.length < r.sources.length;
    append(path, { t: 'run', at: nowIso, receptor: r.id, ok, credits, items, fresh: kept.length, errors });
    runs.push({ t: 'run', at: nowIso, receptor: r.id, ok, credits, items, fresh: kept.length, errors });
    rep.ran.push(r.id); rep.credits += credits;
  }

  // Freshness contract: a receptor whose last ok run is older than its SLO (or never ran ok) emits one «unmeasured» signal per SLO window.
  for (const r of d.policy.receptors) {
    if (d.only && r.id !== d.only) continue;
    const slo = r.freshness_slo_min ?? d.policy.defaults.freshness_slo_min;
    const lastOk = runs.filter(x => x.receptor === r.id && x.ok).at(-1);
    const anyRun = runs.some(x => x.receptor === r.id) || rows.some(x => (x.t === 'refused' || x.t === 'budget-capped') && x.receptor === r.id) || rep.notes.some(x => x.receptor === r.id);
    const ageMin = lastOk ? (d.now.getTime() - Date.parse(lastOk.at)) / 60_000 : Infinity;
    if (ageMin <= slo || (!anyRun && !lastOk)) continue;
    const key = `${r.id}:unmeasured:${Math.floor(d.now.getTime() / (slo * 60_000))}`;
    if (seen.has(key)) continue;
    const row: SignalRow = { t: 'signal', key, at: nowIso, receptor: r.id, topic: r.topic, entity: 'receptor', severity: 'warn', confidence: 1, evidence_url: null, published: null,
      change: `unmeasured: last ok ${lastOk ? `${Math.round(ageMin)} min ago` : 'never'} > SLO ${slo} min — ${runs.filter(x => x.receptor === r.id).at(-1)?.errors.join(' · ') ?? ''}`.slice(0, 300),
      routes: [...new Set([...r.routes, 'GUARDIAN'])] };
    append(path, row); rep.signals.push(row); rep.unmeasured.push(r.id); seen.add(key);
  }
  return rep;
}

/** What an elan reads as perception: signals routed to it in the window ⊕ each receptor's freshness (age vs SLO). */
export function readPerception(o: { stateRoot: string; policy: ReceptorPolicy; route: string; now: Date; sinceMin?: number }): {
  signals: SignalRow[]; freshness: { receptor: string; lastOkAt: string | null; ageMin: number | null; stale: boolean }[];
} {
  const rows = readLedger(join(o.stateRoot, o.policy.ledger));
  const since = o.now.getTime() - (o.sinceMin ?? 1440) * 60_000;
  const signals = withJudgments(rows).filter(r => Array.isArray(r.routes) && r.routes.includes(o.route) && Date.parse(r.at) >= since);
  const freshness = o.policy.receptors.filter(r => r.routes.includes(o.route) || o.route === 'GUARDIAN').map(r => {
    const lastOk = rows.filter((x): x is RunRow => x.t === 'run' && x.receptor === r.id && x.ok).at(-1);
    const assessment = evaluatePerceptionFreshness({ observedAt: lastOk?.at ?? null, now: o.now, maxAgeMin: r.freshness_slo_min ?? o.policy.defaults.freshness_slo_min });
    return { receptor: r.id, lastOkAt: lastOk?.at ?? null, ageMin: assessment.ageMin, stale: assessment.status === 'stale' };
  });
  return { signals, freshness };
}

/** The trigger's goal file (graphs/triggers/signal-tick.yaml · file-mtime) ⊕ the guardian's stale-receptor count. Atomic replace. */
export function writeTickLast(stateRoot: string, out: Record<string, unknown>): void {
  const p = join(stateRoot, 'signals', 'tick-last.json');
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(`${p}.tmp`, `${JSON.stringify(out, null, 2)}\n`);
  renameSync(`${p}.tmp`, p);
}

// ── think lane: high-candidate LLM judge (slice 3 · TWO-TIER-CLOCK-REFLEX-THINK) ───────────────────────────────────
const RANK: Record<Severity, number> = { high: 0, warn: 1, info: 2, low: 3 };

/** Signals with the latest judgment applied (severity = verdict · confidence 0.95 · judged marker in change prefix untouched). */
export function withJudgments(rows: readonly LedgerRow[]): (SignalRow & { judged?: { verdict: Severity; why: string; model: string } })[] {
  const last = new Map<string, JudgmentRow>();
  for (const r of rows) if (r.t === 'judgment') last.set(r.key, r);
  return rows.filter((r): r is SignalRow => r.t === 'signal').map(r => {
    const j = last.get(r.key);
    return j ? { ...r, severity: j.verdict, confidence: 0.95, judged: { verdict: j.verdict, why: j.why, model: j.model } } : r;
  });
}

/** The pending queue: signals at a judged level with no judgment yet, newest first, capped. */
export function pendingJudgments(rows: readonly LedgerRow[], j: JudgeDecl): SignalRow[] {
  const done = new Set(rows.filter((r): r is JudgmentRow => r.t === 'judgment').map(r => r.key));
  return rows.filter((r): r is SignalRow => r.t === 'signal' && r.evidence_url !== null && j.receptors.includes(r.receptor) && j.levels.includes(r.severity) && !done.has(r.key))
    .reverse().slice(0, j.max_per_run);
}

export interface JudgeLlm { complete(system: string, user: string): Promise<{ text: string; model: string }> }

/** One batched call for the pending candidates. Rules the model cannot break: unknown key → dropped · a verdict above the
 *  rule severity → clamped to it (never raise) · a quote not found in the row's change → the verdict is refused (row stays). */
export async function judgeTick(d: { stateRoot: string; policy: ReceptorPolicy; now: Date; llm: JudgeLlm | null }): Promise<{ judged: number; lowered: number; refused: number; pending: number; model: string | null; error?: string }> {
  const j = d.policy.judge;
  if (!j) return { judged: 0, lowered: 0, refused: 0, pending: 0, model: null, error: 'no judge block' };
  const path = join(d.stateRoot, d.policy.ledger);
  const queue = pendingJudgments(readLedger(path), j);
  if (!queue.length) return { judged: 0, lowered: 0, refused: 0, pending: 0, model: null };
  if (!d.llm) return { judged: 0, lowered: 0, refused: 0, pending: queue.length, model: null, error: 'no LLM for role ' + j.role };
  const system = `You triage external change signals for an operations team. ${j.context}\nReply ONLY with a JSON array: [{"key": string, "severity": "high"|"info"|"low", "why": string (<=120 chars), "quote": string (an exact substring of that item's text that justifies the severity)}]. "high" only when the change can break or silently alter automation that depends on it (removed/renamed flags or commands, changed permission/approval/sandbox formats, changed config or output formats, auth/account changes, active outage of a provider we call). New features, fixes, docs and resolved incidents are "info" or "low".`;
  const user = JSON.stringify(queue.map(r => ({ key: r.key, topic: r.topic, entity: r.entity, text: r.change })));
  let text = ''; let model = '';
  try { ({ text, model } = await d.llm.complete(system, user)); }
  catch (e) { return { judged: 0, lowered: 0, refused: 0, pending: queue.length, model: null, error: `LLM failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` }; }
  let arr: unknown;
  try { arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)); } catch { return { judged: 0, lowered: 0, refused: 0, pending: queue.length, model, error: 'unparseable judge reply' }; }
  if (!Array.isArray(arr)) return { judged: 0, lowered: 0, refused: 0, pending: queue.length, model, error: 'judge reply not an array' };
  const byKey = new Map(queue.map(r => [r.key, r]));
  let judged = 0; let lowered = 0; let refused = 0;
  for (const v of arr as Record<string, unknown>[]) {
    const row = byKey.get(String(v?.key ?? ''));
    const sev = String(v?.severity ?? '') as Severity;
    if (!row || !(sev in RANK)) continue;
    const quote = String(v.quote ?? '').trim();
    if (!quote || !row.change.toLowerCase().includes(quote.toLowerCase())) { refused += 1; continue; }
    const verdict: Severity = RANK[sev] < RANK[row.severity] ? row.severity : sev;
    append(path, { t: 'judgment', at: d.now.toISOString(), key: row.key, verdict, why: String(v.why ?? '').slice(0, 160), quote: quote.slice(0, 200), model });
    byKey.delete(row.key); judged += 1; if (verdict !== row.severity) lowered += 1;
  }
  return { judged, lowered, refused, pending: byKey.size, model };
}

/** The live judge: the fleet role router (role-llm · same door as fed-analyst prose) — no SDK, no CLI spawn here. */
export function liveJudgeLlm(j: JudgeDecl): JudgeLlm | null {
  try {
    const { roleLlm } = require('../../loop-agent/role-llm.js') as typeof import('../../loop-agent/role-llm.js');
    const v = roleLlm(j.role, { maxTokens: j.max_tokens, site: 'kit:signal-receptors/judge', timeoutMs: j.timeout_s * 1000 });
    return v ? { complete: async (s, u) => { const r = await v.complete(s, u); return { text: r.text, model: r.model }; } } : null;
  } catch { return null; }
}
export {
  readInvestPerception,
  type InvestFreshness,
  type InvestPerceptionResult,
  type InvestSignal,
  type ReadInvestPerceptionInput,
  type StaleInvestSignal,
} from './invest-perception.js';

// ── built-in adapters ──────────────────────────────────────────────────────────────────────────────────────────────
const decode = (s: string): string => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, '$1').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, '&');
const strip = (s: string): string => decode(decode(s)).replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
const tag = (block: string, name: string): string | null => { const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'u')); return m ? m[1]! : null; };

/** Parse atom or rss text into items (exported for the sim). */
export function parseFeed(xml: string): RawItem[] {
  const out: RawItem[] = [];
  for (const m of xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gu)) {
    const b = m[0];
    const url = b.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/u)?.[1] ?? b.match(/<link[^>]*href="([^"]+)"/u)?.[1] ?? '';
    out.push({ id: strip(tag(b, 'id') ?? url), url: decode(url), title: strip(tag(b, 'title') ?? ''), text: strip(tag(b, 'content') ?? tag(b, 'summary') ?? '').slice(0, 2000),
      published: (tag(b, 'published') ?? tag(b, 'updated'))?.trim() ?? null });
  }
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gu)) {
    const b = m[0]; const url = strip(tag(b, 'link') ?? '');
    const pub = tag(b, 'pubDate'); const t = pub ? Date.parse(pub.trim()) : NaN;
    out.push({ id: strip(tag(b, 'guid') ?? url), url, title: strip(tag(b, 'title') ?? ''), text: strip(tag(b, 'description') ?? '').slice(0, 2000), published: Number.isNaN(t) ? null : new Date(t).toISOString() });
  }
  return out.filter(i => i.url);
}

const feedAdapter: Adapter = async (decl, src) => {
  if (!src.url) return { ok: false, items: [], credits: 0, error: 'feed source needs url' };
  const ctl = AbortSignal.timeout((decl.timeout_s ?? 20) * 1000);
  const res = await fetch(src.url, { signal: ctl, headers: { 'user-agent': 'elanous-signal-tick/1', accept: 'application/atom+xml, application/rss+xml, text/xml' } });
  if (!res.ok) return { ok: false, items: [], credits: 0, error: `http ${res.status}` };
  return { ok: true, items: parseFeed(await res.text()), credits: 0 };
};

/** Walk `a[].b[]` style paths over parsed JSON. */
export function pluck(root: unknown, path: string): unknown[] {
  let cur: unknown[] = [root];
  for (const seg of path.split('.')) {
    const many = seg.endsWith('[]'); const k = many ? seg.slice(0, -2) : seg;
    cur = cur.flatMap(v => { const x = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined; return many ? (Array.isArray(x) ? x : []) : x === undefined ? [] : [x]; });
  }
  return cur;
}

const cliJsonAdapter: Adapter = async (decl, src) => {
  const cwd = (decl.locate ?? []).map(l => ('env' in l ? process.env[l.env] : l.path.replace(/^~(?=\/)/u, homedir()))).find(p => !!p && existsSync(p));
  if (!cwd) return { ok: false, items: [], credits: 0, error: 'cli-json: command not located (adapter absent on this machine)' };
  const vars: Record<string, string> = { query: src.query ?? '', ...Object.fromEntries(Object.entries(src.vars ?? {}).map(([k, v]) => [k, String(v)])) };
  const argv = (decl.cmd ?? []).map(a => a.replace(/\{\{(\w+)\}\}/gu, (_, k: string) => vars[k] ?? ''));
  const p = spawnSync(argv[0]!, argv.slice(1), { cwd: resolvePath(cwd), encoding: 'utf8', timeout: (decl.timeout_s ?? 120) * 1000, env: { ...process.env, ELANOUS_KEEP_ENV_KEYS: '1' }, maxBuffer: 32 * 1024 * 1024 });
  const out = p.stdout ?? '';
  const b = decl.begin ? out.indexOf(decl.begin) : -1; const e = decl.end ? out.indexOf(decl.end) : -1;
  const body = b >= 0 && e > b ? out.slice(b + decl.begin!.length, e) : out;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return { ok: false, items: [], credits: decl.credits_per_call ?? 0, error: `cli-json: no JSON (rc ${p.status}) ${(p.stderr ?? '').slice(-160)}` }; }
  const items = pluck(parsed, decl.items ?? 'items[]').map(v => v as Record<string, unknown>).map(v => ({
    url: String(v.url ?? ''), title: String(v.title ?? ''), text: String(v.text ?? v.snippet ?? v.content ?? '').slice(0, 2000),
    published: typeof v.publishedDate === 'string' ? v.publishedDate : typeof v.published === 'string' ? v.published : null,
  })).filter(i => i.url);
  return { ok: true, items, credits: decl.credits_per_call ?? 0 };
};

export const builtinAdapters: Record<string, Adapter> = { feed: feedAdapter, 'cli-json': cliJsonAdapter };

// ── CLI: `bun src/kit/signal-receptors/index.ts tick [--only id] [--force] [--policy p] [--state-root d]` · `read --route TC` ──
if (import.meta.main) {
  const argv = process.argv.slice(2);
  const opt = (k: string): string | undefined => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const policyPath = opt('--policy') ?? join(dirname(new URL(import.meta.url).pathname), '../../../graphs/policies/signal-receptors.yaml');
  const policy = loadPolicy(policyPath);
  const stateRoot = opt('--state-root') ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot(); // never cwd (#40570 class) · same resolver as trigger-nodes
  const now = new Date();
  if (argv[0] === 'judge') {
    const r = policy.judge ? await judgeTick({ stateRoot, policy, now, llm: liveJudgeLlm(policy.judge) }) : { error: 'no judge block' };
    const out = { outcome: 'ok', at: now.toISOString(), lane: 'think', ...r };
    writeFileSync(join(stateRoot, 'signals', 'judge-last.json'), `${JSON.stringify(out, null, 2)}\n`);
    console.log(JSON.stringify(out));
  } else if (argv[0] === 'read') {
    console.log(JSON.stringify(readPerception({ stateRoot, policy, route: opt('--route') ?? 'GUARDIAN', now, sinceMin: Number(opt('--since-min') ?? 1440) }), null, 2));
  } else {
    const dl = (policy.privacy?.denylist_env ? process.env[policy.privacy.denylist_env] : undefined) ?? join(stateRoot, policy.privacy?.denylist_path ?? 'land-graph/customer-names.txt');
    const denylist = dl && existsSync(dl) ? parseDenylist(readFileSync(dl, 'utf8')) : [];
    const rep = await tick({ stateRoot, policy, now, denylist, only: opt('--only'), force: argv.includes('--force') });
    const hasGoalPost = readLedger(join(stateRoot, policy.ledger)).some(r => r.t === 'signal' && r.topic === 'goal-post');
    let recruitment: { resolved: number; gaps: number; expired: number } | null = null;
    if (hasGoalPost) {
      const actor = await import('../actor-resolve/index.js');
      const actorPolicy = actor.loadActorResolvePolicy();
      if (actorPolicy.ledger !== policy.ledger) throw new Error('signal tick: goal and actor ledger paths disagree');
      const caps = actor.loadElanCaps();
      if (caps.errors.length) throw new Error(`signal tick: invalid capability declarations: ${caps.errors.join('; ')}`);
      const { recruitGoalPosts } = await import('../actor-resolve/goal-post.js');
      recruitment = recruitGoalPosts(stateRoot, actorPolicy, caps.elans, now, () => ({ health: null, load: null }));
    }
    const out = { outcome: 'ok', at: now.toISOString(), recruitment, ran: rep.ran, skipped: rep.skipped, signals: rep.signals.length, high: rep.signals.filter(s => s.severity === 'high').length, pendingJudge: policy.judge ? pendingJudgments(readLedger(join(stateRoot, policy.ledger)), policy.judge).length : 0, unmeasured: rep.unmeasured, credits: rep.credits, notes: rep.notes,
      stale: readPerception({ stateRoot, policy, route: 'GUARDIAN', now }).freshness.filter(f => f.stale && f.lastOkAt !== null).map(f => f.receptor) };
    writeTickLast(stateRoot, out);
    console.log(JSON.stringify(out));
  }
}
