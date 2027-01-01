'use client';

// DOCS-MERMAID-TO-EXCALIDRAW — makes a drawing out of a mermaid text, beside the file the text stands in, and opens it. For a mermaid file and for a
// mermaid block of a note.
import { useState } from 'react';
import type { DocViewProps } from '@/lib/design/design-docs-client';
import { becomesShapes, drawingOf, saveDrawingBeside } from '@/lib/design/mermaid-to-drawing';
import { useWords } from '@/lib/screen-words';

export function ToDrawingButton({ client, path, source, onOpen }: Pick<DocViewProps, 'client' | 'path' | 'onOpen'> & { readonly source: string }) {
  const t = useWords();
  const [at, setAt] = useState<'rest' | 'busy' | 'failed'>('rest');
  const shapes = becomesShapes(source);
  const press = async (): Promise<void> => {
    setAt('busy');
    try { onOpen(await saveDrawingBeside(client, path, await drawingOf(source))); setAt('rest'); } catch (error) { console.error('[design] mermaid to drawing', error); setAt('failed'); }
  };
  return (
    <button type="button" data-el="design.docs.to-drawing" data-says-more disabled={at === 'busy' || !source.trim()} onClick={() => { void press(); }}
      title={t(shapes ? 'Makes a new drawing with boxes and arrows you can move. This text stays as it is.' : 'This kind of diagram comes into the drawing as one picture. Its parts cannot be moved one by one.')}
      className="h-8 shrink-0 whitespace-nowrap rounded-md border border-input px-3 text-[13px] disabled:opacity-40 max-sm:h-11">
      {t(at === 'busy' ? 'Making the drawing…' : at === 'failed' ? 'It did not work. Again' : shapes ? 'Edit as a drawing' : 'Into a drawing as one picture')}
    </button>
  );
}
