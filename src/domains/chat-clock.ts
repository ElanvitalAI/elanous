// CHAT-SCHEDULE-OWN-CLOCK — the clock inside the Elanous service for the Automations a person set in the chat (Mac · Windows · Linux alike).
// The system's own scheduler is not used: Windows has none we write to, and on a Mac the answer went only to a log file.
// One row per Automation in schedules.db: `schedule_registry` (run_via `chat-clock`) for every list and on/off door, `chat_clock` for what the clock needs.
// A due time is claimed in the database before it runs, so two services never run it twice.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { parse as parseYaml } from 'yaml';
import { answerFailureWords, failureKindOf } from '../acp/turn-failure-words.js';
import { debug, redactSecretText } from '../debug/log.js';
import { getGlobalWorkflowDir } from '../workflow-runtime/discovery.js';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';
import { nextRuns } from './next-runs.js';
import { markResult, openSchedulesDb, type ScheduleRow } from './schedule-registry.js';
import { momentText } from './schedule-words.js';

export const CHAT_CLOCK = 'chat-clock';
/** `disabled_reason` of one whose conversation the person deleted. */
export const CONVERSATION_GONE = 'conversation-gone';

export interface ChatClockPolicy { check_sec: number; first_check_sec: number; late_after_min: number; max_parallel: number; max_run_min: number; max_on: number; scheduled_note: string }
export function chatClockPolicy(path = join(defaultGraphsDir(), 'policies', 'chat-schedule.yaml')): ChatClockPolicy {
  const clock = (parseYaml(readFileSync(path, 'utf8')) as { clock?: ChatClockPolicy }).clock;
  if (!clock || !(clock.check_sec > 0) || !(clock.max_parallel > 0) || !(clock.max_run_min > 0) || !(clock.max_on > 0)) throw new Error('chat-schedule policy: clock is missing or not valid');
  return clock;
}

/** What one Automation needs to run. `since` = when it was set or started again: nothing before it counts as missed. */
export interface ChatClockJob { id: string; title: string; prompt: string; rule: string; timezone: string; session_id: string | null; organ: number; since: string; last_due: string | null }

