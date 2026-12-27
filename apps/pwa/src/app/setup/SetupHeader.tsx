'use client';

import { useWords } from '../../lib/screen-words';

export function SetupHeader() {
  const t = useWords();
  return <header className="flex flex-col gap-1">
    <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{t('elanous · setup')}</p>
    <h1 className="text-2xl font-semibold tracking-tight">{t('Connect AI')}</h1>
    <p className="text-sm text-muted-foreground">{t('Choose one AI to start chatting. You can change personas, channels, iPhone and voice later in /settings.')}</p>
  </header>;
}
