'use client';

import { useRef, useState } from 'react';
import { DecisionCard } from '@/components/decisions/DecisionCard';
import { answerAgent } from '@/components/agents/agents-api';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { decide } from '@/lib/decisions-api';
import { debugLog } from '@/lib/debug';
import { useWords } from '@/lib/screen-words';
import { durationWords } from '@/lib/browser-activity';
import {
  requestTerminalFocus, terminalApprovalOptions, terminalStateLabel, type TerminalWidgetData,
} from '@/lib/terminal-activity';

const buttonClass = 'rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50';

export function TerminalRunWidget({ data }: { data: TerminalWidgetData }) {
  const t = useWords();
  const daemon = useOptionalDaemon();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);
  const { sessionId, state, approval } = data;
  const active = state === 'running' || state === 'needs-approval' || state === 'needs-reply';
  const runAction = async (action: () => Promise<void>, failure: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (reason) {
      if (!(reason instanceof Error && reason.message === 'decision cancelled')) setError(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const summary = <>
    {data.tail.length > 0 && <pre aria-label={t('Terminal output')} className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">
      {data.tail.join('\n')}
    </pre>}
    {data.commands.length > 0 && <ul aria-label={t('Commands')} className="space-y-1">
      {data.commands.map(({ cmd, exit, ms }, index) => <li key={index} className="flex flex-wrap items-baseline gap-x-2 text-xs">
        <code className="min-w-0 break-all">{cmd}</code>
        {exit !== null && <span className={exit === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}>● {t('Exit code {code}', { code: exit })}</span>}
        {ms !== null && <span className="text-muted-foreground">{durationWords(ms)}</span>}
      </li>)}
    </ul>}
  </>;

  return <section data-elanous-terminal-widget="" data-session={sessionId} data-state={state}
    className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
    <header className="flex flex-wrap items-baseline gap-x-2">
      <span className="rounded bg-muted px-1.5 text-xs">{data.body}</span>
      <strong className="min-w-0 break-all text-sm">{data.title}</strong>
      <code className="min-w-0 break-all text-xs text-muted-foreground">{sessionId}</code>
    </header>
    <div role="status" className="border-l-2 border-current pl-2 text-xs font-medium text-muted-foreground">
      {t(terminalStateLabel(state))} · {t('Step {number} of {count}', { number: data.step.i, count: data.step.n })}
      {data.step.label !== terminalStateLabel(state) && <> · {data.step.label}</>}
    </div>
    {state === 'done' && data.commands.length > 0 ? <details className="space-y-2">
      <summary className="cursor-pointer text-xs">
        {t('Commands run: {count}', { count: data.commands.length })}
      </summary>
      {summary}
    </details> : summary}
    {(data.artifacts.length > 0 || data.recording) && <ul aria-label={t('Artifacts')} className="flex flex-wrap gap-1">
      {data.artifacts.map((artifact, index) => <li key={index} className="break-all rounded bg-muted px-1.5 text-xs">{artifact}</li>)}
      {data.recording && <li className="break-all rounded bg-muted px-1.5 text-xs">{t('Recording')} · {data.recording}</li>}
    </ul>}
    {approval && answered !== approval.id && <DecisionCard
      decision={{ id: approval.id, title: t('Terminal approval'), situation: approval.prompt,
        recommendation: { skipped: true, reason: '' }, options: terminalApprovalOptions }}
      busy={busy || !daemon}
      onChoose={option => { void runAction(async () => {
        if (!daemon) return;
        if (approval.pane) {
          const choice = terminalApprovalOptions.find(candidate => candidate.id === option.id);
          if (!choice) return;
          const result = await answerAgent(daemon.client, { pane: approval.pane, approvalId: approval.id, decision: choice.id });
          if (!result.ok) throw new Error('Approval failed');
        } else {
          await decide(daemon.client, approval.id, option.id);
        }
        setAnswered(approval.id);
        debugLog('desktop.terminal-widget', { op: 'approve', session: sessionId, from: 'chat', choice: option.id });
      }, t('Could not send the decision.')); }} />}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {active && <button type="button" className={buttonClass} disabled={busy || !daemon} onClick={() => {
        void runAction(async () => {
          if (!daemon) return;
          const result = await daemon.client.sendTerminalKey(data.ptyId ?? sessionId, '\x03');
          if (result.status !== 'success') throw new Error('Interrupt failed');
          debugLog('desktop.terminal-widget', { op: 'stop', session: sessionId, from: 'chat' });
        }, t('Could not stop this terminal.'));
      }}>{t('Stop')}</button>}
      <button type="button" className={buttonClass} onClick={() => {
        requestTerminalFocus(sessionId);
        debugLog('desktop.terminal-widget', { op: 'open-in-workbench', session: sessionId, from: 'chat' });
      }}>{t('Open in the terminal screen')} ↗</button>
    </div>
  </section>;
}
