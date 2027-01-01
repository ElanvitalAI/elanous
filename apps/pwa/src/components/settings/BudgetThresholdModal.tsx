'use client';

// M3-1 (PLAN-friction-free-model-selection-ux-2026-05-12 · Phase 3) —
// Budget threshold modal (pillar 4 · §3.4 + §4.4).
//
// Mounted by SettingsPanel via the BudgetGuardWatcher hook · displays
// when `GET /v1/budget/status` returns `warning` or `cap-exceeded`. UX
// offers the supported choices with the recommended fallback pre-selected.
//
//   💰 You've used $40 of $50 monthly cap (80%)
//   ◉ Switch to <fallback> tier for the rest of this month
//   ○ Continue at current tier (may exceed cap)
//   [Apply]  [Adjust cap]
//
// Do not offer local-only here until the workspace-wide restriction is enforced.

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import {
  MODEL_TIER_LABELS,
  formatMonthlyUsd,
  type ModelTier,
} from '@/lib/model-tier-spec';
import type { BudgetStatus } from '@/lib/budget-status';

export type BudgetThresholdChoice = 'switch' | 'continue';

export interface BudgetThresholdModalProps {
  status: Exclude<BudgetStatus, 'ok'>;
  /** Already-rounded percent (0..999) — daemon-provided. */
  percent: number;
  monthlyUsdCap: number;
  monthSoFarUsd: number;
  /** Pre-selected fallback tier ('budget' by default, see §3.4 M7). */
  recommendedFallback: ModelTier;
  notifyAtPct: number;
  /** Called with the user's chosen radio and selected fallback. */
  onApply: (choice: BudgetThresholdChoice, tier: ModelTier) => void;
  onAdjustCap: () => void;
  onDismiss: () => void;
}

export function BudgetThresholdModal(props: BudgetThresholdModalProps): React.ReactNode {
  const {
    status,
    percent,
    monthlyUsdCap,
    monthSoFarUsd,
    recommendedFallback,
    notifyAtPct,
    onApply,
    onAdjustCap,
    onDismiss,
  } = props;

  const [choice, setChoice] = useState<BudgetThresholdChoice>('switch');
  const applyRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    applyRef.current?.focus();
  }, []);

  const t = useWords();
  const isExceeded = status === 'cap-exceeded';
  const fallbackLabel = t(MODEL_TIER_LABELS[recommendedFallback]);
  const monthSoFarLabel = formatMonthlyUsd(monthSoFarUsd).replace('/mo', '');
  const capLabel = formatMonthlyUsd(monthlyUsdCap).replace('/mo', '');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="budget-threshold-title"
      aria-describedby="budget-threshold-summary"
      data-testid="budget-threshold-modal"
      data-status={status}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onDismiss();
        }
      }}
    >
      <div
        className={`w-full max-w-md rounded-lg border bg-card p-4 shadow-xl ${
          isExceeded
            ? 'border-rose-300 dark:border-rose-700'
            : 'border-amber-300 dark:border-amber-700'
        }`}
      >
        <h2
          id="budget-threshold-title"
          className={`mb-2 text-base font-semibold ${
            isExceeded
              ? 'text-rose-700 dark:text-rose-300'
              : 'text-amber-700 dark:text-amber-300'
          }`}
        >
          {t('You used {used} of {cap} this month ({percent}%)', { used: monthSoFarLabel, cap: capLabel, percent: Math.round(percent) })}
        </h2>

        <p
          id="budget-threshold-summary"
          className="mb-3 text-xs text-muted-foreground"
          data-testid="budget-threshold-summary"
        >
          {isExceeded
            ? t('You passed the cap. Elanous recommends «{name}» for the rest of this month.', { name: fallbackLabel })
            : t('You are past {percent}% of it. Elanous can switch to «{name}» to spend less.', { percent: notifyAtPct, name: fallbackLabel })}
        </p>

        <fieldset
          className="mb-4 space-y-1.5 text-xs"
          data-testid="budget-threshold-choices"
        >
          <legend className="sr-only">{t('What to do')}</legend>
          <RadioRow
            id="switch"
            label={t('Switch to «{name}» for the rest of this month', { name: fallbackLabel })}
            checked={choice === 'switch'}
            onSelect={() => setChoice('switch')}
          />
          <RadioRow
            id="continue"
            label={t('Go on as now (may cost more than the cap)')}
            checked={choice === 'continue'}
            onSelect={() => setChoice('continue')}
          />
        </fieldset>

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={onAdjustCap}
            data-testid="budget-threshold-adjust-cap"
          >
            {t('Change the cap')}
          </Button>
          <Button
            ref={applyRef}
            type="button"
            onClick={() => onApply(choice, recommendedFallback)}
            data-testid="budget-threshold-apply"
            className={
              isExceeded
                ? 'bg-rose-600 text-white hover:bg-rose-700'
                : 'bg-amber-600 text-white hover:bg-amber-700'
            }
          >
            {t('Apply')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function RadioRow(props: {
  id: BudgetThresholdChoice;
  label: string;
  checked: boolean;
  onSelect: () => void;
}): React.ReactNode {
  const { id, label, checked, onSelect } = props;
  return (
    <label
      className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 ${
        checked
          ? 'bg-muted'
          : 'hover:bg-muted'
      }`}
      data-testid={`budget-threshold-choice-${id}`}
    >
      <input
        type="radio"
        name="budget-threshold-choice"
        value={id}
        checked={checked}
        onChange={onSelect}
      />
      <span>{label}</span>
    </label>
  );
}
