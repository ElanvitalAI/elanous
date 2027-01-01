'use client';

// DESIGN-COMPONENTS-FOLLOW — what a chosen layer is: the original of a component, a copy of one, or a layer inside a copy; and the originals of the document, to set copies of them on a screen.
import { createElement, useMemo, type ReactNode } from 'react';
import { Component, Diamond, RotateCcw, SquareArrowOutUpRight, Unlink } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import { mainsOf } from '../../../../../src/design/design-parts';
import { createDesignBoard, type DesignBoard, type DesignFrame, type DesignLayer } from '../../../../../src/design/design-model';
import { drawFrame, type DrawNode } from '../../../../../src/design/free-canvas';
import type { CanvasOp } from '../../../../../src/design/canvas-ops';

export const PART_INK = '#7c3aed';
/** The small sign before the name of a layer in the list. */
export function PartMark({ layer }: { readonly layer: DesignLayer }) {
  if (!layer.main && layer.of === undefined) return null;
  const Sign = layer.main ? Component : Diamond;
  return <Sign data-el="design.studio.part-mark" className="mr-1 h-3 w-3 shrink-0" style={{ color: PART_INK }} aria-hidden />;
}

export function PartLink({ board, frame, layer, onSend, onGo }: { readonly board: DesignBoard; readonly frame: DesignFrame; readonly layer: DesignLayer; readonly onSend: (ops: readonly CanvasOp[]) => void; readonly onGo: (frame: string, layer: string) => void }) {
  const t = useWords(), mains = mainsOf(board.frames), own = mains.find((m) => m.layer.id === (layer.main ? layer.id : layer.of));
  if (!own) return null; // a plain layer, or one inside a copy: it is changed like any other
  const act = (el: string, label: string, sign: ReactNode, what: () => void): ReactNode => <button type="button" data-el={`design.studio.${el}`} title={t(label)} aria-label={t(label)} onClick={what} className="rounded-md p-1 hover:bg-accent">{sign}</button>;
  const step = (op: 'let-go' | 'like-main'): void => onSend([{ op, frame: frame.id, layer: layer.id }]), small = 'h-4 w-4';
  return (
    <div data-el="design.studio.part-link" className="flex items-center text-xs">
      <PartMark layer={layer} />
      <span className="min-w-0 flex-1 truncate" style={{ color: PART_INK }}>{layer.main ? t(own.copies ? 'Original · {n} copies follow' : 'Original · no copy yet', { n: own.copies }) : t('Copy of {name}', { name: own.layer.name })}</span>
      {!layer.main && <>{act('part-go', 'Go to the original', <SquareArrowOutUpRight className={small} />, () => onGo(own.frame, own.layer.id))}{act('part-like', 'Make it like the original again', <RotateCcw className={small} />, () => step('like-main'))}</>}
      {act('part-free', layer.main ? 'No longer an original' : 'Untie from the original', <Unlink className={small} />, () => step('let-go'))}
    </div>
  );
}

const camel = (name: string): string => name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
function small(node: DrawNode, key: string | number): ReactNode {
  const attrs: Record<string, unknown> = { key };
  for (const [name, value] of Object.entries(node.attrs)) if (name !== 'xmlns') attrs[camel(name)] = value;
  if (node.style) attrs.style = node.style;
  if (node.tag === 'svg' && key === 'top') { attrs.className = 'h-auto w-full'; attrs.style = { maxHeight: 72 }; }
  return createElement(node.tag, attrs, node.text ?? node.kids?.map((kid, i) => small(kid, i)));
}
/** The components a person made in this document, first in the list of parts. */
export function OwnParts({ board, onAdd }: { readonly board: DesignBoard; readonly onAdd: (frame: string, layer: string) => void }) {
  const t = useWords(), mains = useMemo(() => mainsOf(board.frames), [board.frames]);
  if (mains.length === 0) return null;
  return (
    <section data-el="design.studio.own-parts" className="mb-3">
      <h2 className="mb-1.5 text-xs font-medium text-muted-foreground">{t('Components of this document')}</h2>
      <div className="grid grid-cols-2 gap-2">
        {mains.map(({ layer, frame }) => {
          const at = layer.at ?? { x: 0, y: 0, w: 120, h: 80 }, room = 8;
          const alone = createDesignBoard({ id: 'own', projectId: 'p', title: 'own', frames: [{ id: 'f', title: 'f', stepId: null, device: 'mobile', width: at.w + room * 2, height: at.h + room * 2, layers: [{ ...layer, at: { ...at, x: room, y: room } }] }] });
          return (
            <button key={layer.id} type="button" data-el="design.studio.own-part" data-part-id={layer.id} onClick={() => onAdd(frame, layer.id)} className="flex flex-col gap-1 rounded-lg border border-border bg-muted/30 p-1.5 text-left hover:border-foreground/30 hover:bg-accent/40">
              <span className="block w-full overflow-hidden rounded bg-white">{small(drawFrame(alone, alone.frames[0]!, `own-${layer.id}`), 'top')}</span>
              <span className="w-full truncate text-xs font-medium">{layer.name}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
