// RELAY-CODEX-PER-MEMBER — which codex account answers a relayed conversation. The host's own rotation stays on its first login while that
// is under its line, so on 12-23 all 1,041 relayed codex turns ran on one of three accounts. A conversation takes the account with the
// most left, shared with the conversations already there, and keeps it to its end. One thing moves it: its account says «too many at once» while
// another has room (CROWDED-ACCOUNT-HANDS-OVER, 12-26 14:20-15:00: the turns of 52 bodies waited for one account, half of them over 18 minutes,
// with three others almost idle; it answered in 58 s where the others took 8, so it held half of all running turns). No account = another
// brain with room takes the turn, or it waits; nothing here pays.
// SLOW-ACCOUNT-GETS-FEWER. S: a conversation stays where it starts. C: 12-29 one of the four accounts answered in 12-25 s on average where the
// others took 7, in waves; two pieces of a big job that ran mostly there took 5 and 8 minutes instead of one. Q: who gets a new conversation?
// A: an account that answered slowly in the last minutes gets fewer, in proportion, and never under half of its even share, so its week is used.
// Observation: the relay's record says why. Recovery: old answers drop out of the window, so an account that is quick again is normal again.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { withCodexAccountOverride } from '../../oauth/codex-account-override.js';
import type { LLMProvider, LLMStreamEvent } from '../types.js';

export interface RelayCodexAccount {
  readonly name: string;
  /** percent of the fullest window · absent = not measured in the last hour */
  readonly usedPercent?: number;
  /** the provider says the window is full */
  readonly reached?: boolean;
  /** its login cannot be used now */
  readonly unhealthy?: boolean;
  /** a new conversation is not given this account from here on (accounts.yaml) */
  readonly capPercent: number;
  /** past its window it may spend credits: never picked blind, and its line stops a conversation that runs there too */
  readonly mayPay: boolean;
}

