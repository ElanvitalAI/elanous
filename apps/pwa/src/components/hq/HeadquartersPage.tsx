'use client';

// HQ-MENU (CEO 12-26 «채팅은 원래대로 놔두고, 별도 메뉴를 클릭하면 거기서 승인 대기, 대표 결정») — the headquarters page: the owner's
// decision cards, the waiting approvals and what was already decided. Nothing of it is drawn over the chat.
import { Component, useCallback, useEffect, useState, type ReactNode } from 'react';
import { DecisionCard } from '@/components/decisions/DecisionCard';
import { ExecApprovals } from '@/components/exec/ExecApprovals';
import { closeHitlLocally, refreshHitl, useHeadquarters } from '@/components/hitl/hitl-store';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { decide, listOwnerAnswers, type OwnerAnswer, type OpenDecision } from '@/lib/decisions-api';
import { useKorean, useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { PlaybooksPanel } from '@/components/playbooks/PlaybooksPanel';

type Part = 'decisions' | 'approvals' | 'past' | 'playbooks';

/** A fault in the tests stays in the tests: the owner's decisions above keep standing. */
class TestsStayApart extends Component<{ children: ReactNode; onFault: () => void }, { fault: boolean }> {
  override state = { fault: false };
  static getDerivedStateFromError() { return { fault: true }; }
  override componentDidCatch(error: unknown) { console.warn('[headquarters] the tests part could not be drawn', error); this.props.onFault(); }
  override render() { return this.state.fault ? null : this.props.children; }
}

export function HeadquartersPage() {
  const { client } = useDaemon();
  const { headquarters, past: servesPast, loaded, ownerDecisions, approvals } = useHeadquarters();
  const t = useWords(), korean = useKorean();
  const [part, setPart] = useState<Part>('decisions');
  const [playbooksAvailable, setPlaybooksAvailable] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [past, setPast] = useState<{ client: unknown; items: OwnerAnswer[] | null; failed: boolean }>({ client, items: null, failed: false });
  const markPlaybooksAvailable = useCallback((available: boolean) => setPlaybooksAvailable(available), []);
  const leaveTests = useCallback(() => { setPlaybooksAvailable(false); setPart((current) => current === 'playbooks' ? 'decisions' : current); }, []);

  useEffect(() => {
    if (part !== 'past' || !headquarters) return;
    let live = true;
    listOwnerAnswers(client)
      .then((items) => { if (live) setPast({ client, items, failed: false }); })
      .catch(() => { if (live) setPast({ client, items: null, failed: true }); });
    return () => { live = false; };
  }, [client, part, headquarters]);

  const choose = async (decision: OpenDecision, option: OpenDecision['options'][number]) => {
    if (busy) return;
    setBusy(decision.id);
    setFailed(false);
    try {
      await decide(client, decision.id, option.id);
      closeHitlLocally(decision.id);
    } catch (error) {
      if (!(error instanceof Error && error.message === 'decision cancelled')) setFailed(true);
    } finally {
      setBusy(null);
      refreshHitl();
    }
  };

  if (!headquarters) return <p className="p-6 text-sm text-muted-foreground">{loaded ? t('Only the people who run the headquarters come in here.') : t('Loading…')}</p>;

  const parts: ReadonlyArray<{ id: Part; label: string; count?: number }> = [
    { id: 'decisions', label: t('Owner decisions'), count: ownerDecisions.length },
    { id: 'approvals', label: t('Waiting approvals'), count: approvals.length },
    ...(servesPast ? [{ id: 'past' as const, label: t('Past decisions') }] : []),
    ...(playbooksAvailable ? [{ id: 'playbooks' as const, label: t('Tests') }] : []),
  ];
  const pastItems = past.client === client ? past.items : null;
  return (
    <div data-elanous-headquarters="" className="mx-auto w-full max-w-3xl px-4 pb-8 pt-4">
      <h1 className="text-2xl font-semibold">{t('Headquarters')}</h1>
      <p className="mb-3 text-sm text-muted-foreground">{t('What you have to decide, and nothing else.')}</p>
      <div role="tablist" className="mb-4 flex flex-wrap gap-1 border-b border-border">
        {parts.map(({ id, label, count }) => (
          <button key={id} type="button" role="tab" aria-selected={part === id} data-elanous-hq-part={id} onClick={() => setPart(id)}
            className={cn('flex min-h-11 items-center gap-2 whitespace-nowrap px-3 text-sm', part === id ? 'font-semibold text-foreground shadow-[inset_0_-2px_currentColor]' : 'text-muted-foreground')}>
            {label}
            {!!count && <span className="min-w-5 rounded-full bg-foreground px-1.5 text-center text-[11px] font-semibold leading-5 tabular-nums text-background">{count}</span>}
          </button>
        ))}
      </div>
      {part === 'decisions' && (<>
        {failed && <p role="alert" className="mb-3 text-sm text-destructive">{t('The decision was not recorded. Try again.')}</p>}
        {ownerDecisions.length === 0 ? <p className="text-sm text-muted-foreground">{t('Nothing to decide.')}</p> : (
          <ul className="space-y-3">{ownerDecisions.map((decision) => (
            <li key={decision.id} id={`decision-${decision.id}`}>
              <DecisionCard large decision={decision} busy={busy !== null} deadline={decision.dueAt}
                background={decision.scqa?.c ? [decision.scqa.c] : undefined} onChoose={(option) => { void choose(decision, option); }} />
            </li>
          ))}</ul>
        )}
      </>)}
      {/* Kept mounted: an answer given here stays said («Approved») until the next read drops the line. */}
      <div hidden={part !== 'approvals'}>
        {approvals.length === 0 ? <p className="text-sm text-muted-foreground">{t('No approvals are waiting.')}</p>
          : <ExecApprovals onPage client={client} approvals={[...approvals]} onDecided={() => refreshHitl()} onPendingChange={() => {}} />}
      </div>
      <div hidden={part !== 'playbooks'}>
        <TestsStayApart onFault={leaveTests}><PlaybooksPanel client={client} onAvailable={markPlaybooksAvailable} visible={part === 'playbooks'} /></TestsStayApart>
      </div>
      {part === 'past' && <p className="mb-2 text-xs text-muted-foreground">{t('This list includes decisions and saved graph answers. Other approval paths and removed runs may be missing; an unknown device was not recorded.')}</p>}
      {part === 'past' && (
        past.client === client && past.failed ? <p role="alert" className="text-sm text-destructive">{t('The past decisions could not be read.')}</p>
          : !pastItems ? <p className="text-sm text-muted-foreground">{t('Loading…')}</p>
            : pastItems.length === 0 ? <p className="text-sm text-muted-foreground">{t('No decisions yet.')}</p>
              : <ul data-elanous-hq-past="">{pastItems.map((item) => (
                <li key={item.id} data-decided-card={item.id} className="border-b border-border py-3">
                  <p className="break-words text-sm">{item.title}</p>
                  {item.response && <p className="mt-1 break-words text-sm">{item.response}</p>}
                  <p className="mt-1 text-sm text-muted-foreground">
                    <span className="font-semibold text-foreground">{item.outcome || t('Unknown outcome')}</span>
                    {` · ${t(item.kind === 'decision' ? 'Decision' : item.kind === 'rule' ? 'Rule' : 'Approval')}`}
                    {item.decidedBy === 'auto' && ` · ${t('Decided automatically')}`}
                    {item.decidedBy === 'human' && ` · ${t('Decided by you')}`}
                    {` · ${t('Device')}: ${item.device ?? t('Unknown')}`}
                    {item.via && ` · ${t('Answered via')}: ${item.via}`}
                    {item.at && Number.isFinite(Date.parse(item.at)) ? ` · ${new Intl.DateTimeFormat(korean ? 'ko' : 'en', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(item.at))}` : ` · ${t('Time unknown')}`}
                  </p>
                </li>
              ))}</ul>
      )}
    </div>
  );
}
