'use client';

import type { DocRow } from '@/lib/design/design-docs-client';
import { useWords } from '@/lib/screen-words';

export function AsBuiltChip({ build }: { readonly build: NonNullable<DocRow['asBuilt']> }) {
  const t = useWords();
  const label = build.state === 'built' ? t('Built from this document') : build.state === 'changed' ? t('Document changed since build') : t('App differs from document');
  return <span data-el="design.docs.as-built" className="inline-flex min-w-0 flex-wrap items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
    <span>{label}</span>{build.state === 'differs' && build.differs && <span data-el="design.docs.as-built-explanation">{build.differs}</span>}
  </span>;
}