function table(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS chat_clock(
    id TEXT PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL, rule TEXT NOT NULL, timezone TEXT NOT NULL,
    session_id TEXT, organ INTEGER NOT NULL DEFAULT 0, since TEXT NOT NULL, last_due TEXT)`);
}

/** The command of a chat Automation names its workflow; the same name whichever clock runs it. */
export function chatAutomationId(command: string | null | undefined): string | null {
  return /\bworkflow run chat-schedule-([A-Za-z0-9_-]+)/.exec(command ?? '')?.[1] ?? null;
}

/** The title the person saw on the card (kept in the workflow file, also for the ones set before this clock). */
export function chatAutomationTitle(automationId: string): string | null {
  try {
    const file = join(getGlobalWorkflowDir(), `chat-schedule-${automationId}.yaml`);
    if (!existsSync(file)) return null;
    const title = (parseYaml(readFileSync(file, 'utf8')) as { description?: unknown }).description;
    return typeof title === 'string' && title.trim() ? title.trim() : null;
  } catch { return null; }
}

export function setChatClockJob(db: Database, job: Omit<ChatClockJob, 'id' | 'since' | 'last_due' | 'organ'> & { automationId: string; organ?: boolean; /** The card it was set on: a changed time gives another id, and the card finds it again from any device. */ card?: string }, now = new Date()): string {
  const id = `chat-${job.automationId}`;
  const at = now.toISOString();
  db.transaction(() => {
    table(db);
    roomForOne(db, id);
    db.run(`INSERT INTO schedule_registry (id, name, source, cron, command, category, domain, enabled, last_seen, managed_by, raw, run_via)
      VALUES (?, ?, 'chat', ?, ?, 'report', 'chat', 1, ?, 'chat', ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, cron = excluded.cron, enabled = 1, disabled_reason = NULL, last_seen = excluded.last_seen, raw = COALESCE(excluded.raw, schedule_registry.raw)`,
    [id, job.title, job.rule, `workflow run chat-schedule-${job.automationId}`, at, job.card ? `card ${job.card}` : null, CHAT_CLOCK]);
    db.run(`INSERT INTO chat_clock (id, title, prompt, rule, timezone, session_id, organ, since) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, prompt = excluded.prompt, rule = excluded.rule, timezone = excluded.timezone,
        session_id = COALESCE(excluded.session_id, chat_clock.session_id), organ = excluded.organ, since = excluded.since`,
    [id, job.title, job.prompt, job.rule, job.timezone, job.session_id, job.organ ? 1 : 0, at]);
  })();
  return id;
}

/** Stop · Start again · delete, called by the one schedule door (`dispatchScheduleManage`). */
/** The words are shown on the card and in the list (apps/pwa/src/lib/screen-words.ts has the Korean). */
export const TOO_MANY_ON = 'Too many Automations are on. Stop or delete one first.';
function roomForOne(db: Database, id: string): void {
  if (chatClockJobs(db).filter(job => job.id !== id).length >= chatClockPolicy().max_on) throw new Error(TOO_MANY_ON);
}

/** The runs of this service, so that Stop ends one that is on its way. */
const underWay = new Map<string, AbortController>();

export function changeChatClockJob(db: Database, id: string, action: 'enable' | 'disable' | 'delete', now = new Date()): void {
  if (action !== 'enable') underWay.get(id)?.abort();
  db.transaction(() => {
    table(db);
    if (action === 'enable') roomForOne(db, id);
    if (action === 'delete') {
      db.run('DELETE FROM chat_clock WHERE id = ?', [id]);
      db.run('DELETE FROM schedule_registry WHERE id = ? AND run_via = ?', [id, CHAT_CLOCK]);
      return;
    }
    if (action === 'enable') {
      // The time it was stopped is not «missed». One whose conversation was deleted starts again in a new conversation.
      db.run(`UPDATE chat_clock SET since = ?, session_id = CASE WHEN EXISTS (SELECT 1 FROM schedule_registry r WHERE r.id = chat_clock.id AND r.disabled_reason = ?)
        THEN NULL ELSE session_id END WHERE id = ?`, [now.toISOString(), CONVERSATION_GONE, id]);
    }
    db.run(`UPDATE schedule_registry SET enabled = ?, disabled_reason = ? WHERE id = ? AND run_via = ?`,
      [action === 'enable' ? 1 : 0, action === 'enable' ? null : 'stopped by the person', id, CHAT_CLOCK]);
  })();
}

/** Stop explicitly named bot-owned chat-clock jobs without affecting a person's other automations.
 * Unknown or non-chat-clock IDs are rejected; a caller cannot claim all bots stopped while an
 * unsupported automation continues. Disabled jobs stay disabled until individually restarted. */
export function stopBotAutomations(db: Database, ownedIds: readonly string[]): void {
  const ids = [...new Set(ownedIds)];
  // Validate and disable under the same write lock, so another scheduler cannot change
  // ownership or claim one of the jobs between validation and the stop.
  db.transaction(() => {
    for (const id of ids) {
      const row = db.query('SELECT run_via FROM schedule_registry WHERE id = ?').get(id) as { run_via: string } | null;
      if (!row || row.run_via !== CHAT_CLOCK) throw new Error(`Unsupported bot automation: ${id}`);
    }
    for (const id of ids) db.run(`UPDATE schedule_registry SET enabled = 0, disabled_reason = ? WHERE id = ? AND run_via = ?`, ['stopped by the person', id, CHAT_CLOCK]);
  }).immediate();
  for (const id of ids) underWay.get(id)?.abort();
}

/** The live jobs of the clock (enabled rows that still have their run data). */
export function chatClockJobs(db: Database): ChatClockJob[] {
  table(db);
  return db.query(`SELECT c.* FROM chat_clock c JOIN schedule_registry r ON r.id = c.id WHERE r.enabled = 1 AND r.run_via = ? ORDER BY c.id`).all(CHAT_CLOCK) as ChatClockJob[];
}

export interface ChatClockDue { job: ChatClockJob; due: string; skipped: number; late: boolean }

/** The newest due time not yet run. Several missed ones become this one run; the older are only counted. */
export function dueOf(job: ChatClockJob, now: Date, lateAfterMin: number): ChatClockDue | null {
  let after = new Date(Math.max(Date.parse(job.since), job.last_due ? Date.parse(job.last_due) : 0));
  let due: string | null = null;
  let passed = 0;
  for (;;) {
    const upcoming = nextRuns(job.rule, after, 5, { timeZone: job.timezone });
    const gone = upcoming.filter(run => Date.parse(run) <= now.getTime());
    if (gone.length === 0) break;
    passed += gone.length;
    due = gone.at(-1)!;
    after = new Date(due);
    if (gone.length < upcoming.length) break;
  }
  return due ? { job, due, skipped: passed - 1, late: now.getTime() - Date.parse(due) > lateAfterMin * 60_000 } : null;
}

/** Claim one due time. False = another service already has it, or the person stopped it in between.
 *  The row says `running` until the run ended: a service that ends in the middle leaves it so, and the work is not begun a second time. */
export function claimDue(db: Database, id: string, due: string, now = new Date()): boolean {
  const live = `EXISTS (SELECT 1 FROM schedule_registry r WHERE r.id = chat_clock.id AND r.enabled = 1 AND r.run_via = '${CHAT_CLOCK}')`;
  return db.transaction(() => {
    if (db.run(`UPDATE chat_clock SET last_due = ? WHERE id = ? AND since < ? AND (last_due IS NULL OR last_due < ?) AND ${live}`, [due, id, due, due]).changes !== 1) return false;
    db.run(`UPDATE schedule_registry SET last_run = ?, last_status = 'running', last_error = NULL WHERE id = ?`, [now.toISOString(), id]);
    return true;
  }).immediate();
}

/** The line that opens the run in the conversation: which Automation, and that it is late when it is. */
export function runLine(d: ChatClockDue): string {
  const ko = /[가-힣]/u.test(`${d.job.title}${d.job.prompt}`);
  const at = momentText(d.due, ko, d.job.timezone);
  const head = ko
    ? `자동 실행: ${d.job.title}${d.late ? `\n늦게 돌았습니다. ${at}에 할 일이었는데 그때 컴퓨터가 꺼져 있거나 잠들어 있었습니다.${d.skipped ? ` 그 전에 지나간 ${d.skipped}번은 하지 않습니다.` : ''}` : ''}`
    : `Automation: ${d.job.title}${d.late ? `\nThis is late. It was due ${at}, when the computer was off or asleep.${d.skipped ? ` The ${d.skipped} earlier ${d.skipped === 1 ? 'run' : 'runs'} missed before it will not be done.` : ''}` : ''}`;
  return `${head}\n\n${d.job.prompt}`;
}

/** One turn in the conversation. Returns the conversation it ran in (a new one when the Automation never had one). */
export type ChatClockTurn = (input: { jobId: string; sessionId: string | null; text: string; maxMs: number; organ?: boolean; signal?: AbortSignal }) => Promise<{ sessionId: string; stopReason: string }>;

export interface ChatClockDeps {
  turn: ChatClockTurn;
  /** Is this conversation still there? One that was deleted stops its Automation; nothing is written into a new one. */
  hasConversation?: (sessionId: string) => boolean;
  policy?: ChatClockPolicy; openDb?: () => Database; /** Leaves a line in the conversation: a run that failed says so there, once. */ note?: (sessionId: string, text: string) => void; now?: () => Date;
  watch?: (job: ChatClockJob, due: string) => Promise<void>;
  secretary?: (job: ChatClockJob, due: string) => Promise<void>;
  /** ONE-DOOR-FOR-NOTICES: a run of this conversation ended. */
  notice?: (sessionId: string, title: string, failed: boolean) => void;
}

/** What the conversation says when a run failed: why, and when it is tried again. It is not tried before that. */
export function failedText(job: Pick<ChatClockJob, 'title' | 'prompt' | 'rule' | 'timezone'>, kind: string | undefined, now: Date): string {
  const ko = /[가-힣]/u.test(`${job.title}${job.prompt}`);
  const next = nextRuns(job.rule, now, 1, { timeZone: job.timezone })[0];
  const why = answerFailureWords(kind, ko);
  const again = next ? momentText(next, ko, job.timezone) : '';
  return ko
    ? `이번 자동 실행은 하지 못했습니다: ${job.title}\n${why}${again ? `\n다음 실행: ${again}` : ''}`
    : `This run could not be done: ${job.title}\n${why}${again ? `\nNext run: ${again}` : ''}`;
}

export class ChatClock {
  private readonly policy: ChatClockPolicy;
  private readonly openDb: () => Database;
  private readonly now: () => Date;
  private readonly running = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly deps: ChatClockDeps) {
    this.policy = deps.policy ?? chatClockPolicy();
    this.openDb = deps.openDb ?? openSchedulesDb;
    this.now = deps.now ?? (() => new Date());
  }

  start(): void { this.arm(this.policy.first_check_sec * 1000); }
  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); }

  private arm(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.check().catch((error: unknown) => {
        debug.log('chat.clock', 'check-failed', { error: redactSecretText(String(error)) }, { level: 'error' });
      });
      this.arm(this.untilNext());
    }, ms);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  /** The next look: at the next due time, or after `check_sec` (a computer that slept, a new Automation). */
  private untilNext(): number {
    const most = this.policy.check_sec * 1000;
    try {
      const now = this.now();
      const db = this.openDb();
      try {
        const next = chatClockJobs(db).flatMap(job => nextRuns(job.rule, now, 1, { timeZone: job.timezone })).map(run => Date.parse(run) - now.getTime());
        return Math.max(250, Math.min(most, ...next.map(ms => ms + 50)));
      } finally { db.close(); }
    } catch { return most; }
  }

  /** Run what is due now. Resolves when those runs ended. */
  async check(): Promise<number> {
    const started: Promise<void>[] = [];
    const db = this.openDb();
    try {
      for (const job of chatClockJobs(db)) {
        if (this.running.has(job.id)) continue;
        // One that has to wait is not claimed: it is due again at the next look.
        if (this.running.size >= this.policy.max_parallel) break;
        const due = dueOf(job, this.now(), this.policy.late_after_min);
        if (!due) continue;
        if (job.session_id && this.deps.hasConversation?.(job.session_id) === false) {
          db.run('UPDATE schedule_registry SET enabled = 0, disabled_reason = ? WHERE id = ? AND run_via = ?', [CONVERSATION_GONE, job.id, CHAT_CLOCK]);
          debug.log('chat.clock', 'conversation-gone', { id: job.id, sessionId: job.session_id });
          continue;
        }
        if (!claimDue(db, job.id, due.due, this.now())) continue;
        this.running.add(job.id);
        started.push(this.run(due).finally(() => { this.running.delete(job.id); }));
      }
    } finally { db.close(); }
    await Promise.all(started);
    return started.length;
  }

  private async run(d: ChatClockDue): Promise<void> {
    const begun = this.now();
    debug.log('chat.clock', 'run', { id: d.job.id, due: d.due, late: d.late, skipped: d.skipped, behindMs: begun.getTime() - Date.parse(d.due) });
    let error: string | null = null;
    let kind: string | undefined;
    const stop = new AbortController();
    underWay.set(d.job.id, stop);
    let sessionId = d.job.session_id;
    try {
      if (d.job.prompt.startsWith('bot-watch:')) {
        if (!this.deps.watch) throw new Error('Watch service unavailable');
        await this.deps.watch(d.job, d.due);
      } else if (d.job.prompt.startsWith('secretary-morning:')) {
        if (!this.deps.secretary) throw new Error('Secretary morning service unavailable');
        await this.deps.secretary(d.job, d.due);
      } else {
        const done = await this.deps.turn({ jobId: d.job.id, sessionId, text: runLine(d), maxMs: this.policy.max_run_min * 60_000, organ: d.job.organ === 1, signal: stop.signal });
        sessionId = done.sessionId;
        if (done.stopReason !== 'end_turn') error = done.stopReason;
      }
    } catch (cause) { kind = failureKindOf(cause); error = redactSecretText(cause instanceof Error ? cause.message : String(cause)); } finally { if (underWay.get(d.job.id) === stop) underWay.delete(d.job.id); }
    const db = this.openDb();
    try {
      if (sessionId !== d.job.session_id) db.run('UPDATE chat_clock SET session_id = ? WHERE id = ?', [sessionId, d.job.id]);
      markResult(db, d.job.id, { at: begun.toISOString(), status: error ? 'error' : 'ok', durationMs: this.now().getTime() - begun.getTime(), via: d.late ? 'catchup' : 'tick', error });
    } finally { db.close(); }
    // Stopped by the person: they know, and nothing is said.
    if (error && error !== 'cancelled' && sessionId) {
      try { this.deps.note?.(sessionId, failedText(d.job, kind, this.now())); } catch (cause) { debug.log('chat.clock', 'note-failed', { id: d.job.id, error: redactSecretText(String(cause)) }, { level: 'error' }); }
    }
    if (error !== 'cancelled' && sessionId) this.deps.notice?.(sessionId, d.job.title, error !== null);
    debug.log('chat.clock', error ? 'run-failed' : 'run-done', { id: d.job.id, due: d.due, ...(error ? { error } : {}) }, ...(error ? [{ level: 'error' as const }] : []));
  }
}

/** «Move to the new way»: one set before this clock leaves the system's scheduler. It has no conversation on record, so its first answer opens one.
 *  The old line is removed by `removeOld`; when that fails the new row goes away again, so it never runs twice. */
export function moveToChatClock(db: Database, row: Pick<ScheduleRow, 'id' | 'cron' | 'command' | 'enabled'>, removeOld: () => void): { id: string } | { error: string } {
  const automationId = chatAutomationId(row.command);
  if (!automationId || !row.cron) return { error: 'This is not an Automation set in the chat.' };
  let prompt: unknown;
  let organ = false;
  try {
    const flow = parseYaml(readFileSync(join(getGlobalWorkflowDir(), `chat-schedule-${automationId}.yaml`), 'utf8')) as { action?: { kind?: unknown }; nodes?: Array<{ prompt?: unknown }> };
    prompt = flow.nodes?.[0]?.prompt;
    organ = flow.action?.kind === 'organ';
  } catch { /* said below */ }
  if (typeof prompt !== 'string' || !prompt.trim()) return { error: 'What this Automation should do could not be read. Set it again in the chat.' };
  let id: string;
  try { id = setChatClockJob(db, { organ, automationId, title: chatAutomationTitle(automationId) ?? automationId, prompt, rule: row.cron, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, session_id: null }); } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  if (!row.enabled) changeChatClockJob(db, id, 'disable');
  try { removeOld(); } catch (error) {
    changeChatClockJob(db, id, 'delete');
    return { error: error instanceof Error ? error.message : String(error) };
  }
  return { id };
}
