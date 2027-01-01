/**
 * EVENT-RULES — the rules of one person and what came in for them. A rule is one trigger, one action of the list and one consent; the table of
 * events is the waiting line and the record at once, so what waited is done in the order it came.
 */
import { Database } from 'bun:sqlite';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventRulePolicy, type EventRulePolicy } from './policy.js';
import { checkMore, readMore, type RuleMore } from './more/late.js';
import { checkRestUntil } from './more/rest.js';
import { NOTHING_TOLD, tellable, type Told } from './told.js';
import { validTimeSchedule } from './at-time.js';
import { asksFirst, readActions } from '../actions/list.js';

/** A missing or unreadable action fails closed; execution checks again at the action door. */
function consentFor(action: RuleActionKind, id: string): RuleConsent {
  if (action !== 'run') return CONSENT[action];
  try {
    const current = readActions().actions.find((one) => one.id === id);
    return current && !asksFirst(current.kind) ? 'none' : 'ask';
  } catch { return 'ask'; }
}

export const RULE_TRIGGERS = ['phone', 'server', 'place', 'inside', 'mail', 'time'] as const;
export const RULE_ACTIONS = ['notify', 'keep', 'work', 'run'] as const;
/** Of `place`: which way the person went. */
export const RULE_WAYS = ['arrived', 'left'] as const;
export type RuleWay = (typeof RULE_WAYS)[number];
/** Of `inside`: what Elanous itself says. It comes by a call in this computer, so such a rule has no address. */
export const RULE_INSIDE = ['job_done', 'job_failed', 'timed_done', 'timed_failed', 'server_alarm'] as const;
export type RuleInside = (typeof RULE_INSIDE)[number];
/** Where what a rule says arrives: the device in the person's hands, or their phone also then. */
export const RULE_TARGETS = ['here', 'phone'] as const;
export type RuleTarget = (typeof RULE_TARGETS)[number];
export type RuleTrigger = (typeof RULE_TRIGGERS)[number];
export type RuleActionKind = (typeof RULE_ACTIONS)[number];
/** `none`: it only shows or keeps. `ask`: a person says yes to every single one. A rule cannot choose the looser one. */
export type RuleConsent = 'none' | 'ask';
export const CONSENT: Readonly<Record<RuleActionKind, RuleConsent>> = { notify: 'none', keep: 'none', work: 'ask', run: 'ask' };
/** `key`: a long value only the sender has. `signed`: the sender signs each message and the value itself never travels. */
export type RuleProof = 'key' | 'signed';

export interface EventRuleInput { readonly name: string; readonly trigger: RuleTrigger; readonly proof?: RuleProof; readonly fields?: readonly string[]; readonly action: RuleActionKind;
  readonly time?: string; readonly date?: string; readonly days?: readonly number[]; readonly timezone?: string;
  /** Of a one-off `time`: the very moment («in 30 minutes»). It stays that moment when the phone travels or the clocks change; time and date only show it. */ readonly at?: number;
  /** Action list ID, fixed values, and explicit event-field bindings. */ readonly actionId?: string; readonly values?: Readonly<Record<string, string>>; readonly bindings?: Readonly<Record<string, string>>;
  /** Of `place`: the name the phone says. Where it lies stays on the phone. */ readonly place?: string; readonly way?: RuleWay;
  /** Of `mail`: opaque connection, exact sender, subject word and named literal prefixes. */ readonly mailConnection?: string; readonly mailSender?: string; readonly mailSubject?: string; readonly mailPatterns?: Readonly<Record<string, string>>;
  /** Of `inside`. */ readonly inside?: RuleInside; readonly target?: RuleTarget; /** What comes of its work is told on the phone too. Only when the person pressed it at this rule. */ readonly results?: boolean;
  /** Of `work`: the owner's own words, the only ones an AI ever gets. */ readonly sentence?: string; /** Of `work`: what the notice asks. */ readonly question?: string; /** Of `work`: the names whose short values the AI may see beside the sentence. None: it sees nothing of an event. */ readonly tell?: readonly string[]; readonly lateMinutes?: number; readonly more?: unknown; readonly lang?: 'ko' | 'en' }
