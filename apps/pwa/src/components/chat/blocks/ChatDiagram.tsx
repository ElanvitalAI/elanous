'use client';

// CHAT-MERMAID-DRAWN — a ```mermaid block in an answer is a picture, not code. Drawn by the notes' own renderer, then shown as an image:
// inside an image no script runs, no link opens and nothing loads from the internet, whatever the diagram's text says.
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { renderMermaidSvg } from '@/components/vault/MermaidDiagram';
import { readMermaidThemePreference, selectMermaidTheme } from '@/components/vault/mermaid-theme';
import { useWords } from '@/lib/screen-words';
import { ToScreen } from '../ToScreen';

/** An image has only the computer's own fonts, so the text is measured with the same ones it is drawn with. */
const FONT = '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans CJK KR",system-ui,sans-serif';
/** A schedule otherwise takes the width of the whole window, and its words are too small to read in the chat. */
const GANTT_WIDTH = 820;
/** True while the answer around the diagram is still being written: half a diagram is not an error yet, so it stays code until the end. */
export const AnswerArriving = createContext(false);
/** The person stopped this answer: what was already drawn stays, and nothing more is called still being written. */
export const AnswerStopped = createContext(false);
/** How long this answer has been arriving, in milliseconds. The card uses it to keep changing while the brain is quiet. */
export const AnswerElapsed = createContext(0);

/** A diagram may name a picture to load; the renderer would fetch it while measuring, before it is an image. */
export const asksForOutside = (source: string): boolean => /\bimg["']?\s*:|\burl\s*\(|@import|<\s*(?:img|image|iframe|object|embed)\b|\bsrc\s*=/i.test(source);

export interface DrawnDiagram { readonly svg: string; readonly width: number; readonly height: number; readonly ground: string }

/** The drawing as a file of its own: its real size and a ground are written in, so it is readable wherever it is opened. */
export function diagramFile(svg: string, dark: boolean): DrawnDiagram | null {
  const box = /\bviewBox="\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(svg);
  const open = /<svg\b[^>]*>/.exec(svg)?.[0];
  if (!box || !open || !(Number(box[3]) > 0) || !(Number(box[4]) > 0)) return null;
  const [x, y, w, h] = box.slice(1).map(Number) as [number, number, number, number];
  const pad = 16, width = Math.ceil(w + pad * 2), height = Math.ceil(h + pad * 2), ground = dark ? '#1f2020' : '#ffffff';
  const tag = open.replace(/\s(?:width|height|viewBox)="[^"]*"/g, '').replace(/max-width:[^;"]*;?/, '')
    .replace(/<svg/, `<svg width="${width}" height="${height}" viewBox="${x - pad} ${y - pad} ${width} ${height}"`);
  return { svg: svg.replace(open, () => `${tag}<rect x="${x - pad}" y="${y - pad}" width="${width}" height="${height}" fill="${ground}"/>`), width, height, ground };
}

