'use client';

// C2 (PWA pre-iOS round 2 follow-up · 2026-05-11) — Voice prefs Settings card.
//
// Single slider for `speakingThresholdMultiplier` (BI-2 RMS detector
// 의 TTS playback ducking 강도). Default `2.0` 이 quiet 환경에서 적합;
// 자기-에코 false-fire 가 자주 발생하면 사용자가 3.0+ 로 raise, AEC 가
// 강한 환경에서는 1.5 로 낮춰 cut-in latency 감소.
//
// 변경 즉시 effective 하지 않음 — useVoiceController 가 hook init 시 한
// 번만 detector 를 만들기 때문에 (rmsDetectorRef ?? createRmsActivityDetector(...)).
// 사용자가 voice 를 toggle off → on 하거나 페이지 refresh 하면 새 prefs 가
// 적용. 카드는 이를 hint text 로 명시.

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  DEFAULT_VOICE_PREFS,
  SPEAKING_MULTIPLIER_MIN,
  SPEAKING_MULTIPLIER_MAX,
  loadVoicePrefs,
  saveVoicePrefs,
  resetVoicePrefs,
  type VoicePrefs,
} from '@/lib/voice-prefs';
import { debugLog } from '@/lib/debug';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

const SLIDER_STEP = 0.1;

function multiplierLabel(value: number): string {
  // Compact 1-decimal label so `2.0` reads cleanly while `1.7` still
  // renders precisely. 0.1 step matches the slider granularity.
  return `${value.toFixed(1)}×`;
}

function multiplierHint(value: number): string {
  if (value <= 1.2) return 'Listens almost all the time. It may hear its own voice.';
  if (value <= 1.7) return 'Easy to interrupt. Best with headphones.';
  if (value <= 2.5) return 'Right for most rooms.';
  if (value <= 3.5) return 'Speak louder to interrupt. For noisy rooms or a sensitive microphone.';
  return 'Speak loudly to interrupt. For rooms with a strong echo.';
}

export function VoicePrefsCard(): React.ReactNode {
  const t = useWords();
  const [prefs, setPrefs] = useState<VoicePrefs>(loadVoicePrefs);

  useEffect(() => {
    setPrefs(loadVoicePrefs());
  }, []);

  const update = (patch: Partial<VoicePrefs>): void => {
    const next = saveVoicePrefs(patch);
    setPrefs(next);
    debugLog('settings.voice-prefs.update', patch);
  };

  const onReset = (): void => {
    setPrefs(resetVoicePrefs());
    debugLog('settings.voice-prefs.reset');
  };

  const isDefault = prefs.speakingThresholdMultiplier === DEFAULT_VOICE_PREFS.speakingThresholdMultiplier;

  return (
    <SettingsCard
      data-testid="voice-prefs-card"
      title={t('Interrupting while it speaks')}
      lead={t('How loud you must be to interrupt a spoken answer. Used the next time you switch voice on.')}
      actions={(
        <Button type="button" variant="ghost" onClick={onReset} disabled={isDefault} data-testid="voice-prefs-reset">
          {t('Reset')}
        </Button>
      )}
    >
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={SPEAKING_MULTIPLIER_MIN}
          max={SPEAKING_MULTIPLIER_MAX}
          step={SLIDER_STEP}
          value={prefs.speakingThresholdMultiplier}
          onChange={(e) => update({ speakingThresholdMultiplier: Number(e.target.value) })}
          data-testid="voice-prefs-multiplier-slider"
          aria-label={t('Interrupting while it speaks')}
          aria-valuemin={SPEAKING_MULTIPLIER_MIN}
          aria-valuemax={SPEAKING_MULTIPLIER_MAX}
          aria-valuenow={prefs.speakingThresholdMultiplier}
          className="min-w-0 flex-1"
        />
        <span className="w-12 shrink-0 text-right text-sm tabular-nums" data-testid="voice-prefs-multiplier-value">
          {multiplierLabel(prefs.speakingThresholdMultiplier)}
        </span>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="voice-prefs-hint">
        {t(multiplierHint(prefs.speakingThresholdMultiplier))}
      </p>
    </SettingsCard>
  );
}
