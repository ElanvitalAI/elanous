import * as fs from 'node:fs';
import { homedir } from 'node:os';
import { liveCodexHomePorts } from '../../agent-mission/codex-cli-home.js';
import { runningCodexAccounts } from '../../secret/codex-cli-mirror.js';
import { LogStore, logsDbPath } from '../../mss/logging/log-store.js';
import { readLlmPolicyEvents } from './llm-decide.js';
import type { LlmPolicyLedgerEvent } from '../../resource-ledger/llm-policy-events.js';

/** Sources are evidence of activity, not an invented division of a shared balance. */
export function liveCodexCreditSources(now: Date, maxAgeMin: number): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  try {
    const homes = Object.fromEntries(liveCodexHomePorts().accounts().map(a => [a.account, a.homes.map(h => h.replace(/^~(?=\/|$)/u, homedir()))]));
    for (const account of runningCodexAccounts(fs, homes)) out[`openai-codex:${account}`] = ['HQ hands'];
  } catch { /* no local process evidence */ }
  let store: LogStore | undefined;
  try {
    store = LogStore.openReadOnly(logsDbPath());
    for (const row of store.query({ exactCategories: ['llm.usage'], events: ['llm-usage'], sinceMs: now.getTime() - maxAgeMin * 60000, limit: 1000 })) {
      const data = JSON.parse(row.data ?? '{}');
      if ((data.billingProvider ?? data.provider) !== 'openai-codex' || typeof data.account !== 'string') continue;
      const id = data.account.startsWith('openai-codex:') ? data.account : `openai-codex:${data.account}`;
      const source = row.session_id?.startsWith('relay:') ? 'relay' : `HQ ${data.seat ?? data.sessionId ?? row.session_id ?? 'hands'} (usage)`;
      out[id] = [...new Set([...(out[id] ?? []), source])];
    }
    const seen = new Set<string>();
    for (const row of store.query({ exactCategories: ['codex-credit-source'], events: ['probe'], sinceMs: now.getTime() - maxAgeMin * 60000, limit: 1000 })) {
      const data = JSON.parse(row.data ?? '{}');
      if (typeof data.host !== 'string' || seen.has(data.host)) continue;
      seen.add(data.host);
      for (const account of Array.isArray(data.accounts) ? data.accounts : []) if (typeof account === 'string' && /^[a-z0-9_-]+$/.test(account)) (out[`openai-codex:${account}`] ??= []).push(`pad:${data.host}`);
    }
  } catch { /* no measured host */ } finally { store?.close(); }
  return out;
}
export function codexHourlyCreditSpend(events: readonly LlmPolicyLedgerEvent[] = readLlmPolicyEvents().events) {
  const balances = new Map<string, number>();
  const rows = new Map<string, { hour: string; account: string; credits: number; sources: string[]; attribution: string }>();
  for (const event of events) {
    if (event.event !== 'llm-state') continue;
    for (const [id, sample] of Object.entries(event.credits ?? {})) {
      if (!id.startsWith('openai-codex:')) continue;
      const before = balances.get(id); balances.set(id, sample.balance);
      if (before === undefined || before <= sample.balance) continue;
      const hour = event.at.slice(0, 13) + ':00Z', account = id.replace(/:credits$/, ''), key = `${hour}:${account}`;
      const row = rows.get(key) ?? { hour, account, credits: 0, sources: [], attribution: 'Account balance delta; source allocation unknown' };
      row.credits += before - sample.balance;
      row.sources = [...new Set([...row.sources, ...(event.creditSources?.[account] ?? ['unknown host'])])];
      rows.set(key, row);
    }
  }
  return [...rows.values()];
}
export const formatCodexHourlyCreditSpend = (rows: ReturnType<typeof codexHourlyCreditSpend>): string =>
  ['Codex credit spend (UTC sample hour; source allocation unknown)', 'Hour | Account | Credits | Observed sources', ...rows.map(r => `${r.hour} | ${r.account} | ${r.credits} | ${r.sources.join(', ')}`)].join('\n');
