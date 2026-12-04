'use client';

// DESKTOP-NOTE-MARKDOWN-PREVIEW (0.4.5 P0 · 대표 12-04 17:41) — /app/note-view/?folder=<abs>&path=<rel>[&embed=desktop]:
// one Markdown note of a local folder, rendered read-only with the vault renderer (components/vault/NoteView). The
// desktop's Files pane embeds it for .md / .markdown previews (apps/desktop/src/files-pane.html · its «Raw» button shows
// the text as written). Embedded, the page tells its host when it rendered (or why not) and which [[link]] was clicked
// (lib/note-view.ts NOTE_VIEW_MESSAGE); on its own, a [[link]] opens the linked note here. Product text is English.
// ⛔ Nothing reads `window` during render (static export · hydration).

import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { NoteView } from '@/components/vault/NoteView';
import { NOTE_VIEW_MESSAGE, noteReadUrl, noteViewTarget, type NoteViewMessage } from '@/lib/note-view';

type Loaded = { folder: string; path: string; text: string } | { error: string } | null;

function tellHost(message: NoteViewMessage): void {
  try { if (window.parent !== window) window.parent.postMessage(message, '*'); } catch { /* no host */ }
}

export default function NoteViewPage(): React.ReactNode {
  const { client } = useDaemon();
  const [target, setTarget] = useState<{ folder: string; path: string } | null>(null);
  const [loaded, setLoaded] = useState<Loaded>(null);

  useEffect(() => {
    const read = () => setTarget(noteViewTarget(window.location.search));
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    setLoaded(null);
    void client.fetchJson<{ path: string; text: string }>(noteReadUrl(target.folder, target.path))
      .then((note) => { if (alive) setLoaded({ folder: target.folder, path: note.path, text: note.text }); })
      .catch((error: unknown) => {
        if (!alive) return;
        const message = error instanceof Error ? error.message : String(error);
        setLoaded({ error: message });
        tellHost({ type: NOTE_VIEW_MESSAGE, state: 'error', path: target.path, message });
      });
    return () => { alive = false; };
  }, [client, target]);

  // Rendered: say so once the note is in the page (the host keeps its raw text until then). A timer, not a frame
  // callback — the host keeps this frame out of sight until it hears back, and hidden frames may get no frames.
  useEffect(() => {
    if (!loaded || !('text' in loaded)) return;
    const timer = setTimeout(() => tellHost({ type: NOTE_VIEW_MESSAGE, state: 'rendered', path: loaded.path }), 0);
    return () => clearTimeout(timer);
  }, [loaded]);

  const onOpenNote = useCallback((path: string) => {
    if (window.parent !== window) { tellHost({ type: NOTE_VIEW_MESSAGE, state: 'open', path }); return; }
    const params = new URLSearchParams(window.location.search);
    params.set('path', path);
    window.history.pushState(null, '', `${window.location.pathname}?${params.toString()}`);
    setTarget(noteViewTarget(params.toString()));
  }, []);

  if (!target) return <p className="p-4 text-sm text-muted-foreground">Open a note from a folder to see it here.</p>;
  if (!loaded) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
  if ('error' in loaded) return <p role="alert" className="p-4 text-sm text-muted-foreground">Could not open {target.path} ({loaded.error}).</p>;
  return <NoteView folder={loaded.folder} path={loaded.path} text={loaded.text} onOpenNote={onOpenNote} />;
}
