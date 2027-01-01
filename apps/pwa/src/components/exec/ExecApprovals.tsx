'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DaemonClient, ExecRequestDetail } from '@/lib/daemon-client';
import { useWords } from '@/lib/screen-words';
import { FINGER_WORDS, yesIsHere } from '@/lib/finger-needed';
import { createGraphApprovalsApi, graphApprovalErrorText, type GraphApproval, type GraphApprovalDecision } from '@/lib/graph-approvals-api';

type Approval = ExecRequestDetail['approvals'][number];
const approvalKey = (approval: Pick<Approval, 'graphId' | 'runId'>) => JSON.stringify([approval.graphId, approval.runId]);

/** `onPage` = the headquarters page: it names the list itself, its words follow the screen's language and its buttons are 44 px. */
export function ExecApprovals({ client, approvals, onDecided, onPendingChange, onPage = false }: { client: DaemonClient; approvals: Approval[]; onDecided: () => void; onPendingChange: (n: number) => void; onPage?: boolean }) {
  const t = useWords();
  const said = (korean: string, english: string) => onPage ? t(english) : korean;
  const api = useMemo(() => createGraphApprovalsApi({ client }), [client]);
  const [pending, setPending] = useState<GraphApproval[]>([]);
  const [decided, setDecided] = useState<Record<string, GraphApprovalDecision>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const keys = approvals.map(approvalKey).join('|');

  function reportPending(items: GraphApproval[], decisions = decided) {
    setPending(items);
    onPendingChange(approvals.filter(approval => !decisions[approvalKey(approval)] && items.some(item => approvalKey(item) === approvalKey(approval))).length);
  }

  useEffect(() => {
    const current = ++sequence.current;
    setPending([]);
    setError('');
    if (!keys) {
      onPendingChange(0);
      return () => { sequence.current += 1; };
    }
    void api.list(onPage).then(response => {
      if (sequence.current === current) reportPending(response.items);
    }).catch(err => { if (sequence.current === current) setError(graphApprovalErrorText(err, 'list')); });
    return () => { sequence.current += 1; };
  }, [api, keys, onPage]);

  async function decide(approval: Approval, decision: GraphApprovalDecision) {
    const key = approvalKey(approval);
    if (busy || decided[key] || !approvals.some(item => approvalKey(item) === key) || !pending.some(item => approvalKey(item) === key)) return;
    const current = sequence.current;
    setBusy(key);
    setError('');
    try {
      await api.decide(approval.graphId, approval.runId, decision);
      if (sequence.current !== current) return;
      const nextDecisions = { ...decided, [key]: decision };
      setDecided(nextDecisions);
      reportPending(pending, nextDecisions);
      onDecided();
      const response = await api.list(onPage);
      if (sequence.current === current) reportPending(response.items, nextDecisions);
    } catch (err) {
      if (sequence.current === current) setError(graphApprovalErrorText(err, 'decide'));
    } finally {
      if (sequence.current === current) setBusy(null);
    }
  }

  if (approvals.length === 0) return null;
  return <div className="space-y-2">
    {!onPage && <h3 className="font-semibold">게시 승인</h3>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <ul className="space-y-2">{approvals.map(approval => {
      const key = approvalKey(approval);
      const waiting = pending.find(item => approvalKey(item) === key), isPending = !!waiting;
      const inTheApp = isPending && waiting?.irreversible !== false && !yesIsHere();
      return <li key={key} className="rounded-lg border border-border bg-background px-4 py-3 text-sm">
        <p className={onPage ? 'break-words' : undefined}>{approval.message}</p>
        {decided[key] ? <p className="mt-2 text-muted-foreground">{decided[key] === 'approved' ? said('승인됨', 'Approved') : said('보류됨', 'Held')}</p>
          : isPending ? <div className="mt-2 flex flex-wrap gap-2">{inTheApp && <p data-el="approval.in-the-app" className="basis-full text-xs text-muted-foreground">{t(FINGER_WORDS)}</p>}
            {!inTheApp && <button type="button" disabled={busy !== null} onClick={() => void decide(approval, 'approved')} className={onPage ? 'min-h-11 min-w-24 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50' : 'rounded-lg bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50'}>{said('승인', 'Approve')}</button>}
            <button type="button" disabled={busy !== null} onClick={() => void decide(approval, 'rejected')} className={onPage ? 'min-h-11 min-w-24 rounded-lg border border-border px-4 py-2 font-medium disabled:opacity-50' : 'rounded-lg border border-border px-3 py-1 disabled:opacity-50'}>{said('보류', 'Hold')}</button>
          </div> : <p className="mt-2 text-muted-foreground">{said('대기 중인 승인이 아닙니다.', 'This approval is not waiting.')}</p>}
      </li>;
    })}</ul>
  </div>;
}
