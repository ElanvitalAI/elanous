'use client';

import { Share2 } from 'lucide-react';
import { useState } from 'react';
import { handOut } from '@/lib/hand-out';
import { useWords } from '@/lib/screen-words';

export function HandOutButton({ text }: { text: string }) {
  const words = useWords();
  const [notice, setNotice] = useState('');
  if (!text.trim()) return null;
  return <span className="inline-flex flex-wrap items-center gap-2">
    <button type="button" data-el="hand-out" className="mt-1 inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground max-sm:h-11"
      onClick={() => { setNotice(''); void handOut(text).then((result) => { if (result === 'copied') setNotice(words('Text copied. Paste it into another app.')); }).catch(() => setNotice(words('Could not share or copy. Try again.'))); }}>
      <Share2 className="size-4" strokeWidth={1.75} aria-hidden />{words('Send to another app')}
    </button>
    {notice && <span role="status" className="text-xs text-muted-foreground">{notice}</span>}
  </span>;
}
