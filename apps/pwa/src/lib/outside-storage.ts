// HQ-OUTSIDE-SCREENS — a page behind the outside door of a headquarters may stand on somebody else's computer. What it keeps (words not sent yet, a drawing
// not saved yet, the last chat) stays in the memory of that page and is gone with it. The whole store of the browser is replaced, so that a place that is
// written later is kept in memory as well; only the look of the page is remembered.

/** The look of the page, that this tab has begun already (lib/chat-start.ts: the mark «1»), and what the door's own first page keeps at this address (src/hq-door/page.ts): that this computer may go straight in, and a visit
 *  that is under way there. Nothing of the headquarters is in these. */
export const KEPT_OUTSIDE: readonly string[] = ['elanous.pwa.theme', 'elanous.pwa.theme.explicit', 'elanous.phone.font', 'elanous.boot.again', 'elanous.chat.begun', 'hq-door-near', 'hq-door-stay', 'hq-door-trying'];

/** Does this page stand behind the outside door? */
export const atTheDoor = (doc: Pick<Document, 'querySelector'> | undefined = globalThis.document): boolean => !!doc?.querySelector?.('meta[name="elanous-hq-door"]');

/** Which chat was open: a random id, which opens nothing without the sign-in and the finger. It stays with this tab, so that loading the page again (a phone
 *  does that by itself) shows the same chat, and goes with the tab or with the end of the sign-in (lib/daemon-session.ts). */
export const KEPT_IN_TAB = 'elanous.daemon.';

/** Written to stand alone: it is put into the page as text and runs before everything else there, so it may use nothing from this file but its arguments. */
export function outsideStorage(w: Window & typeof globalThis, keep: readonly string[], inTab: string): void {
  if (!w.document.querySelector('meta[name="elanous-hq-door"]')) return;
  let tab: Storage | null = null;
  const ids = new Map<string, string>();
  try { tab = w.sessionStorage; for (let at = 0; at < tab.length; at++) { const key = tab.key(at)!; if (key.indexOf(inTab) === 0) ids.set(key, tab.getItem(key)!); } } catch { /* a browser that keeps nothing */ }
  const inMemory = (name: 'localStorage' | 'sessionStorage'): void => {
    let real: Storage | null = null;
    const rows = new Map<string, string>();
    try {
      real = w[name];
      for (const key of keep) { const value = real.getItem(key); if (value !== null) rows.set(key, value); }
      real.clear();
      rows.forEach((value, key) => { real!.setItem(key, value); });
    } catch { /* a browser that keeps nothing */ }
    const out = (act: (store: Storage) => void, key: string): void => {
      const to = keep.indexOf(key) >= 0 ? real : name === 'localStorage' && key.indexOf(inTab) === 0 ? tab : null;
      if (to) { try { act(to); } catch { /* full */ } }
    };
    const store = {
      get length() { return rows.size; },
      key: (at: number) => Array.from(rows.keys())[at] ?? null,
      getItem: (key: string) => { const value = rows.get(String(key)); return value === undefined ? null : value; },
      setItem: (key: string, value: string) => { rows.set(String(key), String(value)); out((one) => one.setItem(key, String(value)), String(key)); },
      removeItem: (key: string) => { rows.delete(String(key)); out((one) => one.removeItem(key), String(key)); },
      // On purpose not what the browser itself keeps: that is only the look and the door's own notes. Which chat was open is forgotten.
      clear: () => { rows.forEach((_value, key) => { if (key.indexOf(inTab) === 0) out((one) => one.removeItem(key), key); }); rows.clear(); },
    };
    Object.defineProperty(w, name, { configurable: true, value: store });
  };
  inMemory('localStorage'); inMemory('sessionStorage');
  ids.forEach((value, key) => { w.localStorage.setItem(key, value); });
  try { if (w.indexedDB) w.indexedDB.deleteDatabase('elanous-unsaved-drawings'); } catch { /* there is none */ }
  try { Object.defineProperty(w, 'indexedDB', { configurable: true, value: undefined }); } catch { /* it stays empty */ }
}
export const OUTSIDE_STORAGE_SCRIPT = `try{(${outsideStorage.toString()})(window,${JSON.stringify(KEPT_OUTSIDE)},${JSON.stringify(KEPT_IN_TAB)})}catch(e){}`;
