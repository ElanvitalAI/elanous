'use client';

// DESKTOP-ELAN-STAGE — Settings → «Effects»: whether the Elan stage draws motion between tiles (pulses, flying cards, beams).
// A user preference, not a mode: off keeps the tiles and their colours and shows a one-line event strip instead. The OS
// «reduce motion» setting always wins.
import { useEffect, useState } from 'react';
import { readStageEffects, writeStageEffects } from '../../lib/elan-stage-client';

export function StageEffectsCard() {
  const [on, setOn] = useState(true);
  useEffect(() => { setOn(readStageEffects()); }, []);
  return (
    <section aria-label="Effects" data-elanous-stage-effects-setting className="rounded border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Effects</h2>
      <label className="mt-2 flex items-start gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(event) => { setOn(event.target.checked); writeStageEffects(event.target.checked); }} className="mt-1" />
        <span>
          Show motion between Elan tiles
          <span className="mt-0.5 block text-xs text-muted-foreground">
            Signals, handoffs, checks and the final package move across the stage as they happen. Off: tiles only change colour and one line says what happened. Your system&apos;s «reduce motion» setting always turns motion off.
          </span>
        </span>
      </label>
    </section>
  );
}
