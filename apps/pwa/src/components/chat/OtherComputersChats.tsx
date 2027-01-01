'use client';

// CHATS-HQ-CHATS-IN-MAC-LIST — the chats of the person's other computer in a group of their own, newest first. A press opens the chat there, beside
// this menu: one goes on writing on that computer. Nothing of it is kept here. A company's computer and the person's own never share a group.
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { StatusDot } from '@/components/home/StatusDot';
import { askOtherChats, menuEnd, useOtherComputer } from '@/lib/other-computers';
import { useKorean, useWords } from '@/lib/screen-words';
import { MOST_OTHER_CHATS, type OtherWhy } from '../../../../../src/maturity/other-computer-chats';
import { chatName } from '@/lib/shared-name';
import { conversationTime, plainTitle } from './conversation-list-labels';

const WHY: Readonly<Record<OtherWhy, string>> = {
  connecting: 'Looking for its chats…',
  'signed-out': 'Sign in again to see its chats here.',
  'no-address': 'Your company has not set its address yet.',
  'bad-address': 'Its address is not inside your company network, so it was not asked.',
  'tailnet-off': 'This computer is not on your company network. Turn on Tailscale, then try again.',
  'hq-off': 'It does not answer. Its computer or its Elanous is off.',
  'not-ready': 'It does not give its chats yet. It needs a newer Elanous.',
  device: 'This computer is not approved there yet. Ask your administrator to add it.',
  busy: 'Too many tries. Wait a minute, then try again.',
  member: 'The Elanous account server does not answer.',
};
const FIRST_ROWS = 5; // not-policy: rows before «more», so this computer's own chats stay in sight
const MORE_ROWS = 20; // not-policy: one press shows this many more

export function OtherComputersChats({ query, inMenu }: { query: string; inMenu: boolean }) {
  const t = useWords(), korean = useKorean();
  const computer = useOtherComputer();
  const [folded, setFolded] = useState(false);
  const [shown, setShown] = useState(FIRST_ROWS);
  const wanted = query.trim().toLocaleLowerCase(), known = computer !== null;
  // The window reads the newest ones only. Before a press or a search needs older ones it is asked for them: one step ahead, all for a search.
  const need = Math.min(MOST_OTHER_CHATS, wanted ? MOST_OTHER_CHATS : shown + MORE_ROWS), told = useRef(FIRST_ROWS + MORE_ROWS);
  useEffect(() => {
    if (!known || told.current === need) return;
    told.current = need;
    askOtherChats({ verb: 'rows', count: need });
  }, [known, need]);
  if (!computer) return null;
  const chats = computer.chats
    .map((chat) => ({ ...chat, name: chatName(plainTitle(chat.title) || t('New chat'), t, chat.createdAt) }))
    .filter((chat) => chat.name.toLocaleLowerCase().includes(wanted))
    .sort((a, b) => Number(b.working) - Number(a.working) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (wanted && chats.length === 0) return null; // a search shows chats only
  const off = computer.state === 'off', why = computer.why, open = !folded || wanted !== '';
  const rows = wanted ? chats : chats.slice(0, shown), more = Math.min(MORE_ROWS, chats.length - shown);
  const name = t(computer.kind === 'company' ? 'Headquarters' : 'My other computer');
  const Chevron = open ? ChevronDown : ChevronRight;
  const line = `flex w-full items-center rounded-lg pl-3 pr-2 text-left ${inMenu ? 'h-7 text-[13px]' : 'min-h-11 text-sm'}`;
  return (
    <>
    <section aria-label={t('Chats of the headquarters')} data-elanous-other-computer={computer.kind} data-elanous-other-state={computer.state}>
      <button type="button" aria-expanded={open} onClick={() => setFolded(open)} className={`${line} gap-1.5 text-muted-foreground hover:bg-muted`}>
        <Chevron className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        {off && (!why || computer.seenAt) && <span data-elanous-other-off className="shrink-0 text-xs">{computer.seenAt ? t('Off now · {when}', { when: conversationTime(new Date(computer.seenAt).toISOString(), undefined, korean) }) : t('Off now')}</span>}
      </button>
      {why && !wanted && <div role="status" data-elanous-other-why={why} className={`break-keep pl-8 pr-2 pb-1 text-muted-foreground ${inMenu ? 'text-xs' : 'text-sm'}`}>
        {t(WHY[why])}
        {why !== 'connecting' && <> <button type="button" onClick={() => { if (why === 'signed-out') window.open?.('elanous://member/sign-in'); else askOtherChats({ verb: 'again' }); }}
          className={`font-medium text-link underline ${inMenu ? '' : 'min-h-11'}`}>{t(why === 'signed-out' ? 'Sign in' : 'Try again')}</button></>}
      </div>}
      {open && rows.length > 0 && <ul>
        {rows.map((chat) => {
          const here = computer.open === chat.id, when = conversationTime(chat.updatedAt, undefined, korean);
          return (
            <li key={chat.id}>
              <button type="button" disabled={off} data-elanous-other-chat={chat.id} aria-current={here ? 'page' : undefined}
                title={off ? t('The headquarters is off. This chat opens when it is back.') : `${chat.name} · ${name} · ${when}`}
                onClick={() => askOtherChats({ verb: 'open', id: chat.id, left: menuEnd() })}
                className={`${line} gap-2 ${here ? 'bg-primary/10 text-primary ring-1 ring-inset ring-primary/25' : off ? 'text-muted-foreground' : 'text-foreground hover:bg-muted'}`}>
                <span className="min-w-0 flex-1 truncate font-medium">{chat.name}</span>
                {chat.working && <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"><StatusDot status="running" label={t('Running')} />{t('working')}</span>}
              </button>
            </li>
          );
        })}
      </ul>}
      {open && !wanted && (more > 0 || shown > FIRST_ROWS) && <div className="flex">
        {more > 0 && <button type="button" onClick={() => setShown(shown + MORE_ROWS)} className={`${line} text-xs text-muted-foreground hover:bg-muted`}>{t('{count} more chats', { count: more })}</button>}
        {shown > FIRST_ROWS && <button type="button" onClick={() => setShown(FIRST_ROWS)} className={`${line} text-xs text-muted-foreground hover:bg-muted`}>{t('Fewer chats')}</button>}
      </div>}
    </section>
    {/* What follows in the menu is this computer's: with two computers in one list each part carries its name. */}
    <div data-elanous-this-computer className={`${line} mt-2 pl-8 font-semibold text-muted-foreground`}>{t('This computer')}</div>
    </>
  );
}
