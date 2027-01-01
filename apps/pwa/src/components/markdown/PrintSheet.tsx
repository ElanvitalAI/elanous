'use client';

// The whole document as a finished page for the printer (or a PDF). The editor itself holds only what is on the screen.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { DESKTOP_UTILITIES } from '@/lib/desktop-utilities';
import { noteBodyForView } from '@/lib/note-view';
import { MarkdownView, type MarkdownPorts } from './MarkdownView';

const ONLY_THIS = `@media screen { [data-md-print] { position: fixed; left: -10000px; top: 0; width: 720px; } }
@media print { body > *:not([data-md-print]) { display: none !important; } html, body { height: auto !important; overflow: visible !important; background: #fff !important; }
[data-md-print] { color: #000; } [data-md-print] pre { white-space: pre-wrap; } [data-md-print] tr, [data-md-print] img, [data-md-print] [data-elanous-mermaid], [data-md-print] pre { break-inside: avoid; } [data-md-print] :is(h1, h2, h3) { break-after: avoid; } }`;
const LONGEST_WAIT = 8000; // not-policy: how long a print waits for a picture that never comes

export function PrintSheet({ text, imageSrc, onDone }: { text: string; imageSrc?: MarkdownPorts['imageSrc']; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null), done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const started = Date.now(), end = () => done.current();
    let turn: ReturnType<typeof setTimeout>;
    const look = () => {
      const unfinished = box.current?.querySelector('[data-elanous-mermaid="loading"], [data-md-waiting]') || [...(box.current?.querySelectorAll('img') ?? [])].some((one) => !one.complete);
      if (unfinished && Date.now() - started < LONGEST_WAIT) { turn = setTimeout(look, 150); return; } // wait-reason: diagrams and pictures draw themselves and say nothing when they are done
      window.print();
    };
    window.addEventListener('afterprint', end);
    turn = setTimeout(look, 300); // wait-reason: the pictures of the folder are asked for in the first pass
    return () => { clearTimeout(turn); window.removeEventListener('afterprint', end); };
  }, []);
  return createPortal(<div ref={box} data-md-print=""><style>{ONLY_THIS}</style><MarkdownView markdown={noteBodyForView(text, [...DESKTOP_UTILITIES.notes.assetExtensions, 'excalidraw'])} imageSrc={imageSrc} /></div>, document.body);
}
