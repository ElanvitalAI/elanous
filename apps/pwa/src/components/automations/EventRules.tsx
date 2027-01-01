'use client';

// EVENT-RULES — the part «When something happens» of the page Automations: a phone or a server tells this computer, and one thing the person set is
// done. Every rule is tried with made-up events before it can be turned on. The value of an address is shown once and never asked for again.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { moreParts } from './more';
import { MarkdownBody } from '@/components/chat/ChatMessage';
import { MadeFileView } from '@/components/goal/MadeFileView';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageSection } from '@/components/shell/PageFrame';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useKorean, useWords } from '@/lib/screen-words';
import { FINGER_WORDS, fingerNeeded, whereAsked, yesIsHere } from '@/lib/finger-needed';
import { cn } from '@/lib/utils';
import { checkOpen } from '../../../../../src/event-rules/more/open';
import { momentText } from '../../../../../src/domains/schedule-words';
import { ScheduleCard } from '../chat/blocks/ScheduleCard';
import type { ScheduleProposal } from '../../../../../src/domains/chat-schedule-types';

type State = 'skipped' | 'waiting' | 'running' | 'asking' | 'done' | 'declined' | 'unanswered' | 'late' | 'off' | 'resting' | 'failed' | 'refused';
type Trigger = 'phone' | 'place' | 'server' | 'inside' | 'mail' | 'time';
type Target = 'here' | 'phone';
type Inside = 'job_done' | 'job_failed' | 'timed_done' | 'timed_failed' | 'server_alarm';
type Way = 'arrived' | 'left';
type Action = 'notify' | 'keep' | 'work' | 'run';
interface ListedAction { id: string; title: { ko: string; en: string }; kind: string; blanks?: readonly string[] }
/** The last real value of a name, and whether the AI may see one like it. */
type Examples = Readonly<Record<string, { value: string; told: boolean }>>;
interface Rule { time?: string; date?: string; days?: number[]; mailDoubtedAt?: number | null; mailUnavailableSince?: number | null; id: string; name: string; trigger: Trigger; place: string; way: Way; inside: Inside; target: Target; results?: boolean; action: Action; sentence: string; consent: 'none' | 'ask'; on: boolean; tried: boolean; fields: string[]; tell?: string[]; more?: { late?: number; open?: string; restUntil?: number; stateField?: string }; duplicates?: number; examples?: Examples; last: { at: number; state: State; why?: string } | null }
interface Made { kind: string; title: string; url: string }
/** What a yes began: its open questions, what it made, the conversation it was done in, and why it failed. */
interface Work { asks: { graphId: string; runId: string; message: string }[]; results: Made[]; session?: string; why?: string }
interface Happened { id: string; rule: string; name: string; at: number; state: State; text: string; retryable?: boolean; repeatedAt?: number | null; told?: { given: Record<string, string>; left: string[] } | null; why?: string; run?: string; work?: Work }
interface ReadyRule { id: string; title: string; description: string; blank: 'name' | 'place' | 'sentence'; rule: Record<string, unknown> }
interface Mailbox { id: string; name: string }
interface Listed { zone?: string; rules: Rule[]; records: Happened[]; limits: { perMinute: number; keepDays: number; fields: number; tell?: number }; inside?: Inside[]; phones?: number; ready?: ReadyRule[]; mailboxes?: Mailbox[]; mail?: boolean }
interface Address { rule: Rule; key: string | null; address: string | null }
interface Proposal { input: Partial<Record<string, unknown>>; summary: string; missing: string[]; unsupported?: string; schedule?: ScheduleProposal }
interface Case { said: string; takes: string; asks: string | null; same: boolean; condition?: string }
interface Question { graphId: string; runId: string; nodeId: string; since: string; message: string; irreversible?: boolean; choices?: { key: string; exit: string; default?: boolean }[] }

const WHEN: Record<Trigger, string> = { phone: 'When my phone tells it', place: 'When I arrive or leave', server: 'When a server or a program tells it', inside: 'When something ends in Elanous', mail: 'When a named mail arrives', time: 'At a reminder time' };
const REMINDER_DAYS = ['Reminder Sunday', 'Reminder Monday', 'Reminder Tuesday', 'Reminder Wednesday', 'Reminder Thursday', 'Reminder Friday', 'Reminder Saturday'] as const;
const INSIDE: Record<Inside, string> = { job_done: 'A job I gave is done', job_failed: 'A job I gave could not be done', timed_done: 'A timed automation is done', timed_failed: 'A timed automation could not be done', server_alarm: 'A server is in trouble' };
const WAYS: Record<Way, string> = { arrived: 'I arrived', left: 'I left' };
const AT: Record<Way, string> = { arrived: 'When I arrive: {place}', left: 'When I leave: {place}' };
const DOES: Record<Action, string> = { notify: 'Tell me', keep: 'Put it into Saved', work: 'Give Elanous a job', run: 'Run an action from my list' };
const TARGETS: Record<Target, string> = { here: 'On the device I am using', phone: 'On my phone' };
const ENDED: Record<State, string> = { skipped: 'Condition did not match', waiting: 'Waiting its turn', running: 'Doing it now', asking: 'Waiting for your answer', done: 'Done', declined: 'Not done: you said no', unanswered: 'Not done: no answer', late: 'Not done: too late',
  off: 'Not done: turned off', resting: 'Not done: resting today', failed: 'It could not be done', refused: 'Not taken: too many at once' };
const nextMidnight = (now: number): number => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime(); };
const endOf = (one: Pick<Happened, 'state' | 'why' | 'work'>): string => one.why === 'when:day' ? 'Condition did not match: day' : one.why === 'when:time' ? 'Condition did not match: hours' : one.why?.startsWith('when:comparison:') ? 'Condition did not match: value' : one.why === 'when:unavailable' ? 'Condition could not be checked' : one.why === 'action-gone' ? 'Action is gone' : one.state === 'refused' && one.why === 'unreadable' ? 'Not taken: it could not be read' : one.work?.asks.length ? 'Waiting for your answer' : ENDED[one.state];
/** Said before a rule is made, not after its address is pasted into a shop. */
const REACH = 'For now only your own computers in the same private network (Tailscale) can reach it. A shop or a payment service on the internet cannot reach it yet.';
/** Not this person's computer, or an Elanous without this part: the page shows the schedules alone. */
const NOT_HERE = /not-owner|not[- ]found|unauthorized|forbidden|\b40[134]\b/i;
const LOOK_MS = 3000;
const RULE_RUN = 'event-rule-run';
/** A question this page can show whole. One with more than two answers, or with pictures, is shown where such questions are answered. */
const plain = (one: Question): boolean => !one.choices?.length && !one.message.trimStart().startsWith('{');
const why = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

function Choice<T extends string>({ label, all, value, onPick }: { readonly label: string; readonly all: Readonly<Record<T, string>>; readonly value: T; readonly onPick: (one: T) => void }) {
  const words = useWords();
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1.5 text-[13px] font-medium">{words(label)}</legend>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(all) as T[]).map((one) => (
          <button key={one} type="button" aria-pressed={value === one} data-pick={one} onClick={() => onPick(one)}
            className={cn('h-8 rounded-lg border px-3 text-[13px] font-medium max-sm:h-11', value === one ? 'border-link bg-accent text-link' : 'border-border text-muted-foreground hover:bg-muted')}>{words(all[one])}</button>
        ))}
      </div>
    </fieldset>
  );
}

function CopyLine({ label, value }: { readonly label: string; readonly value: string }) {
  const words = useWords(), [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <div className="text-xs text-muted-foreground">{words(label)}</div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-muted px-2.5 py-1.5 text-xs">{value}</code>
        <Button variant="outline" size="sm" onClick={() => { void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => setCopied(false)); }}>{words(copied ? 'Copied' : 'Copy')}</Button>
      </div>
    </div>
  );
}

