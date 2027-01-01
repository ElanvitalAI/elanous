import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { LogStore } from '../mss/logging/log-store.js';
import { accountNameFromStoreKey, isCodexStoreKey } from '../oauth/codex-account.js';

export interface CodexCliSessionUsagePolicy { readonly sqliteBusyTimeoutMs: number; readonly loginHashLength: number; readonly lookbackDays: number; readonly creditDropMinDelta: number; }
export type CodexCliSessionKind = 'codex-cli' | 'codex-auto-review';
export interface CodexCliUsageLedgerRow { readonly id: number; readonly ts: string; readonly host: string; readonly accountAlias: string; readonly loginHash: string; readonly sessionId: string; readonly sessionKind: CodexCliSessionKind; readonly model: string; readonly inputTokens: number; readonly cachedInputTokens: number; readonly outputTokens: number; readonly reasoningOutputTokens: number; readonly totalTokens: number; readonly primaryUsedPercent: number | null; readonly secondaryUsedPercent: number | null; readonly creditBalance: number | null; readonly creditDelta: number; readonly recordedAtMs: number; }
export interface CodexCliCreditAlert { readonly id: number; readonly ts: string; readonly host: string; readonly accountAlias: string; readonly loginHash: string; readonly sessionId: string; readonly previousBalance: number; readonly currentBalance: number; readonly creditDrop: number; readonly recordedAtMs: number; }
export interface CollectCodexCliSessionUsageOpts { readonly codexHomes?: readonly string[]; readonly stateDir?: string; readonly ledgerPath?: string; readonly logsDbPath?: string | null; readonly authStorePath?: string; readonly host?: string; readonly sessionId?: string; readonly runId?: string; readonly lookbackDays?: number; readonly now?: () => number; readonly onCreditDrop?: (alert: Omit<CodexCliCreditAlert, 'id'>) => void; }
export interface CollectCodexCliSessionUsageResult { readonly ok: boolean; readonly scannedFiles: number; readonly recordedRows: number; readonly codexAutoReviewSessions: number; readonly alertsEmitted: number; readonly malformedLines: number; readonly errors: number; }

type JsonObject = Record<string, unknown>;
const isRecord = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const finiteNum = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null;
const nonNegInt = (v: unknown): number => { const n = finiteNum(v); return n !== null && n >= 0 ? Math.trunc(n) : 0; };
const sha = (seed: string, len: number): string => createHash('sha256').update(seed).digest('hex').slice(0, len);

export function loadCodexCliSessionUsagePolicy(): CodexCliSessionUsagePolicy {
  const dir = dirname(fileURLToPath(import.meta.url));
  const p = parseYaml(readFileSync(join(dir, 'codex-cli-session-usage.policy.yaml'), 'utf8')) as Partial<CodexCliSessionUsagePolicy> | null;
  if (!p || typeof p.sqliteBusyTimeoutMs !== 'number' || typeof p.loginHashLength !== 'number' || typeof p.lookbackDays !== 'number' || typeof p.creditDropMinDelta !== 'number') {
    throw new Error('Invalid codex-cli-session-usage.policy.yaml');
  }
  return { sqliteBusyTimeoutMs: p.sqliteBusyTimeoutMs, loginHashLength: p.loginHashLength, lookbackDays: p.lookbackDays, creditDropMinDelta: p.creditDropMinDelta };
}

function extractSeeds(raw: string): string[] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw.trim() ? [raw.trim()] : []; }
  if (!isRecord(parsed)) return [];
  const seeds: string[] = [];
  const tokens = isRecord(parsed.tokens) ? parsed.tokens : null;
  for (const cand of [tokens?.account_id, parsed.account_id]) if (typeof cand === 'string' && cand.trim()) seeds.push(cand.trim());
  if (tokens && typeof tokens.id_token === 'string') {
    try {
      const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1] ?? '', 'base64url').toString('utf8')) as unknown;
      if (isRecord(claims)) {
        const auth = isRecord(claims['https://api.openai.com/auth']) ? claims['https://api.openai.com/auth'] : null;
        for (const cand of [auth?.chatgpt_account_id, claims.sub, claims.email]) if (typeof cand === 'string' && cand.trim()) seeds.push(cand.trim());
      }
    } catch { /* ignore malformed JWT */ }
  }
  for (const cand of [tokens?.refresh_token, parsed.OPENAI_API_KEY]) if (typeof cand === 'string' && cand.trim()) seeds.push(cand.trim());
  if (seeds.length === 0 && raw.trim()) seeds.push(raw.trim());
  return seeds;
}

