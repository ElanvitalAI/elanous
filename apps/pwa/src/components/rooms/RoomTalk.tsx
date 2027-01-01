'use client';

// ROOMS-ONE-PERSON-AND-BOTS (내부 문서 `ELANOUS-ROOMS` §8) — the parts of a room that belong to bots: who they are, the one card
// of several bots answering in turn, the answer that is being written, whom to invite, and the server's lines in the person's words.
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Check, ChevronDown, ChevronRight, Clock, Plus, Square } from 'lucide-react';
import { AnswerWords } from '@/components/chat/ChatMessage';
import { ScheduleCard } from '@/components/chat/blocks/ScheduleCard';
import { SayInChat } from '@/components/chat/blocks/ChatChoices';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useKorean, useWords } from '@/lib/screen-words';
import { approvalTitle } from '@/components/chat/approval-title';
import { DrawingChanged } from '@/components/design/DrawingChanged';
import { cn } from '@/lib/utils';
import type { RoomAgentView, RoomLiveTurnView, RoomMessageView } from '@/lib/rooms-client';
import { firstWords, openAnswer, type RoomWork, type RoomWorkPart } from '@/lib/rooms-view';
import type { AskWords } from '../../../../../src/acp/ask-in-words';
import { askedTool, serverLine } from '../../../../../src/rooms/room-talk';

const TONES = ['bg-primary/10 text-primary', 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300', 'bg-amber-500/15 text-amber-700 dark:text-amber-300', 'bg-sky-500/15 text-sky-700 dark:text-sky-300', 'bg-violet-500/15 text-violet-700 dark:text-violet-300'];

/** The first letter of a name on the colour that name always has. */
export function Face({ address, label, small = false }: { address: string; label: string; small?: boolean }) {
  const person = address.startsWith('human:');
  const tone = TONES[[...address].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 9973, 7) % TONES.length];
  return <span aria-hidden className={cn('flex shrink-0 items-center justify-center rounded-full font-semibold', small ? 'h-6 w-6 text-[11px]' : 'h-8 w-8 text-sm', person ? 'bg-primary text-primary-foreground' : tone)}>
    {[...label.trim()][0]?.toUpperCase() ?? '?'}
  </span>;
}

/** An answer drawn with the chat's own parts. A pressed choice or a next line is said in the room, to the bot that offered it. */
export function RoomAnswer({ text, arriving = false, onSay }: { text: string; arriving?: boolean; onSay?: (line: string) => void }) {
  return <SayInChat.Provider value={onSay ?? null}><AnswerWords text={text} by="bot" arriving={arriving} /></SayInChat.Provider>;
}

