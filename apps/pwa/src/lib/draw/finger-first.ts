'use client';

// FINGER-FIRST — the shared rules for a drawing board of ours (the sheet over the chat, Excalidraw in the project's documents, the collaboration
// board): one finger draws, two fingers move and zoom, a trackpad or a mouse goes on beside it. The package does this by itself, except one thing:
// a palm laid down while a finger draws ends the line. Put `className` and `on` on the element around <Excalidraw>.
import './finger-first.css';
import { useMemo, useRef, type PointerEvent as ReactPointerEvent, type RefCallback, type RefObject } from 'react';
import { layPaper } from './mac-paper';

const TWO_FINGERS_MS = 160; // not-policy: two fingers set down together come within this time; a later touch while a line is drawn is a palm

export interface TouchSeen { readonly id: number; readonly at: number; readonly type: string }
/** Whether this new touch is a hand resting on the glass while a finger draws. */
export const isPalm = (down: readonly TouchSeen[], next: TouchSeen, drawing: boolean): boolean =>
  drawing && next.type === 'touch' && down.some((one) => one.id !== next.id && (one.type === 'pen' || (one.type === 'touch' && next.at - one.at > TWO_FINGERS_MS)));

/** A screen says «fully pressed» for every finger, which made its line twice as thick as the mouse's. A real pen keeps its pressure. */
const evenly = (event: ReactPointerEvent): void => { if (event.pointerType === 'touch') Object.defineProperty(event.nativeEvent, 'pressure', { value: 0.5, configurable: true }); };

interface Board { getAppState(): { newElement?: unknown } }
type Handler = (event: ReactPointerEvent) => void;
export interface FingerFirst { readonly className: string; readonly paper: RefObject<HTMLElement | null>; readonly on: { readonly ref: RefCallback<HTMLElement>; readonly onPointerDownCapture: Handler; readonly onPointerMoveCapture: Handler; readonly onPointerUpCapture: Handler; readonly onPointerCancelCapture: Handler } }

export function useFingerFirst(board: () => Board | null, touched?: () => void): FingerFirst {
  const paper = useRef<HTMLElement | null>(null);
  const now = useRef({ board, touched }); now.current = { board, touched };
  return useMemo(() => {
    let down: TouchSeen[] = [];
    const palms = new Set<number>();
    const over: Handler = (event) => { down = down.filter((one) => one.id !== event.pointerId); if (palms.delete(event.pointerId)) event.stopPropagation(); };
    return { className: 'elanous-draw', paper, on: {
      ref: (element) => {
        paper.current = element;
        if (!element) return undefined;
        const lift = layPaper(element);
        return () => { paper.current = null; lift(); };
      },
      onPointerDownCapture: (event) => {
        now.current.touched?.();
        evenly(event);
        const next = { id: event.pointerId, at: event.timeStamp, type: event.pointerType };
        if (isPalm(down, next, !!now.current.board()?.getAppState().newElement)) { palms.add(event.pointerId); event.stopPropagation(); event.preventDefault(); return; }
        down = [...down.filter((one) => one.id !== next.id), next];
      },
      onPointerMoveCapture: (event) => { evenly(event); if (palms.has(event.pointerId)) event.stopPropagation(); },
      onPointerUpCapture: over, onPointerCancelCapture: over,
    } };
  }, []);
}