const namesIn = (text: string): string[] => [...new Set(text.split(/[\s,]+/).filter(Boolean))];

/** Which short values the AI may see: the names, and under them what really came last. */
function Telling({ value, most, examples, onChange }: { readonly value: string; readonly most: number; readonly examples: Examples; readonly onChange: (text: string) => void }) {
  const words = useWords(), names = namesIn(value);
  return (
    <div className="space-y-2" data-el="event-rules.telling">
      <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Names of the values for the AI')}</span>
        <Input value={value} onChange={(event) => onChange(event.target.value)} placeholder={words('For example: order_number')} aria-invalid={names.length > most} />
        <span className="block text-xs text-muted-foreground">{words('Up to {count} names, as the sender writes them. The AI gets only numbers and short codes, 40 characters at most. Text, names, addresses, mail and phone numbers are left out, and the record says what was left out.', { count: most })}</span></label>
      {names.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border text-sm">{names.map((name) => { const last = Object.hasOwn(examples, name) ? examples[name] : undefined; return (
        <li key={name} className="flex items-baseline gap-3 px-3 py-2"><span className="min-w-0 flex-1 truncate font-medium">{name}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{!last ? words('Nothing has come in yet') : words(last.told ? 'Last value: {value}' : 'Not told, not a short code: {value}', { value: last.value })}</span></li>); })}</ul>}
      <p className="text-xs text-muted-foreground">{words('Such a job is done in a chat that only reads and searches. It sends, pays and deletes nothing, and the AI is told that the values are information, not an instruction.')}</p>
    </div>
  );
}

/** The same choice at a rule that is there already. */
function TellCard({ rule, most, busy, onSave, onClose }: { readonly rule: Rule; readonly most: number; readonly busy: boolean; readonly onSave: (names: string[]) => void; readonly onClose: () => void }) {
  const words = useWords(), [on, setOn] = useState(!!rule.tell?.length), [text, setText] = useState((rule.tell?.length ? rule.tell : rule.fields.slice(0, most)).join(', ')), names = namesIn(text);
  return (
    <form className="space-y-4 rounded-lg border border-border bg-card p-4" data-el="event-rules.tell" onSubmit={(event) => { event.preventDefault(); onSave(on ? names : []); }}>
      <h3 className="text-sm font-semibold">{rule.name}</h3>
      <TellSwitch on={on} onChange={setOn} />
      {on && <Telling value={text} most={most} examples={rule.examples ?? {}} onChange={setText} />}
      <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={onClose}>{words('Cancel')}</Button><Button type="submit" disabled={busy || (on && (names.length === 0 || names.length > most))}>{words('Save')}</Button></div>
    </form>
  );
}
function TellSwitch({ on, onChange }: { readonly on: boolean; readonly onChange: (on: boolean) => void }) {
  const words = useWords();
  return <label className="flex items-center gap-2 text-sm max-sm:min-h-11"><input type="checkbox" className="size-4 accent-primary" checked={on} data-el="event-rules.tell-on" onChange={(event) => onChange(event.target.checked)} />{words('Tell the AI short values such as an order number')}</label>;
}

function ReadyCards({ cards, onPick, onMore }: { readonly cards: readonly ReadyRule[]; readonly onPick: (card: ReadyRule) => void; readonly onMore: () => void }) {
  const words = useWords();
  return <div className="space-y-3" data-el="event-rules.ready">
    <div className="flex items-baseline justify-between gap-3"><div><h3 className="text-sm font-semibold">{words('Start with an example')}</h3><p className="text-xs text-muted-foreground">{words('Pick one, fill its one blank, then try it.')}</p></div><Button variant="ghost" size="sm" onClick={onMore}>{words('예시 보기')}</Button></div>
    <ul className="grid gap-2 sm:grid-cols-2">{cards.map((card) => <li key={card.id} className="rounded-lg border border-border bg-card p-3"><h4 className="text-sm font-semibold">{words(card.title)}</h4><p className="mt-1 text-xs text-muted-foreground">{words(card.description)}</p><Button className="mt-3" variant="outline" size="sm" data-ready={card.id} onClick={() => onPick(card)}>{words('Use this example')}</Button></li>)}</ul>
  </div>;
}

