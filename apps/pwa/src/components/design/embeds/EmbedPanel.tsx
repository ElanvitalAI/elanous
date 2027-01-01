'use client';

// DESIGN-EMBEDS — which document: one of the project, one from a file, or a new one. And what stands beside a chosen document of the board.
import { useEffect, useState } from 'react';
import { FileText, FileUp, SquarePen } from 'lucide-react';
import { list, type DocRow, type DocsClient } from '@/lib/design/design-docs-client';
import { useWords } from '@/lib/screen-words';
import { embedName, isEmbedKind, type EmbedKind, type EmbedRef } from '../../../../../../src/design/embeds/embed-ref';
import { useEmbed } from './EmbedOnBoard';

const ROW = 'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent max-sm:h-11';

export function EmbedPanel({ docs, onPick, onFile, onNew, onClose }: { readonly docs: DocsClient; readonly onPick: (path: string, kind: EmbedKind) => void; readonly onFile?: () => void; readonly onNew?: () => void; readonly onClose: () => void }) {
  const t = useWords(), [query, setQuery] = useState(''), [files, setFiles] = useState<readonly DocRow[] | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => void list(docs, query).then((found) => { if (live) { setFiles(found.files.filter((f) => isEmbedKind(f.kind))); setFailed(false); } }, () => { if (live) setFailed(true); }), query ? 200 : 0); // wait-reason: a person is still typing the name
    return () => { live = false; clearTimeout(timer); };
  }, [docs, query]);
  return (
    <div data-el="design.embed.panel" className="absolute left-3 top-12 z-30 w-80 max-w-full rounded-lg border border-border bg-background p-2.5 shadow-lg">
      {onFile && <button type="button" data-el="design.embed.from-file" onClick={onFile} className={ROW}><FileUp className="h-4 w-4 text-muted-foreground" />{t('From a file…')}</button>}
      {onNew && <button type="button" data-el="design.embed.new" onClick={onNew} className={ROW}><SquarePen className="h-4 w-4 text-muted-foreground" />{t('Write a new one')}</button>}
      <div className="my-2 flex items-center gap-1.5">
        <input type="search" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('Find a document')} aria-label={t('Find a document')} className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm text-foreground" />
        <button type="button" onClick={onClose} aria-label={t('Close')} className="h-8 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent">×</button>
      </div>
      <p className="px-2 pb-1 text-xs text-muted-foreground">{t('Documents of this project')}</p>
      {failed ? <p className="px-2 py-2 text-xs text-muted-foreground">{t('The documents could not be listed. Try again.')}</p>
        : files?.length === 0 ? <p className="px-2 py-2 text-xs text-muted-foreground">{t(query ? 'No document by that name.' : 'There is no written document in this project yet.')}</p>
          : <ul className="max-h-64 overflow-auto">{files?.map((f) => <li key={f.path}><button type="button" data-el="design.embed.row" data-path={f.path} title={f.path} onClick={() => onPick(f.path, f.kind as EmbedKind)} className={ROW}><FileText className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate">{embedName(f.path)}<span className="ml-2 text-xs text-muted-foreground">{f.path}</span></span></button></li>)}</ul>}
    </div>
  );
}

/** The side panel of a chosen document. */
export function EmbedFields({ docs, embed, onOpen, onOther, onHere }: { readonly docs: DocsClient; readonly embed: EmbedRef; readonly onOpen: () => void; /** Both left out where no document may be put on a board. */ readonly onOther?: () => void; readonly onHere?: () => void }) {
  const t = useWords(), state = useEmbed(docs, embed), button = 'h-8 w-full rounded-md border border-border px-2 text-sm hover:bg-accent max-sm:h-11';
  return (
    <div data-el="design.embed.fields" className="space-y-2">
      <p className="flex items-center gap-2 font-medium"><FileText className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate" title={embed.path}>{embed.path}</span></p>
      <p className="text-xs text-muted-foreground">{t(state.at === 'gone' ? 'The document itself is not on this computer. This is its last picture.' : state.at === 'other' ? 'The document on this computer says something else.' : 'Follows the file: a change there shows here.')}</p>
      {state.at === 'other' && onHere && <button type="button" data-el="design.embed.here" onClick={onHere} className={button}>{t('Show the one on this computer')}</button>}
      {state.at !== 'gone' && <button type="button" data-el="design.embed.open" onClick={onOpen} className={button}>{t(embed.kind === 'pdf' ? 'Open' : 'Open and write')}</button>}
      {onOther && <button type="button" data-el="design.embed.other" onClick={onOther} className={button}>{t('Show another document')}</button>}
      {state.at === 'here' && embed.kind !== 'pdf' && <p className="text-xs text-muted-foreground">{t('Choose it and turn the wheel to read on.')}</p>}
    </div>
  );
}
