'use client';
// CHAT-SAME-FOLD — the same thing asked again and again leaves chats of one name. Of three or more they stand in one line, opened by a press.
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useWords } from '@/lib/screen-words';

const DAY_MS = 86_400_000;
const ENOUGH = 3; // Two lines are as quick to read as one line that has to be opened.

/** Rows in their order; the chats of one name in one project stand together where the newest of them stood, once all of them are older than a day. */
export function foldSame<T extends { readonly lastTurnAt: string }>(rows: readonly T[], keyOf: (row: T) => string, now: number): (T | readonly T[])[] {
  const same = new Map<string, T[]>();
  for (const row of rows) same.set(keyOf(row), [...(same.get(keyOf(row)) ?? []), row]);
  return rows.flatMap((row): (T | readonly T[])[] => {
    const all = same.get(keyOf(row))!;
    if (all.length < ENOUGH || !all.every((one) => now - Date.parse(one.lastTurnAt) > DAY_MS)) return [row];
    return all[0] === row ? [all] : [];
  });
}

/** `held`: the chat on the screen is one of them, so they stand open. */
export function SameChats({ name, count, held, small, children }: { readonly name: string; readonly count: number; readonly held: boolean; readonly small: boolean; readonly children: ReactNode }) {
  const t = useWords(), [pressed, setPressed] = useState<boolean | null>(null), open = pressed ?? held, Arrow = open ? ChevronDown : ChevronRight;
  return <li data-elanous-same-chats={count}>
    <button type="button" aria-expanded={open} onClick={() => setPressed(!open)}
      className={`flex w-full items-center gap-1.5 rounded-lg px-3 text-left hover:bg-muted ${small ? 'h-7 text-[13px]' : 'min-h-11 py-2.5 text-sm'}`}>
      <span className="min-w-0 truncate font-medium">{name}</span>
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">{t('{count} similar chats', { count })}</span>
      <Arrow className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
    {open && <ul className={small ? 'pl-3' : 'space-y-1 pl-3'}>{children}</ul>}
  </li>;
}
