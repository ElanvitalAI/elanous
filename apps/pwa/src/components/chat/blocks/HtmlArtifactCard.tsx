'use client';

// DESKTOP-HTML-ARTIFACT-WIDGET (대표 12-08 22:0x · 22:1x «make an HTML widget in the chat») — an HTML report an agent made,
// shown in the chat: a live preview in a sandboxed frame, «Open beside chat» and «Full screen». One frame at a time.
// Combines INLINE-RENDER (W2-W7: light/dark color-scheme, height reporter capped at window share, desktop side-browser cover/return,
// daemon snapshot fallback) with BESIDE-SAME-IFRAME (one persistent HTMLIFrameElement across card ↔ panel ↔ full ↔ browser,
// srcdoc same-origin JSON CORS detector fallback, and frame-probe fallback for CORS-refused web pages).
// Pure rules = lib/html-artifact.ts · lib/html-inline-render.ts · lib/html-widget-fallback.ts.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { debugLog } from '@/lib/debug';
import { browserWidgetLine } from '@/lib/browser-activity';
import { HTML_PREVIEW_SANDBOX, besideTarget, htmlFrameSrc, htmlName } from '@/lib/html-artifact';
import { clampHeight, frameSize, heightFromMessage, parseHtmlWidgetPolicy, srcdocWithReporter, type HtmlReader } from '@/lib/html-inline-render';
import {
  isSrcdocCorsFallbackEvent,
  resolveHtmlFallbackPlan,
  resolveSrcdocCorsFallback,
  snapshotPathForArtifact,
  type FallbackRenderPlan,
  type FrameProbePort,
} from '@/lib/html-widget-fallback';
import htmlWidgetPolicyPack from '../../../../../../graphs/policies/desktop-html-widget.yaml';
import { useIsDesktopApp } from '../use-stage-link';
import { useSideBrowserOpen } from '../use-side-browser-open';

const POLICY = parseHtmlWidgetPolicy(htmlWidgetPolicyPack);
const FRAME_SCHEME: CSSProperties = { colorScheme: 'light dark' };

/** card = inline · panel = the app's side panel · browser = the desktop side browser / a new tab · full = full screen. */
type Where = 'card' | 'panel' | 'browser' | 'full';

const CARD_FRAME_CLASS = 'block w-full';
const LAYER_FRAME_CLASS = 'block min-h-0 w-full flex-1 border-t border-border';
const FULL_FRAME_CLASS = 'block min-h-0 w-full flex-1';

export interface HtmlArtifactCardProps {
  readonly href: string;
  readonly title?: string;
  readonly read?: HtmlReader;
  readonly canFrame?: FrameProbePort;
  readonly preferSnapshotOnCors?: boolean;
}

function SsrFallbackFrame({
  render,
  name,
  className,
  style,
}: {
  render: FallbackRenderPlan;
  name: string;
  className: string;
  style?: CSSProperties;
}) {
  if (render.kind === 'srcdoc') {
    return (
      <iframe
        data-elanous-html-preview=""
        title={`Preview of ${name}`}
        srcDoc={render.srcdoc}
        sandbox={HTML_PREVIEW_SANDBOX}
        loading="lazy"
        className={className}
        style={{ ...FRAME_SCHEME, ...style }}
      />
    );
  }
  if (render.kind === 'frame') {
    return (
      <iframe
        data-elanous-html-preview=""
        title={`Preview of ${name}`}
        src={render.src}
        sandbox={HTML_PREVIEW_SANDBOX}
        loading="lazy"
        className={className}
        style={{ ...FRAME_SCHEME, ...style }}
      />
    );
  }
  return null;
}

function applyFrameInlineStyle(frame: HTMLIFrameElement, style: CSSProperties | undefined): void {
  frame.style.colorScheme = 'light dark';
  frame.style.height = typeof style?.height === 'string' ? style.height : '';
  frame.style.maxHeight = typeof style?.maxHeight === 'string' ? style.maxHeight : '';
}