/** The only form an account name takes in the relay's ledger and files. */
export const accountMark = (name: string): string => `acct-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
const conversationMark = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 24);

/** How long one answer took, without its wait for a seat, and how long it was. */
export interface CodexAnswer { readonly ms: number; readonly outputTokens: number | null | undefined }
const SHORT_ANSWER_TOKENS = 600;  // not-policy: only answers of a like size are compared; a long one says nothing about the account
const FEWEST_ANSWERS = 8;         // not-policy: under this an average is chance, and the account counts as normal
const LEAST_OF_EVEN_SHARE = 0.5;  // not-policy: the order of 12-29 — a slow account keeps half of its even share

interface Pin { account: string; at: number; /** it began on another account */ moved?: true }

/** `moved`: the conversation began on another account, and what that one sealed for itself (its reasoning items) cannot be read by this one. */
export type CodexAccountPick = { readonly account: string; readonly moved?: true; /** set when it was chosen now; short ids only */ readonly chosen?: string } | { readonly wait: string };

export class RelayCodexAccounts {
  private pins: Map<string, Pin> | null = null;
  private readonly fullUntil = new Map<string, number>();   // by mark
  private savedAt = 0;
  /** turns that run on an account now, and how many it takes at once after it said «too many at once» · by mark, for this process only */
  private readonly running = new Map<string, number>();
  private readonly atOnce = new Map<string, { most: number; restUntil: number; until: number }>();
  /** short answers of the last minutes · by mark, for this process only */
  private readonly answers = new Map<string, { at: number; ms: number }[]>();
  constructor(private readonly deps: {
    accounts: () => readonly RelayCodexAccount[];
    /** a conversation goes on past its account's line up to here, then it waits; not on one that may pay (mix.yaml hq_relay.codex_hold_percent) */
    holdPercent: () => number;
    /** a conversation silent for longer no longer counts as one of its account's */
    liveMs: () => number;
    /** how long a silent conversation's pin is kept (mix.yaml hq_relay.codex_pin_keep_hours) */
    keepMs?: () => number;
    /** how far back an account's answers count for its speed · 0 or absent = speed is not looked at (mix.yaml hq_relay.codex_speed_window_min) */
    speedWindowMs?: () => number;
    /** where the choices are kept, so an install of the relay does not change a conversation's account */
    file?: string;
    now?: () => number;
  }) {}

  private load(now: number): Map<string, Pin> {
    if (!this.pins) {
      this.pins = new Map();
      try {
        const raw = this.deps.file ? JSON.parse(readFileSync(this.deps.file, 'utf8')) as { pins?: Record<string, Pin>; full?: Record<string, number> } : {};
        for (const [k, until] of Object.entries(raw.full ?? {})) if (typeof until === 'number') this.fullUntil.set(k, until);
        for (const [k, p] of Object.entries(raw.pins ?? {})) if (typeof p?.account === 'string' && typeof p.at === 'number') this.pins.set(k, p);
      } catch { /* none yet, or unreadable: conversations choose again */ }
    }
    const keepMs = this.deps.keepMs?.() ?? 24 * 3_600_000;
    for (const [k, p] of this.pins) if (now - p.at > keepMs) this.pins.delete(k);
    return this.pins;
  }

  private save(pins: Map<string, Pin>, now: number): void {
    const file = this.deps.file;
    this.savedAt = now;
    if (!file) return;
    try {
      // while the relay changes over, two processes keep this file: neither forgets what the other wrote
      const other = JSON.parse(readFileSync(file, 'utf8')) as { pins?: Record<string, Pin>; full?: Record<string, number> };
      for (const [k, until] of Object.entries(other.full ?? {})) if (typeof until === 'number' && until > now && until > (this.fullUntil.get(k) ?? 0)) this.fullUntil.set(k, until);
      const keepMs = this.deps.keepMs?.() ?? 24 * 3_600_000;
      for (const [k, p] of Object.entries(other.pins ?? {})) if (typeof p?.account === 'string' && typeof p.at === 'number' && now - p.at <= keepMs && p.at > (pins.get(k)?.at ?? 0)) pins.set(k, p);
    } catch { /* none yet, or unreadable */ }
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ pins: Object.fromEntries(pins), full: Object.fromEntries(this.fullUntil) }), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch { /* kept in memory */ }
  }

  full(account: string, until: number): void {
    const now = (this.deps.now ?? Date.now)(), pins = this.load(now), mark = accountMark(account);
    this.fullUntil.set(mark, Math.max(this.fullUntil.get(mark) ?? 0, until));
    this.save(pins, now);
  }

  /** Each measured account's average short answer in ms. */
  private speeds(now: number): Map<string, number> {
    const windowMs = this.deps.speedWindowMs?.() ?? 0, out = new Map<string, number>();
    for (const [mark, all] of this.answers) {
      const late = all.filter(a => now - a.at <= windowMs);
      this.answers.set(mark, late);
      if (windowMs > 0 && late.length >= FEWEST_ANSWERS) out.set(mark, late.reduce((sum, a) => sum + a.ms, 0) / late.length);
    }
    return out;
  }

  /** One turn starts on this account · call the answer when it has ended, with what it took if it was answered. */
  begin(account: string): (answer?: CodexAnswer) => void {
    const mark = accountMark(account); let open = true;
    this.running.set(mark, (this.running.get(mark) ?? 0) + 1);
    return (answer) => {
      if (!open) return;
      open = false; this.running.set(mark, Math.max(0, (this.running.get(mark) ?? 1) - 1));
      if (!answer || answer.outputTokens == null || answer.outputTokens > SHORT_ANSWER_TOKENS || !(this.deps.speedWindowMs?.() ?? 0)) return;
      const list = this.answers.get(mark) ?? [];
      list.push({ at: (this.deps.now ?? Date.now)(), ms: Math.max(1, answer.ms) }); this.answers.set(mark, list);
    };
  }

  /** SHORT-LIMIT-SHUTS-NO-ACCOUNT. S: a 429 shut its account for five minutes. C: 12-25 11:01-11:23 the fourth account, at 2 % of its week,
   *  answered «too many at once» 13 times, and 480 turns of the conversations on it were refused. Q: what may a momentary limit cost? A: this
   *  account rests for a few seconds and then takes one turn fewer at once than it had, for the time it was shut before. Its week is not full.
   *  Observation: the refusal names the number. Recovery: the number ends with `keepMs`; the asker comes back by itself. */
  tooManyAtOnce(account: string, restMs: number, keepMs: number): void {
    const now = (this.deps.now ?? Date.now)(), mark = accountMark(account), before = this.atOnce.get(mark);
    const most = Math.min(before && before.until > now ? before.most : Infinity, this.running.get(mark) ?? 1);
    this.atOnce.set(mark, { most: Math.max(1, most - 1), restUntil: now + restMs, until: now + keepMs });
  }

  /** Why this account takes no more turns right now · null = it does. */
  private crowded(account: string, now: number): string | null {
    const mark = accountMark(account), limit = this.atOnce.get(mark);
    if (!limit || limit.until <= now) return null;
    return limit.restUntil > now || (this.running.get(mark) ?? 0) >= limit.most ? `it takes ${limit.most} at once for now` : null;
  }

  pick(conversation: string): CodexAccountPick {
    const now = (this.deps.now ?? Date.now)();
    const pins = this.load(now), key = conversationMark(conversation);
    const accounts = this.deps.accounts().map(a => (this.fullUntil.get(accountMark(a.name)) ?? 0) > now ? { ...a, reached: true } : a);
    const held = pins.get(key), open = accounts.filter(a => !a.unhealthy && !a.reached && (a.usedPercent === undefined ? !a.mayPay : a.usedPercent < a.capPercent));
    const free = open.filter(a => !this.crowded(a.name, now));
    const on = held && accounts.find(x => accountMark(x.name) === held.account);
    // Only «too many at once» moves it, and only from an account that could answer otherwise: a full window or a lost login waits, crowded or not.
    const shut = !held ? null : !on || on.unhealthy ? 'its login cannot be used now'
      : on.mayPay && on.usedPercent === undefined ? 'its use is not known now'
      : on.reached || (on.usedPercent ?? 0) >= (on.mayPay ? on.capPercent : Math.max(on.capPercent, this.deps.holdPercent())) ? 'its window is full' : null;
    const crowd = on && !shut ? this.crowded(on.name, now) : null;
    if (held && !(crowd && free.length)) {
      const why = shut ?? crowd;
      if (why) return { wait: `the conversation stays on ${held.account} and ${why}` };
      pins.set(key, { ...held, at: now });
      if (now - this.savedAt >= 60_000) this.save(pins, now);   // a new process still knows who is at work
      return { account: on!.name, ...(held.moved ? { moved: true as const } : {}) };
    }
    const live = (name: string) => [...pins.values()].filter(p => p.account === accountMark(name) && now - p.at <= this.deps.liveMs()).length;
    if (open.length && !free.length) return { wait: 'every open codex account takes no more turns at once right now' };
    const measured = free.filter(a => a.usedPercent !== undefined);
    const from = measured.length ? measured : free, speeds = this.speeds(now), quickest = Math.min(...from.map(a => speeds.get(accountMark(a.name)) ?? Infinity));
    const known = from.flatMap(a => { const ms = speeds.get(accountMark(a.name)); return ms ? [quickest / ms] : []; }).sort((a, b) => b - a);
    const normal = known[Math.floor((known.length - 1) / 2)] ?? 1;   // an account without numbers counts as the middle one
    const talks = new Map(from.map(a => [a.name, live(a.name)])), even = ([...talks.values()].reduce((a, b) => a + b, 0) + 1) / from.length;
    const best = from
      .map(a => {
        const mark = accountMark(a.name), ms = speeds.get(mark), has = talks.get(a.name)!, left = 100 - (a.usedPercent ?? 0), speed = ms ? quickest / ms : normal;
        const least = ms !== undefined && speed < normal && has < even * LEAST_OF_EVEN_SHARE;   // under its least share its slowness is not held against it
        const pace = ms ? `answers in ${Math.round(ms / 100) / 10} s, the quickest in ${Math.round(quickest / 100) / 10} s` : 'speed not measured';
        return { name: a.name, chosen: `${mark}: ${left}% left, ${has} conversations, ${pace}${least ? ', gets its least share' : ''}`,
          share: least ? left * normal / (1 + has) : left * speed / (1 + has + (this.running.get(mark) ?? 0)) };   // a slow account has more turns running, so it gets fewer new ones
      })
      .sort((a, b) => b.share - a.share || (a.name < b.name ? -1 : 1))[0];
    if (!best) return { wait: 'every codex account is at its line, or its login or its use is not known now' };
    const moved = held ? { moved: true as const } : {};   // the asker sends the whole conversation each turn, so only the prompt cache stays behind
    pins.set(key, { account: accountMark(best.name), at: now, ...moved });
    this.save(pins, now);
    return { account: best.name, ...moved, chosen: best.chosen };
  }
}

/** The provider with every step of its stream run under this account. */
export function onCodexAccount(provider: LLMProvider, account: string): LLMProvider {
  if (!provider.streamChat) return provider;
  const inAccount = <T>(run: () => T): T => withCodexAccountOverride(account, run);
  const streamChat: LLMProvider['streamChat'] = (messages, opts) => {
    const it = inAccount(() => provider.streamChat!(messages, opts)[Symbol.asyncIterator]());
    const out = {
      [Symbol.asyncIterator]: () => out,
      next: () => inAccount(() => it.next()),
      return: (v: undefined) => inAccount(() => it.return ? it.return(v) : Promise.resolve({ done: true as const, value: v })),
    } as AsyncGenerator<LLMStreamEvent, void, unknown>;
    return out;
  };
  return Object.assign(Object.create(provider) as LLMProvider, { streamChat });
}
