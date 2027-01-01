'use client';

import { phoneSigns } from '@/lib/phone-finger';
import type { AppCard } from '@/lib/my-apps/client';

export function AskSheet({ app, action, onApprove, onClose, t }: { app: AppCard; action: 'publish' | 'rollback'; onApprove: () => void; onClose: () => void; t: (key: string, values?: Record<string, string | number>) => string }) {
  return <div role="dialog" aria-modal="true" aria-labelledby="publish-question" className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center">
    <div className="w-full max-w-md rounded-lg bg-card p-4">
      <h2 id="publish-question" className="font-semibold">{t(action === 'publish' ? 'Publish this app?' : 'Roll back this app?')}</h2>
      <p>{app.title}</p>
      {app.previewVersion && <p>{t('Publish version {version} over version {base}', { version: app.previewVersion.version, base: app.previewVersion.base })}</p>}
      {app.planLines?.map(line => <p key={line.id} data-elanous-plan-line={line.id} className={line.id === 'share-warning' || line.id === 'publication-choice' ? 'font-medium text-amber-700' : 'text-muted-foreground'}>{line.text}</p>)}
      {!phoneSigns() && <p>{t('Register this phone in Settings → Phone on your computer, then scan the QR code.')}</p>}
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={onClose}>{t('Cancel')}</button>
        {phoneSigns() && <button type="button" onClick={onApprove}>{t(action === 'publish' ? 'Publish' : 'Roll back')}</button>}
      </div>
    </div>
  </div>;
}
