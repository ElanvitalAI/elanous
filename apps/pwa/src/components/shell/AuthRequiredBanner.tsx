'use client';

import { useEffect, useState } from 'react';
import { dismissAuthRequired, onAuthRequired } from '@/lib/auth-required';
import { connectWords } from '@/lib/device-connect';
import { useWords } from '@/lib/screen-words';

export function AuthRequiredBanner() {
  const t = useWords();
  const [visible, setVisible] = useState(false);

  useEffect(() => onAuthRequired(() => setVisible(true)), []);

  if (!visible) return null;
  return (
    <div role="alert" data-testid="auth-required-banner" className="flex items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-foreground">
      <span>{connectWords().map((line) => t(line)).join(' ')}</span>
      <button type="button" onClick={() => { dismissAuthRequired(); setVisible(false); }} className="shrink-0 rounded px-2 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{t('Close')}</button>
    </div>
  );
}
