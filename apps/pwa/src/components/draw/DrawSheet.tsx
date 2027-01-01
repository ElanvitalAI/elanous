'use client';

// DRAW-INTO-THE-CHAT (Telegram 1779 · 1780) — a large sheet over the chat to sketch an idea by hand, or to mark a picture. The conversation under it
// stays as it is. «Attach» gives the picture back; nothing is sent. The shapes lie inside the PNG, so the sketch can be opened again.
import '@excalidraw/excalidraw/index.css';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { Hand } from 'lucide-react';
import { toast } from 'sonner';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { create, write } from '@/lib/design/design-docs-client';
import { library, type Lib } from '@/lib/design/excalidraw-package';
import { useFingerFirst } from '@/lib/draw/finger-first';
import { usePageDark } from '@/lib/draw/page-dark';
import type { DrawAsk } from '@/lib/draw/open-drawing';
import { drawingFile, keepNow, markOf, sketchPath, startOf, type Start } from '@/lib/draw/sheet-scene';
import { together } from '@/lib/draw/together-door';
import { useKorean, useWords } from '@/lib/screen-words';
import { TouchTry } from './TouchTry';

const Together = together ? lazy(together) : null;
const NAMES_TRIED = 9; // not-policy: sketches kept within one minute
type Open = { readonly lib: Lib; readonly start: Start };

