import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { listCoordEvents, type CoordEvent } from '../../context-bus/coord-events.js';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { LogStore } from '../../mss/logging/log-store.js';

export type SecretKind = 'token-prefix' | 'key' | 'bearer' | 'private-key';
export interface SecretCandidate { store: 'logs' | 'decisions' | 'context'; rowId: string; kind: SecretKind; prefix: string; length: number }
export interface SecretScanResult { mode: 'shadow' | 'publish'; candidates: SecretCandidate[]; raised: number }

const PATTERNS: Array<{ kind: SecretKind; pattern: RegExp }> = [
  { kind: 'private-key', pattern: /-----BEGIN (?:[A-Z0-9_-]+ )?PRIVATE KEY(?: BLOCK)?-----/g },
  { kind: 'bearer', pattern: /\bBearer\s+([A-Za-z0-9._~+/-]{12,}={0,2})/gi },
  { kind: 'token-prefix', pattern: /\b(?:sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}|AIza[A-Za-z0-9_-]{35}|AQ\.[A-Za-z0-9_-]{20,})\b/g },
  { kind: 'key', pattern: /\b(?:[A-Za-z][A-Za-z0-9_]*_)?(?:api[_-]?key|secret[_-]?key|access[_-]?key|token)(?:\\?["'])?\s*[=:]\s*(?:\\?["'])?([A-Za-z0-9_./+~-]{16,}={0,2})/gi },
];

/** Policy (graphs/policies/secret-exposure-scan.yaml) — the one place for the window and the identifier entropy threshold. */
export interface SecretScanPolicy { windowHours: number; maxIdentifierEntropy: number }
const POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/secret-exposure-scan.yaml');
/** The policy file ships with the repo — a missing or malformed file throws (the CLI reports «source unreadable»). */
export function loadSecretScanPolicy(path = POLICY_PATH): SecretScanPolicy {
  const raw = parseYaml(readFileSync(path, 'utf8')) as { windowHours?: unknown; genericKeyIdentifier?: { maxEntropyBitsPerChar?: unknown } } | null;
  const hours = Number(raw?.windowHours);
  const max = Number(raw?.genericKeyIdentifier?.maxEntropyBitsPerChar);
  if (!(Number.isFinite(hours) && hours > 0 && Number.isFinite(max) && max > 0)) throw new Error(`secret-exposure-scan policy invalid at ${path}`);
  // clamp at read: window ≤ 30 days · threshold ≤ 4.5 bit/char, so a misedit cannot silence random keys
  return { windowHours: Math.min(hours, 24 * 30), maxIdentifierEntropy: Math.min(max, 4.5) };
}

function entropyBitsPerChar(value: string): number {
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) { const p = n / value.length; bits -= p * Math.log2(p); }
  return bits;
}

/** A generic key/token capture that is a plain word, kebab or snake identifier (e.g. an intake search term `token:<word-word-word-word>`).
 *  Segments must be all-lowercase-letters or all-digits — hex and UUID chunks mix them and stay strict. */
export function isLowEntropyIdentifier(value: string, maxEntropy: number): boolean {
  const core = value.replace(/[._~+/]+$/, ''); // trailing sentence punctuation is not part of the identifier
  if (!/^(?:[a-z]+|[0-9]+)(?:[-_](?:[a-z]+|[0-9]+))*$/.test(core)) return false;
  return entropyBitsPerChar(core) < maxEntropy;
}

function scanText(store: SecretCandidate['store'], rowId: string, text: string, policy: SecretScanPolicy): SecretCandidate[] {
  const found: SecretCandidate[] = [];
  const spans: Array<[number, number]> = [];
  for (const { kind, pattern } of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1] ?? match[0];
      const start = match.index! + (match[1] ? match[0].lastIndexOf(value) : 0);
      const end = start + value.length;
      if (kind === 'key' && isLowEntropyIdentifier(value, policy.maxIdentifierEntropy)) continue;
      if (spans.some(([a, b]) => start < b && end > a)) continue;
      spans.push([start, end]);
      found.push({ store, rowId, kind, prefix: value.slice(0, 4), length: value.length });
    }
  }
  return found;
}

export interface SecretScanDeps {
  now?: () => Date;
  stateRoot?: string;
  logs?: Pick<LogStore, 'queryAll'>;
  decisions?: Pick<DecisionLedger, 'list' | 'raise'>;
  context?: (since: string) => CoordEvent[];
  policy?: SecretScanPolicy;
}

/** Latest moment a decision card was written to (raised · imported · decided · withdrawn · history). NaN when none. */
function decisionTouchedMs(entry: { raisedAt?: string; importedAt?: string; decidedAt?: string; withdrawnAt?: string; history?: Array<{ at?: string }> }): number {
  const stamps = [entry.raisedAt, entry.importedAt, entry.decidedAt, entry.withdrawnAt, ...(entry.history ?? []).map(h => h.at)]
    .map(at => (at ? Date.parse(at) : NaN)).filter(Number.isFinite);
  return stamps.length ? Math.max(...stamps) : NaN;
}

