import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { openSchedulesDb } from '../domains/schedule-registry.js';
import { setChatClockJob, changeChatClockJob } from '../domains/chat-clock.js';
import { nextRuns } from '../domains/next-runs.js';
import { editBotNote, recallBotNotes, saveBotNote } from '../bot-memory/recall.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { validatePublicHttpUrl } from '../../skills/omni-crawl/src/url-safety.js';
import { searchDdg } from '../../skills/omni-crawl/src/free.js';

export const WATCH_PREFIX = 'bot-watch:';
export interface WatchCard { changes?: string[]; removed?: string[]; unreadable?: string[] }
export interface WatchDeps { root: string; read?: (item: string) => Promise<string>; card?: (card: WatchCard) => Promise<void>; claimed?: boolean }
interface WatchInput { bot: string; cron: string; list: string[]; tools?: string[]; sessionId?: string; timezone?: string }
interface WatchConfig { bot: string; list: string[] }
type Snapshot = Record<string, string[]>;
function policy(): { maxItems: number; maxItemChars: number; maxReadingChars: number; fetchTimeoutMs: number } {
  const p = parse(readFileSync(join(policiesDir(), 'bot-memory.yaml'), 'utf8')).watch;
  if (!p || !['maxItems', 'maxItemChars', 'maxReadingChars', 'fetchTimeoutMs'].every(k => Number.isSafeInteger(p[k]) && p[k] > 0)) throw new Error('Invalid watch policy');
  return p;
}
function dbFor(root: string) { return openSchedulesDb(join(root, 'schedules.db')); }
function config(prompt: string): WatchConfig {
  if (!prompt.startsWith(WATCH_PREFIX)) throw new Error('Not a watch');
  const value = JSON.parse(prompt.slice(WATCH_PREFIX.length));
  if (!value || typeof value.bot !== 'string' || !Array.isArray(value.list) || !value.list.every((v: unknown) => typeof v === 'string')) throw new Error('Invalid watch');
  return value;
}
export async function createWatch(input: WatchInput, deps: WatchDeps): Promise<{ id: string }> {
  if (input.tools !== undefined && (!Array.isArray(input.tools) || input.tools.length > 0)) throw new Error('A watch only reports; order and other tools cannot be attached.');
  const p = policy();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(input.bot) || !Array.isArray(input.list) || !input.list.length || input.list.length > p.maxItems || !input.list.every(x => typeof x === 'string' && x.trim().length > 0 && x.length <= p.maxItemChars) || new Set(input.list).size !== input.list.length) throw new Error('Invalid watch list');
  const timezone = input.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!nextRuns(input.cron, new Date(), 1, { timeZone: timezone }).length) throw new Error('Invalid watch schedule');
  const db = dbFor(deps.root);
  try {
    const automationId = `watch-${randomUUID()}`;
    const id = setChatClockJob(db, { automationId, title: 'Watch list', prompt: WATCH_PREFIX + JSON.stringify({ bot: input.bot, list: input.list }), rule: input.cron, timezone, session_id: input.sessionId ?? null });
    return { id };
  } finally { db.close(); }
}
export async function stopWatch(id: string, deps: Pick<WatchDeps, 'root'>): Promise<void> {
  const db = dbFor(deps.root);
  try { changeChatClockJob(db, id, 'disable'); } finally { db.close(); }
}
async function readWeb(item: string): Promise<string> {
  const p = policy();
  if (!/^https?:\/\//i.test(item)) {
    const result = await searchDdg(item, { maxResults: p.maxItems, timeoutMs: p.fetchTimeoutMs });
    // The provider returns an empty result on transport errors as well as an empty search.
    // Treat both as unreadable rather than declaring that everything disappeared.
    if (!result.items.length) throw new Error('Search could not be read');
    const text = result.items.map(entry => entry.url ?? entry.text).join('\n');
    if (text.length > p.maxReadingChars) throw new Error('Reading too large');
    return text;
  }
  const err = await validatePublicHttpUrl(item);
  if (err) throw new Error(err);
  const response = await fetch(item, { redirect: 'error', signal: AbortSignal.timeout(p.fetchTimeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length'));
  if (length > p.maxReadingChars * 4) throw new Error('Reading too large');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No response body');
  const chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > p.maxReadingChars * 4) throw new Error('Reading too large'); chunks.push(value); } }
  finally { await reader.cancel().catch(() => {}); }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  if (text.length > p.maxReadingChars) throw new Error('Reading too large');
  return text;
}
/** A due time is claimed on the existing schedule row before any reads. */
export async function wakeWatch(id: string, due: string, deps: WatchDeps): Promise<void> {
  if (!Number.isFinite(Date.parse(due))) throw new Error('Invalid due time');
  const db = dbFor(deps.root);
  let cfg: WatchConfig;
  try {
    const row = db.query(`SELECT c.prompt FROM chat_clock c JOIN schedule_registry r ON r.id=c.id WHERE c.id=? AND r.enabled=1 AND r.run_via='chat-clock'`).get(id) as { prompt: string } | null;
    if (!row || !row.prompt.startsWith(WATCH_PREFIX)) return;
    cfg = config(row.prompt);
    const stamp = new Date(due).toISOString();
    if (!deps.claimed && !db.run(`UPDATE chat_clock SET last_due=? WHERE id=? AND (last_due IS NULL OR last_due < ?) AND EXISTS (SELECT 1 FROM schedule_registry r WHERE r.id=chat_clock.id AND r.enabled=1)`, [stamp, id, stamp]).changes) return;
  } finally { db.close(); }
  const memory = await recallBotNotes(deps.root, cfg.bot, { kind: 'automation' });
  if (memory.omitted.reasons.unreadable) throw new Error('Bot memory unreadable');
  const noteId = id;
  const previous = memory.notes.find(n => n.id === noteId);
  let snapshot: Snapshot = previous ? JSON.parse(previous.text) : {};
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || Object.values(snapshot).some(v => !Array.isArray(v) || v.some(s => typeof s !== 'string'))) throw new Error('Watch memory unreadable');
  snapshot = Object.assign(Object.create(null), snapshot);
  const changes: string[] = [], removed: string[] = [], unreadable: string[] = [];
  for (const item of cfg.list) {
    try {
      const value = await (deps.read ?? readWeb)(item);
      if (typeof value !== 'string' || value.length > policy().maxReadingChars) throw new Error('Reading too large');
      const lines = [...new Set(value.split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
      const before = Object.hasOwn(snapshot, item) ? snapshot[item] : undefined;
      if (before) { changes.push(...lines.filter(s => !before.includes(s))); removed.push(...before.filter(s => !lines.includes(s))); }
      snapshot[item] = lines;
    } catch { unreadable.push(item); }
  }
  const state = JSON.stringify(snapshot);
  if (previous && previous.source !== 'automation') throw new Error('Watch memory has the wrong source');
  if (previous) await editBotNote(deps.root, cfg.bot, noteId, { text: state });
  else if (Object.keys(snapshot).length) await saveBotNote(deps.root, cfg.bot, { id: noteId, text: state, source: 'automation' });
  const live = dbFor(deps.root);
  try { if (!(live.query('SELECT id FROM schedule_registry WHERE id=? AND enabled=1').get(id))) return; } finally { live.close(); }
  if (changes.length || removed.length || unreadable.length) {
    if (!deps.card) throw new Error('Watch card delivery unavailable');
    await deps.card({ ...(changes.length ? { changes } : {}), ...(removed.length ? { removed } : {}), ...(unreadable.length ? { unreadable } : {}) });
  }
}
