'use client';

// CHAT-QUIET-WORK (CEO 12-28) — the work of the AI in the talk: one line while it goes on, one small «What was done» when it is finished.
// Which message carries it, and what counts as work, is decided in lib/chat-quiet-steps.ts for every chat.
import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ChatBlock, ChatMessage } from '@/lib/chat-runtime';
import { STEP_WORDS, WORKING_WORDS, isMemberBlock, memberLinesOf, splitAnswer, workKind, type WorkingNow } from '@/lib/chat-quiet-steps';
import { browserWidget, durationWords, workedForMs } from '@/lib/browser-activity';
import { extractElanousCards } from '@/lib/elanous-card';
import { useKorean, useWords, type Words } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { readMemberLine } from '../../../../../src/kit/union-spec/member-lines';
import { TOOL_FAILURE_WORDS } from '../../../../../src/acp/tool-outcome';
import { BlocksBody, MarkdownBody } from './ChatMessage';
import { ContextSourcesCard } from './ContextSourcesCard';

type ToolBlock = Extract<ChatBlock, { kind: 'tool_use' }>;
type DebugBlock = Extract<ChatBlock, { kind: 'debug_session' }>;

const SHOW_SECONDS_FROM_MS = 15_000; // not-policy: shorter work needs no clock

/** Who works on it together, one line each: name · what · how far · how the answer begins. */
function MemberLines({ lines }: { lines: readonly string[] }) {
  const t = useWords();
  const korean = useKorean();
  if (!lines.length) return null;
  return <ul data-elanous-member-progress="" className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">{lines.map((line, index) => {
    const member = readMemberLine(line);
    if (!member) return <li key={index} className="truncate">{line}</li>;
    const { name, part, state, waitedMs, words } = member;
    const how = state === 'waiting' && waitedMs ? t('waiting for {time}', { time: durationWords(waitedMs, korean) }) : t(MEMBER_WORDS[state]);
    return <li key={index} title={words} className="truncate"><span className="text-foreground">{name}</span>{part !== name && ` · ${t(part)}`} · {how}{words && ` · ${words}`}</li>;
  })}</ul>;
}
const MEMBER_WORDS = { waiting: 'waiting for its turn', working: 'is working', done: 'is done', 'no answer': 'gave no answer' } as const;

/** The one line at the end of the talk. Its words change in place. Who works on it together stands in the line of the team (TeamLine). */
export function WorkingLine({ now }: { now: WorkingNow }) {
  const t = useWords();
  const korean = useKorean();
  const [shownAt] = useState(() => Date.now());
  const [clock, setClock] = useState(shownAt);
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const elapsed = clock - (now.since ?? shownAt);
  return <div data-elanous-working={now.kind} data-elanous-streaming="true" className="flex items-center gap-2 px-4 py-2 text-[13px] text-muted-foreground">
    <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-current motion-reduce:animate-none" />
    <span role="status" aria-live="polite" className="min-w-0 truncate">{t(WORKING_WORDS[now.kind])}</span>
    {elapsed >= SHOW_SECONDS_FROM_MS && <span aria-hidden="true" data-elanous-working-time className="shrink-0 tabular-nums">· {durationWords(elapsed, korean)}</span>}
  </div>;
}

interface Step { readonly key: string; readonly words: string; readonly tool: string; readonly block?: ToolBlock }

/** Everything of the turn that is not the answer. A stored conversation keeps a call twice (its row and its line in the text): it is shown once. */
function collectWork(turn: readonly ChatMessage[], t: Words) {
  const steps: Step[] = [];
  const named: Step[] = [];
  const said: string[] = [];
  const blocks: ChatBlock[] = [];
  const debug: DebugBlock[] = [];
  const checks: string[] = [];
  let workedMs: number | null = null;
  for (const message of turn) {
    const all = message.blocks ?? [];
    const browser = browserWidget(all, false, message.timestamp, t);
    const seen = new Map(browser?.steps.map((step) => [step.id, step.text]));
    for (const block of all) {
      if (block.kind === 'tool_use') steps.push({ key: `${message.id}:${block.id}:${steps.length}`, words: seen.get(block.id) ?? t(STEP_WORDS[workKind(block.name)]), tool: seen.has(block.id) ? '' : block.name, block }); // a browser step has its own words; its inner verb is nobody's
      else if (block.kind === 'text' && block.text !== message.text) { const rest = extractElanousCards(block.text).text; if (rest.trim()) said.push(rest); }
      else if (block.kind === 'debug_session') debug.push(block);
      else if (block.kind === 'agent_status' && browser && block.lastEvent?.startsWith('Using browser · ')) continue;
      else if (isMemberBlock(block)) continue; // MemberLines
      else if (block.kind === 'tool_progress' && block.parentToolCallId && seen.has(block.parentToolCallId)) continue;
      else if (block.kind === 'agent_thinking' || block.kind === 'agent_status' || block.kind === 'agent_plan' || block.kind === 'tool_search_hits' || block.kind === 'tool_progress' || block.kind === 'perf_session') blocks.push(block);
    }
    const { priorText, tools } = splitAnswer(message);
    tools.forEach((tool, index) => named.push({ key: `${message.id}:stored:${index}`, words: t(STEP_WORDS[workKind(tool)]), tool }));
    if (priorText.trim()) said.push(priorText);
    if (message.finalAnswerCheckText) checks.push(message.finalAnswerCheckText);
    // CUSTOMER-A-WORKED-FOR (예행 3 D13) — a live turn carries its start; `timestamp` is then its end.
    const ms = message.incomplete ? null : message.turnStartedAt !== undefined ? workedForMs(all, message.turnStartedAt, message.timestamp) : workedForMs(all, message.timestamp);
    if (ms !== null) workedMs = (workedMs ?? 0) + ms;
  }
  // The same call may stand in both forms: each row takes one line of its name away, and a call that is only named stays.
  const rows = new Map<string, number>();
  for (const { block } of steps) if (block) rows.set(block.name, (rows.get(block.name) ?? 0) + 1);
  const onlyNamed = named.filter(({ tool }) => { const left = rows.get(tool) ?? 0; if (left) rows.set(tool, left - 1); return !left; });
  return { steps: [...steps, ...onlyNamed], said, blocks, debug, checks, workedMs };
}

