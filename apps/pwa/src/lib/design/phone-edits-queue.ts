'use client';

import { useCallback, useEffect, useRef } from 'react';
import { readDraft } from './doc-drafts';
import { withProject } from './design-project';

export interface PhoneQueuePersistence {
  read(): boolean;
  set(waiting: boolean): void;
}

/** The marker is separate from the draft so merely typing never submits it. */
export function phoneQueuePersistence(path: string): PhoneQueuePersistence {
  const key = `elanous.doc-queue:${withProject('')}:${path}`;
  return {
    read: () => {
      try { return !!readDraft(path) && globalThis.localStorage?.getItem(key) === 'waiting'; }
      catch { return false; }
    },
    set: (waiting) => {
      try {
        if (waiting) globalThis.localStorage?.setItem(key, 'waiting');
        else globalThis.localStorage?.removeItem(key);
      } catch { /* The draft remains available for a manual save. */ }
    },
  };
}

/** Retry an explicitly submitted offline draft after the document is ready. */
export function usePhoneEditsQueue(enabled: boolean, scope: object, store: () => Promise<boolean>, keep: () => void, persistence?: PhoneQueuePersistence, ready = true) {
  const pending = useRef(false);
  const saving = useRef(false);
  const latest = useRef({ enabled, store, keep, persistence, ready });
  latest.current = { enabled, store, keep, persistence, ready };

  const submit = useCallback(async (): Promise<boolean> => {
    const active = latest.current;
    if (!active.enabled || !active.ready || saving.current) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      active.keep();
      pending.current = true;
      active.persistence?.set(true);
      return false;
    }
    saving.current = true;
    try {
      const saved = await active.store();
      if (!saved && typeof navigator !== 'undefined' && navigator.onLine === false) {
        active.keep();
        pending.current = true;
        active.persistence?.set(true);
      } else {
        pending.current = false;
        active.persistence?.set(false);
      }
      return saved;
    } finally {
      saving.current = false;
    }
  }, []);

  useEffect(() => {
    pending.current = enabled && !!persistence?.read();
    return () => { pending.current = false; };
  }, [enabled, scope, persistence]);
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const online = () => { if (pending.current) void submit(); };
    window.addEventListener('online', online);
    if (ready && (typeof navigator === 'undefined' || navigator.onLine !== false)) online();
    return () => { window.removeEventListener('online', online); };
  }, [enabled, ready, scope, submit]);
  return submit;
}
