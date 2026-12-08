'use client';

// DESKTOP-HTML-ARTIFACT-WIDGET (대표 12-08 22:0x · 22:1x «make an HTML widget in the chat») — an HTML report an agent made,
// shown in the chat: a live preview in a sandboxed frame, «Open beside chat» and «Full screen». One frame at a time — while
// the report is beside the chat or full screen, the card keeps a one-line stub (no second copy running its scripts).
// Pure rules (what may load · the sandbox · where «beside» goes) = lib/html-artifact.ts.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { debugLog } from '@/lib/debug';
import { HTML_PREVIEW_SANDBOX, besideTarget, htmlFrameSrc, htmlName } from '@/lib/html-artifact';
import { useIsDesktopApp } from '../use-stage-link';

/** card = inline preview · panel = the app's side panel · browser = the desktop side browser / a new tab · full = full screen. */
type Where = 'card' | 'panel' | 'browser' | 'full';

function ReportFrame({ src, name, className }: { src: string; name: string; className: string }) {
  return <iframe data-elanous-html-preview="" title={`Preview of ${name}`} src={src} sandbox={HTML_PREVIEW_SANDBOX}
    loading="lazy" className={className} />;
}

export function HtmlArtifactCard({ href, title }: { href: string; title?: string }) {
  const desktop = useIsDesktopApp();
  const [where, setWhere] = useState<Where>('card');
  const exitRef = useRef<HTMLButtonElement | null>(null);
  const src = htmlFrameSrc(href);
  const name = htmlName(href, title);

  // Full screen: focus starts on «Exit full screen» (Esc works from there); Esc anywhere in the app page leaves it. A key
  // pressed inside the sandboxed report never reaches this page (another origin), so the Exit button stays on screen above
  // the report — the one way back that works wherever the focus is.
  useEffect(() => {
    if (where !== 'full' || typeof document === 'undefined') return;
    exitRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setWhere('card'); };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [where]);

  if (!src) return null;

  const beside = () => {
    const origin = typeof window === 'undefined' ? '' : window.location.origin;
    const target = besideTarget(src, { desktop, origin });
    debugLog('desktop.html-widget', { action: 'beside', target: target.kind, desktop });
    if (target.kind === 'side-panel') { setWhere('panel'); return; }
    // The desktop's window-open handler takes elanous://open-in-browser into its built-in side browser. The page now lives
    // there: the card steps down to its stub (no second copy running its scripts).
    if (typeof window !== 'undefined') window.open(target.url, '_blank', 'noopener');
    setWhere('browser');
  };
  const full = () => { debugLog('desktop.html-widget', { action: 'fullscreen' }); setWhere('full'); };

  return (
    <article data-elanous-html-card="" data-where={where} className="my-2 w-full overflow-hidden rounded-lg border border-border bg-card text-xs not-prose">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span aria-hidden className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground">HTML</span>
        <strong data-elanous-html-name="" className="min-w-0 flex-1 truncate text-[13px] text-foreground">{name}</strong>
        <button type="button" data-elanous-html-beside="" onClick={beside} title="Open the report beside the chat"
          className="shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Open beside chat</button>
        <button type="button" data-elanous-html-fullscreen="" onClick={full} title="Show the report full screen"
          className="shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Full screen</button>
      </header>
      {where === 'card' && <ReportFrame src={src} name={name} className="block h-[420px] w-full bg-white" />}
      {where !== 'card' && (
        <div data-elanous-html-in-panel="" className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-muted-foreground">
          <span>{where === 'panel' ? 'Open beside the chat.' : where === 'browser' ? (desktop ? 'Open in the side browser.' : 'Open in a new tab.') : 'Open full screen.'}</span>
          <button type="button" data-elanous-html-back="" onClick={() => setWhere('card')} className="underline underline-offset-2">Show here</button>
        </div>
      )}
      {where === 'panel' && typeof document !== 'undefined' && createPortal(
        // Non-modal: no backdrop, no focus trap — the chat stays usable (type, scroll) while the report sits beside it.
        <aside data-elanous-html-panel="" aria-label={name}
          className="fixed inset-y-0 right-0 z-40 flex w-[min(48rem,55vw)] min-w-[20rem] flex-col border-l border-border bg-background shadow-lg">
          <div className="flex items-center gap-2 px-4 pt-3 pb-2 text-xs">
            <strong className="min-w-0 flex-1 truncate text-sm">{name}</strong>
            <button type="button" data-elanous-html-panel-back="" onClick={() => setWhere('card')}
              className="shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Back to the chat</button>
          </div>
          <ReportFrame src={src} name={name} className="block min-h-0 w-full flex-1 border-t border-border bg-white" />
        </aside>,
        document.body,
      )}
      {where === 'full' && typeof document !== 'undefined' && createPortal(
        <div data-elanous-html-full="" role="dialog" aria-modal="true" aria-label={name} className="fixed inset-0 z-[100] flex flex-col bg-background">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs">
            <strong className="min-w-0 flex-1 truncate text-sm">{name}</strong>
            <span className="text-muted-foreground">Esc</span>
            <button type="button" ref={exitRef} data-elanous-html-exit="" onClick={() => setWhere('card')}
              className="rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Exit full screen</button>
          </div>
          <ReportFrame src={src} name={name} className="block min-h-0 w-full flex-1 bg-white" />
        </div>,
        document.body,
      )}
    </article>
  );
}