function StepRow({ step }: { step: Step }) {
  const t = useWords();
  const { block } = step;
  const about = [step.tool, block?.summary !== block?.name ? block?.summary : ''].filter(Boolean).join(' · ');
  const state = block?.status === 'error' ? TOOL_FAILURE_WORDS[block.failure ?? 'failed'] : block?.status === 'running' ? 'Running' : null;
  const row = <>
    <span className="shrink-0 text-foreground">{step.words}</span>
    <span className="min-w-0 truncate font-mono text-[11px]">{about}</span>
    {state && <span className={cn('ml-auto shrink-0', block?.status === 'error' && 'text-destructive')}>{t(state)}</span>}
  </>;
  const args = block?.args && Object.keys(block.args).length > 0 ? block.args : null;
  // The mark says how a step ended; one still going says it in words only.
  return <li data-elanous-step data-elanous-tool-name={step.tool || undefined} data-elanous-tool-status={block?.status === 'running' ? undefined : block?.status ?? 'done'} className="min-w-0">
    {args ? <details><summary className="flex cursor-pointer list-none items-baseline gap-2 hover:text-foreground [&::-webkit-details-marker]:hidden">{row}</summary>
      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-[11px]">{JSON.stringify(args, null, 2)}</pre></details>
      : <div className="flex items-baseline gap-2">{row}</div>}
    <ContextSourcesCard sources={block?.sources} />
  </li>;
}

/** One small line under the answer of a finished turn; it opens every step of the turn in one list. Nothing was done: nothing. */
export function TurnWork({ turn, mobileSimple = false, className }: { turn: readonly ChatMessage[]; mobileSimple?: boolean; className?: string }) {
  const t = useWords();
  const korean = useKorean();
  const { steps, said, blocks, debug, checks, workedMs } = collectWork(turn, t);
  const members = memberLinesOf(turn);
  if (!members.length && !steps.length && !said.length && !blocks.length && !debug.length && !checks.length) return null;
  return <details data-elanous-turn-work="" data-elanous-minimal-details="" data-elanous-step-count={String(steps.length)} className={cn('group/work text-xs text-muted-foreground', className)}>
    <summary className="inline-flex w-fit cursor-pointer select-none list-none items-center gap-1 rounded hover:text-foreground [&::-webkit-details-marker]:hidden">
      {t('What was done')}<ChevronRight aria-hidden="true" className="h-3.5 w-3.5 transition-transform group-open/work:rotate-90 motion-reduce:transition-none" />
    </summary>
    <div className="mt-2 flex max-w-3xl flex-col gap-2 border-l border-border pl-3">
      {workedMs !== null && <span data-elanous-worked-for="">{t('Worked for {time}', { time: durationWords(workedMs, korean) })}</span>}
      {steps.length > 0 && <ol className="flex flex-col gap-1">{steps.map((step) => <StepRow key={step.key} step={step} />)}</ol>}
      <MemberLines lines={members} />
      {said.map((text, index) => <MarkdownBody key={index} text={text} />)}
      {blocks.length > 0 && <BlocksBody blocks={blocks} showCards={false} mobileSimple={mobileSimple} />}
      {checks.map((text, index) => <details key={`checks-${index}`} data-final-answer-checks><summary>{t('Checks')}</summary><pre className="whitespace-pre-wrap break-words">{text}</pre></details>)}
      {/* The raw debug log stays one more fold away, so opening the work shows the steps first. */}
      {debug.map((block, index) => <details key={`debug-${index}`} data-elanous-debug-log>
        <summary className="cursor-pointer select-none">Debug log ({block.lines.length})</summary>
        <pre className="whitespace-pre-wrap break-all">{JSON.stringify(block.lines, null, 2)}</pre>
      </details>)}
    </div>
  </details>;
}
