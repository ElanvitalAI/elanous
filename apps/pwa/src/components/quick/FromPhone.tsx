'use client';

import { useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { NotReached, QuickRefused, sendPhoneCopy } from '@/lib/quick-client';
import { useWords } from '@/lib/screen-words';

/** Clipboard access begins only in this button's user gesture. */
export function FromPhone({ onDone }: { readonly onDone: () => Promise<void> }) {
  const { client } = useDaemon(), words = useWords();
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const press = async () => {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      let text: string;
      try { text = await navigator.clipboard.readText(); }
      catch { setMessage('Allow pasting in iOS settings and press again.'); return; }
      if (!text) { setMessage('There is no copied text to send.'); return; }
      await sendPhoneCopy(client, text);
      await onDone();
      setMessage('Added to the computer clipboard.');
    } catch (error) {
      setMessage(error instanceof QuickRefused && error.code === 'secret' ? 'A secret value was not added.' : error instanceof NotReached ? 'The computer cannot be reached.' : 'It could not be added to the computer.');
    } finally { setBusy(false); }
  };
  return <div className="space-y-2" data-el="quick.from-phone">
    <Button variant="outline" className="max-sm:h-11" disabled={busy} onClick={() => void press()}>{words('Add what was copied on the phone')}</Button>
    {message && <p role="status" className="text-sm text-muted-foreground">{words(message)}</p>}
  </div>;
}
