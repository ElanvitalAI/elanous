'use client';

import { useWords } from '../../lib/screen-words';

export function SetupHeader() {
  const t = useWords();
  return <header className="flex flex-col gap-1">
    <h1 className="text-2xl font-semibold tracking-tight">{t('Connect AI')}</h1>
    <p className="text-sm text-muted-foreground">{t('Choose one and you can start chatting. Everything else can wait: change it any time in Settings.')}</p>
  </header>;
}