export interface EventRule extends Required<EventRuleInput> { readonly more: RuleMore; readonly id: string; readonly consent: RuleConsent; readonly on: boolean; readonly tried: boolean; readonly createdAt: number; readonly refused: number; readonly duplicates: number }
export type EventState = 'waiting' | 'running' | 'asking' | 'done' | 'declined' | 'unanswered' | 'late' | 'off' | 'resting' | 'failed' | 'refused' | 'skipped';
export interface RuleEvent { readonly id: string; readonly rule: string; readonly name: string; readonly at: number; readonly came: number; readonly fields: Readonly<Record<string, string>>; /** What the AI may see of it, fixed before the person is asked. null: not asked yet, or of an earlier Elanous. */ readonly told: Told | null; readonly state: EventState; readonly why: string; readonly run: string; readonly begun: boolean; readonly over: number | null; readonly from: string }
export class EventRuleRefused extends Error { constructor(readonly why: 'name' | 'trigger' | 'place' | 'inside' | 'fields' | 'action' | 'sentence' | 'more' | 'open' | 'many' | 'not-there' | 'try-first' | 'still-going') { super(why); } }

const MAIL_ADDRESS = /^[^\s"'<>(){}:,;@]+@[^\s"'<>(){}:,;@]+$/, MAIL_AGAIN_MS = 15 * 60_000; // not-policy: how late a mail may show in the search of its mailbox
/** Two numbers of a map in a name would put them into the rules and the records. */
const ON_A_MAP = /\d{1,3}[.,]\d{3,}/;
/** One place has one name, however the phone wrote it. */
export const placeOf = (value: unknown): string => line(value, 40).normalize('NFC');
// not-policy: field paths have at most four bounded segments, without prototype-related names.
const FIELD = /^(?!(?:.*\.)?(?:__proto__|constructor)(?:\.|$))[A-Za-z][A-Za-z0-9_]{0,39}(?:\.(?:[A-Za-z_][A-Za-z0-9_]{0,39}|[0-9]{1,10})){0,3}$/, DAY = 86_400_000; // not-policy: the unit of «keep_days»
export const hashOf = (value: string): string => createHash('sha256').update(value).digest('hex');
/** One line of plain words. */
export const line = (value: unknown, most: number): string => typeof value === 'string' ? Array.from(value.replace(/[\p{C}\s]+/gu, ' ').trim()).slice(0, most).join('') : '';
type RuleRow = { time_config: string; mail_config: string; action_id: string; action_values: string; action_bindings: string; id: string; name: string; trigger: RuleTrigger; proof: RuleProof; fields: string; action: RuleActionKind; place: string; way: RuleWay | ''; inside: RuleInside | ''; target: RuleTarget | ''; results: string; tell: string; sentence: string; question: string; late: number; more: string; lang: 'ko' | 'en'; key_hash: string; is_on: number; tried: number; created: number; refused: number; duplicates: number };
type EventRow = { id: string; rule: string; name: string; at: number; came: number; fields: string; told: string; state: EventState; why: string; run: string; begun: number; over: number | null; from: string };
const ruleOf = (r: RuleRow): EventRule => ({ time: '', date: '', days: [], timezone: '', ...(r.time_config ? JSON.parse(r.time_config) : {}), mailConnection: '', mailSender: '', mailSubject: '', mailPatterns: {}, ...(r.mail_config ? JSON.parse(r.mail_config) : {}), actionId: r.action_id, values: JSON.parse(r.action_values || '{}'), bindings: JSON.parse(r.action_bindings || '{}'), id: r.id, name: r.name, trigger: r.trigger, proof: r.proof, fields: JSON.parse(r.fields) as string[], action: r.action, place: r.place, way: r.way || 'arrived', inside: r.inside || 'job_done', target: r.target || 'here', results: r.results === 'yes', tell: r.tell ? JSON.parse(r.tell) as string[] : [], sentence: r.sentence, question: r.question, lateMinutes: r.late, lang: r.lang,
  more: readMore(r.more), consent: consentFor(r.action, r.action_id), on: r.is_on === 1, tried: r.tried === 1, createdAt: r.created, refused: r.refused, duplicates: r.duplicates });
const eventOf = (r: EventRow): RuleEvent => ({ ...r, fields: JSON.parse(r.fields) as Record<string, string>, told: r.told ? JSON.parse(r.told) as Told : null, begun: r.begun === 1 });

export class EventRuleStore {
  private readonly db: Database;
  private choiceExecutors = 0;
  /** Choice rules may be enabled only while this store has a live executor. */
  registerChoiceExecutor(): () => void {
    this.choiceExecutors++;
    let registered = true;
    return () => { if (registered) { registered = false; this.choiceExecutors--; } };
  }
  constructor(readonly dir: string, readonly now: () => number = Date.now, readonly policy: EventRulePolicy = eventRulePolicy()) {
    mkdirSync(join(dir, 'keys'), { recursive: true, mode: 0o700 });
    const file = join(dir, 'event-rules.sqlite');
    this.db = new Database(file, { create: true, strict: true });
    chmodSync(file, 0o600);
    this.db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, trigger TEXT NOT NULL, proof TEXT NOT NULL, fields TEXT NOT NULL, action TEXT NOT NULL, sentence TEXT NOT NULL, question TEXT NOT NULL,
        late INTEGER NOT NULL, more TEXT NOT NULL DEFAULT '{}', lang TEXT NOT NULL, key_hash TEXT NOT NULL, is_on INTEGER NOT NULL DEFAULT 0, tried INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, refused INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, rule TEXT NOT NULL, name TEXT NOT NULL, once TEXT NOT NULL, at INTEGER NOT NULL, came INTEGER NOT NULL, fields TEXT NOT NULL,
        state TEXT NOT NULL, why TEXT NOT NULL DEFAULT '', run TEXT NOT NULL DEFAULT '', begun INTEGER NOT NULL DEFAULT 0, over INTEGER);
      CREATE INDEX IF NOT EXISTS events_once ON events(rule, once);
      CREATE INDEX IF NOT EXISTS events_state ON events(state, n);
      CREATE TABLE IF NOT EXISTS mail_seen (rule TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(rule, message));
      CREATE TABLE IF NOT EXISTS mail_status (rule TEXT PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_look (rule TEXT PRIMARY KEY, switched INTEGER NOT NULL, looked INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_doubt (rule TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_boxes (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, at INTEGER NOT NULL);`);
    // A file of an earlier Elanous has the table without what came later.
    try { this.db.exec('ALTER TABLE rules ADD COLUMN duplicates INTEGER NOT NULL DEFAULT 0'); } catch { /* already present */ }
    try { this.db.exec("ALTER TABLE rules ADD COLUMN more TEXT NOT NULL DEFAULT '{}'"); } catch { /* already present */ }
    const has = new Set((this.db.query('PRAGMA table_info(rules)').all() as { name: string }[]).map((one) => one.name));
    for (const later of ['place', 'way', 'inside', 'target', 'results', 'tell', 'mail_config', 'action_id', 'action_values', 'action_bindings', 'time_config']) if (!has.has(later)) this.db.exec(`ALTER TABLE rules ADD COLUMN ${later} TEXT NOT NULL DEFAULT ''`);
    const eventsHave = new Set((this.db.query('PRAGMA table_info(events)').all() as { name: string }[]).map((one) => one.name));
    if (!eventsHave.has('told')) this.db.exec("ALTER TABLE events ADD COLUMN told TEXT NOT NULL DEFAULT ''");
    if (!eventsHave.has('from')) this.db.exec("ALTER TABLE events ADD COLUMN 'from' TEXT NOT NULL DEFAULT ''");
  }
  close(): void { this.db.close(); }

  /** Apply a whole import under the SQLite writer lock. A failed import leaves existing rules intact. */
  importRules(items: readonly { input: EventRuleInput; duplicate: 'replace' | 'both' | 'skip' }[]): { rule: EventRule; key: string }[] {
    const removed: string[] = [], made: { rule: EventRule; key: string }[] = [];
    try {
      this.db.transaction(() => {
        for (const { input, duplicate } of items) {
          const matches = this.rules().filter(rule => rule.name === line(input.name, 40));
          if (matches.length && duplicate === 'skip') continue;
          if (duplicate === 'replace') for (const rule of matches) {
            this.db.query('DELETE FROM rules WHERE id = ?').run(rule.id);
            removed.push(rule.id);
          }
          made.push(this.add(input));
        }
      }).immediate();
    } catch (error) {
      for (const item of made) rmSync(join(this.dir, 'keys', item.rule.id), { force: true });
      throw error;
    }
    for (const id of removed) rmSync(join(this.dir, 'keys', id), { force: true });
    return made;
  }

  rules(): EventRule[] { return (this.db.query('SELECT * FROM rules ORDER BY created DESC, id').all() as RuleRow[]).map(ruleOf); }
  rule(id: string): EventRule | null { const row = this.db.query('SELECT * FROM rules WHERE id = ?').get(id) as RuleRow | null; return row && ruleOf(row); }
  private must(id: string): EventRule { const rule = this.rule(id); if (!rule) throw new EventRuleRefused('not-there'); return rule; }

  /** Validate a proposal without writing it. The same checks used by add are the authority for the sentence door. */
  validate(input: EventRuleInput): void {
    const name = line(input.name, 40), at = input.trigger === 'place', own = input.trigger === 'inside', fields = at || own ? [] : [...new Set(input.fields ?? [])], place = at ? placeOf(input.place) : '', sentence = line(input.sentence, 500);
    if (!name) throw new EventRuleRefused('name');
    if (!RULE_TRIGGERS.includes(input.trigger)) throw new EventRuleRefused('trigger');
    if (!RULE_ACTIONS.includes(input.action)) throw new EventRuleRefused('action');
    if (input.trigger === 'time') {
      if (input.action !== 'notify' || input.target !== 'phone') throw new EventRuleRefused('action');
      if (!validTimeSchedule({ time: input.time!, date: input.date, days: input.days }) || typeof input.timezone !== 'string' || !input.timezone) throw new EventRuleRefused('trigger');
      try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }); } catch { throw new EventRuleRefused('trigger'); }
      if (input.at !== undefined && (!input.date || !Number.isSafeInteger(input.at) || input.at <= this.now())) throw new EventRuleRefused('trigger');
    }
    if (at && (!place || ON_A_MAP.test(place) || !RULE_WAYS.includes(input.way!))) throw new EventRuleRefused('place');
    if (input.target !== undefined && !RULE_TARGETS.includes(input.target)) throw new EventRuleRefused('action');
    if (own && !RULE_INSIDE.includes(input.inside!)) throw new EventRuleRefused('inside');
    if (input.trigger === 'mail') {
      const { mailConnection, mailSender, mailSubject, mailPatterns } = input;
      if (![mailConnection, mailSender, mailSubject].every((v) => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= 200) || !MAIL_ADDRESS.test(mailSender!) || !mailPatterns || typeof mailPatterns !== 'object' || Array.isArray(mailPatterns) || !Object.entries(mailPatterns).every(([k, v]) => fields.includes(k) && typeof v === 'string' && v.trim().length > 0 && v.length <= 100 && !/[\r\n]/.test(v))) throw new EventRuleRefused('fields');
    }
    if (fields.length > this.policy.fields_max || !fields.every((f) => typeof f === 'string' && FIELD.test(f))) throw new EventRuleRefused('fields');
    try {
      const more = checkMore(input.more, this.policy.ask_minutes);
      if (more.when?.comparisons?.some(comparison => !fields.includes(comparison.field))) throw new Error('when field');
    } catch (error) { throw new EventRuleRefused(error instanceof Error && error.message === 'open' ? 'open' : 'more'); }
    if (input.action === 'work' && !sentence) throw new EventRuleRefused('sentence');
    if (input.action === 'run') {
      if (typeof input.actionId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(input.actionId)) throw new EventRuleRefused('action');
      for (const [which, value] of [['values', input.values], ['bindings', input.bindings]] as const) {
        if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value) || (Object.keys(value).length > 50 || Object.entries(value).some(([key, v]) => !key || key.length > 128 || /[\r\n]/u.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key) || typeof v !== 'string' || (which === 'bindings' ? !fields.includes(v) : v.length > 8000))))) throw new EventRuleRefused('fields'); // not-policy: bounds match the action input door
      }
    }
    try { const more = checkMore(input.more, this.policy.ask_minutes); if (more.stateField && (!['phone', 'server'].includes(input.trigger) || !fields.includes(more.stateField))) throw new Error('more'); if (more.open && input.action !== 'notify') throw new Error('open'); } catch (error) { throw new EventRuleRefused(error instanceof Error && error.message === 'open' ? 'open' : 'more'); }
    this.names(input.trigger, input.action, input.tell);
  }

  /** The value of the address is given back once, here. Only its hash stays; a signing value stays in a file of its own, because it must be read to check a signature. */
  add(input: EventRuleInput): { rule: EventRule; key: string } {
    this.validate(input);
    const name = line(input.name, 40), at = input.trigger === 'place', own = input.trigger === 'inside', fields = at || own ? [] : [...new Set(input.fields ?? [])], place = at ? placeOf(input.place) : '', sentence = line(input.sentence, 500), lang = input.lang === 'en' ? 'en' : 'ko', proof = input.proof === 'signed' && !own ? 'signed' : 'key';
    if (this.rules().length >= this.policy.rules_max) throw new EventRuleRefused('many');
    let more: RuleMore;
    try {
      more = checkMore(input.more, this.policy.ask_minutes);
      if (more.stateField && (!['phone', 'server'].includes(input.trigger) || !fields.includes(more.stateField))) throw new Error('more');
      if (more.when?.comparisons?.some((comparison) => !fields.includes(comparison.field))) throw new Error('more');
    } catch (error) { throw new EventRuleRefused(error instanceof Error && error.message === 'open' ? 'open' : 'more'); }
    const legacyLate = input.lateMinutes, late = more.late ?? legacyLate, id = randomBytes(8).toString('hex'), key = this.freshKey(id, proof);
    this.db.query('INSERT INTO rules (id, name, trigger, proof, fields, action, place, way, inside, target, sentence, question, late, more, lang, key_hash, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, input.trigger, proof, JSON.stringify(fields), input.action, place, at ? input.way! : '', own ? input.inside! : '', input.target ?? 'here', input.action === 'work' ? sentence : '', input.action === 'work' ? line(input.question, 60) || (lang === 'en' ? 'Shall I do it?' : '할까요?') : '',
        Number.isSafeInteger(late) && late! > 0 ? Math.min(late!, this.policy.ask_minutes) : this.policy.late_minutes, JSON.stringify(more), lang, hashOf(key), this.now());
    if (input.trigger === 'mail') this.db.query('UPDATE rules SET mail_config = ? WHERE id = ?').run(JSON.stringify({ mailConnection: input.mailConnection, mailSender: input.mailSender, mailSubject: input.mailSubject, mailPatterns: input.mailPatterns }), id);
    if (input.trigger === 'time') this.db.query('UPDATE rules SET time_config = ?, is_on = 1, tried = 1 WHERE id = ?').run(JSON.stringify({ time: input.time, date: input.date, days: input.days, timezone: input.timezone, at: input.at }), id);
    if (input.action === 'run') this.db.query('UPDATE rules SET action_id = ?, action_values = ?, action_bindings = ? WHERE id = ?').run(input.actionId!, JSON.stringify(input.values ?? {}), JSON.stringify(input.bindings ?? {}), id);
    if (input.results === true && input.action === 'work' && input.target === 'phone') this.tellResults(id, true);
    const tell = this.names(input.trigger, input.action, input.tell);
    if (tell.length) this.tell(id, tell);
    return { rule: this.must(id), key };
  }
  private names(trigger: RuleTrigger, action: RuleActionKind, given: unknown): string[] {
    if (given !== undefined && !Array.isArray(given)) throw new EventRuleRefused('fields');
    const names = [...new Set((given ?? []) as unknown[])];
    if (names.length && (action !== 'work' || trigger === 'place' || trigger === 'inside')) throw new EventRuleRefused('action');
    if (names.length > this.policy.tell_max || !names.every((f) => typeof f === 'string' && FIELD.test(f))) throw new EventRuleRefused('fields');
    return names as string[];
  }
  /** Replace settings, leaving all other parts of the rule alone. */
  more(id: string, value: unknown): EventRule {
    const rule = this.must(id);
    let more: RuleMore;
    try { more = checkMore(value, this.policy.ask_minutes); } catch { throw new EventRuleRefused('more'); }
    if (rule.on && more.choices && !this.choiceExecutors) throw new EventRuleRefused('more');
    this.db.query('UPDATE rules SET more = ?, late = ? WHERE id = ?').run(JSON.stringify(more), more.late ?? this.policy.late_minutes, id);
    return this.must(id);
  }
  /** The names whose short values the AI may see from now on. An empty list takes it back, also for what already waits. */
  tell(id: string, names: unknown): EventRule {
    const rule = this.must(id), tell = this.names(rule.trigger, rule.action, names ?? null);
    this.db.query('UPDATE rules SET tell = ? WHERE id = ?').run(tell.length ? JSON.stringify(tell) : '', id);
    return this.must(id);
  }
  /** The last real value of each name that came for the rule, and whether the AI may see one like it. */
  examples(rule: string): Record<string, { value: string; told: boolean }> {
    const out: Record<string, { value: string; told: boolean }> = {};
    for (const { fields } of this.db.query("SELECT fields FROM events WHERE rule = ? AND fields != '{}' ORDER BY n DESC LIMIT 20").all(rule) as { fields: string }[])
      for (const [name, value] of Object.entries(JSON.parse(fields) as Record<string, string>)) if (!Object.hasOwn(out, name)) out[name] = { value, told: tellable(name, value, this.policy.tell_chars) };
    return out;
  }
  private freshKey(id: string, proof: RuleProof): string {
    const key = randomBytes(32).toString('base64url');
    if (proof === 'signed') writeFileSync(join(this.dir, 'keys', id), key, { mode: 0o600 });
    return key;
  }
  /** A new value; the old one is nobody's from this moment. */
  newKey(id: string): string { const key = this.freshKey(id, this.must(id).proof); this.db.query('UPDATE rules SET key_hash = ? WHERE id = ?').run(hashOf(key), id); return key; }
  signingKey(id: string): string | null { try { return readFileSync(join(this.dir, 'keys', id), 'utf8'); } catch { return null; } }
  /** Compares with every rule in constant time. Which rule, or that there is none, is all it tells. */
  byKey(key: string): EventRule | null {
    const given = Buffer.from(hashOf(key), 'hex'); let found: RuleRow | null = null;
    for (const row of this.db.query("SELECT * FROM rules WHERE proof = 'key' AND trigger NOT IN ('inside', 'mail', 'time')").all() as RuleRow[]) if (timingSafeEqual(Buffer.from(row.key_hash, 'hex'), given)) found = row;
    return found && ruleOf(found);
  }

  tried(id: string): void { this.must(id); this.db.query('UPDATE rules SET tried = 1 WHERE id = ?').run(id); }
  switch(id: string, on: boolean): EventRule {
    if (on && !this.must(id).tried) throw new EventRuleRefused('try-first');
    const was = this.must(id);
    if (on && was.more.choices && !this.choiceExecutors) throw new EventRuleRefused('more');
    // Only mails that come from now on count: a rule that is switched on again says nothing about what came in between.
    if (on && !was.on && was.trigger === 'mail') this.db.query('INSERT OR REPLACE INTO mail_look (rule, switched, looked) VALUES (?, ?, ?)').run(id, this.now(), this.now());
    if (was.more.restUntil !== undefined) {
      const { restUntil: _, ...withoutRest } = was.more;
      this.db.query('UPDATE rules SET is_on = ?, more = ? WHERE id = ?').run(on ? 1 : 0, JSON.stringify(withoutRest), id);
    } else {
      this.db.query('UPDATE rules SET is_on = ? WHERE id = ?').run(on ? 1 : 0, id);
    }
    return this.must(id);
  }
  /** Silence a rule until midnight (or end the rest early when `until` is null). */
  rest(id: string, until?: number | null): EventRule {
    const rule = this.must(id);
    if (until === null) {
      const { restUntil: _, ...withoutRest } = rule.more;
      this.db.query('UPDATE rules SET more = ? WHERE id = ?').run(JSON.stringify(withoutRest), id);
      return this.must(id);
    }
    if (!rule.on) throw new EventRuleRefused('action');
    let restUntil: number;
    try { restUntil = checkRestUntil(until, this.now()); } catch { throw new EventRuleRefused('more'); }
    this.db.query('UPDATE rules SET more = ? WHERE id = ?').run(JSON.stringify({ ...rule.more, restUntil }), id);
    return this.must(id);
  }
  /** One press at the rule, and one press back. */
  tellResults(id: string, yes: boolean): EventRule {
    const rule = this.must(id);
    if (yes && (rule.action !== 'work' || rule.target !== 'phone')) throw new EventRuleRefused('action');
    this.db.query('UPDATE rules SET results = ? WHERE id = ?').run(yes ? 'yes' : '', id);
    return this.must(id);
  }
  /** The rule and its address end; what it did stays in the records. */
  end(id: string): void { this.must(id); this.db.query('DELETE FROM rules WHERE id = ?').run(id); for (const table of ['mail_seen', 'mail_status', 'mail_look', 'mail_doubt']) this.db.query(`DELETE FROM ${table} WHERE rule = ?`).run(id); rmSync(join(this.dir, 'keys', id), { force: true }); }

  /** The same event counts once: by the name its sender gave it, or by the same words within a short time. */
  take(rule: EventRule, event: { once: string; named: boolean; at: number; fields: Readonly<Record<string, string>> }): { event: RuleEvent; again: boolean } {
    return this.db.transaction(() => {
      const came = this.now(), old = this.db.query(`SELECT * FROM events WHERE rule = ? AND once = ?${event.named ? '' : ' AND came > ?'} ORDER BY n DESC`).get(...(event.named ? [rule.id, event.once] : [rule.id, event.once, came - this.policy.same_ms])) as EventRow | null;
      if (old) { this.db.query('UPDATE rules SET duplicates = duplicates + 1 WHERE id = ?').run(rule.id); return { event: eventOf(old), again: true }; }
      const id = `e${came.toString(36)}${randomBytes(6).toString('hex')}`;
      this.db.query("INSERT INTO events (id, rule, name, once, at, came, fields, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting')").run(id, rule.id, rule.name, event.once, event.at, came, JSON.stringify(event.fields));
      this.db.query('DELETE FROM events WHERE over IS NOT NULL AND over < ?').run(came - this.policy.keep_days * DAY);
      return { event: this.event(id)!, again: false };
    }).immediate();
  }
  /** Mail IDs outlive the ordinary record retention window. The marker and event commit together. */
  takeMail(rule: EventRule, message: string, fields: Readonly<Record<string, string>>): boolean {
    return this.db.transaction(() => {
      const current = this.rule(rule.id);
      if (!current?.on || current.trigger !== 'mail') return false;
      const id = hashOf(message);
      if (this.db.query('SELECT 1 FROM mail_seen WHERE rule = ? AND message = ?').get(rule.id, id)) return false;
      this.take(rule, { once: `mail:${id}`, named: true, at: this.now(), fields });
      this.db.query('INSERT INTO mail_seen (rule, message) VALUES (?, ?)').run(rule.id, id);
      return true;
    }).immediate();
  }
  mailFailed(rule: string): void { this.db.query('INSERT OR IGNORE INTO mail_status (rule, since) VALUES (?, ?)').run(rule, this.now()); }
  /** Everything up to this moment was looked at. */
  mailLooked(rule: string, at: number): void { this.db.query('UPDATE mail_look SET looked = MAX(looked, ?) WHERE rule = ?').run(at, rule); this.db.query('DELETE FROM mail_status WHERE rule = ?').run(rule); }
  /** `on`: when the rule was switched on; `from`: where the next look begins, a little before the last one, because a mail can show late in the search. */
  mailWindow(rule: string): { on: number; from: number } {
    const row = this.db.query('SELECT switched, looked FROM mail_look WHERE rule = ?').get(rule) as { switched: number; looked: number } | null, on = row?.switched ?? this.now();
    return { on, from: Math.max(on, (row?.looked ?? on) - MAIL_AGAIN_MS) };
  }
  /** A mailbox the person joined. Joined again, the same address has a new key, and its rules go on with it. Gives back the key that nobody needs any more. */
  addMailbox(id: string, name: string): string | null {
    return this.db.transaction(() => {
      const before = (this.db.query('SELECT id FROM mail_boxes WHERE name = ?').get(name) as { id: string } | null)?.id ?? null;
      this.db.query('INSERT INTO mail_boxes (id, name, at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET id = excluded.id, at = excluded.at').run(id, name, this.now());
      if (before !== null) this.db.query("UPDATE rules SET mail_config = json_set(mail_config, '$.mailConnection', ?) WHERE trigger = 'mail' AND json_extract(mail_config, '$.mailConnection') = ?").run(id, before);
      return before === id ? null : before;
    }).immediate();
  }
  /** A mail in the name of the sender that Google could not confirm: it was not taken, and the rule says so. */
  mailDoubted(rule: string, at: number): void { this.db.query('INSERT INTO mail_doubt (rule, at) VALUES (?, ?) ON CONFLICT(rule) DO UPDATE SET at = MAX(at, excluded.at)').run(rule, at); }
  mailDoubt(rule: string): number | null { return (this.db.query('SELECT at FROM mail_doubt WHERE rule = ?').get(rule) as { at: number } | null)?.at ?? null; }
  mailboxes(): { id: string; name: string }[] { return this.db.query('SELECT id, name FROM mail_boxes ORDER BY at DESC').all() as { id: string; name: string }[]; }
  mailSince(rule: string): number | null { return (this.db.query('SELECT since FROM mail_status WHERE rule = ?').get(rule) as { since: number } | null)?.since ?? null; }
  hasMail(rule: string, message: string): boolean { return !!this.db.query('SELECT 1 FROM mail_seen WHERE rule = ? AND message = ?').get(rule, hashOf(message)); }
  /** What came while the rule was off was written down without its values: there is nothing to do it with. */
  valued(event: RuleEvent): boolean { return !(event.state === 'off' && event.why === 'off'); }
  /** A deliberate retry uses only retained fields, and is serialized with other presses. */
  repeat(id: string, failedWork = false): { event: RuleEvent; again: boolean } {
    return this.db.transaction(() => {
      const old = this.event(id), now = this.now();
      if (!old || old.why === 'forgotten' || !this.valued(old) || old.over === null || now - old.over > this.policy.keep_days * DAY ||
          (!['late', 'unanswered', 'off', 'resting', 'failed'].includes(old.state) && !(failedWork && old.state === 'done'))) throw new EventRuleRefused('not-there');
      if (!this.rule(old.rule)?.on) throw new EventRuleRefused('action');
      const open = this.db.query("SELECT * FROM events WHERE \"from\" = ? AND state IN ('waiting', 'running', 'asking') ORDER BY n DESC LIMIT 1").get(id) as EventRow | null;
      if (open) return { event: eventOf(open), again: true };
      const fresh = `e${now.toString(36)}${randomBytes(6).toString('hex')}`;
      this.db.query("INSERT INTO events (id, rule, name, once, at, came, fields, state, \"from\") VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?)")
        .run(fresh, old.rule, old.name, `repeat:${fresh}`, now, now, JSON.stringify(old.fields), id);
      return { event: this.event(fresh)!, again: false };
    }).immediate();
  }
  /** It came and was not taken: too many in a minute, not readable, or the rule is off. One line for that minute, however many there were, so the person sees that the sender reaches them. */
  refuse(rule: EventRule, why: 'many' | 'unreadable' | 'off' = 'many'): void {
    const now = this.now(), once = `${why}:${Math.floor(now / 60_000)}`;
    this.db.transaction(() => {
      this.db.query('UPDATE rules SET refused = refused + 1 WHERE id = ?').run(rule.id);
      if (!this.db.query('SELECT 1 FROM events WHERE rule = ? AND once = ?').get(rule.id, once))
        this.db.query("INSERT INTO events (id, rule, name, once, at, came, fields, state, why, over) VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)").run(`e${now.toString(36)}${randomBytes(6).toString('hex')}`, rule.id, rule.name, once, now, now, why === 'off' ? 'off' : 'refused', why, now);
    }).immediate();
  }
  repeatedAt(id: string): number | null { return (this.db.query('SELECT came FROM events WHERE "from" = ? ORDER BY n DESC LIMIT 1').get(id) as { came: number } | null)?.came ?? null; }
  retained(event: RuleEvent): boolean { return event.over !== null && this.now() - event.over <= this.policy.keep_days * DAY && event.why !== 'forgotten'; }
  event(id: string): RuleEvent | null { const row = this.db.query('SELECT * FROM events WHERE id = ?').get(id) as EventRow | null; return row && eventOf(row); }
  /** In the order they came. */
  open(state: 'waiting' | 'running' | 'asking'): RuleEvent[] { return (this.db.query('SELECT * FROM events WHERE state = ? ORDER BY n').all(state) as EventRow[]).map(eventOf); }
  records(most = 50): RuleEvent[] { return (this.db.query("SELECT * FROM events WHERE why != 'forgotten' ORDER BY n DESC LIMIT ?").all(most) as EventRow[]).map(eventOf); }
  /** The person deletes one record: what came in and what became of it. Its line stays, empty and unseen, so that the same event sent again still counts once. */
  forget(id: string, stood: EventState): void {
    if (this.db.query("UPDATE events SET state = ?, fields = '{}', told = '', run = '', why = 'forgotten' WHERE id = ? AND over IS NOT NULL").run(stood, id).changes !== 1) throw new EventRuleRefused('still-going');
  }
  /** How many came for the rule in the last minute, whichever process wrote them. */
  lately(rule: string): number { return (this.db.query("SELECT COUNT(*) AS n FROM events WHERE rule = ? AND came > ? AND state != 'refused'").get(rule, this.now() - 60_000) as { n: number }).n; }
  /** The work an event began, by its own name. Its end is no event for the rule that began it. */
  began(id: string, work: string): void { this.db.query('UPDATE events SET why = ? WHERE id = ?').run(`work:${work}`, id); }
  /** The rule that began this work. */
  ruleOf(work: string): EventRule | null { const row = this.db.query('SELECT rules.* FROM events JOIN rules ON rules.id = events.rule WHERE events.why = ? LIMIT 1').get(`work:${work}`) as RuleRow | null; return row && ruleOf(row); }
  /** Fixed before the question, so a yes is about exactly these values. */
  told(id: string, told: Told = NOTHING_TOLD): void { this.db.query('UPDATE events SET told = ? WHERE id = ?').run(JSON.stringify(told), id); }
  isOwn(rule: string, work: string): boolean { return !!this.db.query('SELECT 1 FROM events WHERE rule = ? AND why = ?').get(rule, `work:${work}`); }
  /** What the rule did last. */
  lastOf(rule: string): { at: number; state: EventState; why: string } | null { return this.db.query('SELECT came AS at, state, why FROM events WHERE rule = ? ORDER BY n DESC LIMIT 1').get(rule) as { at: number; state: EventState; why: string } | null; }
  set(id: string, state: EventState, more: { why?: string; run?: string } = {}): void {
    const over = state === 'waiting' || state === 'running' || state === 'asking' ? null : this.now();
    this.db.query('UPDATE events SET state = ?, why = COALESCE(?, why), run = COALESCE(?, run), over = ? WHERE id = ?').run(state, more.why ?? null, more.run ?? null, over, id);
  }
  /** true only for the first who asks: one event acts once, also when the computer stopped in the middle. */
  begin(id: string): boolean { return this.db.query('UPDATE events SET begun = 1 WHERE id = ? AND begun = 0').run(id).changes === 1; }
}
