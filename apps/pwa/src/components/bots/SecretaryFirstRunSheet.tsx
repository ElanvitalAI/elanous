'use client';

import { useState } from 'react';
import { buttonVariants } from '@/components/ui/button';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { useWords } from '@/lib/screen-words';
import type { SecretaryCard as SecretaryCardData } from '../../../../../src/secretary/first-run-types';

export interface SecretaryFirstRunSheetProps {
  botId: string;
  initialStep?: 1 | 2;
  defaultTime?: string;
  onConnectCalendar: (input: { choice: 'address' | 'file' | 'later'; address?: string; fileContent?: string }) => Promise<void>;
  onFinishMorning: (input: { time: string | null; weekends: boolean }) => Promise<SecretaryCardData>;
  onCloseHalfway: () => void;
}

/** Two-question first-run sheet shown right after creating a secretary bot. */
export function SecretaryFirstRunSheet({
  botId,
  initialStep = 1,
  defaultTime = '08:00',
  onConnectCalendar,
  onFinishMorning,
  onCloseHalfway,
}: SecretaryFirstRunSheetProps) {
  const words = useWords();
  const [step, setStep] = useState<1 | 2>(initialStep);
  const [choice, setChoice] = useState<'address' | 'file' | 'later'>('address');
  const [address, setAddress] = useState('');
  const [fileContent, setFileContent] = useState('');
  const [time, setTime] = useState(defaultTime);
  const [weekends, setWeekends] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitStep1 = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConnectCalendar({
        choice,
        ...(choice === 'address' ? { address } : {}),
        ...(choice === 'file' ? { fileContent } : {}),
      });
      setStep(2);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitStep2 = async (morningTime: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onFinishMorning({ time: morningTime, weekends });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label={step === 1 ? words('Which calendar?') : words('When in the morning?')}
      className="rounded-lg border border-border bg-card p-4"
      data-bot-id={botId}
      data-el="secretary.firstRunSheet"
    >
      <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
        <span data-el="secretary.step">{step}/2</span>
        <button type="button" aria-label={words('Close')} onClick={onCloseHalfway} className="size-6 rounded-md hover:bg-muted" data-el="secretary.closeHalfway">
          ×
        </button>
      </div>

      {step === 1 ? (
        <div className="space-y-3">
          <h2 className="text-sm font-semibold">{words('Which calendar?')}</h2>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="calendarChoice" checked={choice === 'address'} onChange={() => setChoice('address')} />
              <span>{words('Paste calendar address — read only')}</span>
            </label>
            {choice === 'address' && (
              <input
                type="url"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="https://..."
                aria-label={words('Calendar address')}
                className="h-8 w-full rounded-md border border-input bg-card px-3 text-sm"
                data-el="secretary.calendarAddress"
              />
            )}
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="calendarChoice" checked={choice === 'file'} onChange={() => setChoice('file')} />
              <span>{words('Upload calendar file (.ics) — today only')}</span>
            </label>
            {choice === 'file' && (
              <textarea
                value={fileContent}
                onChange={(e) => setFileContent(e.target.value)}
                aria-label={words('Calendar file text')}
                className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm"
                data-el="secretary.calendarFile"
              />
            )}
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="calendarChoice" checked={choice === 'later'} onChange={() => setChoice('later')} />
              <span>{words('Later')}</span>
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            {words('The secretary only reads your schedule. The address is kept in the vault.')}
          </p>
          {error && <ProblemLine said="It did not work. Check it and try again." raw={error} />}
          <button
            type="button"
            disabled={busy}
            onClick={() => void submitStep1()}
            className={buttonVariants()}
            data-el="secretary.connect"
          >
            {busy ? words('Reading calendar…') : words('Connect')}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <h2 className="text-sm font-semibold">{words('When in the morning?')}</h2>
          <div className="flex items-center gap-3">
            <input
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              data-el="secretary.morningTime"
            />
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={weekends} onChange={(e) => setWeekends(e.target.checked)} />
              <span>{words('Include weekends')}</span>
            </label>
          </div>
          {error && <ProblemLine said="It did not work. Check it and try again." raw={error} />}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void submitStep2(time)}
              className={buttonVariants()}
              data-el="secretary.start"
            >
              {words('Start as is')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void submitStep2(null)}
              data-el="secretary.startSilent"
            >
              {words('Start without notifications')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
