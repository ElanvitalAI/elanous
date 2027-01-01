'use client';

// M2-3 (PLAN-friction-free-model-selection-ux-2026-05-12 · Phase 2) —
// Use-case preset card grid.
//
// 5 cards (Casual chat · Meeting notes · Medical dictation · Live
// caption · Sleep mode). 1-click applies the preset's STT/LLM/TTS
// tiers (and optionally voice id + budget cap) in a single daemon
// PUT. Subsequent slider drags can still fine-tune from the preset's
// starting point.
//
// "Active preset" banner shows when modelTier.preset is set so the
// user can see at a glance which bundle is current.

import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { MODEL_TIER_LABELS } from '@/lib/model-tier-spec';
import { SettingsCard, SyncNote } from './SettingsCard';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { PRESETS, PRESET_IDS, type PresetId, type PresetSpec } from '@/lib/preset-catalog';
import {
  pushPresetToDaemon,
  type DaemonHttpConfig,
  type SyncStatus,
} from '@/lib/model-tier-sync';

const STORAGE_KEY = 'elanous.active-preset';

function loadActivePreset(): PresetId | undefined {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return undefined;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    return PRESET_IDS.includes(raw as PresetId) ? (raw as PresetId) : undefined;
  } catch { return undefined; }
}

function saveActivePreset(id: PresetId | null): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    if (id === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, id);
  } catch { /* ignore */ }
}

export function PresetCardGrid(): React.ReactNode {
  const t = useWords();
  const { config } = useDaemon();
  const httpCfg: DaemonHttpConfig = useMemo(() => ({
    baseUrl: config.baseUrl,
    ...(config.token ? { token: config.token } : {}),
  }), [config.baseUrl, config.token]);

  const [activePreset, setActivePreset] = useState<PresetId | undefined>(
    loadActivePreset,
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');
  const [busy, setBusy] = useState<PresetId | null>(null);

  useEffect(() => {
    setActivePreset(loadActivePreset());
  }, []);

  const applyPreset = async (spec: PresetSpec) => {
    setBusy(spec.id);
    setSyncStatus('syncing');
    debugLog('settings.preset.apply', { id: spec.id });
    saveActivePreset(spec.id);
    setActivePreset(spec.id);
    const status = await pushPresetToDaemon(httpCfg, {
      id: spec.id,
      tiers: spec.tiers,
      ...(spec.ttsVoice ? { ttsVoice: spec.ttsVoice } : {}),
      ...(spec.monthlyUsdCap !== undefined ? { monthlyUsdCap: spec.monthlyUsdCap } : {}),
    });
    setSyncStatus(status);
    setBusy(null);
  };

  const clearPreset = async () => {
    setSyncStatus('syncing');
    debugLog('settings.preset.clear');
    saveActivePreset(null);
    setActivePreset(undefined);
    const status = await pushPresetToDaemon(httpCfg, null);
    setSyncStatus(status);
  };

  return (
    <SettingsCard
      data-testid="preset-card-grid"
      title={t('Quick presets')}
      lead={t('Sets listening, thinking, speaking, the voice and the monthly budget together. You can still change each one below.')}
      actions={<SyncNote status={syncStatus} testId="preset-sync-status" />}
    >
      {activePreset && (
        <div className="flex items-center justify-between gap-2 text-sm" data-testid="preset-active-banner">
          <span>{t('In use now:')} <strong className="font-semibold">{t(PRESETS[activePreset].label)}</strong></span>
          <Button type="button" variant="ghost" onClick={clearPreset} data-testid="preset-clear-active">
            {t('Clear preset')}
          </Button>
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-2" data-testid="preset-card-list">
        {PRESET_IDS.map((id) => {
          const spec = PRESETS[id];
          const isActive = activePreset === id;
          const isBusy = busy === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={isActive}
              onClick={() => applyPreset(spec)}
              disabled={isBusy}
              className={`rounded-lg border px-3 py-2 text-left ${isActive ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted'}`}
              data-testid={`preset-card-${id}`}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium">{t(spec.label)}</span>
                {isActive && !isBusy && <span className="text-[11px] text-muted-foreground">{t('In use')}</span>}
                {isBusy && <span className="text-[11px] text-muted-foreground">{t('Saving…')}</span>}
              </span>
              <span className="block text-xs text-muted-foreground">{t(spec.description)}</span>
              <span className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                {spec.tiers.stt && <span>{t('Listening')} {t(MODEL_TIER_LABELS[spec.tiers.stt])}</span>}
                {spec.tiers.llm && <span>{t('Thinking')} {t(MODEL_TIER_LABELS[spec.tiers.llm])}</span>}
                {spec.tiers.tts && <span>{t('Speaking')} {t(MODEL_TIER_LABELS[spec.tiers.tts])}</span>}
                {spec.monthlyUsdCap !== undefined && <span>{t('Up to ${amount} a month', { amount: spec.monthlyUsdCap })}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </SettingsCard>
  );
}