function State({ state }: { state: RoomWorkPart['state'] }) {
  const t = useWords();
  if (state === 'done') return <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-300"><Check className="size-3.5" aria-hidden />{t('Done')}</span>;
  if (state === 'working') return <span className="flex items-center gap-1.5 font-medium text-primary"><span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />{t('Working')}</span>;
  if (state === 'waiting') return <span className="text-muted-foreground">{t('Waiting for its turn')}</span>;
  return <span className={state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>{t(state === 'failed' ? 'No answer' : 'Stopped')}</span>;
}

export function StopButton({ onStop }: { onStop: () => void }) {
  const t = useWords();
  return <Button type="button" variant="outline" size="sm" data-el="room-stop" onClick={onStop}><Square aria-hidden />{t('Stop the work')}</Button>;
}

/** Several bots called in one line: one card. What they said to each other is folded; pressing a bot opens its answer in place. */
export function WorkCard({ work, nameOf, onStop, onAgain, onSay, onAutomations, onBeside }: {
  onBeside?: (href: string) => void;  onAutomations?: () => void; work: RoomWork; nameOf: (address: string) => string; onStop: () => void; onAgain: (agent: string) => void; onSay: (agent: string, line: string) => void;
}) {
  const t = useWords();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const shown = openAnswer(work)?.id;
  const answered = new Set(work.parts.filter((p) => p.answer).map((p) => p.agent)).size;
  const botCount = new Set((work.trigger.to ?? []).filter((agent) => agent.startsWith('bot:'))).size;
  const folded = work.parts.filter((p) => p.answer && p.answer.id !== shown);
  const all = folded.length > 0 && folded.every((p) => open.has(p.agent));
  const flip = (agent: string) => setOpen((was) => { const next = new Set(was); if (!next.delete(agent)) next.add(agent); return next; });
  return (
    <section data-el="room-work" data-active={work.active || undefined} className="mx-4 my-2 max-w-3xl overflow-hidden rounded-lg border border-border bg-card md:ml-14">
      <header className="flex min-h-10 items-center justify-between gap-2 border-b border-border px-3 py-1">
        <h3 className="text-sm font-semibold">{work.parts.some((p) => p.debate) ? t(work.active ? 'Debate in progress' : 'Debate turns') : t(work.active ? '{count} bots are answering in turn' : answered < botCount ? '{done} of {count} bots answered' : '{count} bots answered in turn', { count: botCount, done: answered })}</h3>
        {work.active ? <StopButton onStop={onStop} /> : null}
      </header>
      {!work.active && work.combined ? <div data-el="room-combined-answer" className="border-b border-border px-3 py-3"><h4 className="mb-1 text-sm font-semibold">한데 모은 답</h4><RoomAnswer text={work.combined.body} /></div> : null}
      <ul className="divide-y divide-border">
        {work.parts.map((part, index) => {
          const canOpen = !!part.answer && part.answer.id !== shown;
          const line = part.answer ? firstWords(part.answer.body) || t('Made something to look at') : part.text ? firstWords(part.text) : part.state === 'working' ? t('Reading what was said…') : '';
          const row = <>
            <Face address={part.agent} label={nameOf(part.agent)} small />
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-sm font-medium">{nameOf(part.agent)}</span>
              {line ? <span className="block truncate text-xs text-muted-foreground">{line}</span> : null}
            </span>
            <span className="shrink-0 text-xs"><State state={part.state} /></span>
            {canOpen ? <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open.has(part.agent) && 'rotate-90')} /> : null}
          </>;
          return (
            <li key={part.answer?.id ?? `${part.agent}-${index}`} data-el="room-work-part" data-state={part.state}>
              {canOpen
                ? <button type="button" aria-expanded={open.has(part.agent)} onClick={() => flip(part.agent)} className="flex min-h-12 w-full items-center gap-2 px-3 py-1.5 hover:bg-muted/50">{row}</button>
                : <div className={cn('flex min-h-12 items-center gap-2 px-3 py-1.5', part.state === 'working' && 'bg-primary/5')}>{row}</div>}
              {part.debate && part.text && !part.answer ? <div className="px-3 pb-3 md:pl-11"><RoomAnswer text={part.text} onSay={(said) => onSay(part.agent, said)} /></div> : null}
              {canOpen && open.has(part.agent) ? <div className="px-3 pb-3 md:pl-11"><RoomAnswer text={part.answer!.body} onSay={(said) => onSay(part.agent, said)} /></div> : null}
              {canOpen && part.answer!.drawings ? <div className="px-3 pb-2 md:pl-11">{part.answer!.drawings.map((change) => <DrawingChanged key={change.board} change={change} onBeside={onBeside} />)}</div> : null}
              {canOpen ? <div className="px-3 md:pl-11"><RoomSchedule message={part.answer!} onChanged={onAutomations} /></div> : null}
              {part.state === 'failed' && !work.active ? <div className="px-3 pb-2 md:pl-11"><NoAnswer why={part.why ?? ''} onAgain={() => onAgain(part.agent)} /></div> : null}
            </li>
          );
        })}
      </ul>
      {folded.length ? (
        <button type="button" data-el="room-work-fold" aria-expanded={all} onClick={() => setOpen(all ? new Set() : new Set(folded.map((p) => p.agent)))}
          className="flex min-h-8 w-full items-center gap-1.5 border-t border-border px-3 text-xs font-medium text-primary hover:bg-muted/50">
          <ChevronDown aria-hidden className={cn('size-3.5 transition-transform', all && 'rotate-180')} />
          {all ? t('Fold what they said') : t('See what they said to each other ({count})', { count: folded.length })}
        </button>
      ) : null}
    </section>
  );
}

