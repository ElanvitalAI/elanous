'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { decide, isOwnerDecision, readOpenDecisions, type OpenDecision } from '@/lib/decisions-api';
import { createGraphApprovalsApi, type GraphApproval } from '@/lib/graph-approvals-api';
import { PageFrame } from '@/components/shell/PageFrame';
import { Button, buttonVariants } from '@/components/ui/button';
import { fingerNeeded, whereAsked } from '@/lib/finger-needed';
import { phoneSigns } from '@/lib/phone-finger';
import { useKorean, useWords } from '@/lib/screen-words';

type Question = GraphApproval & { choices?: { key: string }[]; deadline?: string };
type Decision = OpenDecision;
type Item = { kind: 'decision'; item: Decision } | { kind: 'approval' | 'rule'; item: Question };
type WaitingSnapshot = { client: unknown; rows: Item[] };
type EventRecord = { state: string; run?: string; work?: { asks?: Array<{ graphId: string; runId: string }> } };
type Notice = { key: string; kind?: string; over?: boolean; at?: number };
const NAMED = 20; // not-policy: the newest of each kind; older ones come with the list of all runs
const PRESSED = new Set(['event-rule-run', 'action-run', 'program-asks']); // questions of a rule, a button and a program
const key = (item: Pick<Question, 'graphId' | 'runId'>) => JSON.stringify([item.graphId, item.runId]);
const rowKey = (row: Item) => row.kind === 'decision' ? `decision:${row.item.id}` : `${row.kind}:${key(row.item)}:${row.item.nodeId}:${row.item.since}`;
const deadline = (row: Item): string | undefined => row.kind === 'decision' ? row.item.dueAt : row.item.dueAt ?? row.item.deadline;
const when = (row: Item): number => { const parsed = Date.parse(deadline(row) ?? ''); return Number.isFinite(parsed) ? parsed : Infinity; };

