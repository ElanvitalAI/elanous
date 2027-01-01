'use client';

// DESIGN-DOCS-PHONE — the documents of the project on the page a web link opens: looked at only, unless the program says that they may be changed here
// (the outside door of a headquarters). Shown when the link opens documents at all.
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, FileText } from 'lucide-react';
import { DocTabs } from '@/components/design/docs/DocTabs';
import { list, type DocsClient } from '@/lib/design/design-docs-client';
import { linkClient } from '@/lib/design/link-client';
import { useWords } from '@/lib/screen-words';

const link: DocsClient = { lookOnly: true, fetchResponse: linkClient.fetchResponse };

/** What this page may do with the documents: how many there are, and whether they may be changed here. */
export function useLinkDocs(client: DocsClient = link): { readonly docs: DocsClient; readonly count: number; readonly edit: boolean } {
  const [count, setCount] = useState(0);
  const [edit, setEdit] = useState(false);
  const docs = useMemo<DocsClient>(() => (edit ? { ...client, lookOnly: false, alone: true } : client), [client, edit]);
  useEffect(() => {
    let live = true;
    // A link made without «문서도 함께 보이기» is refused here: then there is nothing to offer.
    void list(client).then((seen) => { if (live) { setCount(seen.files.length); setEdit(seen.edit === true); } }, () => undefined);
    return () => { live = false; };
  }, [client]);
  return { docs, count, edit };
}

export function DocsOnLink({ client = link }: { readonly client?: DocsClient }) {
  const t = useWords(), { docs, count, edit } = useLinkDocs(client);
  const [open, setOpen] = useState(false);
  if (open) return (
    <div data-el="design.link.docs" className="fixed inset-0 z-50 flex flex-col bg-background pb-[env(safe-area-inset-bottom)]">
      <div className="flex shrink-0 items-center border-b border-border px-2">
        <button type="button" data-el="design.link.docs.back" onClick={() => setOpen(false)} className="flex min-h-11 items-center gap-1 rounded-md border-0 bg-transparent px-1 text-sm font-medium">
          <ChevronLeft aria-hidden className="size-4" />{t('Boards')}
        </button>
      </div>
      <div className="min-h-0 flex-1"><DocTabs client={docs} /></div>
    </div>
  );
  if (!count && !edit) return null;
  return (
    <button type="button" data-el="design.link.docs.open" onClick={() => setOpen(true)} className="mb-3 flex min-h-12 w-full items-center gap-2 rounded-lg border border-border bg-transparent px-4 text-left text-base">
      <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1">{t('Documents')}</span><span className="shrink-0 text-sm text-muted-foreground">{count}</span>
    </button>
  );
}