/** ROOMS-BOT-TOOLS — a bot asks before it does something. What would be done is shown while the question waits; the room keeps only the question and the answer. */
const detailBox = 'max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs break-words whitespace-pre-wrap';
export function ToolAsk({ message, name, detail, plain, answer, onAnswer }: { message: RoomMessageView; name: string; detail?: string; plain?: AskWords; answer?: string; onAnswer?: (choice: string) => void }) {
  const t = useWords();
  const korean = useKorean();
  const [busy, setBusy] = useState(false);
  const tool = approvalTitle(askedTool(message.body), korean, t);
  const open = detail !== undefined && !answer;
  return (
    <div data-el="room-ask" data-open={open || undefined} className="my-1 max-w-md rounded-lg border border-border bg-card p-3">
      <p className="text-sm font-semibold">{t(open ? '{bot} asks before doing this' : '{bot} asked before doing this', { bot: name })}</p>
      <p className="text-sm" data-el="room-ask.plain">{open && plain ? t(plain.words, plain.vars) : tool.label}</p>
      {open && detail ? plain ? (
        <details data-el="room-ask.exact" open={plain.open} className="mt-1 text-xs">
          <summary className="cursor-pointer py-2 text-muted-foreground md:py-1">{t('Exactly what it does')}</summary>
          <p data-el="room-ask.detail" className={detailBox}>{detail}</p>
        </details>
      ) : <p data-el="room-ask.detail" className={`mt-1 ${detailBox}`}>{detail}</p> : null}
      {open && tool.unknown ? <p role="alert" className="text-xs">{t('This action has no name, so it cannot be allowed. Reject it and ask again.')}</p> : null}
      {open ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {message.card!.options.filter((o) => o.key === 'no' || !tool.unknown).map((o, i) => (
            <Button key={o.key} type="button" size="sm" variant={i === 0 && o.key !== 'no' ? 'default' : 'outline'} disabled={busy} data-choice={o.key} onClick={() => { setBusy(true); onAnswer?.(o.key); }}>{t(o.label)}</Button>
          ))}
        </div>
      ) : <p className="text-xs text-muted-foreground">{t(answer === 'no' ? 'You said no. It was not done.' : answer && answer !== 'over' ? 'You allowed it once.' : 'Nobody answered, so it was not done.')}</p>}
    </div>
  );
}

/** The answer that is being written now. */
export function LiveLine({ turn, label, onStop }: { turn: RoomLiveTurnView; label: string; onStop?: () => void }) {
  const t = useWords();
  const korean = useKorean();
  const doing = turn.doing ? approvalTitle(turn.doing, korean, t) : undefined;
  return (
    <div data-el="room-live" aria-live="off" className="mt-1.5 flex gap-2 px-4 pt-1">
      <div className="w-9 shrink-0"><Face address={turn.agent} label={label} /></div>
      <div className="min-w-0 flex-1">
        <div className="flex min-h-7 items-center gap-2">
          <span className="text-sm font-semibold">{label}</span>
          <span className="text-xs text-muted-foreground">{turn.asks ? t('Waiting for your answer') : doing ? doing.described ? t('Now: {step}', { step: doing.label }) : t('Working on it') : t(turn.text ? 'Writing…' : 'Reading what was said…')}</span>
          {onStop ? <span className="ml-auto"><StopButton onStop={onStop} /></span> : null}
        </div>
        {turn.text ? <RoomAnswer text={turn.text} arriving /> : null}
      </div>
    </div>
  );
}

/** Work that repeats, prepared by a bot: the chat's own card. Nothing runs before the person presses it. */
export function RoomSchedule({ message, onChanged }: { message: RoomMessageView; onChanged?: () => void }) {
  const t = useWords();
  if (message.schedule) return <div data-el="room-schedule"><ScheduleCard initial={message.schedule} onChanged={onChanged} /></div>;
  if (!message.scheduleRefused) return null;
  return <div data-el="room-schedule-refused" className="mt-1 text-xs text-muted-foreground">
    <p>{t('This time could not become an Automation. Every day, or one day of the week, from 06:00 to 22:59 works.')}</p>
    <details><summary className="cursor-pointer">{t('Details')}</summary><p className="break-words">{message.scheduleRefused}</p></details>
  </div>;
}

/** What stands under «No answer»: that is said already, so only a bot that cannot answer at all gets a sentence. */
function NoAnswer({ why, onAgain }: { why: string; onAgain?: () => void }) {
  const t = useWords();
  const off = /turned off|not found/.test(why);
  return <div className="space-y-1 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      {off ? <span className="text-muted-foreground">{t('This bot is turned off or was removed. Turn it on in Bots, or invite another one.')}</span> : null}
      {onAgain && !off ? <Button type="button" variant="outline" size="xs" data-el="room-ask-again" onClick={onAgain}>{t('Ask again')}</Button> : null}
    </div>
    {why && !off ? <details><summary className="cursor-pointer text-muted-foreground">{t('Details')}</summary><p className="break-words text-muted-foreground">{why}</p></details> : null}
  </div>;
}

