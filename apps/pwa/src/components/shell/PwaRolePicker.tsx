'use client';

import { usePwaRole, writePwaRole, type PwaRole } from '@/lib/pwa-role';
import { useWords } from '@/lib/screen-words';
import { useShowBeta } from '@/lib/show-beta';

const OPTIONS: readonly { role: PwaRole; label: string; description: string }[] = [
  { role: 'owner', label: 'Owner', description: 'See all screens and operations.' },
  { role: 'contributor', label: 'Contributor', description: 'See beta screens and developer tools.' },
  { role: 'general', label: 'General', description: 'See screens ready to use.' },
];

export function PwaRolePicker() {
  const t = useWords();
  const selected = usePwaRole();
  const { showBeta, setShowBeta } = useShowBeta();
  return (
    <section aria-label={t('Screen role')} className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-base font-semibold">{t('Screen role')}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t('Choose which screens appear in the menu on this device. You can still open other screens by entering their address.')}</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {OPTIONS.map(({ role, label, description }) => (
          <button
            key={role}
            type="button"
            aria-pressed={selected === role}
            onClick={() => writePwaRole(role)}
            className={`rounded-lg border p-3 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected === role ? 'border-primary bg-primary/10' : 'border-border'}`}
          >
            <span className="block font-medium">{t(label)}</span>
            <span className="mt-1 block text-xs text-muted-foreground">{t(description)}</span>
          </button>
        ))}
      </div>
      {selected === 'general' && (
        <label className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-4 text-sm">
          <span>{t('Enable experimental features')}</span>
          <input type="checkbox" role="switch" checked={showBeta} onChange={(event) => setShowBeta(event.currentTarget.checked)} className="h-5 w-5 accent-primary" />
        </label>
      )}
    </section>
  );
}