function buildKnownHashes(authStorePath: string, hashLen: number): Map<string, string> {
  const map = new Map<string, string>();
  if (!existsSync(authStorePath)) return map;
  try {
    const parsed = JSON.parse(readFileSync(authStorePath, 'utf8')) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.providers)) return map;
    for (const [key, entry] of Object.entries(parsed.providers)) {
      if (!isCodexStoreKey(key) || !isRecord(entry)) continue;
      const alias = accountNameFromStoreKey(key);
      for (const f of ['accountId', 'account_id', 'refreshToken', 'refresh_token', 'email'] as const) {
        if (typeof entry[f] === 'string' && entry[f].trim()) map.set(sha(entry[f].trim(), hashLen), alias);
      }
    }
  } catch { /* unreadable store */ }
  return map;
}

function resolveIdentity(codexHome: string, known: ReadonlyMap<string, string>, hashLen: number): { loginHash: string; accountAlias: string } {
  const authPath = join(codexHome, 'auth.json');
  if (!existsSync(authPath)) return { loginHash: 'unknown', accountAlias: 'unknown' };
  let raw: string;
  try { raw = readFileSync(authPath, 'utf8'); } catch { return { loginHash: 'unknown', accountAlias: 'unknown' }; }
  const seeds = extractSeeds(raw);
  if (seeds.length === 0) return { loginHash: 'unknown', accountAlias: 'unknown' };
  const primaryHash = sha(seeds[0]!, hashLen);
  for (const seed of seeds) { const alias = known.get(sha(seed, hashLen)); if (alias) return { loginHash: primaryHash, accountAlias: alias }; }
  return { loginHash: primaryHash, accountAlias: 'unknown' };
}

export function discoverCodexHomes(opts: { stateDir?: string; homeDir?: string } = {}): string[] {
  const stateDir = opts.stateDir ?? elanousStateRoot(), userHome = opts.homeDir ?? homedir(), out: string[] = [];
  const scan = (parent: string, prefix: string): void => {
    if (!existsSync(parent)) return;
    try {
      for (const name of readdirSync(parent).sort()) {
        if (!name.startsWith(prefix)) continue;
        const full = join(parent, name);
        try { if (statSync(full).isDirectory()) out.push(resolve(full)); } catch { /* skip */ }
      }
    } catch { /* skip */ }
  };
  scan(join(stateDir, 'remote-parent-credentials', 'cli-mirror'), 'codex-');
  scan(join(stateDir, 'cli-mirror'), 'codex-');
  if (userHome) scan(userHome, '.codex');
  return [...new Set(out)];
}

function walkJsonl(root: string, cutoffMs: number): { files: string[]; errors: number } {
  const files: string[] = [];
  let errors = 0;
  if (!existsSync(root)) return { files, errors };
  const visit = (dir: string): void => {
    let entries: string[];
    try { entries = readdirSync(dir).sort(); } catch { errors++; return; }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try { st = statSync(full); } catch { errors++; continue; }
      if (st.isDirectory()) visit(full);
      else if (st.isFile() && name.endsWith('.jsonl') && st.mtimeMs >= cutoffMs) files.push(full);
    }
  };
  visit(root);
  return { files, errors };
}

function normalizeTs(value: unknown, fallbackMs: number): string {
  if (typeof value === 'string' && value.trim()) { const ms = Date.parse(value); if (Number.isFinite(ms)) return new Date(ms).toISOString(); }
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value > 1e12 ? value : value * 1000).toISOString();
  return new Date(fallbackMs).toISOString();
}

