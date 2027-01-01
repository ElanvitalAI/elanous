'use client';

import { useWords } from '@/lib/screen-words';

/** Filter the project list as the person types, without changing the files. */
export function FileFilter({ value, onChange }: { readonly value: string; readonly onChange: (value: string) => void }) {
  const t = useWords();
  return <div className="grid min-w-0 flex-1 grid-cols-1">
    <input type="search" value={value} onChange={(event) => onChange(event.target.value)} aria-label={t('Find a document')} placeholder={t('Find a document')} />
  </div>;
}
