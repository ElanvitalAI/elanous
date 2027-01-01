'use client';

import { useMemo } from 'react';
import { useWords } from '../../../lib/screen-words';
import { DocTabs } from './DocTabs';
import { packAsProject } from '../../../lib/design/pack-as-project';
import { docKind } from '../../../../../../src/design/docs/doc-kinds';
import type { OpenPack } from '../../../../../../src/design/docs/pack/pack-open';

export function PackLook({ pack, onClose, onMakeProject }: { readonly pack: OpenPack; readonly onClose: () => void; /** Without it there is no such button. */ readonly onMakeProject?: () => void }) {
  const t = useWords();
  const client = useMemo(() => packAsProject(pack), [pack]);
  const count = pack.files.filter((file) => docKind(file.path) !== null).length;
  return (
    <section data-el="design.pack.look" className="mx-auto flex h-[calc(100dvh-6rem)] min-h-96 max-w-5xl flex-col gap-3 px-3 py-3 sm:h-[calc(100dvh-3rem)] sm:px-6 sm:py-6">
      <header className="flex shrink-0 items-center gap-2">
        <p data-el="design.pack.preview" className="min-w-0 flex-1 text-sm font-medium break-keep [overflow-wrap:anywhere]">{t('Look only · {name} · {count} documents', { name: pack.name, count })}</p>
        {onMakeProject && <button type="button" data-el="design.pack.make-project" onClick={onMakeProject} className="h-8 shrink-0 rounded-lg bg-foreground px-3 text-[13px] font-medium text-background">{t('Make it my project')}</button>}
        <button type="button" data-el="design.pack.close" onClick={onClose} className="h-11 shrink-0 rounded-lg border border-input bg-card px-3 text-[13px] font-medium hover:bg-muted sm:h-8">{t('Close')}</button>
      </header>
      <div data-el="design.pack.tabs" className="min-h-0 flex-1 overflow-hidden rounded-lg border border-border bg-card"><DocTabs client={client} /></div>
    </section>
  );
}