function parseRolloutFile(filePath: string, codexHome: string, nowMs: number) {
  const base = (filePath.split(/[/\\]/).pop() ?? filePath).replace(/\.jsonl$/u, '');
  let sessionId = /rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)$/u.exec(base)?.[1] ?? base;
  let sessionKind: CodexCliSessionKind = `${codexHome}\n${filePath}`.toLowerCase().includes('codex-auto-review') ? 'codex-auto-review' : 'codex-cli';
  let model = 'unknown', lastTs = new Date(nowMs).toISOString();
  let inputTokens = 0, cachedInputTokens = 0, outputTokens = 0, reasoningOutputTokens = 0, totalTokens = 0;
  let primaryUsedPercent: number | null = null, secondaryUsedPercent: number | null = null;
  const creditObservations: Array<{ ts: string; balance: number }> = [];
  const usageSnapshots: Array<{ model: string; inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningOutputTokens: number; totalTokens: number }> = [];
  let malformedLines = 0, raw: string, mtimeMs = nowMs;
  try { mtimeMs = statSync(filePath).mtimeMs; lastTs = new Date(mtimeMs).toISOString(); raw = readFileSync(filePath, 'utf8'); }
  catch { return { ok: false, sessionId, sessionKind, model, lastTs, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens, primaryUsedPercent, secondaryUsedPercent, creditObservations, usageSnapshots, malformedLines }; }

  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj: unknown;
    try { obj = JSON.parse(line); } catch { malformedLines++; continue; }
    if (!isRecord(obj)) { malformedLines++; continue; }
    lastTs = normalizeTs(obj.timestamp ?? obj.ts, mtimeMs);
    if (typeof obj.session_id === 'string' && obj.session_id.trim()) sessionId = obj.session_id.trim();
    if (obj.type === 'session_meta' && isRecord(obj.payload)) {
      if (typeof obj.payload.id === 'string' && obj.payload.id.trim()) sessionId = obj.payload.id.trim();
      const hint = [obj.payload.cwd, obj.payload.originator, obj.payload.source].filter((v): v is string => typeof v === 'string').join('\n').toLowerCase();
      if (hint.includes('codex-auto-review')) sessionKind = 'codex-auto-review';
    }
    if (obj.type === 'turn_context' && isRecord(obj.payload) && typeof obj.payload.model === 'string' && obj.payload.model.trim()) model = obj.payload.model.trim();
    else if (isRecord(obj.turn_context) && typeof obj.turn_context.model === 'string' && obj.turn_context.model.trim()) model = obj.turn_context.model.trim();

    const payload = isRecord(obj.payload) && obj.type === 'event_msg' && obj.payload.type === 'token_count' ? obj.payload : isRecord(obj.event_msg) && obj.event_msg.type === 'token_count' ? obj.event_msg : null;
    if (!payload) continue;
    const info = isRecord(payload.info) ? payload.info : null;
    const totals = info && isRecord(info.total_token_usage) ? info.total_token_usage : isRecord(payload.token_count) ? payload.token_count : null;
    if (totals) {
      inputTokens = nonNegInt(totals.input_tokens); cachedInputTokens = nonNegInt(totals.cached_input_tokens ?? totals.cached_tokens);
      outputTokens = nonNegInt(totals.output_tokens); reasoningOutputTokens = nonNegInt(totals.reasoning_output_tokens);
      const t = finiteNum(totals.total_tokens); totalTokens = t !== null && t >= 0 ? Math.trunc(t) : inputTokens + outputTokens;
      usageSnapshots.push({ model, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens });
    }
    const rl = isRecord(payload.rate_limits) ? payload.rate_limits : null;
    if (rl) {
      const p = isRecord(rl.primary) ? finiteNum(rl.primary.used_percent) : null, s = isRecord(rl.secondary) ? finiteNum(rl.secondary.used_percent) : null;
      if (p !== null) primaryUsedPercent = p; if (s !== null) secondaryUsedPercent = s;
      const bal = isRecord(rl.credits) ? finiteNum(rl.credits.balance) : null;
      if (bal !== null && bal >= 0) creditObservations.push({ ts: lastTs, balance: bal });
    }
  }
  return { ok: malformedLines === 0, sessionId, sessionKind, model, lastTs, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens, primaryUsedPercent, secondaryUsedPercent, creditObservations, usageSnapshots, malformedLines };
}

