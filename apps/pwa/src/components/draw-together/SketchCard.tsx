'use client';

// DRAW-TOGETHER — the answer to «이 구조를 그려 줘». On a computer the sheet opens over the chat and the AI draws in it; on a phone the finished picture is shown here.
// It opens by itself only while that answer is being written, in the window the person looks at; in a talk that is opened again it waits for a press.
import { Paperclip, PencilLine } from 'lucide-react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { AnswerArriving } from '@/components/chat/blocks/ChatDiagram';
import { Button } from '@/components/ui/button';
import { library } from '@/lib/design/excalidraw-package';
import { attachDrawing, canOpenDrawing, DRAWING_NAME, openDrawing } from '@/lib/draw/open-drawing';
import { useWords } from '@/lib/screen-words';
import { askWhereTo } from '@/lib/share-into';
import { applyDrawingOps } from '../../../../../src/design/docs/excalidraw-ops';
import { askSteps, whyNot } from './ask';
import { measure } from './measure';
import { leaveWish, takeWish } from './wish';

const PHONE = '(max-width: 639px)', PICTURE_EDGE = 1600, ROOM = 24; // not-policy: sharp on a phone, with a little paper around it
const opened = new Set<string>();
/** Into the message box on the page. Without one the person picks where it goes. */
const giveToChat = (file: File): void => { if (!attachDrawing(file)) askWhereTo({ items: [{ kind: 'picture', title: file.name, file }] }); };

export function SketchCard({ id, wish }: { readonly id: string; readonly wish: string }) {
  const t = useWords(), { client } = useDaemon(), live = useContext(AnswerArriving);
  const [busy, setBusy] = useState(false), [said, setSaid] = useState(''), [picture, setPicture] = useState<{ readonly file: File; readonly src: string } | null>(null);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.src); }, [picture]);

  const draw = useCallback(async () => {
    if (run.current) return;
    const own = run.current = new AbortController();
    setBusy(true); setSaid('');
    try {
      if (canOpenDrawing() && !window.matchMedia(PHONE).matches) {
        leaveWish(wish);
        const made = await openDrawing({}).finally(takeWish);
        if (made) giveToChat(made.file);
        return;
      }
      const [lib, answer] = await Promise.all([library(), askSteps(client, { elements: [], text: wish }, own.signal)]);
      if (own.signal.aborted) return;
      if (!answer?.ok) { setSaid(t(whyNot(answer))); return; }
      const { elements } = applyDrawingOps([], answer.ops, { measure });
      const blob = await lib.exportToBlob({ elements: elements as never, files: null, mimeType: 'image/png', exportPadding: ROOM, appState: { exportBackground: true, exportEmbedScene: true, viewBackgroundColor: '#ffffff' },
        getDimensions: (width: number, height: number) => { const scale = Math.min(2, PICTURE_EDGE / Math.max(width, height)); return { width: width * scale, height: height * scale, scale }; } });
      if (own.signal.aborted) return;
      setPicture({ file: new File([blob], DRAWING_NAME, { type: 'image/png' }), src: URL.createObjectURL(blob) });
      setSaid(answer.say);
    } catch { if (!own.signal.aborted) setSaid(t(whyNot(null))); } finally { run.current = null; if (!own.signal.aborted) setBusy(false); }
  }, [client, t, wish]);

  useEffect(() => {
    if (!live || opened.has(id) || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    opened.add(id);
    void draw();
  }, [draw, id, live]);

  return (
    <div data-el="draw.sketch" className="my-1 w-full max-w-md overflow-hidden rounded-lg border border-border bg-card p-3 text-left text-foreground">
      {picture && <img data-el="draw.sketch.picture" src={picture.src} alt={said || t('Drawing')} className="mb-2 max-h-80 w-full rounded-md bg-background object-contain" />}
      <div className="flex items-center gap-2">
        <PencilLine aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-muted-foreground" />
        <p aria-live="polite" className="line-clamp-2 min-w-0 flex-1 text-sm">{busy ? t('The AI is drawing. You can draw too.') : said || wish.split('\n', 1)[0]}</p>
        {picture
          ? <Button type="button" size="sm" data-el="draw.sketch.attach" className="max-sm:h-11" onClick={() => giveToChat(picture.file)}><Paperclip aria-hidden className="size-4" />{t('Attach')}</Button>
          : <Button type="button" variant="outline" size="sm" data-el="draw.sketch.draw" className="max-sm:h-11" disabled={busy} onClick={() => void draw()}>{t('Draw it')}</Button>}
      </div>
    </div>
  );
}
