'use client';

// One Markdown file while it is open: read, kept, and never written over what somebody else changed.
// Obsidian notes and the documents of Design bring their own way to read and write; everything else is the same.
import { useCallback, useEffect, useRef, useState } from 'react';

export type FileRead = { readonly ok: true; readonly text: string; readonly version?: string | number; /** Only the first part came: it must not be written back. */ readonly cut?: boolean } | { readonly ok: false; readonly reason: string };
export type FileWrite = { readonly ok: true; readonly version?: string | number; readonly text?: string } | { readonly ok: false; readonly reason: string };
export interface MarkdownFilePort {
  readonly read: () => Promise<FileRead>;
  /** `version` = what the person opened. Without one the text replaces whatever is there now. Refused with `changed` when the file is another one. */
  readonly write: (text: string, version?: string | number) => Promise<FileWrite>;
  /** Text typed and not saved, kept for the next time. */
  readonly draft?: { read(): { text: string; version: string } | null; keep(text: string, version: string): boolean; drop(): void };
}
export type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error';
export type Opened = { readonly state: 'loading' } | { readonly state: 'ready'; readonly text: string; readonly round: number; readonly cut?: boolean } | { readonly state: 'refused'; readonly reason: string } | { readonly state: 'failed'; readonly raw: string };

export function useMarkdownFile(port: MarkdownFilePort, { autosave, onDirty }: { autosave?: number; onDirty?: (dirty: boolean) => void } = {}) {
  const [opened, setOpened] = useState<Opened>({ state: 'loading' });
  const [save, setSave] = useState<SaveState>('clean');
  const [problem, setProblem] = useState<string | null>(null);
  const disk = useRef<{ text: string; version?: string | number; cut?: boolean }>({ text: '' });
  /** The text as it stands now; the editor puts its own reader here. */
  const now = useRef<(() => string) | null>(null);
  const edits = useRef(0), rounds = useRef(0), saving = useRef(false), changed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), keeper = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useCallback(() => now.current?.() ?? disk.current.text, []);

  const keep = useCallback(() => {
    if (keeper.current) clearTimeout(keeper.current);
    keeper.current = null;
    if (!port.draft || !changed.current) return;
    const text = current();
    if (text === disk.current.text) { port.draft.drop(); changed.current = false; setSave('clean'); onDirty?.(false); }
    else if (!port.draft.keep(text, String(disk.current.version ?? ''))) setProblem('not-kept');
  }, [port, current, onDirty]);

  const load = useCallback((fresh: boolean) => {
    let live = true;
    void port.read().then((seen) => {
      if (!live) return;
      const mine = fresh ? null : port.draft?.read() ?? null;
      if (fresh) port.draft?.drop();
      if (!seen.ok && !mine) { setOpened({ state: 'refused', reason: seen.reason }); return; }
      const other = mine && (!seen.ok || mine.text !== seen.text) ? mine : null;
      if (mine && !other) port.draft?.drop();
      disk.current = seen.ok ? { text: seen.text, version: other ? other.version : seen.version, cut: seen.cut } : { text: '', version: other!.version };
      now.current = null; changed.current = !!other;
      setProblem(!seen.ok ? seen.reason : null);
      setSave(other ? (seen.ok && String(seen.version) !== other.version ? 'conflict' : 'dirty') : 'clean');
      onDirty?.(!!other);
      setOpened({ state: 'ready', text: other ? other.text : disk.current.text, round: ++rounds.current, ...(seen.ok && seen.cut ? { cut: true } : {}) });
    }).catch((error: unknown) => { if (live) setOpened({ state: 'failed', raw: error instanceof Error ? error.message : String(error) }); });
    return () => { live = false; };
  }, [port, onDirty]);
  useEffect(() => { setOpened({ state: 'loading' }); return load(false); }, [load]);

  /** True: everything typed is in the file. */
  const store = useCallback(async (force = false): Promise<boolean> => {
    if (saving.current || disk.current.cut) return false;
    if (timer.current) clearTimeout(timer.current);
    const text = current(), at = edits.current;
    saving.current = true; setSave('saving'); setProblem(null);
    try {
      const answer = await port.write(text, force ? undefined : disk.current.version);
      if (!answer.ok) { setSave(answer.reason === 'changed' ? 'conflict' : 'error'); if (answer.reason !== 'changed') setProblem(answer.reason); return false; }
      disk.current = { text: answer.text ?? text, version: answer.version ?? disk.current.version };
      // Words typed while the file was being written are still not saved.
      const more = edits.current !== at;
      if (!more && answer.text !== undefined && answer.text !== text) {
        now.current = null;
        setOpened({ state: 'ready', text: answer.text, round: ++rounds.current });
      }
      changed.current = more;
      if (more) { keep(); if (autosave) timer.current = setTimeout(() => { void store(); }, autosave); } else port.draft?.drop();
      setSave(more ? 'dirty' : 'saved'); onDirty?.(more);
      return !more;
    } catch (error) { setSave('error'); setProblem(error instanceof Error ? error.message : String(error)); return false; }
    finally { saving.current = false; }
  }, [port, current, keep, autosave, onDirty]);

  /** Somebody typed. */
  const touched = useCallback(() => {
    edits.current++; changed.current = true;
    setSave((was) => (was === 'conflict' || was === 'saving' ? was : 'dirty')); onDirty?.(true);
    if (autosave) { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => { void store(); }, autosave); }
    if (port.draft) { if (keeper.current) clearTimeout(keeper.current); keeper.current = setTimeout(keep, 400); }
  }, [port, keep, store, autosave, onDirty]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    window.addEventListener('pagehide', keep);
    return () => { window.removeEventListener('pagehide', keep); };
  }, [keep]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return { opened, save, problem, dirty: save !== 'clean' && save !== 'saved', store, settled: useCallback(async () => !changed.current || store(), [store]), touched, now, keep, again: useCallback(() => { load(false); }, [load]), takeOther: useCallback(() => { load(true); }, [load]) };
}
