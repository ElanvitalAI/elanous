'use client';

// DESIGN-WIREFRAME-KIT — screen sizes and 16 ready wireframe parts with small pictures drawn by drawFrame.
import { createElement, useMemo, type ReactNode } from 'react';
import { useWords } from '@/lib/screen-words';
import { applyCanvasOps } from '../../../../../src/design/canvas-ops';
import { createDesignBoard } from '../../../../../src/design/design-model';
import { drawFrame, type DrawNode } from '../../../../../src/design/free-canvas';
import { WIREFRAME_PARTS, WIREFRAME_SCREENS, type WireframeLang, type WireframeScreen } from '../../../../../src/design/wireframe-kit';

const camel = (name: string): string => name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());

function previewNode(node: DrawNode, key: string | number): ReactNode {
  const attrs: Record<string, unknown> = { key };
  for (const [name, value] of Object.entries(node.attrs)) if (name !== 'xmlns') attrs[camel(name)] = value;
  if (node.style) attrs.style = node.style;
  if (node.tag === 'svg') {
    attrs.className = 'h-auto w-full';
    attrs.style = { maxHeight: 72 };
  }
  return createElement(node.tag, attrs, node.text ?? node.kids?.map((kid, i) => previewNode(kid, i)));
}

export function PartsPanel({
  lang,
  under = false,
  own,
  onAddScreen,
  onAddPart,
}: {
  /** On a phone it stands under the board. */
  readonly under?: boolean;
  /** The components of this document, above the ready parts. */
  readonly own?: ReactNode;
  readonly lang: WireframeLang;
  readonly onAddScreen: (screen: WireframeScreen) => void;
  readonly onAddPart: (partId: string) => void;
}) {
  const t = useWords();

  const previews = useMemo(() => {
    const empty = createDesignBoard({ id: 'preview', projectId: 'p', title: 'Preview', frames: [] });
    return new Map(WIREFRAME_PARTS.map((part) => {
      const built = part.build(390, lang);
      const h = built.at?.h ?? 120;
      const { board } = applyCanvasOps(empty, [
        { op: 'add-frame', id: 'f', title: part.id, width: 390, height: h, fill: '#ffffff', layers: [built] },
      ], '2026-12-28T00:00:00.000Z');
      return [part.id, drawFrame(board, board.frames[0]!, `pv-${part.id}`)];
    }));
  }, [lang]);

  return (
    <aside
      data-el="design.studio.parts-panel"
      aria-label={t('Parts')}
      className={`flex flex-col overflow-auto border-border bg-background p-2.5 text-sm ${under ? 'order-2 h-2/5 border-t' : 'w-64 shrink-0 border-r'}`}
    >
      {own}
      <section className="mb-3">
        <h2 className="mb-1.5 text-xs font-medium text-muted-foreground">{t('Screen sizes')}</h2>
        <div className="grid grid-cols-3 gap-1">
          {WIREFRAME_SCREENS.map((screen) => (
            <button
              key={screen.id}
              type="button"
              data-el="design.studio.screen-size"
              data-screen-id={screen.id}
              onClick={() => onAddScreen(screen)}
              className="rounded-md border border-border px-1.5 py-1.5 text-center text-xs hover:bg-accent"
            >
              <div className="font-medium">{t(screen.label)}</div>
              <div className="text-[11px] tabular-nums text-muted-foreground">{screen.width}×{screen.height}</div>
            </button>
          ))}
        </div>
      </section>
      <section className="min-h-0 flex-1">
        <h2 className="mb-1.5 text-xs font-medium text-muted-foreground">{t('Parts')}</h2>
        <div className="grid grid-cols-1 gap-2">
          {WIREFRAME_PARTS.map((part) => {
            const tree = previews.get(part.id);
            return (
              <button
                key={part.id}
                type="button"
                draggable
                data-el="design.studio.part"
                data-part-id={part.id}
                onClick={() => onAddPart(part.id)}
                onDragStart={(event) => {
                  event.dataTransfer?.setData('application/x-elanous-part', part.id);
                  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
                }}
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/30 p-2 text-left hover:border-foreground/30 hover:bg-accent/40"
              >
                <div className="w-full overflow-hidden rounded border border-border/60 bg-white">
                  {tree ? previewNode(tree, part.id) : null}
                </div>
                <span className="text-xs font-medium">{t(part.label)}</span>
              </button>
            );
          })}
        </div>
      </section>
    </aside>
  );
}
