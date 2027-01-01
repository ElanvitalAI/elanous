'use client';

import { useState } from 'react';
import { useWords } from '@/lib/screen-words';
import type { CalendarEvent, SecretaryCard as SecretaryCardData, SecretaryGuessedSettings } from '../../../../../../src/secretary/first-run-types';

export interface SecretaryCardProps {
  initial: SecretaryCardData;
  onUpdateGuessed?: (patch: Partial<SecretaryGuessedSettings>) => void;
  onTurnOffMorning?: (scheduleId: string) => Promise<void> | void;
  onChangeMorningTime?: (scheduleId: string, time: string) => Promise<void> | void;
  onConnectAi?: () => void;
  onRetry?: () => void;
  onViewConnections?: () => void;
}

/** First card and morning schedule card emitted by the secretary bot. */
export function SecretaryCard({
  initial,
  onUpdateGuessed,
  onTurnOffMorning,
  onChangeMorningTime,
  onConnectAi,
  onRetry,
  onViewConnections,
}: SecretaryCardProps) {
  const words = useWords();
  const [card, setCard] = useState(initial);
  const [showTomorrow, setShowTomorrow] = useState(false);
  const [editingGuessed, setEditingGuessed] = useState(false);
  const [timeZone, setTimeZone] = useState(initial.guessed.timeZone);
  const [workingHours, setWorkingHours] = useState(initial.guessed.workingHours);

  const mailDraft = buildSecretaryMailDraftForBrowser({
    to: '',
    subject: words('Today'),
    body: card.today.map((e) => `${e.start} ${e.title}`).join('\n'),
  });

  const saveGuessed = () => {
    const patch = { timeZone, workingHours };
    setCard((prev) => ({ ...prev, guessed: { ...prev.guessed, ...patch } }));
    setEditingGuessed(false);
    onUpdateGuessed?.(patch);
  };

  if (card.errorReason) {
    return (
      <div className="space-y-2 rounded-lg border border-destructive/40 p-3 text-sm" data-el="secretary.cardError">
        <p className="text-destructive">{card.errorReason === 'not-connected' ? words('Connect a calendar to fill this card.') : words('Could not read calendar: {why}', { why: String(card.errorReason) })}</p>
        <div className="flex gap-2">
          {onRetry && (
            <button type="button" onClick={onRetry} className="rounded border border-border px-2 py-1 text-xs">
              {words('Retry')}
            </button>
          )}
          {onViewConnections && (
            <button type="button" onClick={onViewConnections} className="rounded border border-border px-2 py-1 text-xs">
              {words('View connections')}
            </button>
          )}
        </div>
      </div>
    );
  }

  const nextMeetingId = (card.today.find((ev) => !ev.wholeDay) ?? card.today[0])?.id;

  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm" data-el="secretary.card">
      <div className="font-semibold">{words('Today')}</div>
      {card.today.length === 0 ? (
        <p className="text-muted-foreground">{words('No events today')}</p>
      ) : (
        <ul className="space-y-1">
          {card.today.map((ev) => {
            const isNext = ev.id === nextMeetingId;
            const links = eventLinks(ev);
            return (
              <li
                key={ev.id}
                data-el={isNext ? 'secretary.nextMeeting' : undefined}
                className={isNext ? 'flex flex-nowrap items-center justify-between gap-2 whitespace-nowrap' : 'flex items-center justify-between gap-2'}
              >
                {isNext ? (
                  <span className="min-w-0 flex-1 truncate">{ev.title}</span>
                ) : (
                  <details className="min-w-0 flex-1" data-el="secretary.eventDetails">
                    <summary className="cursor-pointer break-words"><span>{ev.title}</span></summary>
                    <p className="text-xs text-muted-foreground">{ev.start} – {ev.end}</p>
                  </details>
                )}
                <span className="flex shrink-0 items-center gap-2">
                  {links.joinUrl && (
                    <a
                      href={links.joinUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-el={isNext ? 'secretary.nextMeeting.join' : undefined}
                      className="text-xs font-medium text-primary underline"
                    >
                      {words('Join')}
                    </a>
                  )}
                  {links.mapUrl && (
                    <a
                      href={links.mapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-el={isNext ? 'secretary.nextMeeting.map' : undefined}
                      className="text-xs font-medium text-primary underline"
                    >
                      {words('Map')}
                    </a>
                  )}
                  <span className="text-xs text-muted-foreground">{ev.start}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {card.clashes.map((clash) => (
        <p key={clash.time} className="rounded bg-amber-500/10 px-2 py-1 text-xs text-amber-700">
          {words('Clashes at {time}', { time: clash.time })}
        </p>
      ))}

      {card.free.map((slot) => (
        <p key={`${slot.start}-${slot.end}`} className="text-xs text-muted-foreground">
          {words('Free {start}~{end}', { start: slot.start, end: slot.end })}
        </p>
      ))}

      {card.notice && <p className="text-xs text-amber-700">{words(card.notice)}</p>}

      {card.tomorrow.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowTomorrow((prev) => !prev)}
            className="text-xs text-primary underline"
            data-el="secretary.toggleTomorrow"
          >
            {words('Tomorrow')} ({card.tomorrow.length})
          </button>
          {showTomorrow && (
            <ul className="mt-1 space-y-1">
              {card.tomorrow.map((ev) => (
                <li key={ev.id} className="flex justify-between gap-2 text-xs">
                  <span>{ev.title}</span>
                  <span className="text-muted-foreground">{ev.start}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {card.morningTime && card.scheduleId && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-xs">
          <span>{words('Every morning at {time}', { time: card.morningTime })}</span>
          {onTurnOffMorning && (
            <button type="button" onClick={() => void onTurnOffMorning(card.scheduleId!)} className="underline">
              {words('Turn off')}
            </button>
          )}
          {onChangeMorningTime && (
            <button type="button" onClick={() => void onChangeMorningTime(card.scheduleId!, card.morningTime!)} className="underline">
              {words('Change time')}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-el="secretary.guessedLine">
        {!editingGuessed ? (
          <>
            <span>
              {words('Known as: {name}, {language}, {timeZone}, {workingHours}', {
                name: card.guessed.name,
                language: card.guessed.language,
                timeZone: card.guessed.timeZone,
                workingHours: card.guessed.workingHours,
              })}
            </span>
            <button type="button" onClick={() => setEditingGuessed(true)} className="underline" data-el="secretary.editGuessed">
              {words('Edit')}
            </button>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <input value={timeZone} onChange={(e) => setTimeZone(e.target.value)} className="rounded border border-border px-1.5 py-0.5 text-xs" />
            <input value={workingHours} onChange={(e) => setWorkingHours(e.target.value)} className="rounded border border-border px-1.5 py-0.5 text-xs" />
            <button type="button" onClick={saveGuessed} className="rounded border border-border px-2 py-0.5 text-xs">
              {words('Save')}
            </button>
          </div>
        )}
      </div>

      {card.aiOffer?.offered && (
        <div className="flex items-center gap-2 text-xs" data-el="secretary.aiOffer">
          <span>{words('Connect an AI to talk with your secretary')}</span>
          {onConnectAi && (
            <button type="button" onClick={onConnectAi} className="underline">
              {words('Connect AI')}
            </button>
          )}
        </div>
      )}

      <div>
        <a href={mailDraft.mailtoUrl} className="text-xs text-primary underline" data-el="secretary.mailDraft">
          {words('Open mail draft')}
        </a>
      </div>
    </div>
  );
}

function safeHttpUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function isMapUrl(urlHref: string): boolean {
  try {
    const { hostname, pathname } = new URL(urlHref);
    return hostname === 'maps.apple.com' || hostname === 'maps.google.com' || ((hostname === 'www.google.com' || hostname === 'google.com') && /^\/maps(?:\/|$)/u.test(pathname));
  } catch {
    return false;
  }
}

function eventLinks(ev: CalendarEvent): { joinUrl?: string; mapUrl?: string } {
  const joinUrl = safeHttpUrl(ev.joinUrl);
  const directMap = safeHttpUrl(ev.mapUrl);
  if (directMap) return { joinUrl, mapUrl: directMap };
  const loc = ev.location?.trim();
  if (!loc) return { joinUrl };
  const locUrl = safeHttpUrl(loc);
  if (locUrl) return { joinUrl: joinUrl ?? (isMapUrl(locUrl) ? undefined : locUrl), ...(isMapUrl(locUrl) ? { mapUrl: locUrl } : {}) };
  if (/^https?:\/\//iu.test(loc)) return { joinUrl };
  return { joinUrl, mapUrl: `https://maps.apple.com/?q=${encodeURIComponent(loc)}` };
}

function buildSecretaryMailDraftForBrowser(input: { to: string; subject: string; body: string }): { mailtoUrl: string; sent: false } {
  const params = new URLSearchParams({ subject: input.subject, body: input.body });
  const recipient = input.to.trim().replace(/[\r\n?#]/g, '');
  return { mailtoUrl: `mailto:${recipient}?${params.toString()}`, sent: false };
}
