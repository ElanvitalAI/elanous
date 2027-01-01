'use client';

import { usePwaRole, writePwaRole, type PwaRole } from '@/lib/pwa-role';
import { useWords } from '@/lib/screen-words';
import { useShowBeta } from '@/lib/show-beta';
import { SettingsCard } from '@/components/settings/SettingsCard';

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
    <SettingsCard title={t('Screen role')} lead={t('Choose which screens appear in the menu on this device. You can still open other screens by entering their address.')} aria-label={t('Screen role')}>
      <div className="grid gap-2 sm:grid-cols-3">
        {OPTIONS.map(({ role, label, description }) => (
          <button
            key={role}
            type="button"
            aria-pressed={selected === role}
            onClick={() => writePwaRole(role)}
            className={`rounded-lg border px-3 py-2 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected === role ? 'border-primary bg-primary/10' : 'border-border'}`}
          >
            <span className="block text-sm font-medium">{t(label)}</span>
            <span className="block text-xs text-muted-foreground">{t(description)}</span>
          </button>
        ))}
      </div>
      {selected === 'general' && (
        <label className="flex items-center justify-between gap-3 border-t border-border pt-3 text-sm">
          <span>{t('Enable experimental features')}</span>
          <input type="checkbox" role="switch" checked={showBeta} onChange={(event) => setShowBeta(event.currentTarget.checked)} />
        </label>
      )}
    </SettingsCard>
  );
}
