'use client';

import { useWords } from '@/lib/screen-words';

export function DeployConfirmCard({ question, onYes, onNo }: { question: string; onYes: () => void; onNo: () => void }) {
  const t = useWords();
  return <section aria-label={t('Publish to everyone?')} className="mx-4 mb-3 shrink-0 rounded-lg border border-amber-500/50 bg-card p-3 text-sm">
    <p className="font-semibold">{t('Publish to everyone?')}</p>
    <p className="mt-1 whitespace-pre-wrap">{question}</p>
    <p className="mt-1 text-xs text-muted-foreground">{t('The default is N. Nothing is public before you say yes.')}</p>
    <div className="mt-3 flex gap-2">
      <button type="button" onClick={onNo} className="rounded border border-border px-3 py-1.5">N · {t('Do not publish')}</button>
      <button type="button" onClick={onYes} className="rounded bg-primary px-3 py-1.5 text-primary-foreground">y · {t('Publish')}</button>
    </div>
  </section>;
}
