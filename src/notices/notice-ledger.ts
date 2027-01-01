// ONE-DOOR-FOR-NOTICES — the one ledger of what called the person: a table of the delivery ledger that is already there
// (src/nexus/outbound/delivery-ledger.ts), not a second file.
import type { Database } from 'bun:sqlite';
import { openDeliveryDb } from '../nexus/outbound/delivery-ledger.js';
import type { QuietHours } from './notice-policy.js';

/** settle = just happened · look = it happened where somebody was looking · claim = given to a device that has not shown it yet ·
 *  follow = shown, looked at again later · phone = a question no phone has got yet · held = kept for the morning · held-phone = the same for what is only for the phone · done = nothing more to do. */
export type NoticeStep = 'settle' | 'to-phone' | 'look' | 'claim' | 'follow' | 'phone' | 'held' | 'held-phone' | 'later' | 'done';

export interface NoticeRow {
  readonly key: string; readonly kind: string; readonly place: string; readonly url: string; readonly name: string; readonly n: number;
  readonly deadline: number | null; readonly at: number; readonly later_count?: number;
  readonly over_at: number | null; readonly over_why: string | null; readonly cleared: 0 | 1;
  readonly step: NoticeStep; readonly due: number | null; readonly device: string | null;
  readonly rang_at: number | null; readonly phoned: 0 | 1; readonly opened_at: number | null;
  readonly called_at: number | null; readonly apple_at: number | null; readonly apple_why: string | null;
  readonly answered_device: string | null; readonly late_at: number | null; readonly late_device: string | null;
}
export interface NoticeSettings { readonly computer: boolean; readonly phone: boolean; readonly quiet?: QuietHours;
  /** The name of the time zone the person's phone last told («Australia/Sydney»). It outlives a restart; what saves the settings leaves it. */
  readonly phoneZone?: string }

type Cell = string | number | null;

const ANSWER_KEEP_MS = 180 * 24 * 60 * 60 * 1000; // not-policy: REQ-501's 180-day retention, in milliseconds
export interface KeptNoticeAnswer {
  readonly at: number; readonly title: string; readonly answer: string;
  readonly device: string | null; readonly fingerprint: boolean | null; readonly outcome: null;
}

export class NoticeLedger {
  private readonly db: Database;
  constructor(path?: string) {
    this.db = openDeliveryDb(path);
    this.db.run(`CREATE TABLE IF NOT EXISTS notices(
      key TEXT PRIMARY KEY, kind TEXT NOT NULL, place TEXT NOT NULL, url TEXT NOT NULL, name TEXT NOT NULL, n INT NOT NULL, deadline INT, at INT NOT NULL,
      over_at INT, over_why TEXT, cleared INT NOT NULL, step TEXT NOT NULL, due INT, device TEXT, rang_at INT, phoned INT NOT NULL, opened_at INT,
      called_at INT, apple_at INT, apple_why TEXT, answered_device TEXT, late_at INT, late_device TEXT)`);
    const existing = new Set((this.db.query('PRAGMA table_info(notices)').all() as { name: string }[]).map(col => col.name));
    for (const [col, type] of [
      ['later_count', 'INT NOT NULL DEFAULT 0'],
      ['called_at', 'INT'],
      ['apple_at', 'INT'],
      ['apple_why', 'TEXT'],
      ['answered_device', 'TEXT'],
      ['late_at', 'INT'],
      ['late_device', 'TEXT'],
    ] as const) {
      if (!existing.has(col)) this.db.run(`ALTER TABLE notices ADD COLUMN ${col} ${type}`);
    }
    this.db.run('CREATE INDEX IF NOT EXISTS idx_notices_due ON notices(due) WHERE due IS NOT NULL');
    this.db.run('CREATE TABLE IF NOT EXISTS notice_later(id INTEGER PRIMARY KEY, key TEXT NOT NULL, at INT NOT NULL, until_at INT NOT NULL)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_notice_later_key ON notice_later(key)');
    this.db.run('CREATE TABLE IF NOT EXISTS notice_later_cycle(key TEXT PRIMARY KEY, started INT NOT NULL)');
    this.db.run('CREATE TABLE IF NOT EXISTS notice_settings(id INT PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL)');
    this.db.run('CREATE TABLE IF NOT EXISTS notice_answers(id INTEGER PRIMARY KEY, at INT NOT NULL, title TEXT NOT NULL, answer TEXT NOT NULL, device TEXT)');
    const answerColumns = new Set((this.db.query('PRAGMA table_info(notice_answers)').all() as { name: string }[]).map(col => col.name));
    if (!answerColumns.has('device')) this.db.run('ALTER TABLE notice_answers ADD COLUMN device TEXT');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_notice_answers_at ON notice_answers(at)');
    this.db.run('CREATE TABLE IF NOT EXISTS notice_decision_answers(key TEXT PRIMARY KEY, at INT NOT NULL, title TEXT NOT NULL, answer TEXT NOT NULL, device TEXT, fingerprint INT)');
    this.db.run('CREATE TABLE IF NOT EXISTS notice_away_view(id INT PRIMARY KEY CHECK(id = 1), at INT NOT NULL)');
  }