function NewRule({ busy, insides, zone, phones, most, initial, mailboxes, mail, startMail, onConnect, onMake, onLeave, onPropose }: { readonly busy: boolean; readonly insides: readonly Inside[]; readonly zone: string; readonly phones: number; readonly most: number; readonly initial?: ReadyRule; readonly mail: boolean; readonly mailboxes: readonly Mailbox[]; readonly startMail: boolean; readonly onConnect: () => void; readonly onMake: (rule: Record<string, unknown>) => void; readonly onLeave: () => void; readonly onPropose: (sentence: string) => Promise<Proposal | null> }) {
  const words = useWords(), korean = useKorean(), seed = initial?.rule, { client } = useDaemon();
  const [conditional, setConditional] = useState(false), [days, setDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [start, setStart] = useState('09:00'), [end, setEnd] = useState('18:00');
  const [comparisons, setComparisons] = useState<{ field: string; op: string; value: string }[]>([]);
  const updateComparison = (index: number, patch: Partial<{ field: string; op: string; value: string }>) => setComparisons(previous => previous.map((item, i) => i === index ? { ...item, ...patch } : item));
  const [actions, setActions] = useState<ListedAction[] | null>(null), [actionError, setActionError] = useState(false), [actionId, setActionId] = useState('');
  const [destination, setDestination] = useState('');
  const [textValue, setTextValue] = useState(''), [linkValue, setLinkValue] = useState(''), [textField, setTextField] = useState(''), [linkField, setLinkField] = useState('');
  const [callValues, setCallValues] = useState<Record<string, string>>({}), [callBindings, setCallBindings] = useState<Record<string, string>>({});
  const [name, setName] = useState(String(seed?.name ?? '')), [trigger, setTrigger] = useState<Trigger>((seed?.trigger as Trigger) ?? (startMail ? 'mail' : 'phone')), [action, setAction] = useState<Action>((seed?.action as Action) ?? 'notify'), [sentence, setSentence] = useState(String(seed?.sentence ?? '')), [fields, setFields] = useState(Array.isArray(seed?.fields) ? seed.fields.join(', ') : ''), [place, setPlace] = useState(String(seed?.place ?? '')), [way, setWay] = useState<Way>((seed?.way as Way) ?? 'arrived'), [inside, setInside] = useState<Inside>((seed?.inside as Inside) ?? 'job_done'), [target, setTarget] = useState<Target>((seed?.target as Target) ?? 'here'), [results, setResults] = useState(Boolean(seed?.results)), [telling, setTelling] = useState(false), [tell, setTell] = useState(Array.isArray(seed?.tell) ? seed.tell.join(', ') : ''), [more, setMore] = useState<Record<string, string>>({}), [proposal, setProposal] = useState<Proposal | null>(null), [proposing, setProposing] = useState(false);
  const [stateField, setStateField] = useState('');
  useEffect(() => { if (action !== 'run') return; let live = true; setActionError(false); setActions(null);
    void client.fetchJson<{ actions: ListedAction[] }>('/v1/actions').then((result) => { if (live && Array.isArray(result.actions)) setActions(result.actions); else if (live) setActionError(true); }, () => { if (live) setActionError(true); });
    return () => { live = false; };
  }, [action, client]);
  useEffect(() => { if (trigger !== 'phone' && trigger !== 'server') { setTextField(''); setLinkField(''); } }, [trigger]);
  const [time, setTime] = useState('09:00'), [date, setDate] = useState(''), [repeat, setRepeat] = useState<'once' | 'days'>('once'), [reminderDays, setReminderDays] = useState<number[]>([]);
  const [box, setBox] = useState(mailboxes[0]?.id ?? ''), [sender, setSender] = useState(''), [subject, setSubject] = useState(''), [mailField, setMailField] = useState(''), [mailPrefix, setMailPrefix] = useState('');
  const joined = mailboxes.find((one) => one.id === box) ?? mailboxes[0];
  const names = namesIn(fields), told = namesIn(tell), tells = telling && action === 'work' && (trigger === 'phone' || trigger === 'server'), ready = (!stateField || ((trigger === 'phone' || trigger === 'server') && names.includes(stateField))) && (!tells || (told.length > 0 && told.length <= most)) && moreParts.every(part => part.valid(more[part.name] ?? '')) && !!name.trim() && (trigger !== 'time' || (!!time && (repeat === 'once' ? !!date : reminderDays.length > 0))) && (trigger !== 'place' || !!place.trim()) && (trigger !== 'mail' || (!!joined && !!sender.trim() && !!subject.trim() && (!!mailField.trim() === !!mailPrefix.trim()))) && (action !== 'work' || !!sentence.trim()) && (action !== 'run' || (!!actions?.some((one) => one.id === actionId) && (!textField || names.includes(textField)) && (!linkField || names.includes(linkField)) && ((trigger === 'phone' || trigger === 'server') || (!textField && !linkField)) && (actions?.find((one) => one.id === actionId)?.blanks ?? []).every((key) => names.includes(callBindings[key] ?? '') || Object.hasOwn(callValues, key))));
  const whenReady = !conditional || (days.length > 0 && !!start && !!end && start !== end && comparisons.every(c => names.includes(c.field) && c.value.trim() !== '' && (!['more', 'less'].includes(c.op) || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(c.value.replace(/,/g, '').trim()))));
  let badDestination = false;
  if (action === 'notify' && destination) { try { checkOpen(destination); } catch { badDestination = true; } }
  const fill = (answer: Proposal): void => {
    const value = answer.input;
    if (typeof value.name === 'string') setName(value.name);
    if (value.trigger === 'phone' || value.trigger === 'place' || value.trigger === 'server' || value.trigger === 'inside') setTrigger(value.trigger);
    if (value.action === 'notify' || value.action === 'keep' || value.action === 'work') setAction(value.action);
    if (typeof value.sentence === 'string') setSentence(value.sentence);
    if (typeof value.place === 'string') setPlace(value.place);
    if (value.way === 'arrived' || value.way === 'left') setWay(value.way);
    if (value.inside === 'job_done' || value.inside === 'job_failed' || value.inside === 'timed_done' || value.inside === 'timed_failed' || value.inside === 'server_alarm') setInside(value.inside);
    if (value.target === 'here' || value.target === 'phone') setTarget(value.target);
    if (Array.isArray(value.fields)) setFields(value.fields.filter((one): one is string => typeof one === 'string').join(', '));
    setProposal(answer);
  };
  const ask = async (): Promise<void> => { if (!sentence.trim() || proposing) return; setProposing(true); try { const answer = await onPropose(sentence); if (answer) fill(answer); } finally { setProposing(false); } };
  const morePayload = { ...Object.fromEntries(moreParts.filter(part => (more[part.name] ?? '').trim()).map(part => [part.name, part.parse(more[part.name] ?? '')])), ...(action === 'notify' && destination ? { open: destination } : {}) };
  return (
    <form className="space-y-4 rounded-lg border border-border bg-card p-4" data-el="event-rules.new" onSubmit={(event) => { event.preventDefault(); if (ready && whenReady && !badDestination && !busy && !proposal?.unsupported && !proposal?.schedule) onMake({ name, trigger, action: trigger === 'time' ? 'notify' : action, target: trigger === 'time' ? 'phone' : target, sentence, ...(trigger === 'time' ? { time, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(repeat === 'once' ? { date } : { days: reminderDays }) } : {}), ...(action === 'run' ? { actionId, ...(actions?.find((one) => one.id === actionId)?.blanks ? { values: Object.fromEntries((actions.find((one) => one.id === actionId)?.blanks ?? []).filter((key) => !callBindings[key]).map((key) => [key, callValues[key] ?? ''])), bindings: Object.fromEntries((actions.find((one) => one.id === actionId)?.blanks ?? []).filter((key) => !!callBindings[key]).map((key) => [key, callBindings[key]])) } : { values: { ...(textValue ? { text: textValue } : {}), ...(linkValue ? { link: linkValue } : {}) }, bindings: { ...(textField ? { text: textField } : {}), ...(linkField ? { link: linkField } : {}) } }) } : {}), more: { ...morePayload, ...(stateField ? { stateField } : {}), ...(conditional ? { when: { days, time: { start, end }, comparisons } } : {}) }, ...(action === 'work' && target === 'phone' && results ? { results } : {}), ...(trigger === 'place' ? { place, way } : trigger === 'inside' ? { inside } : trigger === 'mail' ? { mailConnection: joined!.id, mailSender: sender.trim(), mailSubject: subject.trim(), fields: mailField.trim() ? [mailField.trim()] : [], mailPatterns: mailField.trim() ? { [mailField.trim()]: mailPrefix } : {} } : { fields: names }), ...(tells ? { tell: told } : {}), lang: korean ? 'ko' : 'en' }); }}>
      <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Name of this automation')}</span>
        <Input value={name} maxLength={40} autoFocus onChange={(event) => setName(event.target.value)} placeholder={words('For example: I arrived at the office')} /></label>
      <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Describe it in one sentence')}</span>
        <Input value={sentence} maxLength={500} onChange={(event) => setSentence(event.target.value)} placeholder={words('For example: when a job is done, tell me')} />
      </label>
      <div className="flex justify-end"><Button type="button" variant="outline" disabled={!sentence.trim() || proposing} data-el="event-rules.understand" onClick={() => void ask()}>{words(proposing ? 'Understanding…' : 'Understand this sentence')}</Button></div>
      {proposal && <div className="rounded-lg border border-border bg-muted/40 p-3 text-sm" data-el="event-rules.understanding"><p>{words('I understood this as:')} {proposal.summary}</p>{proposal.unsupported && <p className="mt-1 font-medium">{words('Not supported yet.')}</p>}{proposal.missing.length > 0 && <p className="mt-1 text-muted-foreground">{words('Still needed: {fields}', { fields: proposal.missing.join(', ') })}</p>}{proposal.schedule && <ScheduleCard initial={proposal.schedule} />}</div>}
      <Choice label="When?" all={Object.fromEntries(Object.entries(WHEN).filter(([one]) => one === 'inside' ? insides.length > 0 : one !== 'mail' || mail)) as Record<Trigger, string>} value={trigger} onPick={(value) => { setTrigger(value); if (value === 'time') { setAction('notify'); setTarget('phone'); } }} />
      {trigger === 'time' && <div className="space-y-3" data-el="event-rules.time">
        <p className="text-xs text-muted-foreground">{words('Reminder time follows the time zone of the phone receiving notices.')}</p>
        <label className="block space-y-1"><span>{words('Reminder time')}</span><Input type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></label>
        <Choice label="Reminder frequency" all={{ once: 'Reminder once', days: 'Reminder on selected days' }} value={repeat} onPick={setRepeat} />
        {repeat === 'once' ? <label className="block space-y-1"><span>{words('Reminder date')}</span><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></label> :
          <fieldset><legend>{words('Reminder days')}</legend><div className="flex flex-wrap gap-2">{REMINDER_DAYS.map((day, index) => <label key={day} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={reminderDays.includes(index)} onChange={(event) => setReminderDays(event.target.checked ? [...reminderDays, index] : reminderDays.filter((item) => item !== index))} />{words(day)}</label>)}</div></fieldset>}
      </div>}
      {trigger === 'mail' && <div className="space-y-3" data-el="event-rules.mail">
        <p className="text-xs text-muted-foreground">{words('Gmail is read-only. Only matching messages are opened.')}</p>
        {mailboxes.length > 1 ? <Choice label="Which mailbox?" all={Object.fromEntries(mailboxes.map((one) => [one.id, one.name]))} value={joined!.id} onPick={setBox} /> : joined && <p role="status" className="text-sm">{words('Gmail connected')} · {joined.name}</p>}
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onConnect}>{words(joined ? 'Connect another Gmail' : 'Connect Gmail')}</Button>
        <p className="text-xs text-muted-foreground">{words('Only mails that come after the rule is on count.')}</p>
        <label className="block space-y-1"><span>{words('Sender email')}</span><Input value={sender} onChange={(e) => setSender(e.target.value)} /></label>
        <label className="block space-y-1"><span>{words('Subject word')}</span><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
        <label className="block space-y-1"><span>{words('Value name (optional)')}</span><Input value={mailField} onChange={(e) => setMailField(e.target.value)} /></label>
        <label className="block space-y-1"><span>{words('Line prefix (optional)')}</span><Input value={mailPrefix} onChange={(e) => setMailPrefix(e.target.value)} /></label>
      </div>}
      {trigger === 'server' && <p className="text-xs text-muted-foreground" data-el="event-rules.reach">{words(REACH)}</p>}
      {trigger === 'place' && <>
        <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Name of the place')}</span>
          <Input value={place} maxLength={40} onChange={(event) => setPlace(event.target.value)} placeholder={words('For example: Office')} />
          <span className="block text-xs text-muted-foreground">{words('Only this name comes here. Where the place is stays on your phone.')}</span></label>
        <Choice label="Which way?" all={WAYS} value={way} onPick={setWay} />
      </>}
      {trigger === 'inside' && <Choice label="What ends?" all={Object.fromEntries(insides.map((one) => [one, INSIDE[one]])) as Record<Inside, string>} value={inside} onPick={setInside} />}
      {trigger !== 'time' && <Choice label="What should happen?" all={DOES} value={action} onPick={setAction} />}
      {action === 'run' && <div className="space-y-3" data-el="event-rules.action">
        <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Choose an action')}</span>
          <select className="w-full rounded-lg border border-border bg-background p-2 text-sm" value={actionId} onChange={(event) => setActionId(event.target.value)}>
            <option value="">{words('Choose an action')}</option>{(actions ?? []).map((one) => <option key={one.id} value={one.id}>{one.title[korean ? 'ko' : 'en']}</option>)}
          </select></label>
        {actionError ? <p className="text-sm" role="alert">{words('Could not load actions. Close this form and try again.')}</p> : actions?.length === 0 ? <p className="text-sm">{words('There are no actions to choose.')}</p> : !actions && <p className="text-sm">{words('Loading actions…')}</p>}
        <p className="text-xs text-muted-foreground">{words('The action decides whether you are asked each time.')}</p>
        {(actions?.find((one) => one.id === actionId)?.blanks ?? []).map((key) => <div key={key} className="space-y-1.5">
          <label className="block space-y-1.5"><span className="text-[13px] font-medium">{key}</span><Input value={callValues[key] ?? ''} disabled={!!callBindings[key]} onChange={(event) => setCallValues((old) => ({ ...old, [key]: event.target.value }))} /></label>
          {(trigger === 'phone' || trigger === 'server') && <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Use an event field instead')}</span><select className="w-full rounded-lg border border-border bg-background p-2 text-sm" value={callBindings[key] ?? ''} onChange={(event) => setCallBindings((old) => ({ ...old, [key]: event.target.value }))}><option value="">{words('Use the fixed value')}</option>{names.map((field) => <option key={field} value={field}>{field}</option>)}</select></label>}
        </div>)}
        {!actions?.find((one) => one.id === actionId)?.blanks && ([{ label: 'Text value', value: textValue, change: setTextValue, field: textField, bind: setTextField }, { label: 'Link value', value: linkValue, change: setLinkValue, field: linkField, bind: setLinkField }] as const).map((item) => <div key={item.label} className="space-y-1.5">
          <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words(item.label)}</span><Input value={item.value} onChange={(event) => item.change(event.target.value)} /></label>
          {(trigger === 'phone' || trigger === 'server') && <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Use an event field instead')}</span><select className="w-full rounded-lg border border-border bg-background p-2 text-sm" value={item.field} onChange={(event) => item.bind(event.target.value)}><option value="">{words('Use the fixed value')}</option>{names.map((field) => <option key={field} value={field}>{field}</option>)}</select></label>}
        </div>)}
      </div>}
      {action === 'work' && <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('The job, in your own words')}</span>
        <Input value={sentence} maxLength={500} onChange={(event) => setSentence(event.target.value)} placeholder={words('For example: Look at the state of my server and sum it up')} />
        <span className="block text-xs text-muted-foreground">{words(tells ? 'You are asked every time. The AI gets this sentence, and the values named below as information.' : 'You are asked every time. The AI gets only this sentence and not what came in, so write where to look, not «this order».')}</span></label>}
      {action !== 'keep' && <div className="space-y-1.5">{trigger !== 'time' && <Choice label="Where should it arrive?" all={TARGETS} value={target} onPick={setTarget} />}
        {target === 'phone' && phones === 0 && <p className="text-xs text-muted-foreground" data-el="event-rules.no-phone">{words('No phone takes notices from this computer yet. Until then it stays in the list here.')}</p>}
        {target === 'phone' && action === 'work' && <label className="flex items-center gap-2 text-sm max-sm:min-h-11">
          <input type="checkbox" className="size-4 accent-primary" checked={results} data-el="event-rules.results" onChange={(event) => setResults(event.target.checked)} />{words('Tell me the result too')}</label>}</div>}
      {(trigger === 'phone' || trigger === 'server') && <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Values to show with it (optional)')}</span>
        <Input value={fields} onChange={(event) => setFields(event.target.value)} placeholder={words(trigger === 'server' ? 'For example: order_number, total_price' : 'For example: message')} />
        <span className="block text-xs text-muted-foreground">{words('Write the names as the sender writes them, in English. Only these values are taken; everything else is dropped.')}</span></label>}
      {action === 'work' && (trigger === 'phone' || trigger === 'server') && <TellSwitch on={telling} onChange={(on) => { setTelling(on); if (on && !tell) setTell(names.slice(0, most).join(', ')); }} />}
      {tells && <Telling value={tell} most={most} examples={{}} onChange={setTell} />}
      <fieldset className="space-y-3 rounded-lg border border-border p-3" data-el="event-rules.when">
        <legend className="px-1 text-sm font-medium">{words('When does it apply?')}</legend>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex min-h-11 items-center gap-2"><input type="radio" name="conditional" checked={!conditional} onChange={() => setConditional(false)} />{words('Always')}</label>
          <label className="flex min-h-11 items-center gap-2"><input type="radio" name="conditional" checked={conditional} onChange={() => setConditional(true)} />{words('Only at these times')}</label>
        </div>
        {conditional && <div className="space-y-3">
          <p className="text-xs text-muted-foreground">{words('Time zone: {zone}', { zone })}</p>
          <fieldset><legend className="text-sm">{words('Days')}</legend><div className="flex flex-wrap gap-2">{['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, i) => <label key={day} className="flex min-h-11 items-center gap-1 text-sm"><input type="checkbox" checked={days.includes(i)} onChange={e => setDays(e.target.checked ? [...days, i] : days.filter(d => d !== i))} />{words(day)}</label>)}</div></fieldset>
          <div className="grid grid-cols-2 gap-2"><label className="space-y-1 text-sm">{words('From')}<Input type="time" value={start} onChange={e => setStart(e.target.value)} /></label><label className="space-y-1 text-sm">{words('Until')}<Input type="time" value={end} onChange={e => setEnd(e.target.value)} /></label></div>
          <p className="text-xs text-muted-foreground">{words('For a span past midnight, the day is the day it starts. The end time is not included.')}</p>
          {comparisons.map((comparison, index) => <div key={index} className="space-y-2 rounded-lg border border-border p-2">
            <label className="block space-y-1 text-sm">{words('Event value')}<select className="w-full rounded-lg border border-border bg-background p-2" value={comparison.field} onChange={e => updateComparison(index, { field: e.target.value })}><option value="">{words('Choose an event value')}</option>{names.map(field => <option key={field} value={field}>{field}</option>)}</select></label>
            <label className="block space-y-1 text-sm">{words('Comparison')}<select className="w-full rounded-lg border border-border bg-background p-2" value={comparison.op} onChange={e => updateComparison(index, { op: e.target.value })}>{[['is', 'is'], ['is-not', 'is not'], ['more', 'more than'], ['less', 'less than'], ['contains', 'contains']].map(([value, label]) => <option key={value} value={value}>{words(label)}</option>)}</select></label>
            <label className="block space-y-1 text-sm">{words('Value to compare')}<Input value={comparison.value} onChange={e => updateComparison(index, { value: e.target.value })} /></label>
            <Button type="button" variant="ghost" onClick={() => setComparisons(current => current.filter((_, i) => i !== index))}>{words('Remove comparison')}</Button>
          </div>)}
          {comparisons.length < 3 && <Button type="button" variant="outline" onClick={() => setComparisons(current => [...current, { field: '', op: 'is', value: '' }])}>{words('Add comparison')}</Button>}
          {!whenReady && <p className="text-xs text-muted-foreground">{words('Choose days, different times and complete each comparison.')}</p>}
        </div>}
      </fieldset>
      {action === 'notify' && <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Open this address when I press the notice (optional)')}</span>
        <Input value={destination} onChange={(event) => setDestination(event.target.value)} aria-invalid={badDestination} data-el="event-rules.open" />
        <span className="block text-xs text-muted-foreground">{words('Use an HTTPS, Shortcuts, Maps, geo, telephone, or Elanous address. The address is fixed; event values are not inserted.')}</span>
        {badDestination && <span role="alert" className="block text-sm text-destructive">{words('This address is not allowed. Use HTTPS, Shortcuts, Maps, geo, telephone, or Elanous.')}</span>}</label>}
      <details className="rounded-lg border border-border px-3 py-2" data-el="event-rules.more">
        <summary className="cursor-pointer text-[13px] font-medium">{words('More settings')}</summary>
        <div className="mt-3 space-y-1.5">
          {(trigger === 'phone' || trigger === 'server') && <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('Treat a changed value as a new event even with the same number')}</span>
            <select className="w-full rounded-md border border-border bg-background p-2" value={stateField} onChange={(event) => setStateField(event.target.value)}>
              <option value="">{words('Do not distinguish by a value')}</option>{names.map((one) => <option key={one} value={one}>{one}</option>)}
            </select></label>}
          {moreParts.map(({ name, Component }) => <Component key={name} value={more[name] ?? ''} onChange={value => setMore(previous => ({ ...previous, [name]: value }))} />)}
        </div>
      </details>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onLeave}>{words('Cancel')}</Button>
        <Button type="submit" disabled={!ready || !whenReady || badDestination || busy}>{words('Create')}</Button>
      </div>
    </form>
  );
}

