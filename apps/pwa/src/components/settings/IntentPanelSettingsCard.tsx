'use client';

// IntentPanel display-mode setting (2026-05-09).
//
// User feedback (CV-3 dogfood): "showroom intent 표시 ... 고정 형태가
// 맞는지 고민 필요. 셋팅을 통해서 유저가 선택하는 것으로 하는 것이 필요".
// This card exposes the 3-mode toggle:
//
//   fixed  — always visible above ShowroomInput (default · pre-2026-05-09 behavior)
//   popup  — show only briefly after each turn (auto-dismiss)
//   off    — hidden entirely
//
// State source = `intent-panel-storage` localStorage shim. Cross-tab
// sync via the same StorageEvent fan-out. Subscribes on mount so a
// switch flip in another tab updates the active radio without needing
// a page refresh.

import { useEffect, useState } from 'react';

import {
  getIntentPanelDisplayMode,
  setIntentPanelDisplayMode,
  subscribeIntentPanelDisplayMode,
  type IntentPanelDisplayMode,
} from '@/components/intent-panel/intent-panel-storage';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

interface ModeOption {
  value: IntentPanelDisplayMode;
  label: string;
  blurb: string;
}

const OPTIONS: readonly ModeOption[] = [
  {
    value: 'fixed',
    label: 'Always',
    blurb: 'Stays above the message box.',
  },
  {
    value: 'popup',
    label: 'For a moment',
    blurb: 'Comes up for about 6 seconds after each answer, then goes away.',
  },
  {
    value: 'off',
    label: 'Never',
    blurb: 'Hidden. You only type.',
  },
];

export function IntentPanelSettingsCard() {
  const t = useWords();
  const [mode, setMode] = useState<IntentPanelDisplayMode>('fixed');
  // Hydration safety — start with the SSR default, sync from
  // localStorage on mount + cross-tab via storage events. Same
  // pattern as IntentPanel container + WelcomeCard.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    setMode(getIntentPanelDisplayMode());
    return subscribeIntentPanelDisplayMode(setMode);
  }, []);

  const choose = (next: IntentPanelDisplayMode): void => {
    setIntentPanelDisplayMode(next);
    setMode(next);
  };

  return (
    <SettingsCard
      data-testid="intent-panel-settings"
      title={t('Suggested next steps')}
      lead={t('When the six suggestion buttons are shown in the showroom.')}
    >
      <div role="radiogroup" aria-label={t('Suggested next steps')} className="space-y-1">
        {OPTIONS.map((opt) => {
          const active = mounted && mode === opt.value;
          return (
            <label
              key={opt.value}
              data-testid={`intent-panel-mode-${opt.value}`}
              className="flex items-start gap-2 text-sm"
              data-active={active ? 'true' : 'false'}
            >
              <input
                type="radio"
                name="intent-panel-display-mode"
                value={opt.value}
                checked={active}
                onChange={() => choose(opt.value)}
              />
              <span>
                {t(opt.label)}
                <span className="block text-xs text-muted-foreground">{t(opt.blurb)}</span>
              </span>
            </label>
          );
        })}
      </div>
    </SettingsCard>
  );
}
