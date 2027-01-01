'use client';

// CHAT-LOCKED-COPY — the switch «대화 사본을 내 공간에». Where the member server does not take copies yet, nothing of this card is shown.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { roomText } from '@/components/design/CloudLines';
import { useKorean, useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

interface CopyCard { readonly available: boolean; readonly on: boolean; readonly chats?: number; readonly bytes?: number; readonly usedBytes?: number; readonly limitBytes?: number; readonly lastCopyAt?: string; readonly needBytes?: number; readonly closed?: number; readonly working?: boolean; readonly ofThisComputer?: true; readonly offElsewhereAt?: string; readonly leaving?: boolean; readonly otherVault?: number; readonly refused?: string }
const PATH = '/v1/chat-copy', LOOK_AGAIN_MS = 2_000, LEAVING_MS = 15_000;
const GONE = 'Deleted. They no longer open. The server’s backups may keep them for some time.';
const LEFT = 'The copies are being removed. Nothing new is sent. This stays here until the server says that they are gone.';
const REFUSED: Readonly<Record<string, string>> = {
  'signed-out': 'Sign in to Elanous on the computer first.',
  'no-vault': 'Turn on the vault first: on the computer, File › Sign in to Elanous. It may be empty.',
  company: 'Chats of a company account get no copy.',
  'no-answer': 'The server did not answer. Nothing was turned on. Try again.',
  'not-open': 'This is not open yet. Nothing was sent.',
  'still-there': LEFT,
};

export function ChatCopyCard() {
  const t = useWords(), korean = useKorean(), client = useOptionalDaemon()?.client ?? null;
  const [card, setCard] = useState<CopyCard | null>(null), [asking, setAsking] = useState(false), [busy, setBusy] = useState(false), [said, setSaid] = useState<string | null>(null);
  const read = useCallback(async () => { if (!client) return; try { setCard(await client.fetchJson<CopyCard>(PATH)); } catch { setCard(null); } }, [client]);
  useEffect(() => { void read(); }, [read]);
  const working = card?.working === true, leaving = card?.leaving === true, seenLeaving = useRef(false);
  useEffect(() => {
    if (leaving) seenLeaving.current = true;
    else if (seenLeaving.current && card) { seenLeaving.current = false; if (!card.on) setSaid(GONE); }
    if (!working && !leaving) return;
    // wait-reason: the first copy goes up piece by piece, and the last ones are taken away: the card is read again until it is through
    const again = setTimeout(() => { void read(); }, working ? LOOK_AGAIN_MS : LEAVING_MS);
    return () => clearTimeout(again);
  }, [working, leaving, read, card]);
  if (!client || !card?.available) return null;

  const turn = async (on: boolean): Promise<void> => {
    setBusy(true); setSaid(null); setAsking(false);
    try {
      const now = await client.fetchJson<CopyCard>(PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) });
      setCard(now);
      setSaid(now.leaving && now.closed === 401 ? null : now.refused ? REFUSED[now.refused] ?? 'This could not be changed. Try again.' : on ? null : GONE);
    } catch { setSaid('This could not be changed. Try again.'); }
    setBusy(false);
  };
  const trouble = card.leaving ? (card.closed === 401 ? t('Switched off here, and nothing new is sent. Sign in to Elanous on this computer, and the copies still at the server are removed.') : said === LEFT ? null : t(LEFT)) : card.needBytes !== undefined ? t('Your space is full. {size} more is needed.', { size: roomText(card.needBytes) })
    : card.closed === 401 ? t('Sign in to Elanous on the computer again. New messages are not copied until then.')
    : card.closed !== undefined ? t('The last copy did not go up. It is tried again after the next answer.') : null;
  const numbers = [card.chats !== undefined && t(card.ofThisComputer ? '{count} chats copied from this computer. How many are at the server is not known now.' : '{count} chats copied', { count: card.chats }), card.bytes !== undefined && roomText(card.bytes), card.usedBytes !== undefined && card.limitBytes !== undefined && t('My space: {used} / {limit}', { used: roomText(card.usedBytes), limit: roomText(card.limitBytes) }),
    card.lastCopyAt && t('Last copy {time}', { time: new Date(card.lastCopyAt).toLocaleString(korean ? 'ko-KR' : 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) })].filter(Boolean).join(' · ');

  return (
    <SettingsCard title={t('Copies of chats in my space')} lead={t('Read your chats on your other devices, also while this computer is off.')} data-el="settings.chat-copy"
      actions={<input type="checkbox" role="switch" className="size-5" checked={card.on && !card.leaving} disabled={busy} aria-label={t('Copies of chats in my space')} onChange={() => { if (card.on) void turn(false); else { setSaid(null); setAsking(!asking); } }} />}>
      {asking && !card.on && <div role="group" aria-label={t('Copies of chats in my space')} className="space-y-2">
        <p className="text-sm">{t('A locked copy of your own chats is kept in your space. Every approved computer and phone that has this vault can read these chats, also while all your computers are off. The server cannot see words or titles, only counts, sizes and times. Turning this off deletes every copy.')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void turn(true)}>{t('Turn on')}</Button>
          <Button type="button" variant="outline" onClick={() => setAsking(false)}>{t('Cancel')}</Button>
        </div>
      </div>}
      {card.on && <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" data-el="settings.chat-copy.numbers">{working ? `${t('Copying…')} ${numbers}` : numbers}</p>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void turn(false)}>{t('Delete the copies now')}</Button>
      </div>}
      {card.on && !card.leaving && !!card.otherVault && <p role="status" className="text-xs text-muted-foreground" data-el="settings.chat-copy.other-vault">{t('{count} more chats are locked with another vault, the one of another computer of yours. This computer cannot open them.', { count: card.otherVault })}</p>}
      {card.on && trouble && <p role="status" className="text-xs text-error">{trouble}</p>}
      {!card.on && card.offElsewhereAt && !said && <p role="status" className="text-xs text-muted-foreground">{t('You turned this off on another computer. This one sends nothing any more.')}</p>}
      {said && <p role="status" className="text-xs text-muted-foreground">{t(said)}</p>}
    </SettingsCard>
  );
}