function ensureSchema(db: Database, busyMs: number): void {
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyMs)}; PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS session_watermarks (host TEXT NOT NULL, session_id TEXT NOT NULL, login_hash TEXT NOT NULL, input_tokens INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, reasoning_output_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL, credit_obs_count INTEGER NOT NULL, last_ts TEXT NOT NULL, updated_at_ms INTEGER NOT NULL, PRIMARY KEY (host, session_id, login_hash));
    CREATE TABLE IF NOT EXISTS account_credit_state (host TEXT NOT NULL, login_hash TEXT NOT NULL, account_alias TEXT NOT NULL, last_balance REAL NOT NULL, last_ts TEXT NOT NULL, updated_at_ms INTEGER NOT NULL, PRIMARY KEY (host, login_hash));
    CREATE TABLE IF NOT EXISTS usage_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, host TEXT NOT NULL, account_alias TEXT NOT NULL, login_hash TEXT NOT NULL, session_id TEXT NOT NULL, session_kind TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, reasoning_output_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL, primary_used_percent REAL, secondary_used_percent REAL, credit_balance REAL, credit_delta REAL NOT NULL, recorded_at_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS credit_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, host TEXT NOT NULL, account_alias TEXT NOT NULL, login_hash TEXT NOT NULL, session_id TEXT NOT NULL, previous_balance REAL NOT NULL, current_balance REAL NOT NULL, credit_drop REAL NOT NULL, recorded_at_ms INTEGER NOT NULL);`);
}

export const defaultCodexCliUsageLedgerPath = (stateDir?: string): string => join(stateDir ?? elanousStateRoot(), 'budget', 'codex-cli-session-usage.sqlite');

export function collectCodexCliSessionUsage(opts: CollectCodexCliSessionUsageOpts = {}): CollectCodexCliSessionUsageResult {
  const policy = loadCodexCliSessionUsagePolicy(), stateDir = opts.stateDir ?? elanousStateRoot();
  const ledgerPath = opts.ledgerPath ?? defaultCodexCliUsageLedgerPath(stateDir), host = opts.host ?? hostname();
  const nowMs = (opts.now ?? Date.now)(), cutoffMs = nowMs - (opts.lookbackDays ?? policy.lookbackDays) * 86_400_000;
  const known = buildKnownHashes(opts.authStorePath ?? join(stateDir, 'auth.json'), policy.loginHashLength);
  let scannedFiles = 0, malformedLines = 0, errors = 0;
  const candidates: Array<{ parsed: ReturnType<typeof parseRolloutFile>; accountAlias: string; loginHash: string }> = [];

  for (const codexHome of opts.codexHomes ?? discoverCodexHomes({ stateDir })) {
    if (!codexHome) continue;
    const walked = walkJsonl(join(codexHome, 'sessions'), cutoffMs);
    errors += walked.errors;
    if (walked.files.length === 0) continue;
    const id = resolveIdentity(codexHome, known, policy.loginHashLength);
    for (const file of walked.files) {
      scannedFiles++;
      const parsed = parseRolloutFile(file, codexHome, nowMs);
      malformedLines += parsed.malformedLines;
      if (!parsed.ok) { errors++; continue; }
      if (opts.sessionId && parsed.sessionId !== opts.sessionId) continue;
      if (parsed.totalTokens === 0 && parsed.inputTokens === 0 && parsed.outputTokens === 0 && parsed.creditObservations.length === 0) continue;
      candidates.push({ parsed, ...id });
    }
  }
  candidates.sort((a, b) => a.parsed.lastTs.localeCompare(b.parsed.lastTs));
  if (candidates.length === 0) return { ok: errors === 0, scannedFiles, recordedRows: 0, codexAutoReviewSessions: 0, alertsEmitted: 0, malformedLines, errors };

  mkdirSync(dirname(ledgerPath), { recursive: true });
  const db = new Database(ledgerPath);
  let recordedRows = 0, codexAutoReviewSessions = 0, alertsEmitted = 0;
  const pendingAlerts: Array<Omit<CodexCliCreditAlert, 'id'>> = [], pendingUsage: Array<{ ts: string; sessionId: string; payload: Record<string, unknown> }> = [];

  try {
    ensureSchema(db, policy.sqliteBusyTimeoutMs);
    const getWm = db.prepare('SELECT input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens, credit_obs_count FROM session_watermarks WHERE host = ? AND session_id = ? AND login_hash = ?');
    const upsertWm = db.prepare('INSERT INTO session_watermarks VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(host,session_id,login_hash) DO UPDATE SET input_tokens=excluded.input_tokens,cached_input_tokens=excluded.cached_input_tokens,output_tokens=excluded.output_tokens,reasoning_output_tokens=excluded.reasoning_output_tokens,total_tokens=excluded.total_tokens,credit_obs_count=excluded.credit_obs_count,last_ts=excluded.last_ts,updated_at_ms=excluded.updated_at_ms');
    const getAcct = db.prepare('SELECT last_balance FROM account_credit_state WHERE host = ? AND login_hash = ?');
    const upsertAcct = db.prepare('INSERT INTO account_credit_state VALUES (?,?,?,?,?,?) ON CONFLICT(host,login_hash) DO UPDATE SET account_alias=excluded.account_alias,last_balance=excluded.last_balance,last_ts=excluded.last_ts,updated_at_ms=excluded.updated_at_ms');
    const insLedger = db.prepare('INSERT INTO usage_ledger (ts,host,account_alias,login_hash,session_id,session_kind,model,input_tokens,cached_input_tokens,output_tokens,reasoning_output_tokens,total_tokens,primary_used_percent,secondary_used_percent,credit_balance,credit_delta,recorded_at_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const insAlert = db.prepare('INSERT INTO credit_alerts (ts,host,account_alias,login_hash,session_id,previous_balance,current_balance,credit_drop,recorded_at_ms) VALUES (?,?,?,?,?,?,?,?,?)');

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { parsed, accountAlias, loginHash } of candidates) {
        const prev = getWm.get(host, parsed.sessionId, loginHash) as { input_tokens: number; cached_input_tokens: number; output_tokens: number; reasoning_output_tokens: number; total_tokens: number; credit_obs_count: number } | null;
        const dIn = Math.max(0, parsed.inputTokens - (prev?.input_tokens ?? 0)), dCache = Math.max(0, parsed.cachedInputTokens - (prev?.cached_input_tokens ?? 0));
        const dOut = Math.max(0, parsed.outputTokens - (prev?.output_tokens ?? 0)), dReas = Math.max(0, parsed.reasoningOutputTokens - (prev?.reasoning_output_tokens ?? 0));
        const dTot = Math.max(0, parsed.totalTokens - (prev?.total_tokens ?? 0));
        const newObs = parsed.creditObservations.slice(prev?.credit_obs_count ?? 0);
        let runBal: number | null = (getAcct.get(host, loginHash) as { last_balance: number } | null)?.last_balance ?? null;
        let firstFrom: number | null = null, lastTo: number | null = null, drop = 0;
        for (const obs of newObs) {
          if (runBal !== null && obs.balance < runBal && runBal - obs.balance >= policy.creditDropMinDelta) {
            if (firstFrom === null) firstFrom = runBal;
            lastTo = obs.balance; drop += runBal - obs.balance;
          }
          runBal = obs.balance;
        }
        if (runBal !== null && newObs.length > 0) upsertAcct.run(host, loginHash, accountAlias, runBal, parsed.lastTs, nowMs);
        if (dTot === 0 && dIn === 0 && dOut === 0 && drop === 0) {
          if (newObs.length > 0) upsertWm.run(host, parsed.sessionId, loginHash, Math.max(parsed.inputTokens, prev?.input_tokens ?? 0), Math.max(parsed.cachedInputTokens, prev?.cached_input_tokens ?? 0), Math.max(parsed.outputTokens, prev?.output_tokens ?? 0), Math.max(parsed.reasoningOutputTokens, prev?.reasoning_output_tokens ?? 0), Math.max(parsed.totalTokens, prev?.total_tokens ?? 0), parsed.creditObservations.length, parsed.lastTs, nowMs);
          continue;
        }
        const latestBal = parsed.creditObservations.at(-1)?.balance ?? runBal;
        const keys = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens', 'totalTokens'] as const;
        const watermark = { inputTokens: prev?.input_tokens ?? 0, cachedInputTokens: prev?.cached_input_tokens ?? 0, outputTokens: prev?.output_tokens ?? 0, reasoningOutputTokens: prev?.reasoning_output_tokens ?? 0, totalTokens: prev?.total_tokens ?? 0 };
        const seen = { ...watermark };
        const byModel = new Map<string, typeof watermark>();
        for (const snapshot of parsed.usageSnapshots) {
          const delta = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
          for (const key of keys) { delta[key] = Math.max(0, snapshot[key] - seen[key]); seen[key] = Math.max(seen[key], snapshot[key]); }
          if (keys.some((key) => delta[key] > 0)) {
            const sum = byModel.get(snapshot.model) ?? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
            for (const key of keys) sum[key] += delta[key];
            byModel.set(snapshot.model, sum);
          }
        }
        if (byModel.size === 0) byModel.set(parsed.model, { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 });
        const lastModel = [...byModel.keys()].at(-1);
        for (const [model, usage] of byModel) {
          const { inputTokens: dIn, cachedInputTokens: dCache, outputTokens: dOut, reasoningOutputTokens: dReas, totalTokens: dTot } = usage;
          const rowDrop = model === lastModel ? drop : 0;
          insLedger.run(parsed.lastTs, host, accountAlias, loginHash, parsed.sessionId, parsed.sessionKind, model, dIn, dCache, dOut, dReas, dTot, parsed.primaryUsedPercent, parsed.secondaryUsedPercent, latestBal, rowDrop, nowMs);
        recordedRows++;
        pendingUsage.push({ ts: parsed.lastTs, sessionId: parsed.sessionId, payload: { runId: opts.runId ?? parsed.sessionId, role: parsed.sessionKind === 'codex-auto-review' ? 'review' : 'codex-cli', stage: parsed.sessionKind === 'codex-auto-review' ? 'review' : 'implement', account: accountAlias, loginHash, hostId: host, sessionId: parsed.sessionId, sessionKind: parsed.sessionKind, site: parsed.sessionKind === 'codex-auto-review' ? 'codex-auto-review' : 'codex-cli-mission', provider: 'codex', billingProvider: 'codex', billing: rowDrop > 0 ? 'credit' : 'subscription', model, inputTokens: dIn, cacheReadInputTokens: dCache, outputTokens: dOut, reasoningOutputTokens: dReas, totalTokens: dTot, creditDelta: rowDrop, ...(latestBal !== null ? { creditBalance: latestBal } : {}), ...(parsed.primaryUsedPercent !== null ? { primaryUsedPercent: parsed.primaryUsedPercent } : {}), cost: { kind: rowDrop > 0 ? 'credit' : 'included', model } } });
        }
        if (parsed.sessionKind === 'codex-auto-review') codexAutoReviewSessions++;
        upsertWm.run(host, parsed.sessionId, loginHash, Math.max(parsed.inputTokens, prev?.input_tokens ?? 0), Math.max(parsed.cachedInputTokens, prev?.cached_input_tokens ?? 0), Math.max(parsed.outputTokens, prev?.output_tokens ?? 0), Math.max(parsed.reasoningOutputTokens, prev?.reasoning_output_tokens ?? 0), Math.max(parsed.totalTokens, prev?.total_tokens ?? 0), parsed.creditObservations.length, parsed.lastTs, nowMs);
        if (drop > 0 && firstFrom !== null && lastTo !== null) {
          insAlert.run(parsed.lastTs, host, accountAlias, loginHash, parsed.sessionId, firstFrom, lastTo, drop, nowMs);
          alertsEmitted++;
          pendingAlerts.push({ ts: parsed.lastTs, host, accountAlias, loginHash, sessionId: parsed.sessionId, previousBalance: firstFrom, currentBalance: lastTo, creditDrop: drop, recordedAtMs: nowMs });
        }
      }
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* */ } throw e; }
  } finally { db.close(); }

  if ((pendingUsage.length > 0 || pendingAlerts.length > 0) && opts.logsDbPath !== null) {
    const store = new LogStore(opts.logsDbPath ?? join(stateDir, 'logs', 'logs.db'), { instance: 'codex-cli-usage' });
    try {
      store.insertBatch([
        ...pendingUsage.map((row) => ({ rec: { ts: row.ts, level: 'info' as const, category: 'llm.usage', event: 'llm-usage', session_id: row.sessionId, data: row.payload }, surface: 'codex-exec', hostId: host })),
        ...pendingAlerts.map((alert) => ({ rec: { ts: alert.ts, level: 'warn' as const, category: 'budget.codex-cli-usage', event: 'credit-balance-drop', session_id: alert.sessionId, data: alert }, surface: 'codex-exec', hostId: host })),
      ], { preserveRows: true });
    } finally { store.close(); }
  }
  for (const alert of pendingAlerts) { if (debug.isAnySinkEnabled()) debug.log('budget.codex-cli-usage', 'credit-balance-drop', alert, { level: 'warn' }); opts.onCreditDrop?.(alert); }
  return { ok: errors === 0, scannedFiles, recordedRows, codexAutoReviewSessions, alertsEmitted, malformedLines, errors };
}

export function readCodexCliUsageLedger(stateDir?: string, ledgerPathOverride?: string): { rows: CodexCliUsageLedgerRow[]; alerts: CodexCliCreditAlert[]; codexAutoReviewRows: number } {
  const ledgerPath = ledgerPathOverride ?? defaultCodexCliUsageLedgerPath(stateDir);
  if (!existsSync(ledgerPath)) return { rows: [], alerts: [], codexAutoReviewRows: 0 };
  const policy = loadCodexCliSessionUsagePolicy(), db = new Database(ledgerPath, { readonly: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.trunc(policy.sqliteBusyTimeoutMs)};`);
    const rows = db.prepare('SELECT id, ts, host, account_alias AS accountAlias, login_hash AS loginHash, session_id AS sessionId, session_kind AS sessionKind, model, input_tokens AS inputTokens, cached_input_tokens AS cachedInputTokens, output_tokens AS outputTokens, reasoning_output_tokens AS reasoningOutputTokens, total_tokens AS totalTokens, primary_used_percent AS primaryUsedPercent, secondary_used_percent AS secondaryUsedPercent, credit_balance AS creditBalance, credit_delta AS creditDelta, recorded_at_ms AS recordedAtMs FROM usage_ledger ORDER BY id ASC').all() as CodexCliUsageLedgerRow[];
    const alerts = db.prepare('SELECT id, ts, host, account_alias AS accountAlias, login_hash AS loginHash, session_id AS sessionId, previous_balance AS previousBalance, current_balance AS currentBalance, credit_drop AS creditDrop, recorded_at_ms AS recordedAtMs FROM credit_alerts ORDER BY id ASC').all() as CodexCliCreditAlert[];
    return { rows, alerts, codexAutoReviewRows: rows.filter((r) => r.sessionKind === 'codex-auto-review').length };
  } finally { db.close(); }
}