  private rows(where: string, ...args: Cell[]): NoticeRow[] { return this.db.query(`SELECT * FROM notices WHERE ${where}`).all(...args) as NoticeRow[]; }
  get(key: string): NoticeRow | undefined { return this.rows('key = ?', key)[0]; }
  put(row: NoticeRow): void {
    const names = Object.keys(row);
    this.db.run(`INSERT OR REPLACE INTO notices(${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`, Object.values(row) as Cell[]);
  }
  set(key: string, change: Partial<NoticeRow>): void {
    this.db.run(`UPDATE notices SET ${Object.keys(change).map(name => `${name} = ?`).join(', ')} WHERE key = ?`, [...Object.values(change) as Cell[], key]);
  }
  resetLater(key: string): void {
    this.db.run('INSERT OR REPLACE INTO notice_later_cycle(key, started) VALUES (?, COALESCE((SELECT MAX(id) FROM notice_later WHERE key = ?), 0))', [key, key]);
  }
  laterCount(key: string, since: number): number {
    const cycle = this.db.query('SELECT started FROM notice_later_cycle WHERE key = ?').get(key) as { started: number } | null;
    return cycle
      ? (this.db.query('SELECT COUNT(*) AS n FROM notice_later WHERE key = ? AND id > ?').get(key, cycle.started) as { n: number }).n
      : (this.db.query('SELECT COUNT(*) AS n FROM notice_later WHERE key = ? AND at >= ?').get(key, since) as { n: number }).n;
  }
  later(key: string, now: number, until: number): boolean {
    return this.db.transaction(() => {
      const row = this.get(key);
      if (!row || row.over_at !== null || (row.step === 'later' && row.due !== until) || !Number.isSafeInteger(until) || until <= now || (row.deadline !== null && until >= row.deadline)) return false;
      this.db.run('INSERT OR IGNORE INTO notice_later_cycle(key, started) VALUES (?, COALESCE((SELECT MAX(id) FROM notice_later WHERE key = ? AND at < ?), 0))', [key, key, row.at]);
      const count = this.laterCount(key, row.at);
      if (count >= 3) return false; // not-policy: REQ-505 permits three snoozes per question
      this.db.run("UPDATE notices SET step = 'later', due = ? WHERE key = ?", [until, key]);
      this.db.run('INSERT INTO notice_later(key, at, until_at) VALUES (?, ?, ?)', [key, now, until]);
      return true;
    }).immediate();
  }
  claimLater(key: string, now: number, leaseMs: number): boolean {
    return this.db.run("UPDATE notices SET step = 'settle', due = ?, phoned = 0 WHERE key = ? AND step = 'later' AND due <= ? AND over_at IS NULL", [now + leaseMs, key, now]).changes === 1;
  }
  due(now: number): NoticeRow[] { return this.rows('due IS NOT NULL AND due <= ? AND over_at IS NULL ORDER BY at', now); }
  open(): NoticeRow[] { return this.rows('over_at IS NULL ORDER BY at DESC'); }
  awayView(): number | null { return (this.db.query('SELECT at FROM notice_away_view WHERE id = 1').get() as { at: number } | null)?.at ?? null; }
  markAwayView(at: number): void { this.db.run('INSERT INTO notice_away_view(id, at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET at = MAX(at, excluded.at)', [at]); }
  sinceAwayView(at: number): NoticeRow[] { return this.rows('at > ? ORDER BY at DESC', at); }
  over(since: number): NoticeRow[] { return this.rows('over_at >= ? ORDER BY over_at DESC LIMIT 50', since); } // not-policy: one page's answer stays small
  recent(since: number): NoticeRow[] { return this.rows('(over_at IS NULL OR (cleared = 0 AND at >= ?)) ORDER BY at DESC', since); }
  rang(kinds: readonly string[], since: number): number { return this.rows(`rang_at >= ? AND kind IN (${kinds.map(() => '?').join(',')})`, since, ...kinds).length; }
  forget(before: number): void { this.db.run('DELETE FROM notices WHERE over_at IS NOT NULL AND at < ?', [before]); }

