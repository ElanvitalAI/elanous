'use client';

// M2-2 (PLAN-friction-free-model-selection-ux-2026-05-12 · Phase 2) —
// TTS quality tier slider settings card.
//
// Same 5-tick pattern as STT/LLM. Ladder:
//   Budget   = macOS say        (offline · $0/char)
//   Balanced = openai-tts       ($15/M chars)
//   Better   = openai-tts-hd    ($30/M chars)
//   Best     = elevenlabs flash ($20/M chars · 75ms · 32 langs)
//   Loaded   = elevenlabs multilingual v2 ($20/M chars · long-form)
//
// Voice ID picker (M2-2b) is orthogonal — this card only controls the
// *model* (quality / latency / language coverage), not the voice
// identity. Per-character cost projection requires a typical-day char
// estimate; until the cost-tracker subscriber lands, the card shows a
// per-million-chars rate instead of a live monthly figure.

import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { SettingsCard, SyncNote } from './SettingsCard';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import {
  DEFAULT_MODEL_TIER,
  MODEL_TIERS,
  MODEL_TIER_LABELS,
  TTS_TIER_MAP,
  modelTierRank,
  projectTtsMonthlyCost,
  type ModelTier,
} from '@/lib/model-tier-spec';
import {
  activeTtsTier,
  loadModelTierPrefs,
  saveModelTierPrefs,
  type ModelTierPrefs,
} from '@/lib/model-tier-prefs';
import {
  hydrateFromDaemon,
  pushTtsTierToDaemon,
  type DaemonHttpConfig,
  type SyncStatus,
} from '@/lib/model-tier-sync';

const TICK_COUNT = MODEL_TIERS.length;

function tierAtIndex(index: number): ModelTier {
  const clamped = Math.max(0, Math.min(TICK_COUNT - 1, Math.round(index)));
  return MODEL_TIERS[clamped] as ModelTier;
}

function formatRatePerMillion(usdPerChar: number): string {
  if (!Number.isFinite(usdPerChar) || usdPerChar <= 0) return 'free';
  return `$${(usdPerChar * 1_000_000).toFixed(0)}/M chars`;
}

export function TtsModelTierCard(): React.ReactNode {
  const t = useWords();
  const { config } = useDaemon();
  const httpCfg: DaemonHttpConfig = useMemo(() => ({
    baseUrl: config.baseUrl,
    ...(config.token ? { token: config.token } : {}),
  }), [config.baseUrl, config.token]);

  const [prefs, setPrefs] = useState<ModelTierPrefs>(loadModelTierPrefs);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');

  useEffect(() => {
    setPrefs(loadModelTierPrefs());
    let cancelled = false;
    void (async () => {
      const merged = await hydrateFromDaemon(httpCfg);
      if (cancelled || !merged) return;
      setPrefs(merged);
      setSyncStatus('synced');
    })();
    return () => { cancelled = true; };
  }, [httpCfg]);

  const active = activeTtsTier(prefs);
  const activeSpec = TTS_TIER_MAP[active];
  const usingDefault = prefs.tts === undefined;
  const rank = modelTierRank(active);

  const commitTier = (tier: ModelTier) => {
    const next = saveModelTierPrefs({ tts: tier });
    setPrefs(next);
    setSyncStatus('syncing');
    debugLog('settings.model-tier.tts.update', { tts: tier });
    void pushTtsTierToDaemon(httpCfg, tier).then(setSyncStatus);
  };

  const onSliderChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const tier = tierAtIndex(Number(event.target.value));
    if (tier === active) return;
    commitTier(tier);
  };

  const onReset = () => {
    const next = saveModelTierPrefs({ tts: undefined as unknown as ModelTier });
    setPrefs(next);
    setSyncStatus('syncing');
    debugLog('settings.model-tier.tts.reset');
    void pushTtsTierToDaemon(httpCfg, null).then(setSyncStatus);
  };

  // Phase 2: cost preview uses a "100 chars/day" typical-user heuristic
  // until the TTS cost-tracker subscriber feeds the daily char estimate.
  // Surfacing the per-million rate keeps the trade-off visible today.
  const rateLabel = formatRatePerMillion(activeSpec.usdPerCharacter);

  return (
    <SettingsCard
      data-testid="tts-model-tier-card"
      title={t('Voice playback quality')}
      lead={t('How good, and how expensive, the spoken answers are.')}
      actions={(
        <>
          <SyncNote status={syncStatus} testId="tts-model-tier-sync-status" />
          <Button
            type="button"
            variant="ghost"
            onClick={onReset}
            disabled={usingDefault}
            title={t('Back to {name}', { name: t(MODEL_TIER_LABELS[DEFAULT_MODEL_TIER]) })}
            data-testid="tts-model-tier-reset"
          >
            {t('Reset')}
          </Button>
        </>
      )}
    >
      <div>
        <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
          <span className="font-medium">
            {t(MODEL_TIER_LABELS[active])}
            {usingDefault && (
              <span className="ml-2 text-xs font-normal text-muted-foreground" data-testid="tts-model-tier-default-badge">{t('Chosen for you')}</span>
            )}
          </span>
          <span className="text-xs tabular-nums text-muted-foreground" data-testid="tts-model-tier-rate">
            {rateLabel}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={TICK_COUNT - 1}
          step={1}
          value={rank}
          onChange={onSliderChange}
          data-testid="tts-model-tier-slider"
          aria-label={t('Voice playback quality')}
          aria-valuemin={0}
          aria-valuemax={TICK_COUNT - 1}
          aria-valuenow={rank}
          aria-valuetext={t(MODEL_TIER_LABELS[active])}
          className="w-full"
        />
        <div className="flex justify-between text-[11px] text-muted-foreground" data-testid="tts-model-tier-tick-labels">
          {MODEL_TIERS.map((tier) => (
            <span key={tier} className={tier === active ? 'font-semibold text-foreground' : undefined}>
              {t(MODEL_TIER_LABELS[tier])}
            </span>
          ))}
        </div>
      </div>
      <div className="text-xs text-muted-foreground">
        <p data-testid="tts-model-tier-rationale">{t(activeSpec.rationale)}</p>
        <p data-testid="tts-model-tier-model-id">
          {t('Provider:')} <span className="font-mono">{activeSpec.provider}</span>
          <span className="ml-1">· {t('Model:')} <span className="font-mono">{activeSpec.model}</span></span>
        </p>
      </div>
    </SettingsCard>
  );
}

// Re-export so future Phase-3 BudgetGuard can pull the projection
// helper without taking a transitive dep on the card module.
export { projectTtsMonthlyCost };
