'use client';

// DESIGN-DOC-CANVAS — what a card of a document shows: the document itself, small. It is read when the card comes into view and again only when
// it changed (lib/design/doc-marks.ts).
import { useEffect, useRef, useState } from 'react';
import { read, type DocsClient } from '@/lib/design/design-docs-client';
import { followDoc } from '@/lib/design/doc-marks';
import { useWords } from '@/lib/screen-words';
import { headingName, preview } from '@/lib/design/map-names';
import { MarkdownText } from '@/components/markdown/MarkdownText';
import { renderMermaidSvg } from '@/components/vault/MermaidDiagram';
import { quietPicture } from '@/lib/design/mermaid-file';

const SHOWN = 700; // not-policy: more letters than a card holds
const FADE = 'linear-gradient(to bottom, #000 calc(100% - 2.4em), transparent)'; // a text cut by the card's edge fades out, not through a line

type Body =
  | { readonly at: 'waiting' }
  | { readonly at: 'text'; readonly text: string }
  | { readonly at: 'markdown'; readonly text: string }
  | { readonly at: 'picture'; readonly src: string }
  | { readonly at: 'name' }
  | { readonly at: 'gone' };

/** Only plain sequence syntax is drawn: directives, HTML, addresses and other diagram types cannot make rendering fetch or execute anything. */
async function drawMermaid(text: string): Promise<string> {
  const lines = text.split(/\r?\n/u);
  if (!/^\s*sequenceDiagram\s*$/u.test(lines.find((line) => line.trim() && !/^\s*%%/u.test(line)) ?? '')
    || /%%\s*\{|^\s*---\s*$|<\s*\/?\s*[a-z!]|\b(?:https?|data|javascript|file):|\/\/|\b(?:click|link|links|actorPopupMenu|create|destroy)\b|\b(?:url|image-set)\s*\(/imu.test(text)) throw new Error('Unsafe diagram');
  const svg = await renderMermaidSvg(`card-${Math.random().toString(36).slice(2)}`, text, 'default', { htmlLabels: false });
  const template = document.createElement('template');
  template.innerHTML = svg;
  quietPicture(template.content);
  const picture = template.content.querySelector('svg');
  if (!picture) throw new Error('No diagram');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(picture.outerHTML)}`;
}

const words = (text: string): string => {
  try {
    const drawing = JSON.parse(text) as { elements?: { text?: unknown; isDeleted?: boolean }[] };
    return (drawing.elements ?? []).flatMap((one) => (!one.isDeleted && typeof one.text === 'string' ? [one.text] : [])).join('\n');
  } catch { return ''; }
};

export function CanvasCard({ client, path, size = 12, onName }: { readonly client: DocsClient; readonly path: string; readonly size?: number; /** Told the document's own first heading. */ readonly onName?: (name: string) => void }) {
  const told = useRef(onName); told.current = onName;
  const t = useWords();
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [body, setBody] = useState<Body>({ at: 'waiting' });

  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const watch = new IntersectionObserver((entries) => { for (const entry of entries) if (entry.target === element) setVisible(entry.isIntersecting); });
    watch.observe(element);
    return () => watch.disconnect();
  }, []);

  /** What is on the card: of which document, and its mark when it was read. */
  const kept = useRef<{ client: DocsClient; path: string; mark: string | undefined } | null>(null);
  useEffect(() => {
    if (!visible) return;
    if (/\.pdf$/iu.test(path)) { setBody({ at: 'name' }); return; }
    let live = true, reading = false;
    const refresh = async () => {
      const got = await read(client, path);
      if (!live) return;
      if (!got.ok || got.text === undefined) { setBody({ at: !got.ok && got.reason === 'gone' ? 'gone' : 'name' }); return; }
      if (got.kind === 'mermaid') {
        const src = await drawMermaid(got.text).catch(() => null);
        if (live) setBody(src ? { at: 'picture', src } : { at: 'text', text: got.text.slice(0, SHOWN) });
      } else {
        const text = got.kind === 'markdown' ? got.text : got.kind === 'excalidraw' || got.kind === 'board' ? words(got.text) : '';
        const name = got.kind === 'markdown' ? headingName(text) : undefined;
        if (name) told.current?.(name);
        if (got.kind === 'markdown') {
          setBody(text.trim() ? { at: 'markdown', text } : { at: 'name' });
        } else {
          const shown = preview(text);
          setBody(shown ? { at: 'text', text: shown.slice(0, SHOWN) } : { at: 'name' });
        }
      }
    };
    // A diagram that could not be drawn stays as its text until the document changes; only a reading without an answer is tried again.
    const stop = followDoc(client, path, (mark) => {
      const last = kept.current?.client === client && kept.current.path === path ? kept.current : null;
      if (reading || (last && (mark === undefined || mark === last.mark))) return;
      reading = true;
      void refresh().then(() => { if (live) kept.current = { client, path, mark }; }, () => { if (live && !last) setBody({ at: 'name' }); })
        .finally(() => { reading = false; });
    });
    return () => { live = false; stop(); };
  }, [client, path, visible]);

  return (
    <div ref={box} className="min-h-0 flex-1 overflow-hidden px-2 pb-2 leading-snug" style={{ fontSize: size, ...(body.at === 'text' || body.at === 'markdown' ? { maskImage: FADE, WebkitMaskImage: FADE } : {}) }}>
      {body.at === 'markdown' && <div className="pointer-events-none break-words"><MarkdownText text={body.text} components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ children }) => <span>{children}</span> }} /></div>}
      {body.at === 'text' && <div className="whitespace-pre-wrap break-words">{body.text.split('\n').map((line, index) =>
        /^#{1,6}\s/u.test(line) ? <p key={index} className="font-semibold">{line.replace(/^#+\s*/u, '')}</p> : <p key={index} className="min-h-2">{line}</p>)}</div>}
      {body.at === 'picture' && <img src={body.src} alt="" draggable={false} className="size-full object-contain" />}
      {body.at === 'gone' && <p className="text-muted-foreground">{t('No file')}</p>}
    </div>
  );
}