/** Only source coordinates and a four-character prefix leave the scanner. Missing stores are empty; unreadable stores throw. */
export function scanSecretExposures(options: { publish?: boolean } = {}, deps: SecretScanDeps = {}): SecretScanResult {
  const root = deps.stateRoot ?? elanousStateRoot();
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const policy = deps.policy ?? loadSecretScanPolicy();
  const sinceMs = nowMs - policy.windowHours * 3_600_000;
  const since = new Date(sinceMs).toISOString();
  const candidates: SecretCandidate[] = [];
  const logPath = join(root, 'logs', 'logs.db');
  const opened = !deps.logs && existsSync(logPath) ? LogStore.openReadOnly(logPath) : undefined;
  const logs = deps.logs ?? opened;
  try {
    for (const row of logs?.queryAll({ sinceMs, untilMs: nowMs }) ?? []) {
      if (!Number.isSafeInteger(row.id) || row.ts_ms < sinceMs || row.ts_ms > nowMs) continue;
      const id = String(row.id);
      candidates.push(...scanText('logs', id, JSON.stringify(row), policy));
    }
  } finally { opened?.close(); }

  const ledger = deps.decisions ?? new DecisionLedger({ stateDir: root });
  const entries = ledger.list({ status: 'all' });
  for (const entry of entries) {
    if (entry.raisedBy.agent === 'secret-exposure-scan' || !/^D-\d{8}-\d+$/.test(entry.id)) continue;
    // Same window as logs/context: a card last touched before the window was already scanned (or predates the scan).
    const touched = decisionTouchedMs(entry);
    if (!(touched >= sinceMs && touched <= nowMs)) continue;
    candidates.push(...scanText('decisions', entry.id, JSON.stringify(entry), policy));
  }
  for (const event of (deps.context ?? (s => listCoordEvents({ since: s })))(since)) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.id) || Date.parse(event.at) < sinceMs || Date.parse(event.at) > nowMs) continue;
    candidates.push(...scanText('context', event.id, JSON.stringify(event), policy));
  }
  // One card per location/kind; do not put any untrusted source text into logs.
  const unique = [...new Map(candidates.map(c => [`${c.store}:${c.rowId}:${c.kind}`, c])).values()];
  let raised = 0;
  if (options.publish) {
    const existing = new Set(entries.flatMap(entry => entry.refs ?? []));
    for (const candidate of unique) {
      const ref = `secret-exposure:${candidate.store}:${candidate.rowId}:${candidate.kind}`;
      if (existing.has(ref)) continue;
      ledger.raise({ title: `비밀 노출 후보 — ${candidate.store} / ${candidate.rowId}`,
        category: 'secret', scqa: { s: `${candidate.store} 행 ${candidate.rowId}에서 ${candidate.kind} 꼴이 발견됐다.`,
          c: `값은 보관하지 않는다. 앞 4자 ${candidate.prefix} · 길이 ${candidate.length}.` },
        options: [{ key: 'a', label: '원장 위치 확인 및 폐기', consequence: '사람이 원장에서 확인 후 폐기한다' },
          { key: 'b', label: '오탐으로 닫기', consequence: '사람이 오탐 여부를 확인한다' }],
        recommendation: { skipped: true, reason: '사람 확인 필요' }, raisedBy: { agent: 'secret-exposure-scan' }, refs: [ref] });
      existing.add(ref);
      raised++;
    }
  }
  return { mode: options.publish ? 'publish' : 'shadow', candidates: unique, raised };
}

/** CLI entrypoint shared by canonical module and compatibility facade. */
export function runSecretExposureScanCli(argv: readonly string[] = process.argv.slice(2)): void {
  // The graph runs without flags: shadow only. Publishing requires an explicit operator opt-in.
  try {
    const result = scanSecretExposures({ publish: argv.includes('--publish') });
    console.log(JSON.stringify(result));
  } catch {
    console.error('secret-exposure-scan: source unreadable');
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  runSecretExposureScanCli();
}

/** GUARDIAN-PULSE-BUDGET: a slow read run at most every `everyMs` — the last good result is kept in `path` (written atomically) and
 *  served between runs · a failed run (null) serves the last result, or [] when none was ever written. Never throws. */
export function cachedScan<T>(path: string, nowMs: number, everyMs: number, run: () => T[] | null): T[] {
  let last: { at: number; rows: T[] } | null = null;
  try { const j = JSON.parse(readFileSync(path, 'utf8')) as { at?: number; rows?: T[] }; if (typeof j.at === 'number' && Array.isArray(j.rows)) last = { at: j.at, rows: j.rows }; } catch { last = null; }
  if (last && nowMs - last.at < everyMs) return last.rows;
  const rows = run();
  if (rows === null) return last?.rows ?? [];
  try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.tmp`, JSON.stringify({ at: nowMs, rows })); renameSync(`${path}.tmp`, path); } catch { /* served once, read again next pulse */ }
  return rows;
}
