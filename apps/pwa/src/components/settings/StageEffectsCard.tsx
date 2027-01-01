'use client';

// DESKTOP-ELAN-STAGE — Settings → «Effects»: whether the Elan stage draws motion between tiles (pulses, flying cards, beams).
// A user preference, not a mode: off keeps the tiles and their colours and shows a one-line event strip instead. The OS
// «reduce motion» setting always wins.
import { useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import { readStageEffects, writeStageEffects } from '../../lib/elan-stage-client';

export function StageEffectsCard() {
  const [on, setOn] = useState(true);
  const t = useWords();
  useEffect(() => { setOn(readStageEffects()); }, []);
  return (
    <SettingsCard title={t('Effects')} aria-label={t('Effects')} data-elanous-stage-effects-setting>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(event) => { setOn(event.target.checked); writeStageEffects(event.target.checked); }} />
        <span>
          {t('Show motion between Elan tiles')}
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {t('Signals, handoffs, checks and the final package move across the stage as they happen. Off: tiles only change colour and one line says what happened. Your system’s «reduce motion» setting always turns motion off.')}
          </span>
        </span>
      </label>
    </SettingsCard>
  );
}