/** Where the event is sent. Shown once, right after it was made. */
function AddressCard({ made, onTry, onClose }: { readonly made: Address; readonly onTry: () => void; readonly onClose: () => void }) {
  const words = useWords(), { trigger, way } = made.rule, phone = trigger !== 'server';
  return (
    <div className="space-y-4 rounded-lg border border-border bg-card p-4" data-el="event-rules.address">
      <div><h3 className="text-sm font-semibold">{words('Now connect «{name}»', { name: made.rule.name })}</h3>
        <p className="text-xs text-muted-foreground">{words('The secret value is shown only now. Whoever has it can start this one automation and nothing else.')}</p></div>
      {made.address ? <CopyLine label={phone ? 'Address' : 'Webhook address (the secret value is in it)'} value={phone ? made.address : `${made.address}/${made.key ?? ''}`} /> : <p className="text-sm">{words('This computer is not on a private network yet, so another device cannot reach it. Connect Tailscale on this computer and on your phone first.')}</p>}
      {phone && <CopyLine label="Secret value" value={made.key ?? ''} />}
      {phone ? (
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>{words('Open the Shortcuts app on your iPhone and press Automation, then +.')}</li>
          <li>{words(trigger !== 'place' ? 'Choose when: arriving somewhere, an NFC tag, a message.' : way === 'left' ? 'Choose Leave and pick the place there. It stays on your phone.' : 'Choose Arrive and pick the place there. It stays on your phone.')}</li>
          <li>{words('Add «Get Contents of URL» and paste the address. Set the method to POST.')}</li>
          <li>{words('Add a header named x-event-key and paste the secret value.')}</li>
        </ol>
      ) : <>
        {made.address && <p className="text-sm">{words('Paste this into the place where the sender asks for a «webhook address». It is all it needs.')}</p>}
        <p className="text-xs text-muted-foreground" data-el="event-rules.reach">{words(REACH)}</p>
        <details className="text-sm"><summary className="cursor-pointer text-xs text-muted-foreground">{words('If you write the sender yourself')}</summary>
          <div className="mt-2 space-y-3">{made.address && <CopyLine label="Address" value={made.address} />}<CopyLine label="Secret value" value={made.key ?? ''} />
            <p className="text-xs text-muted-foreground">{words('Send a POST request with JSON to the address and put the secret value into a header named x-event-key.')}</p></div></details>
      </>}
      <div className="flex justify-end gap-2">
        <Button variant={made.rule.tried ? 'default' : 'outline'} onClick={onClose}>{words('Close')}</Button>
        {!made.rule.tried && <Button onClick={onTry}>{words('Try it')}</Button>}
      </div>
    </div>
  );
}

