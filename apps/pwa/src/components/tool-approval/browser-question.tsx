'use client';

import type { ReactNode } from 'react';
import type { Words } from '@/lib/screen-words';

/** BROWSER-FEWER-PLAIN-QUESTIONS — what the AI wants to press on a page, in one sentence and at most three lines of what goes out. The rest is one press away. */
export interface BrowserField { readonly name: string; readonly value: string; readonly password: boolean; readonly sent?: boolean; readonly label?: string; readonly shown?: string }
export interface BrowserAsk {
  readonly credit?: { price?: string; remaining?: string; previouslyPressed: boolean };
  readonly kind?: string; readonly site: string; readonly button: string; readonly fields: readonly BrowserField[];
  /** The press sends the form. */ readonly sends?: boolean;
  /** What a yes covers, already in the person's language. */ readonly note?: string;
}

const LINES = 3; // not-policy: how much of a form a card shows before «Details»

/** A tool of the browser, with or without the name of its server in front. */
export const isBrowserTool = (title: string): boolean => /(?:^|__|\.)desktop_browser_[a-z_]+$/u.test(title);

export function readBrowserAsk(raw: unknown): BrowserAsk | undefined {
  const ask = (raw as { browserConfirmation?: BrowserAsk } | null | undefined)?.browserConfirmation;
  return ask && typeof ask.site === 'string' && typeof ask.button === 'string' && Array.isArray(ask.fields)
    && ask.fields.every((f) => f && typeof f.name === 'string' && typeof f.value === 'string' && typeof f.password === 'boolean') ? ask : undefined;
}

const short = (text: string): string => { const one = text.replace(/\s+/gu, ' ').trim(); return one.length > 60 ? `${one.slice(0, 60)}…` : one; };

export function browserSentence(ask: BrowserAsk, words: Words): string {
  if (ask.kind === 'box-choice') return words('Which browser box should sign in to {host}?', { host: ask.site });
  if (ask.kind === 'account-choice') return words('Which saved sign-in should Elanous use for {host}?', { host: ask.site });
  if (ask.kind === 'tab-choice') return words(ask.button);
  if (ask.kind === 'site-open') return words('Let Elanous open {host}?', { host: ask.site });
  if (ask.kind) return `${ask.site} · ${words(ask.button)}`;
  return words(ask.sends ? 'Press «{button}» on {site}? It sends what is filled in.' : 'Press «{button}» on {site}?', { button: short(words(ask.button)), site: ask.site });
}

const line = (field: BrowserField, words: Words, named: boolean): string => {
  const label = field.label || (named ? words(field.name) : field.name);
  if (field.password) return `${label}: ${words(field.value)}`;
  if (field.shown) return `${label}: ${field.shown}`;
  // A ticked box says it all with its own words; «on» or «1» says nothing.
  if (field.label && /^(?:on|1|true|y|yes)$/iu.test(field.value)) return `${label} ✓`;
  return `${label}: ${named ? words(field.value) : field.value}`;
};

export function BrowserQuestionBody({ ask, words, credit }: { ask: BrowserAsk; words: Words; credit?: ReactNode }) {
  const named = ask.kind === 'saved-sign-in' || ask.kind?.startsWith('file-') === true;
  const all = ask.fields.map((field) => `${line(field, words, named)}${field.sent === false ? ` (${words('Not sent')})` : ''}`);
  const goes = named ? all : ask.sends ? ask.fields.filter((field) => field.sent !== false && field.value && field.value !== 'Empty').map((field) => line(field, words, named)) : [];
  const shown = named ? goes : goes.slice(0, LINES), left = goes.length - shown.length;
  return <div data-el="tool-approval.browser" className="max-h-64 space-y-1 overflow-auto whitespace-pre-wrap break-words">
    {credit}
    {shown.map((text, index) => <p key={index} className={named ? undefined : 'line-clamp-2'}>{text}</p>)}
    {left > 0 && <p className="text-muted-foreground">{words('and {count} more', { count: left })}</p>}
    {ask.note && <p className="text-muted-foreground">{ask.note}</p>}
    {!named && all.length > 0 && <details data-el="tool-approval.browser-details"><summary className="flex min-h-8 w-fit cursor-pointer items-center text-link max-sm:min-h-11">{words('Details')}</summary>
      {all.map((text, index) => <p key={index}>{text}</p>)}</details>}
  </div>;
}
