'use client';

// DESIGN-EMBEDS — a document of the board, opened large to be read and written: the same viewer as in the project's documents.
import { Suspense, useState, type ComponentType } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { DocKind, DocsClient, DocViewProps } from '@/lib/design/design-docs-client';
import { DocBarPlace } from '@/lib/design/doc-bar';
import { useWords } from '@/lib/screen-words';
import { docKind } from '../../../../../../src/design/docs/doc-kinds';

/** Which component shows which kind: given by the page, so that the board does not bring every viewer along. */
export type ViewerFor = (kind: DocKind) => ComponentType<DocViewProps>;

export function EmbedSheet({ docs, viewers, path: first, onClose }: { readonly docs: DocsClient; readonly viewers: ViewerFor; readonly path: string; readonly onClose: (unsaved: boolean) => void }) {
  const t = useWords(), [path, setPath] = useState(first), [dirty, setDirty] = useState(false), [bar, setBar] = useState<HTMLElement | null>(null);
  const kind = docKind(path), Viewer = viewers(kind ?? 'markdown'), stay = (event: { stopPropagation(): void }): void => event.stopPropagation(); // the keys of the board do nothing here
  return (
    <div role="dialog" aria-label={path} data-el="design.embed.sheet" className="absolute inset-0 z-40 flex flex-col bg-background" onKeyDown={stay} onKeyUp={stay} onCopy={stay} onCut={stay} onPaste={stay} onDrop={stay} onDragOver={stay}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border px-3 py-1.5">
        <button type="button" data-el="design.embed.close" onClick={() => onClose(dirty)} className="flex h-8 items-center gap-1.5 rounded-md px-2 text-sm hover:bg-accent max-sm:h-11"><ArrowLeft className="h-4 w-4" />{t('Back to the board')}</button>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={path}>{path}</span>
        <div ref={setBar} className="ml-auto flex items-center gap-1" />
      </div>
      <div className="min-h-0 flex-1"><DocBarPlace.Provider value={bar}><Suspense fallback={<p className="p-4 text-sm text-muted-foreground">{t('Opening the file…')}</p>}><Viewer key={path} client={docs} path={path} onDirty={setDirty} onOpen={setPath} /></Suspense></DocBarPlace.Provider></div>
    </div>
  );
}