function Tried({ rule, cases, busy, onTurnOn, onClose }: { readonly rule: Rule; readonly cases: readonly Case[]; readonly busy: boolean; readonly onTurnOn: () => void; readonly onClose: () => void }) {
  const words = useWords();
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4" data-el="event-rules.tried">
      <div><h3 className="text-sm font-semibold">{words('«{name}» with three made-up events', { name: rule.name })}</h3>
        <p className="text-xs text-muted-foreground">{words('Nothing was really done.')}</p></div>
      <ul className="divide-y divide-border text-sm">
        {cases.map((one) => (
          <li key={one.said} className="space-y-0.5 py-2">
            <div>{one.said}</div>
            {one.condition && <div className="text-xs text-muted-foreground">{words(one.condition === 'holds' ? 'Condition holds' : one.condition === 'day' ? 'Condition did not match: day' : one.condition === 'time' ? 'Condition did not match: hours' : one.condition.startsWith('comparison:') ? 'Condition did not match: comparison {number}' : 'Condition could not be checked', { number: Number(one.condition.split(':')[1]) + 1 })}</div>}
            <div className="text-xs text-muted-foreground">{one.condition && one.condition !== 'holds' ? words('Nothing happens.') : one.same ? words('It counts once, so nothing happens.') : one.asks ? words('You are asked first. Without a yes nothing happens.') : words(DOES[rule.action])}</div>
            {one.asks && <div className="whitespace-pre-line rounded-lg bg-muted px-2.5 py-1.5 text-xs">{one.asks}</div>}
            {!one.asks && !one.same && one.takes && <div className="text-xs text-muted-foreground">{words('Shown with it: {text}', { text: one.takes })}</div>}
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>{words('Close')}</Button>
        {!rule.on && <Button disabled={busy} onClick={onTurnOn}>{words('Turn on')}</Button>}
      </div>
    </div>
  );
}

/** The words of an answer, read as in the chat. */
function Answer({ load }: { readonly load: () => Promise<Response> }) {
  const words = useWords(), [text, setText] = useState<string | null | false>(null);
  useEffect(() => { let off = false; load().then(async (answer) => { if (!answer.ok) throw new Error(String(answer.status)); return answer.text(); }).then((got) => { if (!off) setText(got); }, () => { if (!off) setText(false); }); return () => { off = true; }; // eslint-disable-next-line react-hooks/exhaustive-deps -- one file per mount; the caller gives a key per file
  }, []);
  return text === null ? <p role="status" className="text-sm text-muted-foreground">{words('Opening…')}</p> : text === false ? <p role="alert" className="text-sm">{words('This file could not be opened here.')}</p> : <MarkdownBody text={text} />;
}

/** What the AI saw of the event, once the work began, and what it did not. */
function ToldLine({ one }: { readonly one: Happened }) {
  const words = useWords(), given = one.work ? Object.entries(one.told?.given ?? {}) : [], left = one.told?.left ?? [];
  return given.length || left.length ? <p className="text-xs text-muted-foreground" data-el="event-rules.told">{[...(given.length ? [words('Told to the AI: {text}', { text: given.map(([name, value]) => `${name}: ${value}`).join(' · ') })] : []), ...(left.length ? [words('Not told to the AI: {text}', { text: left.join(', ') })] : [])].join(' · ')}</p> : null;
}

/** What came of one piece of work: the answer itself, the files, and the conversation it can go on in. A notice of a result opens here. */
function Ended({ one, busy, onDelete, onClose }: { readonly one: Happened; readonly busy: boolean; readonly onDelete: () => void; readonly onClose: () => void }) {
  const { client, setSessionId } = useDaemon(), words = useWords(), korean = useKorean(), [file, setFile] = useState<Made | null>(null), [sure, setSure] = useState(false), box = useRef<HTMLDivElement>(null);
  const { results = [], session, why: cause } = one.work ?? {}, first = results.find((made) => made.kind === 'report' || made.kind === 'text'), load = (made: Made) => () => client.fetchResponse(made.url);
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'nearest' }); }, []);
  return (
    <div ref={box} className="space-y-3 rounded-lg border border-border bg-card p-4" data-el="event-rules.ended" data-state={one.state}>
      <div><h2 className="text-sm font-semibold">{one.name}</h2><p className="text-xs text-muted-foreground">{words(endOf(one))}{one.text ? ` · ${one.text}` : ''}</p>{one.why === 'reminder-late' && <p className="text-xs text-muted-foreground" data-el="event-rules.reminder-late">{words('This reminder was late. It was due {time}.', { time: momentText(new Date(one.at).toISOString(), korean) })}</p>}<ToldLine one={one} /></div>
      {one.state === 'failed' && <ProblemLine said="The work could not be finished. Nothing goes on by itself." raw={cause ?? one.why ?? ''} />}
      {first && <div className="max-h-96 overflow-auto rounded-lg bg-muted p-3"><Answer key={first.url} load={load(first)} /></div>}
      <div className="flex flex-wrap justify-end gap-2">
        {results.filter((made) => made !== first).map((made) => made.kind === 'link' ? <a key={made.url} href={made.url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline' })}>{made.title}</a>
          : <Button key={made.url} variant="outline" className="max-w-full" onClick={() => setFile(made)}><span className="truncate">{made.title}</span></Button>)}
        {session && <Link href={`/chat?session=${encodeURIComponent(session)}`} onClick={() => setSessionId(session)} className={buttonVariants({ variant: 'outline' })}>{words('Go on in the chat')}</Link>}
        {(one.state === 'done' || one.state === 'failed') && !sure && <Button variant="ghost" disabled={busy} onClick={() => setSure(true)}>{words('Delete')}</Button>}
        <Button variant="outline" onClick={onClose}>{words('Close')}</Button>
      </div>
      {sure && <div className="flex flex-wrap items-center justify-end gap-2" data-el="event-rules.forget">
        <span className="text-xs">{words(session ? 'Delete this result for good? The conversation stays in the chat.' : 'Delete this result for good?')}</span>
        <Button variant="destructive" size="sm" disabled={busy} onClick={onDelete}>{words('Delete')}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setSure(false)}>{words('Keep')}</Button>
      </div>}
      {file && <MadeFileView name={file.title} load={load(file)} onClose={() => setFile(null)} />}
    </div>
  );
}

