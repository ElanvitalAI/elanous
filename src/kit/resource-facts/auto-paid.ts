// PAID-USE-ALERT — how much did runs spend today after moving from a subscription to a paid brain by themselves?
// S: 12-22 hand tabs that began on a subscription went on with OpenRouter credits; nobody saw the amount until the bill was read.
// Q: what is today's total over all hosts, and who spent it?
// A: each such turn appends one line to this host's day file (src/llm.ts knows where the run began) · the readiness probe carries a host's
//    day totals to HQ · the guardian fuel pass adds them up and tells once at the policy amount, then at each doubling. A notice only.
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';

export const AUTO_PAID_DIR = 'resource-facts/auto-paid';
export interface AutoPaidTurn { readonly at: string; readonly provider: string; readonly run: string; readonly usd: number | null; readonly from?: string; readonly model?: string | null }
export interface AutoPaidDay { readonly usd: number; readonly turns: number; readonly unpriced: number; readonly first: string; readonly last: string; readonly runs: Record<string, number>; readonly providers: Record<string, number> }

const stateRoot = (): string => (require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js')).elanousStateRoot();
function dayOf(at: Date): string {
  const j = require('../../loop-agent/journal.js') as typeof import('../../loop-agent/journal.js');
  return j.dayKey(at, j.readJournalPolicy().tz);
}

export function recordAutoPaid(turn: Omit<AutoPaidTurn, 'at'>, now = new Date(), root = stateRoot()): void {
  try {
    const file = join(root, AUTO_PAID_DIR, `${dayOf(now)}.jsonl`);
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ at: now.toISOString(), ...turn })}\n`);
  } catch (e) { debug.log('llm.router', 'auto-paid-record-failed', { error: String(e).slice(0, 160) }, { level: 'warn' }); }
}

/** The newest two day files as totals. Self-contained: the host probe runs this same text under plain node. */
export function autoPaidDays(io: Pick<typeof fs, 'readdirSync' | 'readFileSync'>, dir: string): Record<string, AutoPaidDay> {
  const out: Record<string, AutoPaidDay> = {};
  let files: string[] = [];
  try { files = io.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-2); } catch { return out; }
  for (const f of files) {
    const d = { usd: 0, turns: 0, unpriced: 0, first: '', last: '', runs: {} as Record<string, number>, providers: {} as Record<string, number> };
    for (const line of io.readFileSync(dir + '/' + f, 'utf8').split('\n')) {
      try {
        const r = JSON.parse(line);
        const usd = typeof r.usd === 'number' ? r.usd : 0;
        d.turns++; d.usd += usd; if (typeof r.usd !== 'number') d.unpriced++;
        d.first = d.first || r.at; d.last = r.at;
        d.runs[r.run] = (d.runs[r.run] || 0) + usd; d.providers[r.provider] = (d.providers[r.provider] || 0) + usd;
      } catch { /* blank or half-written line */ }
    }
    if (d.turns) out[f.slice(0, 10)] = d;
  }
  return out;
}

const top = (m: Record<string, number>, n = 3): string => {
  const rows = Object.entries(m).sort((a, b) => b[1] - a[1]);
  return rows.slice(0, n).map(([k, v]) => `${k} $${v.toFixed(2)}`).join(', ') + (rows.length > n ? ` 외 ${rows.length - n}` : '');
};

/** One notice at `alertUsd`, then one per doubling (one pass that jumps several steps = one notice). Nothing is stopped here. */
export function watchAutoPaid(t: { day: string; alertUsd: number | undefined; hosts: Readonly<Record<string, AutoPaidDay | null>>; sent: Readonly<Record<string, string>>; mark(key: string, value: string): void; alert(body: string): boolean }): void {
  if (!t.alertUsd || t.alertUsd <= 0) return;
  const runs: Record<string, number> = {}, providers: Record<string, number> = {};
  let usd = 0, turns = 0, unpriced = 0, first = '', last = '';
  for (const [host, d] of Object.entries(t.hosts)) {
    if (!d) continue;
    usd += d.usd; turns += d.turns; unpriced += d.unpriced;
    if (!first || d.first < first) first = d.first;
    if (d.last > last) last = d.last;
    for (const [run, v] of Object.entries(d.runs)) runs[`${host} ${run}`] = (runs[`${host} ${run}`] ?? 0) + v;
    for (const [p, v] of Object.entries(d.providers)) providers[p] = (providers[p] ?? 0) + v;
  }
  if (usd < t.alertUsd) return;
  let step = t.alertUsd;
  while (step * 2 <= usd) step *= 2;
  const key = `auto-paid-alert:${t.day}`;
  if (Number(t.sent[key] ?? 0) >= step) return;
  const unknown = Object.entries(t.hosts).filter(([, d]) => d === null).map(([h]) => h);
  const body = `자동으로 유료로 넘어간 금액이 오늘 $${usd.toFixed(2)} 입니다(${turns}턴 · ${first.slice(11, 16)}~${last.slice(11, 16)} UTC). 공급자: ${top(providers)}. 쓴 실행: ${top(runs)}.`
    + (unpriced ? ` 금액을 모르는 턴 ${unpriced}.` : '') + (unknown.length ? ` 재지 못한 호스트: ${unknown.join(', ')}.` : '') + ' 막지는 않았습니다.';
  debug.log('guardian.fuel', 'auto-paid-alert', { day: t.day, usd, turns, step, runs, providers, unknown }, { level: 'warn' });
  if (t.alert(body)) t.mark(key, String(step));
}

/** HQ's own day plus the newest probe answer per host (null = the host did not answer). */
export function liveAutoPaidHosts(day: string, now = new Date()): Record<string, AutoPaidDay | null> {
  const out: Record<string, AutoPaidDay | null> = {};
  const own = autoPaidDays(fs, join(stateRoot(), AUTO_PAID_DIR))[day];
  if (own) out.HQ = own;
  const answered = new Set<string>();
  let store: import('../../mss/logging/log-store.js').LogStore | undefined;
  try {
    const { LogStore, logsDbPath } = require('../../mss/logging/log-store.js') as typeof import('../../mss/logging/log-store.js');
    store = LogStore.openReadOnly(logsDbPath());
    for (const row of store.query({ exactCategories: ['codex-credit-source'], events: ['probe'], sinceMs: now.getTime() - 86_400_000, limit: 1000 })) {
      const data = JSON.parse(row.data ?? '{}') as { host?: string; autoPaid?: Record<string, AutoPaidDay> | null };
      // newest first · a later «no answer» does not erase what the host already said today
      if (typeof data.host !== 'string' || data.autoPaid === undefined || answered.has(data.host)) continue;
      if (data.autoPaid === null) { out[data.host] = null; continue; }
      answered.add(data.host);
      const d = data.autoPaid[day];
      if (d) out[data.host] = d; else delete out[data.host];
    }
  } catch { /* no measured host */ } finally { store?.close(); }
  return out;
}
