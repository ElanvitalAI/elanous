'use client';

// CHATS-HQ-CHATS-IN-MAC-LIST — the chats of the person's other computer as the desktop window tells them. Outside the window, in an older one,
// or for a person without such a computer there is no answer and nothing shows. Kept in this page's memory only.
import { useSyncExternalStore } from 'react';
import { OTHER_CHATS_EVENT, otherChatsUrl, parseOtherComputer, type OtherChatsAsk, type OtherComputer } from '../../../../src/maturity/other-computer-chats';

let now: OtherComputer | null = null;
const listeners = new Set<() => void>();
const hear = (event: Event): void => { now = parseOtherComputer((event as CustomEvent).detail); for (const told of listeners) told(); };

export const askOtherChats = (ask: OtherChatsAsk): void => { window.open?.(otherChatsUrl(ask)); };

function subscribe(told: () => void): () => void {
  if (listeners.size === 0) { window.addEventListener(OTHER_CHATS_EVENT, hear); askOtherChats({ verb: 'status' }); }
  listeners.add(told);
  return () => { listeners.delete(told); if (listeners.size === 0) window.removeEventListener(OTHER_CHATS_EVENT, hear); };
}
const nobody = (): (() => void) => () => {};
/** `window` false: a browser or a phone, which has no window to ask. */
export const useOtherComputer = (window = true): OtherComputer | null => useSyncExternalStore(window ? subscribe : nobody, () => now, () => null);

/** Where this window's menu ends: a chat of the other computer begins there. */
export const menuEnd = (): number => document.querySelector?.('[data-el="desktop.menu"]')?.getBoundingClientRect().right ?? 0;
