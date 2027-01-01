'use client';

import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { versions } from '@/lib/design/design-docs-versions-client';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { useWords } from '@/lib/screen-words';

/** Follows open files without replacing a viewer that has local changes. */
export function useDocVersions(client: DocsClient, tabs: readonly { path: string }[], dirty: ReadonlySet<string>, mark: (path: string) => (on: boolean) => void, reload: (path: string) => void) {
  const t = useWords();
  const live = useRef({ tabs, dirty, mark, reload }); live.current = { tabs, dirty, mark, reload };
  const own = useRef(new Map<string, boolean>()), known = useRef(new Map<string, string>()), revision = useRef(new Map<string, number>());
  const [notices, setNotices] = useState<Record<string, 'loaded' | 'changed' | 'gone'>>({});
  const callbacks = useRef(new Map<string, (on: boolean) => void>());
  const onDirty = useCallback((path: string) => {
    let callback = callbacks.current.get(path);
    if (!callback) {
      callback = (on) => { own.current.set(path, on); live.current.mark(path)(on); };
      callbacks.current.set(path, callback);
    }
    return callback;
  }, []);
  const wrapped = useMemo<DocsClient>(() => ({ ...client, fetchResponse: async (address, init) => {
    const response = await client.fetchResponse(address, init);
    const url = new URL(address, window.location.href), path = url.searchParams.get('path');
    if (path && url.pathname === '/v1/design/docs' && !url.searchParams.has('raw') && (!init?.method || init.method === 'GET' || init.method === 'PUT')) {
      const answer = await response.clone().json().catch(() => null) as { ok?: boolean; version?: string } | null;
      if (answer?.ok && typeof answer.version === 'string' && live.current.tabs.some((tab) => tab.path === path)) {
        known.current.set(path, answer.version);
        revision.current.set(path, (revision.current.get(path) ?? 0) + 1);
        if (init?.method === 'PUT') setNotices((now) => { if (!now[path]) return now; const next = { ...now }; delete next[path]; return next; });
      }
    }
    return response;
  } }), [client]);

  useEffect(() => {
    known.current.clear(); revision.current.clear(); own.current.clear(); callbacks.current.clear(); setNotices({});
  }, [client]);
  useEffect(() => {
    const open = new Set(tabs.map((tab) => tab.path));
    for (const path of known.current.keys()) if (!open.has(path)) { known.current.delete(path); revision.current.delete(path); own.current.delete(path); callbacks.current.delete(path); }
    setNotices((now) => Object.keys(now).some((path) => !open.has(path)) ? Object.fromEntries(Object.entries(now).filter(([path]) => open.has(path))) : now);
  }, [tabs]);
  const paths = tabs.map((tab) => tab.path).join('\0');
  useEffect(() => {
    if (!paths || client.lookOnly) return;
    let stopped = false, running = false, timer: ReturnType<typeof setTimeout> | undefined;
    const hidden = () => document.visibilityState === 'hidden';
    const run = async () => {
      if (stopped || hidden() || running) return;
      running = true;
      const list = paths.split('\0').filter((path) => known.current.has(path));
      const before = new Map(list.map((path) => [path, revision.current.get(path)]));
      try {
        if (list.length) for (const item of await versions(client, list)) {
          const path = item.path;
          if (stopped || hidden() || !before.has(path) || !live.current.tabs.some((tab) => tab.path === path) || revision.current.get(path) !== before.get(path)) continue;
          if ('reason' in item) {
            if (item.reason === 'gone') setNotices((now) => now[path] === 'gone' ? now : { ...now, [path]: 'gone' });
          } else if (known.current.get(path) !== item.version) {
            if (own.current.get(path) || live.current.dirty.has(path)) setNotices((now) => now[path] === 'changed' ? now : { ...now, [path]: 'changed' });
            else {
              // Reserve this version before remounting; the read establishes the actual new baseline.
              known.current.set(path, item.version);
              revision.current.set(path, (revision.current.get(path) ?? 0) + 1);
              setNotices((now) => ({ ...now, [path]: 'loaded' }));
              live.current.reload(path);
            }
          } else setNotices((now) => {
            if (now[path] !== 'gone' && now[path] !== 'changed') return now;
            const next = { ...now }; delete next[path]; return next;
          });
        }
      } catch { /* A temporary network failure is not a file change. */ }
      running = false;
      if (!stopped && !hidden()) timer = setTimeout(() => { void run(); }, 2000); // wait-reason: poll open files while the page is visible without busy-waiting
    };
    const visibility = () => { if (timer) clearTimeout(timer); if (!hidden()) void run(); };
    document.addEventListener('visibilitychange', visibility);
    void run();
    return () => { stopped = true; if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); };
  }, [client, paths]);

  const notice = (path: string): ReactNode => {
    const state = notices[path];
    if (!state) return null;
    const action = (choice: string) => window.dispatchEvent(new CustomEvent('design-doc-version-choice', { detail: { path, choice } }));
    return createElement('div', { role: state === 'loaded' ? 'status' : 'alert', 'data-el': 'design.docs.version', className: 'flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-sm' },
      createElement('p', { className: 'min-w-0 flex-1' }, t(state === 'loaded' ? 'The changed content was loaded.' : state === 'gone' ? 'The file is gone. Your open text is still here.' : 'This file has changed elsewhere. Your unsaved text is still here. Save to choose which version to keep.')),
      state !== 'loaded' && path.toLowerCase().endsWith('.md') && !client.lookOnly && createElement('button', { type: 'button', 'data-el': 'design.docs.version-keep', onClick: () => action(state === 'gone' ? 'restore' : 'keep') }, t(state === 'gone' ? 'Save' : 'Save my copy')),
      state === 'changed' && path.toLowerCase().endsWith('.md') && createElement('button', { type: 'button', 'data-el': 'design.docs.version-other', onClick: () => { action('other'); setNotices((now) => { const next = { ...now }; delete next[path]; return next; }); } }, t('Take the other one')));
  };
  return { client: wrapped, onDirty, notice };
}
