// CHAT-DRAWING — the drawings of one chat: opened from the message box or from a picture in the conversation, sent up like any file, in the place where they belong.
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { canDraw, canTakeArea, drawingsSent, isDrawn, oneEarlier, openDrawing, placeDrawn, takeLateDrawings, undrawn, type DrawAsk, type Drawing, type DrawnPlace } from './draw-door';
import { readOwn } from './own-picture';
import { DIARY_CHANGED } from './phone-diary';
import type { AttachmentMeta } from './upload-attachment';

/** What the event of a picture in the conversation carries. */
export const DRAW_ON_PICTURE = 'elanous:draw-on-picture';

export function useChatDrawing(chat: {
  row: readonly AttachmentMeta[];
  setRow: Dispatch<SetStateAction<AttachmentMeta[]>>;
  start: (files: readonly { file: Blob; filename: string }[]) => void;
  config: { baseUrl?: string; token?: string };
  session: string | null | undefined;
  failed: () => void;
}) {
  const now = useRef(chat); now.current = chat;
  const places = useRef(new WeakMap<Blob, DrawnPlace>()), sets = useRef(0), open = useRef(false);
  const [sendNow, setSendNow] = useState(0);
  // The page learns only in the browser whether it can draw.
  const [can, setCan] = useState(false);
  const [area, setArea] = useState(false);
  useEffect(() => {
    const look = (): void => { setCan(canDraw()); setArea(canTakeArea()); };
    look();
    window.addEventListener(DIARY_CHANGED, look);
    return () => window.removeEventListener(DIARY_CHANGED, look);
  }, []);

  const put = useCallback((drawing: Drawing, instead?: string): void => {
    const set = `set-${++sets.current}`;
    drawing.files.forEach((file, page) => places.current.set(file, { page, set, ...(page === 0 && instead ? { instead } : {}) }));
    now.current.start(drawing.files.map((file) => ({ file, filename: file.name })));
    if (drawing.send) setSendNow((n) => n + 1);
  }, []);
  const draw = useCallback(async (ask: () => Promise<DrawAsk>, instead?: string): Promise<void> => {
    if (open.current) return; // a second press while the first one opens
    open.current = true;
    const from = now.current.session;
    try {
      const drawing = await openDrawing(await ask(), new Set(now.current.row.filter((one) => isDrawn(one.filename) && one.id !== instead).map((one) => one.filename)));
      // Never into another conversation. The first message gives a new chat its name meanwhile.
      if (drawing && (!from || from === now.current.session)) put(drawing, instead);
    } catch { now.current.failed(); } finally { open.current = false; }
  }, [put]);
  const picture = async (address: string, name?: string): Promise<DrawAsk> => {
    const answer = await readOwn(address);
    if (!answer.ok) throw new Error(`picture ${answer.status}`);
    return { on: { picture: await answer.blob(), ...(name ? { name } : {}) } };
  };
  const onDraw = (on?: AttachmentMeta): void => {
    if (!on) { void draw(async () => ({})); return; }
    const { baseUrl = '', token } = now.current.config;
    void draw(async () => {
      const answer = await fetch(`${baseUrl.replace(/\/$/, '')}${on.downloadUrl}`, token ? { headers: { authorization: `Bearer ${token}` } } : {});
      if (!answer.ok) throw new Error(`picture ${answer.status}`);
      return { on: { picture: await answer.blob(), name: on.filename } };
    }, on.id);
  };
  useEffect(() => takeLateDrawings((drawing) => put(drawing)), [put]);
  useEffect(() => {
    const answer = (event: Event): void => {
      const { src, name } = (event as CustomEvent<{ src: string; name?: string }>).detail;
      void draw(() => picture(src, name));
    };
    window.addEventListener(DRAW_ON_PICTURE, answer);
    return () => window.removeEventListener(DRAW_ON_PICTURE, answer);
  }, [draw]);

  return {
    /** true: the file was a drawing and stands in its place. */
    placed(meta: AttachmentMeta, file: Blob): boolean {
      const at = places.current.get(file);
      if (at) now.current.setRow((row) => placeDrawn(row, meta, at));
      return !!at;
    },
    sent: drawingsSent,
    box: can ? {
      onDraw, sendNow,
      ...(area ? { onArea: () => { void draw(async () => ({ area: true })); } } : {}),
      onUndraw: (id: string) => now.current.setRow((row) => undrawn(row, id)),
      onEarlier: (id: string) => now.current.setRow((row) => oneEarlier(row, id)),
    } : {},
  };
}
