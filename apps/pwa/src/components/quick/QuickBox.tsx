'use client';

import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { useWords } from '@/lib/screen-words';

/** The preloaded desktop quick box: deliberately no PageFrame or app navigation. */
export function QuickBox() {
  const words = useWords();
  const [text, setText] = useState('');
  return <main data-el="quick.box.page" className="flex min-h-screen items-center justify-center bg-background px-5">
    <div className="w-full max-w-xl space-y-3">
      <label className="sr-only" htmlFor="quick-box-input">{words('Quick box')}</label>
      <Input id="quick-box-input" data-el="quick.box" autoFocus autoComplete="off" className="h-14 text-lg" value={text} onChange={(event) => setText(event.target.value)} placeholder={words('Write something to copy')} />
      <p className="text-center text-xs text-muted-foreground">{words('Press Enter to copy. Escape closes this box.')}</p>
    </div>
  </main>;
}
