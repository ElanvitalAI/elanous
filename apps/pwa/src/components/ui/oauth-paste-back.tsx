'use client';

import { useState } from 'react';
import { Button } from './button';
import { useWords } from '@/lib/screen-words';

export function OAuthPasteBack({ submit, codeOnly = false }: { submit: (value: string) => Promise<unknown>; codeOnly?: boolean }) {
  const t = useWords();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return (
    <form className="flex flex-col gap-2" onSubmit={async event => {
      event.preventDefault();
      if (busy || !value.trim()) return;
      setBusy(true);
      setError(false);
      const pasted = value.trim();
      setValue('');
      try { await submit(pasted); }
      catch { setError(true); }
      finally { setBusy(false); }
    }}>
      <label className="flex flex-col gap-1 text-sm">
        {codeOnly
          ? t('Paste the one-time code shown on the approval screen.')
          : t('After signing in, paste the full address from the tab that opened. You can copy the address even if the localhost page cannot connect.')}
        <input type="password" value={value} onChange={event => setValue(event.target.value)}
          className="rounded border bg-background p-2" autoComplete="off" spellCheck={false} />
      </label>
      <Button type="submit" variant="outline" disabled={busy || !value.trim()}>
        {busy ? t('Checking…') : t('Sign-in complete')}
      </Button>
      {error && <p role="alert">{t('Check the {kind} from this sign-in attempt. If it expired, start again.', { kind: codeOnly ? t('code') : t('address') })}</p>}
    </form>
  );
}