// Chromium preserves the sandboxed browsing context only when both hosts stay connected.
function moveLiveFrame(host: HTMLElement, frame: HTMLIFrameElement): boolean {
  if (!frame.isConnected || !host.isConnected || !('moveBefore' in host) || typeof host.moveBefore !== 'function') return false;
  host.moveBefore(frame, null);
  return true;
}

export function HtmlArtifactCard({ href, title, read, canFrame, preferSnapshotOnCors }: HtmlArtifactCardProps) {
  const desktop = useIsDesktopApp();
  const sideOpen = useSideBrowserOpen();
  const [where, setWhere] = useState<Where>('card');
  const [height, setHeight] = useState<number>(POLICY.defaultHeightPx);
  const exitRef = useRef<HTMLButtonElement | null>(null);
  const tokenRef = useRef<string>(`h${Math.random().toString(36).slice(2, 12)}`);
  const sawSideOpen = useRef(false);
  const src = htmlFrameSrc(href);
  const name = htmlName(href, title);

  const [render, setRender] = useState<FallbackRenderPlan | null>(() => {
    if (!src) return { kind: 'unavailable', reason: 'Invalid address' };
    if (!read && !canFrame) return { kind: 'frame', src };
    return null;
  });

  // Persistent single iframe DOM node + offscreen parking container when moving between card/panel/full/browser.
  const frameElRef = useRef<HTMLIFrameElement | null>(null);
  const parkedHostRef = useRef<HTMLDivElement | null>(null);
  const cardSlotRef = useRef<HTMLDivElement | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const lastFrameModeRef = useRef<string>('');
  const savedScrollRef = useRef<{ top: number; left: number }>({ top: 0, left: 0 });

  // Reset synchronously when href changes; resolve async srcdoc/CORS plan when a read or frame probe seam is present.
  useEffect(() => {
    if (!src) {
      setRender({ kind: 'unavailable', reason: 'Invalid address' });
      return;
    }
    setHeight(POLICY.defaultHeightPx);
    if (!read && !canFrame) {
      setRender({ kind: 'frame', src });
      return;
    }
    let alive = true;
    setRender(null);
    const origin = typeof window === 'undefined' ? '' : window.location.origin;
    void resolveHtmlFallbackPlan({
      href,
      frameSrc: src,
      origin,
      token: tokenRef.current,
      read,
      canFrame,
      timeoutMs: POLICY.fetchTimeoutMs,
    }).then((plan) => {
      if (!alive) return;
      debugLog('desktop.html-widget', { render: plan.kind, ...('reason' in plan && plan.reason ? { reason: plan.reason } : {}) });
      if (plan.kind === 'srcdoc') {
        const reported = srcdocWithReporter(plan.srcdoc, { base: plan.src, token: tokenRef.current });
        setRender({ ...plan, srcdoc: reported });
        return;
      }
      setRender(plan);
    });
    return () => { alive = false; };
  }, [href, src, read, canFrame]);

  // Listen to height reporter + srcdoc same-origin JSON CORS fallback messages from our own iframe.
  useEffect(() => {
    if (typeof window === 'undefined' || render?.kind !== 'srcdoc' || !src) return;
    const origin = window.location.origin;
    const onMessage = (e: MessageEvent) => {
      const own = frameElRef.current?.contentWindow;
      if (own && e.source && e.source !== own) return;
      const h = heightFromMessage(e.data, tokenRef.current);
      if (h !== null) setHeight(clampHeight(h, POLICY));
      const corsEvent = isSrcdocCorsFallbackEvent(e.data, tokenRef.current);
      if (!corsEvent) return;
      const next = resolveSrcdocCorsFallback(href, origin, src, preferSnapshotOnCors);
      debugLog('desktop.html-widget', { action: 'srcdoc-cors-fallback', next: next.kind, reason: corsEvent.reason });
      setRender(next);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [render, href, src, preferSnapshotOnCors]);

  // W4 — when the side browser closes, return the preview back into the card.
  useEffect(() => {
    if (where !== 'browser' || !desktop) { sawSideOpen.current = false; return; }
    if (sideOpen) { sawSideOpen.current = true; return; }
    if (sawSideOpen.current) {
      sawSideOpen.current = false;
      debugLog('desktop.html-widget', { action: 'side-browser-closed' });
      setWhere('card');
    }
  }, [where, sideOpen, desktop]);

  // Never keep a blank full-screen layer if the snapshot fails while fullscreen.
  useEffect(() => {
    if (where === 'full' && render?.kind === 'unavailable') setWhere('card');
  }, [where, render]);

  // Full screen: focus starts on «Exit full screen» (Esc works from there); Esc anywhere in the app page leaves it.
  useEffect(() => {
    if (where !== 'full' || typeof document === 'undefined') return;
    exitRef.current?.focus();
    if (desktop) console.log(browserWidgetLine('cover'));
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setWhere('card'); };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (desktop) console.log(browserWidgetLine('uncover'));
    };
  }, [where, desktop]);

  const usesIframe = render?.kind === 'frame' || render?.kind === 'srcdoc';
  const size = frameSize(height, POLICY);
  const inlineStyle: CSSProperties = render?.kind === 'srcdoc' ? size : { maxHeight: size.maxHeight };

  // Keep one persistent HTMLIFrameElement alive across card ↔ panel ↔ full ↔ browser so scroll and input state survive.
  const useIsoLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;
  useIsoLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    if (!usesIframe || !render || (render.kind !== 'frame' && render.kind !== 'srcdoc')) {
      if (frameElRef.current && parkedHostRef.current && frameElRef.current.parentNode !== parkedHostRef.current) {
        parkedHostRef.current.appendChild(frameElRef.current);
      }
      return;
    }

    let frame = frameElRef.current;
    if (!frame) {
      frame = document.createElement('iframe');
      frame.setAttribute('data-elanous-html-preview', '');
      frame.setAttribute('loading', 'lazy');
      frameElRef.current = frame;
    }
    frame.title = `Preview of ${name}`;
    frame.setAttribute('sandbox', HTML_PREVIEW_SANDBOX);
    frame.className = where === 'card' ? CARD_FRAME_CLASS : where === 'panel' ? LAYER_FRAME_CLASS : FULL_FRAME_CLASS;
    applyFrameInlineStyle(frame, where === 'card' ? inlineStyle : undefined);

    const desiredKey = render.kind === 'srcdoc' ? `srcdoc:${render.srcdoc}` : `frame:${render.src}`;
    if (lastFrameModeRef.current !== desiredKey) {
      lastFrameModeRef.current = desiredKey;
      if (render.kind === 'srcdoc') {
        frame.removeAttribute('src');
        frame.srcdoc = render.srcdoc;
        frame.setAttribute('srcdoc', render.srcdoc);
      } else {
        frame.removeAttribute('srcdoc');
        frame.src = render.src;
        frame.setAttribute('src', render.src);
      }
    }

    // E2: if a frame-refusing page signals an error, show snapshot or explicit notice.
    const onFrameError = () => {
      const origin = typeof window === 'undefined' ? '' : window.location.origin;
      const snap = snapshotPathForArtifact(href, origin);
      setRender(snap
        ? { kind: 'snapshot', src: render.src, snapshotSrc: snap, reason: 'frame-load-error' }
        : { kind: 'unavailable', src: render.src, reason: 'This page cannot be embedded inline (framing refused). Use Open beside chat.' });
    };
    frame.addEventListener('error', onFrameError);

    const slot = where === 'card' ? cardSlotRef.current : slotRef.current;
    if (slot && frame.parentNode !== slot && !moveLiveFrame(slot, frame)) {
      slot.appendChild(frame);
      if (savedScrollRef.current.top || savedScrollRef.current.left) {
        frame.scrollTop = savedScrollRef.current.top;
        frame.scrollLeft = savedScrollRef.current.left;
        try {
          const cw = frame.contentWindow as (Window & { _virtualConsole?: unknown }) | null;
          if (cw && typeof cw.scrollTo === 'function' && !cw._virtualConsole) {
            cw.scrollTo(savedScrollRef.current.left, savedScrollRef.current.top);
          }
        } catch { /* opaque origin */ }
      }
    }

    return () => {
      frame.removeEventListener('error', onFrameError);
    };
  }, [where, usesIframe, render, name, href, height]);

  // Clean up detached frame on card unmount only.
  useEffect(() => () => {
    frameElRef.current?.remove();
    frameElRef.current = null;
    parkedHostRef.current = null;
  }, []);

  if (!src) return null;

  const captureScroll = () => {
    const frame = frameElRef.current;
    if (!frame) return;
    let top = frame.scrollTop || 0;
    let left = frame.scrollLeft || 0;
    try {
      const win = frame.contentWindow;
      if (win) {
        top = win.scrollY || win.document?.documentElement?.scrollTop || top;
        left = win.scrollX || win.document?.documentElement?.scrollLeft || left;
      }
    } catch { /* opaque origin */ }
    savedScrollRef.current = { top, left };
  };

  const moveWhere = (next: Where) => {
    // Return before React removes the panel portal. A detached iframe has already lost its document.
    const frame = frameElRef.current;
    const card = cardSlotRef.current;
    if (!(where === 'panel' && next === 'card' && frame && card && moveLiveFrame(card, frame))) {
      captureScroll();
    }
    setWhere(next);
  };

  const beside = () => {
    const origin = typeof window === 'undefined' ? '' : window.location.origin;
    const target = besideTarget(src, { desktop, origin });
    debugLog('desktop.html-widget', { action: 'beside', target: target.kind, desktop });
    if (target.kind === 'side-panel') { moveWhere('panel'); return; }
    if (typeof window !== 'undefined') window.open(target.url, '_blank', 'noopener');
    moveWhere('browser');
  };
  const full = () => { debugLog('desktop.html-widget', { action: 'fullscreen' }); moveWhere('full'); };
  const snapshotFailed = () => {
    debugLog('desktop.html-widget', { render: 'unavailable', reason: 'snapshot failed' });
    setRender({ kind: 'unavailable', src, reason: 'Snapshot unavailable; use Open beside chat.' });
  };

  const ssrOnly = typeof document === 'undefined';
  const activeFrameClass = where === 'card' ? CARD_FRAME_CLASS : where === 'panel' ? LAYER_FRAME_CLASS : FULL_FRAME_CLASS;
  const drawn = Boolean(render && render.kind !== 'unavailable');
  const lifted = where === 'panel' || where === 'full';
  const fallback = Boolean(render && render.kind !== 'srcdoc' && !(render.kind === 'frame' && !read && !canFrame));

  return (
    <article
      data-elanous-html-card=""
      data-where={where}
      data-render={render?.kind ?? 'loading'}
      {...(render?.kind === 'srcdoc' ? { 'data-height': String(height) } : {})}
      className="my-2 w-full max-w-none self-stretch overflow-hidden rounded-lg border border-border bg-card text-xs not-prose"
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span aria-hidden className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground">HTML</span>
        <strong data-elanous-html-name="" className="min-w-0 flex-1 truncate text-[13px] text-foreground">{name}</strong>
        <button type="button" data-elanous-html-beside="" onClick={beside} title="Open the report beside the chat"
          className="shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Open beside chat</button>
        <button type="button" data-elanous-html-fullscreen="" onClick={full} disabled={!drawn}
          title={drawn ? 'Show the report full screen' : 'Nothing to show full screen yet'}
          className="shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50">Full screen</button>
      </header>
      {where === 'card' && !render && (
        <div data-elanous-html-loading="" className="flex items-center justify-center bg-muted/30 text-muted-foreground" style={{ height: `${POLICY.maxViewportPct / 2}vh` }}>Loading the report…</div>
      )}
      {lifted && drawn && <div key="report-placeholder" aria-hidden data-elanous-html-placeholder="" style={inlineStyle} className="bg-muted/20" />}
      {(where === 'card' || where === 'panel') && render && usesIframe && (
        ssrOnly
          ? <SsrFallbackFrame render={render} name={name} className={CARD_FRAME_CLASS} style={inlineStyle} />
          : <div key="slot-card" data-elanous-html-layer="card" data-elanous-html-slot="card" hidden={where !== 'card'} ref={cardSlotRef} className="w-full" />
      )}
      {where === 'card' && render?.kind === 'snapshot' && (
        <div data-elanous-html-snapshot="" className="w-full overflow-auto" style={inlineStyle}>
          <img src={render.snapshotSrc} alt={`Snapshot of ${name}`} className="block w-full" onError={snapshotFailed} />
        </div>
      )}
      {where === 'card' && fallback && render && (
        <div data-elanous-html-fallback="" className="flex items-center justify-between gap-2 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
          <span>
            {render.kind === 'snapshot'
              ? 'Showing a snapshot of the report.'
              : render.kind === 'unavailable' && render.reason.includes('framing refused')
                ? render.reason
                : 'The report could not be shown here.'}
          </span>
          <button type="button" data-elanous-html-detail="" onClick={beside} className="shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Open beside chat for detail</button>
        </div>
      )}
      {where !== 'card' && (
        <div data-elanous-html-in-panel="" className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-muted-foreground">
          <span>{where === 'panel' ? 'Open beside the chat.' : where === 'browser' ? (desktop ? 'Open in the side browser.' : 'Open in a new tab.') : 'Open full screen.'}</span>
          <button type="button" data-elanous-html-back="" onClick={() => moveWhere('card')} className="underline underline-offset-2">Show here</button>
        </div>
      )}
      {where === 'browser' && render && usesIframe && (
        <div key="slot-browser" data-elanous-html-layer="browser" hidden aria-hidden ref={slotRef} className="hidden" />
      )}
      {where === 'panel' && typeof document !== 'undefined' && createPortal(
        <aside data-elanous-html-panel="" role="complementary" aria-label={name}
          className="fixed inset-y-0 right-0 z-40 flex w-[min(48rem,55vw)] min-w-[20rem] flex-col border-l border-border bg-background shadow-lg">
          <div className="flex items-center gap-2 px-4 pt-3 pb-2 text-xs">
            <strong className="min-w-0 flex-1 truncate text-sm">{name}</strong>
            <button type="button" data-elanous-html-panel-back="" onClick={() => moveWhere('card')}
              className="shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Back to the chat</button>
          </div>
          {render && usesIframe
            ? <div key="slot-panel" data-elanous-html-slot="panel" ref={slotRef} className="flex min-h-0 flex-1" />
            : render?.kind === 'snapshot'
              ? <div data-elanous-html-snapshot="" className="min-h-0 flex-1 overflow-auto">
                  <img src={render.snapshotSrc} alt={`Snapshot of ${name}`} className="block w-full" onError={snapshotFailed} />
                </div>
              : <div data-elanous-html-fallback="" className={activeFrameClass + ' p-4 text-muted-foreground'}>{render?.kind === 'unavailable' ? render.reason : ''}</div>}
        </aside>,
        document.body,
      )}
      {where === 'full' && typeof document !== 'undefined' && createPortal(
        <div data-elanous-html-full="" role="dialog" aria-modal="true" aria-label={name} className="fixed inset-0 z-[100] flex flex-col bg-background">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs">
            <strong className="min-w-0 flex-1 truncate text-sm">{name}</strong>
            <span className="text-muted-foreground">Esc</span>
            <button type="button" ref={exitRef} data-elanous-html-exit="" onClick={() => moveWhere('card')}
              className="rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">Exit full screen</button>
          </div>
          {render && usesIframe
            ? <div key="slot-full" data-elanous-html-slot="full" ref={slotRef} className="flex min-h-0 flex-1" />
            : render?.kind === 'snapshot'
              ? <div data-elanous-html-snapshot="" className="min-h-0 flex-1 overflow-auto">
                  <img src={render.snapshotSrc} alt={`Snapshot of ${name}`} className="block w-full" onError={snapshotFailed} />
                </div>
              : <div data-elanous-html-fallback="" className={activeFrameClass + ' p-4 text-muted-foreground'}>{render?.kind === 'unavailable' ? render.reason : ''}</div>}
        </div>,
        document.body,
      )}
    </article>
  );
}
