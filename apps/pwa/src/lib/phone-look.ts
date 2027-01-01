'use client';

// PHONE-APP-B — «this chat is drawn at phone width», told to the parts of an answer that look different there, and the two things a page
// may ask of the phone app around it: open an app the chat made, and hand words to its share sheet (Work/WorkWebPane.swift).
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { PHONE_WIDTH_QUERY, phoneWidthNow } from './phone-width';

export { phoneWidthNow };

const Look = createContext(false);
export const PhoneLook = Look.Provider;
export const usePhoneLook = (): boolean => useContext(Look);

const DebateLook = createContext(false);
export const PhoneDebateLook = DebateLook.Provider;
export const usePhoneDebateLook = (): boolean => useContext(DebateLook);

/** `query`: for a page that needs more room than a chat, such as the drawing board. */
export function usePhoneWidth(query = PHONE_WIDTH_QUERY): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const width = window.matchMedia(query);
    const read = (): void => setPhone(width.matches);
    read();
    width.addEventListener('change', read);
    return () => width.removeEventListener('change', read);
  }, [query]);
  return phone;
}

const never = (): (() => void) => () => {};
/** The page stands in a pane of the phone app, which marks every page before its own scripts run. The address may lose `?embed=` on the way
 *  through the app; the menus of the web must not come up inside the phone app then. */
export const useInPhoneApp = (): boolean => useSyncExternalStore(never, () => typeof document !== 'undefined' && (document.documentElement?.hasAttribute?.('data-phone-app') ?? false), () => false);

type Wish = { act: 'diary' } | { act: 'open'; slug: string } | { act: 'share'; text: string };
/** false: no phone app around this page. */
export function askPhone(wish: Wish): boolean {
  if (typeof window === 'undefined') return false;
  const app = (window as unknown as { webkit?: { messageHandlers?: { elanousPhone?: { postMessage(wish: Wish): void } } } }).webkit?.messageHandlers?.elanousPhone;
  if (!app) return false;
  try { app.postMessage(wish); return true; } catch { return false; }
}

/** To another app: the share sheet where there is one, else the clipboard. */
export async function sendWords(text: string): Promise<'sent' | 'copied' | 'failed'> {
  if (askPhone({ act: 'share', text })) return 'sent';
  if (typeof navigator.share === 'function') {
    try { await navigator.share({ text }); return 'sent'; } catch (error) { if ((error as { name?: string }).name === 'AbortError') return 'sent'; }
  }
  try { await navigator.clipboard.writeText(text); return 'copied'; } catch { return 'failed'; }
}