/** A line of the server, with the names people see. */
export function ServerWords({ message, nameOf, meName, onAgain }: { message: RoomMessageView; nameOf: (address: string) => string; meName?: string; onAgain?: (agent: string) => void }) {
  const t = useWords();
  const line = serverLine(message.body);
  const who = (name: string) => (name === meName || name === 'human:owner' ? t('You') : name);
  let words: ReactNode = message.body;
  const mine = who(line && 'who' in line ? line.who : '') === t('You');
  if (line?.kind === 'invited') words = mine ? t('{bot} came into the room', { bot: nameOf(line.agent) }) : t('{who} invited {bot}', { who: who(line.who), bot: nameOf(line.agent) });
  else if (line?.kind === 'removed') words = mine ? t('{bot} left the room', { bot: nameOf(line.agent) }) : t('{who} let {bot} go', { who: who(line.who), bot: nameOf(line.agent) });
  else if (line?.kind === 'topic') words = line.topic ? t('What this room is for: {topic}', { topic: line.topic }) : t('The line about what this room is for was cleared');
  else if (line?.kind === 'chose') words = t('{who} chose «{choice}»', { who: who(line.who), choice: line.choice });
  else if (line?.kind === 'stopped') words = t('Stopped: {names}', { names: line.agents.map(nameOf).join(', ') });
  else if (line?.kind === 'automation') return <div data-el="room-automation-line" className="flex items-start gap-1.5 px-4 pb-0.5 pt-2 text-xs text-muted-foreground md:pl-14"><Clock aria-hidden className="mt-0.5 size-3.5 shrink-0" /><span className="whitespace-pre-line">{line.title}</span></div>;
  else if (line?.kind === 'paused') words = t('The bots stopped, because they answered only each other. Say something to go on.');
  else if (line?.kind === 'failed') {
    return <div data-el="room-no-answer" className="px-4 py-1 md:pl-14"><p className="text-sm">{t('{bot} could not answer.', { bot: nameOf(line.agent) })}</p><NoAnswer why={line.why} {...(onAgain ? { onAgain: () => onAgain(line.agent) } : {})} /></div>;
  }
  return <div className="px-4 py-0.5 text-xs text-muted-foreground md:pl-14">{words}</div>;
}

/** Whom to call into this room: the person's own bots first, one press each. */
export function InviteBots({ open, onOpenChange, agents, inRoom, onInvite, onRemove, own }: {
  open: boolean; onOpenChange: (open: boolean) => void; agents: readonly RoomAgentView[]; inRoom: readonly string[];
  onInvite: (address: string) => Promise<void>; onRemove: (agent: RoomAgentView) => void; own: boolean;
}) {
  const t = useWords();
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const bots = agents.filter((a) => a.bot && (!a.off || inRoom.includes(a.address)));
  const rest = agents.filter((a) => !a.bot);
  const press = async (to: string) => { setBusy(to); try { await onInvite(to); } finally { setBusy(null); } };
  const row = (a: RoomAgentView) => {
    const here = inRoom.includes(a.address);
    return (
      <li key={a.address} data-el="room-invite-row" className="flex min-h-14 items-center gap-3 border-b border-border py-2 last:border-0">
        <Face address={a.address} label={a.label} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{a.label}</div>
          {a.off ? <div className="text-xs text-muted-foreground">{t('Turned off')}</div> : a.about ? <div className="truncate text-xs text-muted-foreground">{a.about}</div> : null}
        </div>
        {here ? <span className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300"><Check className="size-3.5" aria-hidden />{t('In this room')}
          <Button type="button" variant="ghost" size="xs" onClick={() => onRemove(a)}>{t('Let go')}</Button></span>
          : <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void press(a.address)}>{t('Invite')}</Button>}
      </li>
    );
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] grid-cols-1 overflow-y-auto sm:max-w-lg" data-el="room-invite">
        <div>
          <DialogTitle className="text-base font-semibold">{t('Whom do you want here?')}</DialogTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">{t(own ? 'One press, and it answers in this room. It reads only this room, not your other conversations.' : 'It answers when somebody in this room calls it with @.')}</p>
        </div>
        {bots.length ? <ul>{bots.map(row)}</ul> : <p className="text-sm text-muted-foreground">{t('You have no bot yet. Make one, then call it here.')}</p>}
        <Link href="/bots" className="flex items-center gap-1.5 text-sm font-medium text-primary"><Plus className="size-4" aria-hidden />{t('Make a new bot')}</Link>
        {rest.length ? <div><h3 className="text-xs font-medium text-muted-foreground">{t('Programs on this computer')}</h3><ul>{rest.map(row)}</ul></div> : null}
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">{t('Invite by address')}</summary>
          <form onSubmit={(e) => { e.preventDefault(); if (address.trim()) void press(address.trim()).then(() => setAddress('')); }} className="mt-2 flex gap-2">
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t('elan:name · seat:ID · hand:ID')} aria-label={t('Agent address')} className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-sm" />
            <Button type="submit" variant="outline">{t('Invite')}</Button>
          </form>
        </details>
      </DialogContent>
    </Dialog>
  );
}