export const diagramUrl = (svg: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function savePng(drawn: DrawnDiagram): Promise<void> {
  const image = new Image();
  image.src = diagramUrl(drawn.svg);
  await image.decode();
  // Twice the size for a sharp picture, within what a canvas can hold.
  const scale = Math.min(2, 8000 / drawn.width, 8000 / drawn.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(drawn.width * scale);
  canvas.height = Math.round(drawn.height * scale);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('no-png');
  save(blob, 'diagram.png');
}

type Shown = { source: string; drawn: DrawnDiagram } | { source: string; why: 'outside' | 'wrong' } | null;

/** `code`: the block as code. It is what shows until the diagram is drawn, and when it cannot be. */
export function ChatDiagram({ source, code }: { source: string; code: ReactNode }) {
  const t = useWords();
  const id = `chat-diagram-${useId().replace(/[^\w-]/g, '')}`;
  const arriving = useContext(AnswerArriving);
  const [shown, setShown] = useState<Shown>(null);
  const [large, setLarge] = useState(false);
  const [pngFailed, setPngFailed] = useState(false);
  useEffect(() => {
    if (arriving || !source.trim()) return;
    if (asksForOutside(source)) { setShown({ source, why: 'outside' }); return; }
    let left = false;
    const theme = selectMermaidTheme(source, readMermaidThemePreference());
    renderMermaidSvg(`${id}-${Date.now().toString(36)}`, source, theme, { fontFamily: FONT, htmlLabels: false, gantt: { useWidth: GANTT_WIDTH } })
      .then((svg) => { const drawn = diagramFile(svg, theme === 'dark'); if (!left) setShown(drawn ? { source, drawn } : { source, why: 'wrong' }); })
      .catch(() => { if (!left) setShown({ source, why: 'wrong' }); });
    return () => { left = true; };
  }, [arriving, id, source]);
  useEffect(() => {
    if (!large) return;
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') setLarge(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [large]);

  const now = shown?.source === source ? shown : null;
  if (!now || !('drawn' in now)) {
    return <div data-elanous-chat-diagram={now ? now.why : 'waiting'}>{code}
      {now && <p className="not-prose mt-1 text-xs text-muted-foreground">{t(now.why === 'outside' ? 'Not drawn: this diagram asks for a picture from outside.' : 'Not drawn: something in this diagram is written wrong.')}</p>}</div>;
  }
  const { drawn } = now;
  const button = 'shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted';
  const picture = (className: string): ReactNode => <img src={diagramUrl(drawn.svg)} width={drawn.width} height={drawn.height} alt={t('Diagram')} className={className} />;
  return (
    <article data-elanous-chat-diagram="drawn" className="not-prose my-2 w-full overflow-hidden rounded-lg border border-border bg-card text-xs">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <strong className="min-w-24 flex-1 truncate text-[13px]">{t('Diagram')}</strong>
        <button type="button" data-elanous-chat-diagram-large onClick={() => setLarge(true)} className={button}>{t('See it large')}</button>
        <button type="button" data-elanous-chat-diagram-svg onClick={() => save(new Blob([drawn.svg], { type: 'image/svg+xml' }), 'diagram.svg')} className={button}>{t('Save as SVG')}</button>
        <button type="button" data-elanous-chat-diagram-png onClick={() => { setPngFailed(false); savePng(drawn).catch(() => setPngFailed(true)); }} className={button}>{t('Save as PNG')}</button>
      </header>
      <button type="button" aria-label={t('See it large')} onClick={() => setLarge(true)} className="block max-h-[28rem] w-full cursor-zoom-in overflow-auto" style={{ background: drawn.ground }}>
        {picture('mx-auto block h-auto max-w-full')}
      </button>
      <ToScreen src={diagramUrl(drawn.svg)} ground={drawn.ground} className="px-3 py-2" />
      {pngFailed && <p role="status" className="px-3 py-1.5 text-destructive">{t('The PNG could not be made. SVG works.')}</p>}
      <details data-elanous-chat-diagram-code className="border-t border-border px-3 py-1.5"><summary className="cursor-pointer text-muted-foreground">{t('See the code')}</summary>{code}</details>
      {large && typeof document !== 'undefined' && createPortal(
        <div role="dialog" aria-modal="true" aria-label={t('Diagram')} data-elanous-chat-diagram-full className="fixed inset-0 z-50 flex flex-col bg-background">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs"><strong className="min-w-0 flex-1 truncate text-sm">{t('Diagram')}</strong>
            <button type="button" autoFocus data-elanous-chat-diagram-close onClick={() => setLarge(false)} className={button}>{t('Close')}</button></div>
          <div className="flex min-h-0 flex-1 overflow-auto p-4" style={{ background: drawn.ground }}>{picture(`m-auto block h-auto max-w-none ${drawn.width > drawn.height ? 'min-w-[min(100%,75rem)]' : ''}`)}</div>
        </div>, document.body)}
    </article>
  );
}
