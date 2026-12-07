import { parse } from 'yaml';
import policySource from '../../../../graphs/policies/desktop-overview.yaml';
import { PANE_STATE_LABEL, type PaneState } from '../../../../src/maturity/desktop-overview';
import type { ChatBlock } from './chat-runtime';

type TerminalState = Exclude<PaneState, 'error-loop'> | 'blocked';
type Command = { cmd: string; exit: number | null; ms: number | null };
export type TerminalApproval = { id: string; prompt: string; pane?: string };
type TerminalSnapshot = {
  sessionId: string;
  runId: string | null;
  ptyId?: string;
  body: string;
  title?: string;
  state: TerminalState;
  step?: { i: number; n: number; label: string };
  tail?: string[];
  commands?: Command[];
  command?: Command;
  recording?: string;
  artifacts?: string[];
  approval?: TerminalApproval;
};

export type TerminalWidgetData = Omit<TerminalSnapshot, 'title' | 'step' | 'tail' | 'commands' | 'artifacts'> & {
  title: string;
  step: NonNullable<TerminalSnapshot['step']>;
  tail: string[];
  commands: Command[];
  artifacts: string[];
};

const { chat_terminal: policy } = (typeof policySource === 'string' ? parse(policySource) : policySource) as {
  chat_terminal: { tail_lines: number; line_chars: number; tools: Record<string, string>; approval_options: Array<{ id: 'approve' | 'reject'; label: string }> };
};

export const terminalApprovalOptions = policy.approval_options;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

export function terminalStateLabel(state: TerminalState): string {
  return state === 'blocked' ? 'Blocked' : PANE_STATE_LABEL[state];
}

/** Only a structured terminal record or a recognised tool's wire result identifies a terminal. */
export function terminalSnapshot(toolName: string, rawOutput: unknown): TerminalSnapshot | null {
  const name = toolName.trim().toLowerCase();
  const tool = Object.hasOwn(policy.tools, name) ? policy.tools[name] : undefined;
  const top = record(rawOutput);
  const structured = record(top?.structured) ?? record(top?.structuredContent) ?? top;
  let wire: Record<string, unknown> | undefined;
  const output = top?.output ?? rawOutput;
  if (tool && typeof output === 'string') {
    try { wire = record(JSON.parse(output)); } catch { /* The tool returned prose. */ }
  }
  const terminal = record(structured?.terminal_run) ?? record(wire?.terminal_run);
  const result = terminal ?? wire ?? structured;
  if (!result || (!tool && !terminal && result.kind !== 'terminal_run')) return null;
  const pane = text(result.pane);
  const ptyId = text(result.ptyId) ?? text(result.terminalId);
  const sessionId = text(result.sessionId) ?? (name === 'sideshell' ? pane : undefined) ?? ptyId;
  if (!sessionId) return null;
  const step = record(result.step);
  const i = number(step?.i);
  const n = number(step?.n);
  const label = text(step?.label);
  const returnedApproval = record(result.approval);
  const approvalId = text(returnedApproval?.id) ?? text(result.approvalId);
  const approvalPane = text(returnedApproval?.pane) ?? (name === 'sideshell' ? pane : undefined);
  const state = text(result.state ?? result.status);
  let normalized: TerminalState;
  if (state === 'blocked' || state === 'BLOCKED') normalized = 'blocked';
  else if (state && Object.hasOwn(PANE_STATE_LABEL, state) && state !== 'error-loop') normalized = state as TerminalState;
  else if (approvalId || state === 'WAITING_APPROVAL') normalized = 'needs-approval';
  else if (state === 'WAITING_REPLY') normalized = 'needs-reply';
  else if (state === 'IDLE') normalized = 'idle';
  else if (result.running === true || result.busy === true || state === 'WORKING') normalized = 'running';
  else normalized = result.ok === false ? 'blocked' : 'done';

  const rawTail = result.tail ?? result.output ?? (name === 'sideshell' ? result.text : undefined);
  const lines = typeof rawTail === 'string' ? rawTail.trimEnd().split(/\r?\n/) : Array.isArray(rawTail) ? rawTail : undefined;
  const command = (value: unknown): Command[] => {
    const row = record(value);
    const cmd = text(row?.cmd ?? row?.command);
    return cmd ? [{ cmd, exit: number(row?.exit ?? row?.exitCode), ms: number(row?.ms ?? row?.elapsedMs) }] : [];
  };
  const singleCommand = command(result)[0];
  const title = text(result.title) ?? text(result.command);
  const recording = text(result.recording);
  return {
    sessionId, runId: text(result.runId) ?? null, body: text(result.body) ?? tool ?? 'Terminal', state: normalized,
    ...(ptyId ? { ptyId } : {}),
    ...(title ? { title } : {}),
    ...(i !== null && n !== null && label ? { step: { i, n, label } } : {}),
    ...(lines ? { tail: lines.filter((line): line is string => typeof line === 'string').slice(-policy.tail_lines)
      .map(line => line.slice(0, policy.line_chars)) } : {}),
    ...(Array.isArray(result.commands) ? { commands: result.commands.flatMap(command) }
      : singleCommand ? { command: singleCommand } : {}),
    ...(recording ? { recording } : {}),
    ...(Array.isArray(result.artifacts) ? { artifacts: result.artifacts.flatMap(value => {
      const name = text(value) ?? text(record(value)?.name) ?? text(record(value)?.path);
      return name ? [name] : [];
    }) } : {}),
    ...(approvalId && normalized === 'needs-approval' ? { approval: {
      id: approvalId, prompt: text(returnedApproval?.prompt) ?? 'This terminal is waiting for approval.',
      ...(approvalPane ? { pane: approvalPane } : {}),
    } } : {}),
  };
}

export function terminalWidget(blocks: readonly ChatBlock[]): TerminalWidgetData | null {
  const updates = blocks.filter(block => block.kind === 'terminal_run');
  const latest = updates.at(-1)?.terminal;
  if (!latest) return null;
  const matching = updates.filter(({ terminal }) => terminal.sessionId === latest.sessionId
    && (!latest.runId || !terminal.runId || terminal.runId === latest.runId));
  const metadata = Object.assign({}, ...matching.map(({ terminal }) => terminal)) as TerminalSnapshot;
  let commands: Command[] = [];
  for (const { terminal } of matching) {
    if (terminal.commands) commands = [...terminal.commands];
    else if (terminal.command) {
      const last = commands.at(-1);
      if (last?.cmd === terminal.command.cmd && last.ms === null && last.exit === null) commands.pop();
      commands.push(terminal.command);
    }
  }
  return {
    ...metadata,
    title: metadata.title ?? latest.body,
    step: metadata.step ?? { i: matching.length, n: matching.length, label: terminalStateLabel(latest.state) },
    tail: metadata.tail ?? [],
    commands,
    artifacts: metadata.artifacts ?? [],
    approval: latest.approval,
  };
}

export const TERMINAL_FOCUS_EVENT = 'elanous:focus-cell';

export function requestTerminalFocus(sessionId: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new window.CustomEvent(TERMINAL_FOCUS_EVENT, { detail: { sessionId } }));
  }
}
