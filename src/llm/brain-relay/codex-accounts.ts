// RELAY-CODEX-PER-MEMBER — which codex account answers a relayed conversation. The host's own rotation stays on its first login while that
// is under its line, so on 12-23 all 1,041 relayed codex turns ran on one of three accounts. A conversation takes the account with the
// most left, shared with the conversations already there, and keeps it to its end. No account = another
// brain with room takes the turn, or it waits; nothing here pays.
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

interface Pin { account: string; at: number }

export type CodexAccountPick = { readonly account: string } | { readonly wait: string };

export class RelayCodexAccounts {
  private pins: Map<string, Pin> | null = null;
  private readonly fullUntil = new Map<string, number>();   // by mark
  private savedAt = 0;
  constructor(private readonly deps: {
    accounts: () => readonly RelayCodexAccount[];
    /** a conversation goes on past its account's line up to here, then it waits; not on one that may pay (mix.yaml hq_relay.codex_hold_percent) */
    holdPercent: () => number;
    /** a conversation silent for longer no longer counts as one of its account's */
    liveMs: () => number;
    /** how long a silent conversation's pin is kept (mix.yaml hq_relay.codex_pin_keep_hours) */
    keepMs?: () => number;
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

  pick(conversation: string): CodexAccountPick {
    const now = (this.deps.now ?? Date.now)();
    const pins = this.load(now), key = conversationMark(conversation);
    const accounts = this.deps.accounts().map(a => (this.fullUntil.get(accountMark(a.name)) ?? 0) > now ? { ...a, reached: true } : a);
    const held = pins.get(key);
    if (held) {
      const a = accounts.find(x => accountMark(x.name) === held.account);
      const why = !a || a.unhealthy ? 'its login cannot be used now'
        : a.mayPay && a.usedPercent === undefined ? 'its use is not known now'
        : a.reached || (a.usedPercent ?? 0) >= (a.mayPay ? a.capPercent : Math.max(a.capPercent, this.deps.holdPercent())) ? 'its window is full' : null;
      if (why) return { wait: `the conversation stays on ${held.account} and ${why}` };
      pins.set(key, { ...held, at: now });
      if (now - this.savedAt >= 60_000) this.save(pins, now);   // a new process still knows who is at work
      return { account: a!.name };
    }
    const live = (name: string) => [...pins.values()].filter(p => p.account === accountMark(name) && now - p.at <= this.deps.liveMs()).length;
    const open = accounts.filter(a => !a.unhealthy && !a.reached && (a.usedPercent === undefined ? !a.mayPay : a.usedPercent < a.capPercent));
    const measured = open.filter(a => a.usedPercent !== undefined);
    const best = (measured.length ? measured : open)
      .map(a => ({ name: a.name, share: (100 - (a.usedPercent ?? 0)) / (1 + live(a.name)) }))
      .sort((a, b) => b.share - a.share || (a.name < b.name ? -1 : 1))[0];
    if (!best) return { wait: 'every codex account is at its line, or its login or its use is not known now' };
    pins.set(key, { account: accountMark(best.name), at: now });
    this.save(pins, now);
    return { account: best.name };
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