export function WaitingPage() {
  const { client } = useDaemon(), t = useWords(), korean = useKorean();
  const [snapshot, setSnapshot] = useState<WaitingSnapshot | null>(null), [error, setError] = useState(false), [part, setPart] = useState(false), [busy, setBusy] = useState(false), [returned, setReturned] = useState(false);
  const rows = snapshot?.client === client ? snapshot.rows : null;
  const sequence = useRef(0), answering = useRef(false), answered = useRef(new Set<string>()), clientRef = useRef(client);
  clientRef.current = client;
  /** Each source on its own: what was read is shown, and of a source that failed what stood here before. */
  const read = useCallback(async () => {
    const current = ++sequence.current, got = <T,>(one: Promise<T>): Promise<T | null> => one.catch(() => null);
    const listed = <T,>(list: T[] | undefined): T[] | null => (Array.isArray(list) ? list : null);
    const [decisions, records, notices] = await Promise.all([
      got(readOpenDecisions(client).then(body => listed(body.decisions))),
      got(client.fetchJson<{ records: EventRecord[] }>('/v1/event-rules').then(body => listed(body.records))),
      got(client.fetchJson<{ items: Notice[] }>('/v1/notices').then(body => listed(body.items))),
    ]);
    // The walk over all runs may be minutes old on a large computer: what is known by name is read now, all of it in the one request for the list.
    const buttons = (notices ?? []).filter(one => one.kind === 'event_rule_asks' && !one.over).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
      .flatMap(one => { const run = /^action-([A-Za-z0-9-]+)$/u.exec(one.key)?.[1]; return run ? [{ graphId: 'action-run', runId: run }] : []; }).slice(0, NAMED);
    const rules = (records ?? []).flatMap(one => one.state === 'asking' && one.run ? [{ graphId: 'event-rule-run', runId: one.run }] : one.work?.asks ?? []).slice(0, NAMED);
    const names = [...buttons, ...rules], byName = new Set(names.map(key));
    const questions = await got(createGraphApprovalsApi({ client }).listWith(names).then(body => listed(body.items as Question[])));
    if (current !== sequence.current) return;
    if (!decisions && !questions) { setError(true); return; }
    setSnapshot(before => {
      const stood = before?.client === client ? before.rows : [];
      const next: Item[] = [
        ...(decisions ? decisions.filter(isOwnerDecision).map(item => ({ kind: 'decision' as const, item })) : stood.filter(row => row.kind === 'decision')),
        ...(questions ? questions.filter(item => !item.operations).map(item => ({ kind: byName.has(key(item)) || PRESSED.has(item.graphId) ? 'rule' as const : 'approval' as const, item })) : stood.filter(row => row.kind !== 'decision')),
      ];
      next.sort((a, b) => when(a) - when(b));
      return { client, rows: next.filter(row => !answered.current.has(rowKey(row))) };
    });
    setError(false); setPart(!decisions || !records || !notices || !questions);
  }, [client]);
  useEffect(() => { answered.current.clear(); setSnapshot(null); setError(false); setPart(false); setBusy(false); setReturned(false); void read(); const visible = () => { if (!document.hidden) void read(); }; document.addEventListener('visibilitychange', visible); return () => { sequence.current++; document.removeEventListener('visibilitychange', visible); }; }, [read]);
  useEffect(() => {
    if (!rows) return;
    const timer = setInterval(() => { if (!document.hidden && !answering.current) void read(); }, rows.length ? 3000 : 10_000); // wait-reason: refresh questions while this page is open
    return () => clearInterval(timer);
  }, [read, rows === null, !!rows?.length]);

  useEffect(() => {
    if (!returned || !rows || rows.length !== 0 || error || part || busy) return;
    if (window.history.length > 1) window.history.back(); else window.location.assign('/app/');
  }, [returned, rows, error, part, busy]);

  async function answer(row: Item, value: string, choice?: string) {
    if (answering.current) return;
    if (row.item.irreversible !== false && value !== 'rejected' && !phoneSigns()) return;
    answering.current = true; setBusy(true); setError(false); sequence.current++;
    try {
      if (row.kind === 'decision') await decide(client, row.item.id, value);
      // The step and the moment of the question go with the answer: an old card never answers a new question.
      else await client.fetchJson(`/v1/graph-approvals/${encodeURIComponent(row.item.graphId)}/${encodeURIComponent(row.item.runId)}`, { method: 'POST', body: JSON.stringify({ decision: value, ...(choice === undefined ? {} : { choice }), ...whereAsked(), nodeId: row.item.nodeId, since: row.item.since }) });
      if (clientRef.current !== client) return;
      answered.current.add(rowKey(row)); setReturned(true);
      setSnapshot(current => current?.client === client ? { client, rows: current.rows.filter(candidate => rowKey(candidate) !== rowKey(row)) } : current);
      await read();
    } catch (cause) { if (clientRef.current === client && !fingerNeeded(cause)) setError(true); }
    finally { answering.current = false; if (clientRef.current === client) setBusy(false); }
  }
  const asked = (row: Item): string[] => (row.kind === 'decision' ? [row.item.title, row.item.situation ?? ''] : [row.item.message.split('\n')[0]!, row.item.message.split('\n').slice(1).join('\n')]);
  const line = 'text-sm text-muted-foreground', press = 'max-sm:h-11';
  return <div data-el="waiting.page"><PageFrame title={t('Waiting for your answer')}><div className="space-y-3">
    {error && <div role="alert" className="flex items-center gap-3 text-sm"><p className="min-w-0 flex-1">{t('Waiting items could not be loaded. Try again.')}</p><Button variant="outline" className={press} onClick={() => void read()}>{t('Try again')}</Button></div>}
    {part && !error && <p role="status" data-el="waiting.part" className={line}>{t('A part of this list could not be read. It is tried again by itself.')}</p>}
    {!rows && !error && <p className={line}>{t('Loading…')}</p>}
    {rows?.length === 0 && !error && !part && <p className={line}>{t('Nothing is waiting for your answer.')}</p>}
    <ul className="space-y-3">{rows?.map(row => {
      const item = row.item, due = deadline(row), parsed = due ? Date.parse(due) : NaN, [what, more] = asked(row);
      const final = item.irreversible !== false, canApprove = !final || phoneSigns();
      const choices = row.kind !== 'decision' && row.item.graphId === 'program-asks' ? row.item.choices : undefined; // each is an answer of its own
      const complex = row.kind !== 'decision' && !choices?.length && (row.item.choices?.length || row.item.message.trimStart().startsWith('{'));
      const id = row.kind === 'decision' ? row.item.id : key(row.item);
      return <li key={`${row.kind}:${id}`} data-waiting-kind={row.kind} className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h2 className="break-words text-base font-semibold">{what}</h2>
        {more && <p className="whitespace-pre-wrap text-sm">{more}</p>}
        <p className={line}>{t(final ? 'Cannot be undone' : 'Can be undone')}{due !== undefined && ` · ${Number.isFinite(parsed) ? t('Deadline: {when}', { when: new Intl.DateTimeFormat(korean ? 'ko' : 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(parsed) }) : t('Deadline: unknown')}`}</p>
        {row.kind !== 'decision' && row.item.priceBeforeOrder === 'unknown' && <p className={line}>{t('Cost: price not known before ordering')}</p>}
        {!canApprove && <p className={line}>{t('Allow in the phone app')}</p>}
        {complex ? <a href="/app/headquarters/" className={buttonVariants({ variant: 'outline', className: press })}>{t('Open this question')}</a>
          : row.kind === 'decision' ? <div className="flex flex-col gap-2">{row.item.options.map(option => <Button key={option.id} variant="outline" disabled={busy || !canApprove} onClick={() => void answer(row, option.id)} className="h-auto min-h-11 flex-col items-start whitespace-normal py-2 text-left"><span>{option.label}</span>{option.consequence && <span className="text-xs font-normal text-muted-foreground">{option.consequence}</span>}</Button>)}</div>
          : choices?.length ? <div className="flex flex-col gap-2">{choices.map(one => <Button key={one.key} variant="outline" disabled={busy || !canApprove} onClick={() => void answer(row, 'approved', one.key)} className="h-auto min-h-11 justify-start whitespace-normal py-2 text-left">{one.key}</Button>)}</div>
          : <div className="flex justify-end gap-2">
            <Button variant="outline" className={press} disabled={busy} onClick={() => void answer(row, 'rejected')}>{t('No')}</Button>
            {canApprove && <Button className={press} disabled={busy} onClick={() => void answer(row, 'approved')}>{t('Yes, this once')}</Button>}
          </div>}
      </li>;
    })}</ul>
  </div></PageFrame></div>;
}
