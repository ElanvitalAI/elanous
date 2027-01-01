'use client';

// R-OCR follow-up Phase B (2026-05-09) — Settings card for OCR provider prefs.
//
// Two toggles:
//   - LLM 비전 default — on/off for `useLlmVision` initial state in
//     NoteFromImageModal.
//   - 손글씨 default — on/off for `preferHandwriting` initial state.
//
// Both back the multipart `strengths` field on `/v1/notes/from-image`
// so the registry's score boost picks the right provider per the
// user's habitual workflow without requiring a per-capture toggle flip.

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import {
  loadOcrPrefs,
  saveOcrPrefs,
  resetOcrPrefs,
  type OcrPrefs,
} from '@/lib/ocr-prefs';
import { debugLog } from '@/lib/debug';

export function OcrPrefsCard(): React.ReactNode {
  const t = useWords();
  // SSR-safe initial — loadOcrPrefs returns defaults outside browser.
  // Mount effect re-syncs from localStorage so the rendered toggles
  // reflect the persisted values (the SSR pass + first-CSR mount
  // diverge intentionally — same pattern as DaemonProvider).
  const [prefs, setPrefs] = useState<OcrPrefs>(loadOcrPrefs);

  useEffect(() => {
    setPrefs(loadOcrPrefs());
  }, []);

  const update = (patch: Partial<OcrPrefs>): void => {
    const next = saveOcrPrefs(patch);
    setPrefs(next);
    debugLog('settings.ocr-prefs.update', patch);
  };

  const onReset = (): void => {
    setPrefs(resetOcrPrefs());
    debugLog('settings.ocr-prefs.reset');
  };

  return (
    <SettingsCard
      data-testid="ocr-prefs-card"
      title={t('Notes from a photo')}
      lead={t('What is already switched on when you turn a photo into a note.')}
      actions={(
        <Button type="button" variant="ghost" onClick={onReset} data-testid="ocr-prefs-reset">
          {t('Reset')}
        </Button>
      )}
    >
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="ocr-prefs-llm-vision"
          checked={prefs.defaultUseLlmVision}
          onChange={(e) => update({ defaultUseLlmVision: e.target.checked })}
        />
        <span>
          {t('Let the AI read the picture')}
          <span className="block text-xs text-muted-foreground">{t('More exact, but slower and more expensive.')}</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="ocr-prefs-handwriting"
          checked={prefs.defaultPreferHandwriting}
          onChange={(e) => update({ defaultPreferHandwriting: e.target.checked })}
        />
        <span>
          {t('My photos are mostly handwriting')}
          <span className="block text-xs text-muted-foreground">{t('Prefers the reader that is best at handwriting.')}</span>
        </span>
      </label>
    </SettingsCard>
  );
}
