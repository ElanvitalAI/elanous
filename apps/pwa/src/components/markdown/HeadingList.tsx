'use client';

import { useWords } from '@/lib/screen-words';
import { plainHeading, type Heading } from './markdown-rules';

/** The headings of a document; a press goes there. */
export function HeadingList({ headings, none, onPick }: { headings: readonly Heading[]; none: string; onPick: (line: number) => void }) {
  const t = useWords();
  if (headings.length === 0) return <p className="p-2 text-xs text-muted-foreground">{none}</p>;
  const top = Math.min(...headings.map((one) => one.level));
  return <nav aria-label={t('Headings')} data-el="md-headings">
    {headings.map((one) => <button key={one.line} type="button" onClick={() => onPick(one.line)} title={plainHeading(one.text)}
      className="block h-7 w-full truncate rounded-md border-0 bg-transparent px-2 text-left text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground max-sm:h-12 max-sm:text-base" style={{ paddingLeft: 8 + (one.level - top) * 12 }}>{plainHeading(one.text)}</button>)}
  </nav>;
}
