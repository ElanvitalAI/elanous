/**
 * DESIGN-NOTES-ON-THE-DRAWING — a note stands on one layer, or on a whole screen (then it names the screen as its layer). It is kept with the
 * board, so everybody who opens the drawing sees it, and it is written, finished and taken away by the same steps as everything else.
 */
import type { DesignBoard, DesignFrame, DesignLayer, DesignLayerNote } from './design-model.js';

export interface NotePlace { readonly frame: DesignFrame; /** Left out: the note is about the whole screen. */ readonly layer?: DesignLayer }

const within = (layers: readonly DesignLayer[], id: string): DesignLayer | undefined => { for (const l of layers) { const hit = l.id === id ? l : within(l.children ?? [], id); if (hit) return hit; } return undefined; };

/** What a note is about; null when that is gone from the board. */
export function placeOf(frames: readonly DesignFrame[], note: Pick<DesignLayerNote, 'frameId' | 'layerId'>): NotePlace | null {
  const frame = frames.find((f) => f.id === note.frameId);
  if (!frame || note.layerId === frame.id) return frame ? { frame } : null;
  const layer = within(frame.layers, note.layerId);
  return layer ? { frame, layer } : null;
}

export const openNotes = (board: Pick<DesignBoard, 'layerNotes'>): readonly DesignLayerNote[] => (board.layerNotes ?? []).filter((n) => n.status === 'open');