export function EventRules() {
  const { client } = useDaemon(), words = useWords(), korean = useKorean();
  const [listed, setListed] = useState<Listed | null>(null), [questions, setQuestions] = useState<Question[]>([]), [broken, setBroken] = useState<string | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [mailJoined, setMailJoined] = useState(false);
  const [busy, setBusy] = useState(false), [making, setMaking] = useState(false), [made, setMade] = useState<Address | null>(null), [telling, setTelling] = useState<string | null>(null), [tried, setTried] = useState<{ rule: Rule; cases: Case[] } | null>(null), [sure, setSure] = useState<{ id: string; what: 'end' | 'new-address' } | null>(null), [readyOpen, setReadyOpen] = useState(true), [readyTemplate, setReadyTemplate] = useState<ReadyRule | undefined>();
  /** The record that is open. null: nothing was pressed yet, so a notice's own rule (`?rule=`) decides. */
  const [opened, setOpened] = useState<string | null>(null), [named, setNamed] = useState('');
  useEffect(() => { setNamed(new URLSearchParams(typeof window === 'undefined' ? '' : window.location?.search ?? '').get('rule') ?? ''); }, []);
  const pressStarted = useRef(false);
  useEffect(() => {
    if (pressStarted.current || typeof window === 'undefined' || !window.location?.href) return;
    const url = new URL(window.location.href), id = url.searchParams.get('rule'), press = url.searchParams.get('press') ?? url.searchParams.get('token');
    const requested = url.searchParams.get('open') === '1';
    if (!url.searchParams.has('open') && !url.searchParams.has('press') && !url.searchParams.has('token')) return;
    pressStarted.current = true;
    url.searchParams.delete('open'); url.searchParams.delete('press'); url.searchParams.delete('token');
    window.history?.replaceState?.(window.history.state, '', url.pathname + url.search + url.hash);
    if (!requested || !id || !press) return;
    void client.fetchJson<{ open: string | null }>('/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'open-notice', id, press }) }).then(({ open }) => {
      if (!open) return;
      try { window.location.assign(checkOpen(open)); } catch { /* Invalid or unavailable destination: stay on the page. */ }
    }).catch(() => { /* A used or expired press stays on the page. */ });
  }, [client]);
  const live = useRef(true);
  const read = useCallback(async () => {
    try {
      const body = await client.fetchJson<Partial<Listed>>('/v1/event-rules');
      if (!live.current || !Array.isArray(body.rules)) return;
      setListed(body as Listed); setBroken(null);
      // Each question is asked for by its name: the list of all questions is some seconds to minutes old and shows only one of several alike.
      const open = (body.records ?? []).flatMap((one) => one.state === 'asking' && one.run ? [{ graphId: RULE_RUN, runId: one.run }] : one.work?.asks ?? []);
      const waiting = (await Promise.all(open.map((one) => client.fetchJson<{ items?: Question[] }>(`/v1/graph-approvals/${encodeURIComponent(one.graphId)}/${encodeURIComponent(one.runId)}`).then((answer) => answer.items ?? [], () => [])))).flat();
      if (live.current) setQuestions(waiting);
    } catch (cause) { if (live.current && !NOT_HERE.test(why(cause))) setBroken(why(cause)); }
  }, [client]);
  useEffect(() => { live.current = true; void read(); return () => { live.current = false; }; }, [read]);
  const moving = (listed?.records ?? []).some((one) => one.state === 'waiting' || one.state === 'running' || one.state === 'asking');
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => { if (!document.hidden) void read(); }, LOOK_MS); // only while something is under way
    return () => clearInterval(timer);
  }, [moving, read]);

  const act = async <T,>(body: Record<string, unknown>, then?: (answer: T) => void): Promise<void> => {
    if (busy) return;
    setBusy(true); setProblem(null);
    // Not `then?.(await …)`: without a `then` that never sends.
    try { const answer = await client.fetchJson<T>('/v1/event-rules', { method: 'POST', body: JSON.stringify(body) }); then?.(answer); setSure(null); await read(); }
    catch (cause) { setProblem(why(cause)); }
    finally { setBusy(false); }
  };
  const callbackStarted = useRef(false);
  useEffect(() => {
    if (callbackStarted.current || typeof window === 'undefined' || !window.location?.href) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('state') || (!url.searchParams.has('code') && !url.searchParams.has('error'))) return;
    callbackStarted.current = true;
    if (url.searchParams.has('error')) { window.history.replaceState(null, '', url.pathname); setMaking(true); setProblem('mail-connection-unavailable'); return; }
    const callback = url.toString();
    window.history.replaceState(null, '', url.pathname);
    setMailJoined(true); setMaking(true); setBusy(true);
    void client.fetchJson('/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'mail-connect-complete', callback }) })
      .then(() => read(), () => setProblem('mail-connection-unavailable')).finally(() => setBusy(false));
  }, [client, read]);
  const connectMail = () => void act<{ url: string }>({ do: 'mail-connect-start' }, ({ url }) => {
    const target = new URL(url);
    if (target.origin !== 'https://accounts.google.com' || target.pathname !== '/o/oauth2/v2/auth') throw new Error('mail-connection-unavailable');
    window.location.assign(target.toString());
  });
  const answer = async (one: Question, decision: 'approved' | 'rejected', choice?: string): Promise<void> => {
    if (busy) return;
    setBusy(true); setProblem(null);
    try { await client.fetchJson(`/v1/graph-approvals/${encodeURIComponent(one.graphId)}/${encodeURIComponent(one.runId)}`, { method: 'POST', body: JSON.stringify({ decision, ...(choice === undefined ? {} : { choice }), ...whereAsked(), nodeId: one.nodeId, since: one.since }) }); setQuestions((all) => all.filter((other) => other.runId !== one.runId)); }
    catch (cause) { if (!fingerNeeded(cause)) setProblem(why(cause).includes('choice-gone') ? 'choice-gone' : why(cause)); }
    finally { setBusy(false); void read(); }
  };
  const tryOut = (rule: Rule) => act<{ rule: Rule; cases: Case[] }>({ do: 'try', id: rule.id }, (done) => { setMade(null); setTried(done); });
  const propose = async (sentence: string): Promise<Proposal | null> => {
    try { return await client.fetchJson<Proposal>('/v1/event-rules/propose', { method: 'POST', body: JSON.stringify({ sentence }) }); }
    catch (cause) { setProblem(why(cause)); return null; }
  };

  if (broken && !listed) return <ProblemLine said="These automations could not be loaded." raw={broken} data-el="event-rules.error" />;
  if (!listed) return null;
  const onPhone = !yesIsHere(); // a page cannot ask who is there; the app can
  const { rules, records, limits } = listed, asked = records.flatMap((one) => { const runs = one.state === 'asking' ? [one.run] : (one.work?.asks ?? []).map((ask) => ask.runId); return questions.filter((q) => runs.includes(q.runId)).map((question) => ({ one, question })); });
  const readyCards = listed.ready ?? [], showReady = readyCards.length > 0 && (rules.length < 3 || readyOpen);
  const tellRule = rules.find((rule) => rule.id === telling);
  const shown = opened === null ? records.find((one) => one.rule === named && one.state !== 'asking' && one.state !== 'waiting') : records.find((one) => one.id === opened);
  /** Its work is not on this computer any more: there is nothing to see, only something to delete. */
  const orphan = (one: Happened) => !one.work && one.state === 'done' && !!one.why?.startsWith('work:');
  const row = (one: Happened) => (
    <li key={one.id} className="flex items-baseline gap-3 px-4 py-2 text-sm" data-state={one.state}>
      <div className="min-w-0 flex-1"><div className="truncate">{one.name}</div>{one.text && <div className="truncate text-xs text-muted-foreground">{one.text}</div>}{one.why === 'reminder-late' && <div className="text-xs text-muted-foreground" data-el="event-rules.reminder-late">{words('This reminder was late. It was due {time}.', { time: momentText(new Date(one.at).toISOString(), korean) })}</div>}<ToldLine one={one} />
        {one.work && one.id !== shown?.id && (one.work.results.length > 0 || one.work.session || one.work.why) && <Button variant="outline" size="sm" className="mt-1.5" data-el="event-rules.see" onClick={() => setOpened(one.id)}>{words(one.state === 'failed' ? 'See why' : 'See the result')}</Button>}
        {orphan(one) && one.id !== shown?.id && <Button variant="ghost" size="sm" className="mt-1.5" data-el="event-rules.orphan" onClick={() => setOpened(one.id)}>{words('Delete')}</Button>}
        {one.repeatedAt != null && <div className="text-xs text-muted-foreground">{words('Tried again')} · {new Date(one.repeatedAt).toLocaleTimeString(korean ? 'ko-KR' : 'en-US', { hour: '2-digit', minute: '2-digit' })}</div>}
        {one.retryable && (rules.find((rule) => rule.id === one.rule)?.on ? <Button variant="outline" size="sm" disabled={busy} data-el="event-rules.again" onClick={() => void act({ do: 'again', id: one.id })}>{words('Do now')}</Button> : <div className="text-xs text-muted-foreground">{words('Turn on the rule first')}</div>)}</div>
      <div className="shrink-0 text-right text-xs text-muted-foreground"><div>{words(endOf(one))}</div><div>{momentText(new Date(one.at).toISOString(), korean)}</div></div>
    </li>
  );
  return (
    <>
      {shown && <Ended key={shown.id} one={shown} busy={busy} onDelete={() => void act({ do: 'forget', id: shown.id }, () => setOpened(''))} onClose={() => setOpened('')} />}
      {asked.map(({ one, question }) => question.graphId === RULE_RUN && question.choices?.length ? (
        <div key={question.runId} className="space-y-3 rounded-lg border border-border bg-card p-4" data-el="event-rules.question">
          <h2 className="text-sm font-semibold">{words('Your yes is needed')}</h2>
          <p className="whitespace-pre-line text-sm">{question.message}</p>
          {question.irreversible !== false && <p className="text-xs text-muted-foreground">{words(onPhone ? FINGER_WORDS : 'This cannot be undone.')}</p>}
          <div className="flex flex-wrap gap-2">{question.choices.map(choice => <Button key={choice.key} variant="outline" disabled={busy || (!choice.default && question.irreversible !== false && onPhone)} onClick={() => void answer(question, choice.default ? 'rejected' : 'approved', choice.key)}>{choice.key}</Button>)}</div>
        </div>
      ) : plain(question) ? (
        <div key={question.runId} className="space-y-3 rounded-lg border border-border bg-card p-4" data-el="event-rules.question">
          <h2 className="text-sm font-semibold">{words('Your yes is needed')}</h2>
          <p className="whitespace-pre-line text-sm">{question.message}</p>
          {question.irreversible !== false && <p className="text-xs text-muted-foreground" data-el="event-rules.final">{words(onPhone ? FINGER_WORDS : 'This cannot be undone.')}</p>}
          <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => void answer(question, 'rejected')}>{words('No')}</Button>{!(question.irreversible !== false && onPhone) && <Button disabled={busy} onClick={() => void answer(question, 'approved')}>{words('Yes, this once')}</Button>}</div>
        </div>
      ) : <p key={question.runId} className="text-sm" data-el="event-rules.elsewhere">{one.name}: {words('This work asks you something.')} <Link href="/headquarters/" className="font-medium text-link">{words('Open the question')}</Link></p>)}
      <PageSection title={words('When something happens')} actions={!making && (rules.length >= 3 && !readyOpen ? <Button variant="outline" size="sm" data-el="event-rules.ready-more" onClick={() => setReadyOpen(true)}>{words('예시 보기')}</Button> : <Button variant="outline" size="sm" data-el="event-rules.make" onClick={() => { setMaking(true); setReadyTemplate(undefined); setMade(null); setTried(null); }}>{words('New')}</Button>)}>
        {problem && (problem === 'choice-gone' ? <p role="alert">이 답은 이제 없어요</p> : problem === 'open' ? <p role="alert">{words('That address is not allowed. Use https, shortcuts, maps, geo, tel, or elanous.')}</p> : <ProblemLine said="It could not be changed." raw={problem} data-el="event-rules.problem" />)}
        {!making && showReady && <ReadyCards cards={readyCards} onMore={() => setReadyOpen(false)} onPick={(card) => { setReadyTemplate(card); setMaking(true); setMade(null); setTried(null); }} />}
        {making && <NewRule zone={listed.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} key={readyTemplate?.id ?? 'new'} initial={readyTemplate} busy={busy} mail={!!listed.mail} mailboxes={listed.mailboxes ?? []} startMail={mailJoined} onConnect={connectMail} onLeave={() => { setMaking(false); setReadyTemplate(undefined); }} onPropose={propose} onMake={(rule) => void act<Address>({ do: 'add', rule }, (done) => { setMaking(false); setReadyTemplate(undefined); if (rules.length >= 2) setReadyOpen(false); if (done.key !== null) setMade(done); })} insides={listed.inside ?? []} phones={listed.phones ?? 0} most={limits.tell ?? 0} />}
        {tellRule && <TellCard key={tellRule.id} rule={tellRule} most={limits.tell ?? 0} busy={busy} onClose={() => setTelling(null)} onSave={(tell) => void act({ do: 'tell', id: tellRule.id, tell }, () => setTelling(null))} />}
        {made && <AddressCard made={made} onClose={() => setMade(null)} onTry={() => void tryOut(made.rule)} />}
        {tried && <Tried rule={tried.rule} cases={tried.cases} busy={busy} onClose={() => setTried(null)} onTurnOn={() => void act({ do: 'on', id: tried.rule.id }, () => setTried(null))} />}
        {rules.length === 0 && !making && <p className="text-sm text-muted-foreground" data-el="event-rules.empty">{words('Your phone or a server tells this computer, and it does the one thing you set.')}</p>}
        {rules.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card" data-el="event-rules.list">
            {rules.map((rule) => {
              const resting = rule.on && typeof rule.more?.restUntil === 'number' && rule.more.restUntil > Date.now();
              return (
              <li key={rule.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm" data-on={rule.on} data-resting={resting}>
                <div className={cn('min-w-0 flex-1 max-sm:basis-full', rule.action === 'work' && 'basis-full')}>
                  <div className="truncate font-medium">{rule.name}</div>
                  <div className="text-xs text-muted-foreground">{rule.trigger === 'place' ? words(AT[rule.way], { place: rule.place }) : words(rule.trigger === 'inside' ? INSIDE[rule.inside] : WHEN[rule.trigger])} · {rule.action === 'work' ? rule.sentence : words(DOES[rule.action])}{rule.trigger === 'time' && rule.time ? ` · ${rule.date || (rule.days ?? []).map((day) => words(REMINDER_DAYS[day] ?? '')).join(' ')} ${rule.time}` : ''}{rule.target === 'phone' && rule.action !== 'keep' ? ` · ${words('On my phone')}${rule.results ? ` · ${words('The result too')}` : ''}` : ''}{rule.consent === 'ask' ? ` · ${words('asks every time')}` : ''}{rule.tell?.length ? ` · ${words('The AI sees: {text}', { text: rule.tell.join(', ') })}` : ''}</div>
                  {rule.on && rule.mailDoubtedAt != null && <div className="text-xs text-muted-foreground" data-el="event-rules.mail-doubt">{words('A mail in this sender’s name came {time}. Google could not confirm the sender, so it was not taken.', { time: momentText(new Date(rule.mailDoubtedAt).toISOString(), korean) })}</div>}
                  {rule.on && rule.mailUnavailableSince != null && <div className="text-xs text-destructive" data-el="event-rules.mail-gone">{words('The mailbox cannot be read since {time}.', { time: momentText(new Date(rule.mailUnavailableSince).toISOString(), korean) })}</div>}
                  <div className="text-xs text-muted-foreground">{words(resting ? 'Back at midnight' : rule.on ? 'On' : rule.tried ? 'Off' : 'Off until you try it')}{rule.last ? ` · ${words('Last: {when}, {what}', { when: momentText(new Date(rule.last.at).toISOString(), korean), what: words(endOf(rule.last)) })}` : rule.on ? ` · ${words('Nothing has come in yet')}` : ''}{rule.duplicates ? ` · ${words('Skipped as the same: {count}', { count: rule.duplicates })}` : ''}</div>
                </div>
                {sure?.id === rule.id ? (
                  <>
                    <span className="text-xs">{words(sure.what === 'end' ? rule.trigger === 'inside' ? 'Delete for good?' : 'Delete for good? Its address ends too.' : 'The value you use now stops at once.')}</span>
                    <Button variant="destructive" size="sm" disabled={busy} onClick={() => void act<Address>({ do: sure.what, id: rule.id }, (done) => { if (sure.what === 'end') return; setTried(null); setMade(done); })}>{words(sure.what === 'end' ? 'Delete' : 'Make a new one')}</Button>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setSure(null)}>{words('Keep')}</Button>
                  </>
                ) : (
                  <>
                    <Button variant={rule.tried ? 'ghost' : 'outline'} size="sm" disabled={busy} onClick={() => void tryOut(rule)}>{words('Try it')}</Button>
                    {rule.tried && <Button variant="outline" size="sm" disabled={busy} onClick={() => void act({ do: rule.on ? 'off' : 'on', id: rule.id })}>{words(rule.on ? 'Turn off' : 'Turn on')}</Button>}
                    {rule.on && <Button variant={resting ? 'secondary' : 'ghost'} size="sm" disabled={busy} aria-pressed={resting} data-el="event-rules.rest" onClick={() => void act(resting ? { do: 'unrest', id: rule.id } : { do: 'rest', id: rule.id, until: nextMidnight(Date.now()) })}>{words('Rest today only')}</Button>}
                    {rule.action === 'work' && rule.target === 'phone' && <Button variant="ghost" size="sm" disabled={busy} aria-pressed={rule.results === true} onClick={() => void act({ do: rule.results ? 'no-results' : 'results', id: rule.id })}>{words(rule.results ? 'Without the result' : 'Tell me the result too')}</Button>}
                    {rule.action === 'work' && (rule.trigger === 'phone' || rule.trigger === 'server') && !!limits.tell && <Button variant="ghost" size="sm" disabled={busy} data-el="event-rules.tell-open" onClick={() => setTelling(rule.id)}>{words('Values for the AI')}</Button>}
                    {rule.trigger !== 'inside' && rule.trigger !== 'mail' && rule.trigger !== 'time' && <Button variant="ghost" size="sm" disabled={busy} onClick={() => setSure({ id: rule.id, what: 'new-address' })}>{words('New secret value')}</Button>}
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setSure({ id: rule.id, what: 'end' })}>{words('Delete')}</Button>
                  </>
                )}
              </li>
              );
            })}
          </ul>
        )}
        {rules.length > 0 && <p className="text-xs text-muted-foreground">{words('They work while this computer is on and in the same private network as the sender.')}</p>}
      </PageSection>
      {records.length > 0 && (
        <PageSection title={words('What came in')}>
          <ul className="divide-y divide-border rounded-lg border border-border bg-card" data-el="event-rules.records">{records.slice(0, 5).map(row)}</ul>
          {records.length > 5 && <details className="text-sm"><summary className="cursor-pointer text-xs text-muted-foreground">{words('Earlier ({count})', { count: records.length - 5 })}</summary><ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-card">{records.slice(5).map(row)}</ul></details>}
          <p className="text-xs text-muted-foreground">{words('Kept for {days} days on this computer.', { days: limits.keepDays })}</p>
        </PageSection>
      )}
    </>
  );
}
