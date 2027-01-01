'use client';

// «펼쳐 보기»: the map of the whole project is made or completed, then opened.
import { useState } from 'react';
import { Map as MapIcon } from 'lucide-react';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { makeMap } from '@/lib/design/design-docs-refs-client';
import { useWords } from '@/lib/screen-words';

export function UnfoldButton({ client, onMade }: { readonly client: DocsClient; readonly onMade: (path: string, changed: boolean) => void }) {
  const t = useWords();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<'nothing' | 'not-a-canvas' | 'failed' | null>(null);
  const press = async (): Promise<void> => {
    setBusy(true); setNote(null);
    try {
      const made = await makeMap(client);
      if (made.ok) onMade(made.path, made.cards + made.arrows > 0);
      else setNote(made.reason === 'nothing' || made.reason === 'not-a-canvas' ? made.reason : 'failed');
    } catch { setNote('failed'); }
    setBusy(false);
  };
  return (
    <div className="shrink-0 px-2 pb-2">
      <button type="button" data-el="design.docs.unfold" disabled={busy} onClick={() => void press()} className="flex h-auto min-h-11 w-full items-center justify-center gap-2 rounded-md border border-border bg-transparent px-2 text-[13px] font-medium hover:bg-muted disabled:opacity-40 sm:min-h-8">
        <MapIcon aria-hidden className="size-4 shrink-0" />{t(busy ? 'Laying it out…' : 'See it all unfolded')}
      </button>
      {note && <p role="alert" className="pt-1 text-xs text-muted-foreground">{t(note === 'nothing' ? 'There is no document in the docs folder yet.' : note === 'not-a-canvas' ? 'The map file is not a map that can be read, so it was left as it is.' : 'The map could not be made. Try again.')}</p>}
    </div>
  );
}
