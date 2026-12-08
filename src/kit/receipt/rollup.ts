import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { parse } from 'yaml';
import { appendReceiptRow } from './index.js';
import { acquireTickLock } from '../tick-lock/index.js';

export const defaultReceiptLedgerPolicy = resolve(import.meta.dir, '../../../graphs/policies/receipt-ledger.yaml');

/** Archive rows strictly older than the retention interval; summaries close when the UTC day is complete. */
export function rollupReceiptLedger(file: string, options: {
  now?: Date;
  policyPath?: string;
  afterArchive?: (day: string) => void;
} = {}): { days: number; rows: number } {
  const policy = parse(readFileSync(options.policyPath ?? defaultReceiptLedgerPolicy, 'utf8')) as { retention_days?: unknown };
  if (!Number.isSafeInteger(policy.retention_days) || (policy.retention_days as number) < 0) throw new Error('invalid receipt ledger retention_days');
  if (!existsSync(file)) return { days: 0, rows: 0 };
  const dir = `${file}.d`;
  mkdirSync(dir, { recursive: true });
  const lock = acquireTickLock(dir, new Date(), { fileName: '.rollup.lock', staleMs: Number.POSITIVE_INFINITY });
  if (lock.held) throw new Error(`receipt rollup already running: ${lock.pid}`);
  try {
    const now = options.now ?? new Date();
    const cutoff = now.getTime() - (policy.retention_days as number) * 86_400_000;
    if (!Number.isFinite(cutoff)) throw new Error('invalid rollup time');
    const groups = new Map<string, string[]>();
    const summaries = new Map<string, { count: number; sha256: string }>();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      if (row.kind === 'ledger.rollup.summary') {
        if (typeof row.day === 'string' && typeof row.count === 'number' && typeof row.sha256 === 'string') summaries.set(row.day, { count: row.count, sha256: row.sha256 });
        continue;
      }
      if (typeof row.at !== 'string') continue;
      const timestamp = Date.parse(row.at);
      if (!Number.isFinite(timestamp)) continue;
      const day = new Date(timestamp).toISOString().slice(0, 10);
      if (timestamp >= cutoff) continue;
      const lines = groups.get(day) ?? [];
      lines.push(line);
      groups.set(day, lines);
    }
    // Validate every day before writing anything: a corrupted archive or a changed ledger leaves both untouched.
    const plan: { day: string; lines: string[]; content: string; sha256: string; prior?: { count: number; sha256: string }; archive: string; archived: string | null }[] = [];
    for (const [day, lines] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      const content = `${lines.join('\n')}\n`;
      const sha256 = createHash('sha256').update(content).digest('hex');
      const prior = summaries.get(day);
      const prefix = (count: number) => count === 0 ? '' : `${lines.slice(0, count).join('\n')}\n`;
      if (prior && (!Number.isSafeInteger(prior.count) || prior.count < 0 || prior.count > lines.length || createHash('sha256').update(prefix(prior.count)).digest('hex') !== prior.sha256)) {
        throw new Error(`receipt ledger changed after rollup: ${day}`);
      }
      const archive = join(dir, `${day.replaceAll('-', '')}.jsonl.gz`);
      const archived = existsSync(archive) ? gunzipSync(readFileSync(archive)).toString('utf8') : null;
      if (archived !== null) {
        const archivedLines = archived === '' ? [] : archived.slice(0, -1).split('\n');
        let matched = 0;
        let lastMatched = -1;
        const skipped: number[] = [];
        lines.forEach((line, i) => {
          if (matched < archivedLines.length && line === archivedLines[matched]) { matched++; lastMatched = i; } else skipped.push(i);
        });
        // A row may join an archived day later (appended out of time order, or younger than the earlier cutoff) — but a row
        // that sits before the last archived row in the ledger and is no younger than the newest archived row was already
        // past that earlier cutoff, so it must be in the archive: its absence means the archive lost a row.
        const archivedMax = Math.max(...archivedLines.map(l => { try { return Date.parse(String((JSON.parse(l) as { at?: unknown }).at)); } catch { return Number.NaN; } }).filter(Number.isFinite));
        const lost = skipped.some(i => i < lastMatched && Date.parse(String((JSON.parse(lines[i]!) as { at?: unknown }).at)) <= archivedMax);
        if ((archived !== '' && !archived.endsWith('\n')) || matched !== archivedLines.length || lost || (prior && !archived.startsWith(prefix(prior.count)))) {
          throw new Error(`receipt archive corrupted: ${day}`);
        }
      }
      plan.push({ day, lines, content, sha256, ...(prior ? { prior } : {}), archive, archived });
    }
    let rows = 0;
    for (const { day, lines, content, sha256, prior, archive, archived } of plan) {
      if (archived !== content) {
        const temp = join(dir, `.${day}.${process.pid}.${crypto.randomUUID()}.tmp`);
        writeFileSync(temp, gzipSync(content));
        renameSync(temp, archive);
      }
      options.afterArchive?.(day);
      const prs: Record<string, { count: number; latest: Record<string, unknown> }> = Object.create(null);
      for (const line of lines) {
        const row = JSON.parse(line) as Record<string, unknown>;
        if (typeof row.pr !== 'number' && typeof row.pr !== 'string') continue;
        const key = String(row.pr);
        const current = prs[key];
        const latest = !current || Date.parse(String(row.at)) >= Date.parse(String(current.latest.at)) ? row : current.latest;
        prs[key] = { count: (current?.count ?? 0) + 1, latest };
      }
      const dayComplete = Date.parse(`${day}T23:59:59.999Z`) < cutoff;
      if (dayComplete && (!prior || prior.count !== lines.length || prior.sha256 !== sha256)) appendReceiptRow(file, { at: now.toISOString(), kind: 'ledger.rollup.summary', day, count: lines.length, sha256, archive, prs });
      rows += lines.length;
    }
    return { days: groups.size, rows };
  } finally {
    lock.release();
  }
}