export function DrawSheet({ ask, onDone }: { ask: DrawAsk; onDone: (file: File | null) => void }) {
  const t = useWords(), korean = useKorean(), daemon = useDaemon(), dark = usePageDark();
  const [open, setOpen] = useState<Open | null>(null), [wrong, setWrong] = useState(''), [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [drawn, setDrawn] = useState(false), [other, setOther] = useState(false), [asking, setAsking] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState('');
  const board = useRef<ExcalidrawImperativeAPI | null>(null), first = useRef(''), touched = useRef(false), kept = useRef<{ path: string; version: string } | null>(null);
  const [trying, setTrying] = useState(false);
  const finger = useFingerFirst(() => board.current, () => { touched.current = true; });

  useEffect(() => {
    let here = true;
    (async () => { const lib = await library(), start = await startOf(lib, ask); if (here) setOpen({ lib, start }); })()
      .catch(() => { if (here) setWrong(ask.on ? 'The picture could not be opened for drawing.' : 'The drawing could not be opened.'); });
    return () => { here = false; };
  }, [ask]);
  useEffect(() => {
    if (!api || !open) return;
    const settled = requestAnimationFrame(() => {
      if (api.getSceneElements().length) api.scrollToContent(undefined, { fitToContent: true });
      api.setActiveTool({ type: 'freedraw' });
      first.current = markOf(api.getSceneElements());
    });
    return () => cancelAnimationFrame(settled);
  }, [api, open]);

  const changed = (elements: readonly { readonly id: string; readonly isDeleted?: boolean }[]): void => {
    if (!open) return;
    setDrawn(elements.some((one) => !one.isDeleted && !open.start.paper.has(one.id)));
    // The package settles its own sizes before the person does anything.
    const by = elements.some((one) => (one as { customData?: { by?: string } }).customData?.by === 'elanous');
    if (!touched.current && !by) { first.current = markOf(elements); return; }
    setOther(markOf(elements) !== first.current);
  };
  const close = (): void => { if (other) setAsking(true); else onDone(null); };
  const escaped = useRef<(event: KeyboardEvent) => void>(() => {});
  escaped.current = (event) => {
    touched.current = true;
    if (event.key !== 'Escape' || event.isComposing) return;
    // The package swallows Esc for its own things: an open menu, a word being written, something picked. Only then it is the package's.
    const now = board.current?.getAppState();
    if (!asking && now && (now.editingTextElement || now.newElement || now.multiElement || now.editingLinearElement || now.croppingElementId || now.openMenu || now.openPopup || now.openDialog || now.contextMenu || Object.keys(now.selectedElementIds).length)) return;
    event.preventDefault(); event.stopPropagation();
    if (asking) setAsking(false); else close();
  };
  // On the document: a button that went away leaves the keys with nobody.
  useEffect(() => {
    const key = (event: KeyboardEvent): void => escaped.current(event);
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, []);
  const attach = async (): Promise<void> => {
    const now = board.current;
    if (!now || !open || busy) return;
    setBusy(true); setNote('');
    try {
      const { file, flat } = await drawingFile(open.lib, { elements: now.getSceneElements(), files: now.getFiles() }, open.start);
      if (flat) toast.info(t('This picture is large: opened again, it opens as a picture only.'));
      onDone(file);
    }
    catch { setNote('The picture is too large for a message. Take some of it away.'); setBusy(false); }
  };
  const keep = async (): Promise<void> => {
    const now = board.current;
    if (!now || !open || busy) return;
    setBusy(true); setNote('');
    const save = async (): Promise<void> => {
      const text = open.lib.serializeAsJSON(now.getSceneElements(), now.getAppState(), now.getFiles(), 'local');
      const at = new Date();
      if (kept.current) {
        const again = await write(daemon.client, kept.current.path, text, kept.current.version);
        if (again.ok) kept.current = { ...kept.current, version: again.version }; else if (again.reason === 'changed' || again.reason === 'gone') kept.current = null; else throw new Error(again.reason);
      }
      for (let turn = 1; !kept.current; turn++) {
        const path = sketchPath(at, turn), made = await create(daemon.client, path, text);
        if (made.ok) kept.current = { path, version: made.version }; else if (made.reason !== 'exists' || turn >= NAMES_TRIED) throw new Error(made.reason);
      }
    };
    try {
      const { mark, more } = await keepNow(() => now.getSceneElements(), save);
      first.current = mark; setOther(more);
      setNote('Kept in Design: {path}');
    } catch { setNote('It could not be kept in Design. The drawing is still here.'); } finally { setBusy(false); }
  };

  const ready = open && api, parts = open?.lib;
  const ways = useMemo(() => ({ canvasActions: { loadScene: false, saveToActiveFile: false, export: false as const, toggleTheme: false, saveAsImage: false } }), []);
  const small = 'h-11 rounded-lg px-3 text-sm font-medium hover:bg-accent disabled:opacity-50';
  return (
    <div data-elanous-draw-sheet className="fixed inset-0 z-50 flex bg-foreground/20 sm:p-4">
      <div role="dialog" aria-modal="true" aria-label={t('Draw')} className={`${finger.className} elanous-draw-sheet flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground sm:rounded-2xl sm:border sm:border-border sm:shadow-lg`}
        onKeyDown={(event) => event.stopPropagation()}>
        <div className="relative min-h-0 flex-1" {...finger.on}>
          {!parts && <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground" role="status">{t(wrong || 'Opening the drawing…')}</div>}
          {parts && <parts.Excalidraw initialData={open.start.scene} excalidrawAPI={(one) => { board.current = one; setApi(one); }} onChange={changed} autoFocus
            langCode={korean ? 'ko-KR' : 'en'} theme={dark ? 'dark' : 'light'} aiEnabled={false} validateEmbeddable={() => false} onLinkOpen={(_one, event) => event.preventDefault()} UIOptions={ways}>
            <parts.MainMenu><parts.MainMenu.DefaultItems.ClearCanvas /><parts.MainMenu.Item icon={<Hand className="h-4 w-4" aria-hidden />} onSelect={() => setTrying(true)}>{t('Try it with a finger')}</parts.MainMenu.Item></parts.MainMenu>
          </parts.Excalidraw>}
        </div>
        {trying && <TouchTry over={finger.paper} onClose={() => setTrying(false)} />}
        {asking ? (
          <div role="alertdialog" aria-label={t('Throw this drawing away?')} className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-card p-2 pl-4">
            <span className="min-w-0 flex-1 text-sm">{t('Throw this drawing away?')}</span>
            <button type="button" onClick={() => onDone(null)} className={small}>{t('Throw away')}</button>
            <button type="button" autoFocus onClick={() => setAsking(false)} className="h-11 rounded-lg bg-foreground px-4 text-sm font-medium text-background">{t('Go on drawing')}</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 border-t border-border bg-card p-2">
            <button type="button" onClick={close} className={small}>{t('Close')}</button>
            <span role="status" className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{note && t(note, { path: kept.current?.path ?? '' })}</span>
            {Together && <Suspense fallback={null}><Together board={api} /></Suspense>}
            <button type="button" disabled={!ready || !drawn || busy} onClick={() => { void keep(); }} className={small}>{t('Keep in Design')}</button>
            <button type="button" data-elanous-draw-attach disabled={!ready || busy || !(drawn || open.start.kind === 'area')} onClick={() => { void attach(); }}
              className="h-11 rounded-lg bg-foreground px-4 text-sm font-medium text-background disabled:opacity-50">{t('Attach')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