  claimAnswer(key: string, at: number, yes: boolean, device?: string): NoticeRow | undefined {
    return this.db.transaction(() => {
      const row = this.get(key);
      if (!row || row.over_at !== null) return undefined;
      const claimed = this.db.run("UPDATE notices SET over_at = ?, over_why = 'answered-in-list', due = NULL, step = 'done', answered_device = ? WHERE key = ? AND over_at IS NULL", [at, device ?? null, key]);
      if (!claimed.changes) return undefined;
      this.forgetAnswers(at);
      this.db.run('INSERT INTO notice_answers(at, title, answer, device) VALUES (?, ?, ?, ?)', [at, row.name, yes ? 'yes' : 'no', device ?? null]);
      return row;
    }).immediate();
  }
  keepDecisionAnswer(key: string, at: number, title: string, answer: string, device: string | null, fingerprint: boolean | null): void {
    this.db.run('INSERT OR IGNORE INTO notice_decision_answers(key, at, title, answer, device, fingerprint) VALUES (?, ?, ?, ?, ?, ?)',
      [key, at, title, answer, device, fingerprint === null ? null : Number(fingerprint)]);
  }
  forgetAnswers(now: number): void {
    this.db.run('DELETE FROM notice_answers WHERE at <= ?', [now - ANSWER_KEEP_MS]);
    this.db.run('DELETE FROM notice_decision_answers WHERE at <= ?', [now - ANSWER_KEEP_MS]);
  }
  keptAnswers(now: number): KeptNoticeAnswer[] {
    this.forgetAnswers(now);
    const rows = this.db.query('SELECT at, title, answer, device FROM notice_answers ORDER BY at DESC, id DESC').all() as Array<Pick<KeptNoticeAnswer, 'at' | 'title' | 'answer' | 'device'>>;
    const decisions = this.db.query('SELECT at, title, answer, device, fingerprint FROM notice_decision_answers').all() as Array<{ at: number; title: string; answer: string; device: string | null; fingerprint: number | null }>;
    return [...rows.map(row => ({ ...row, fingerprint: null, outcome: null })),
      ...decisions.map(row => ({ ...row, fingerprint: row.fingerprint === null ? null : row.fingerprint === 1, outcome: null }))]
      .sort((a, b) => b.at - a.at);
  }

  settings(): NoticeSettings {
    const row = this.db.query('SELECT value FROM notice_settings WHERE id = 1').get() as { value: string } | null;
    return { computer: true, phone: true, ...(row ? JSON.parse(row.value) as Partial<NoticeSettings> : {}) };
  }
  saveSettings(value: NoticeSettings): void { this.db.run('INSERT OR REPLACE INTO notice_settings(id, value) VALUES (1, ?)', [JSON.stringify({ phoneZone: this.settings().phoneZone, ...value })]); }
  close(): void { this.db.close(); }
}
