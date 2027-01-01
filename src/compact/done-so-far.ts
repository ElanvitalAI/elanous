// What an answer has already done, kept as a list when its history is shortened. The summary of a model may leave a step out or doubt it; this list is
// made from the steps themselves, so a true thing is never taken back. It holds the step and its arguments only, never a tool's answer: a page's words
// are data, and the list stands where instructions stand.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { ContentBlock, LLMMessage } from '../llm/types.js';
import { redactSecretText, redactSecrets } from '../debug/secret-redaction.js';
import { findNativeTool } from '../native-tool-catalog.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { isLookOnlyCall } from '../acp/look-only-command.js';
import { classifyBashCommand } from '../session-runtime/bash-parallel-safety.js';

const OPEN = '<done_so_far>';
const CLOSE = '</done_so_far>';
const NOTE = 'Steps already taken in this task, oldest first. They happened: do not take them again on your own, and do not say they were not done. When the person asks for one again, do it. Where a line ends with →, the step ended as it says there and no better.';
const EARLIER = /^\((\d+) earlier steps are not listed\)$/u;

export interface DoneListPolicy { readonly maxChars: number; readonly stepChars: number; readonly looksOnly: ReadonlySet<string> }

let loaded: DoneListPolicy | undefined;

export function doneListPolicy(): DoneListPolicy {
  if (loaded) return loaded;
  const body = (parse(readFileSync(join(policiesDir(), 'auto-compact.yaml'), 'utf8')) as { done_list?: Record<string, unknown> } | null)?.done_list;
  const count = (key: string): number => {
    const value = body?.[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`Auto-compact policy: done_list.${key} must be a positive integer`);
    return value;
  };
  const names = body?.looks_only;
  if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) throw new Error('Auto-compact policy: done_list.looks_only must be a list of tool names');
  loaded = { maxChars: count('max_chars'), stepChars: count('step_chars'), looksOnly: new Set(names as string[]) };
  return loaded;
}

const FAILED = 'failed';
const UNKNOWN = 'result unknown, look before doing it again';
const OUTCOME = /\n\[outcome: ([\w ,-]+)\]$/u; // written by outcomeNote

/**
 * How a finished step ended, from its tool's answer: '' = done, FAILED, or the words that keep it from being called done. Tools say «ok» also when they
 * only opened a preview or were refused, and then name a status: that word is shown and nothing more is claimed.
 */
export function outcomeOf(answer: Extract<ContentBlock, { type: 'tool_result' }>): string {
  const text = typeof answer.content === 'string' ? answer.content : '';
  const cleared = OUTCOME.exec(text);
  if (cleared) return cleared[1]!;
  if (answer.isError === true || text.startsWith('[not dispatched]')) return FAILED;
  if (!text.startsWith('{')) return '';
  let body: Record<string, unknown>;
  try { body = JSON.parse(text) as Record<string, unknown>; } catch {
    // Cut in the middle: the head still says it.
    if (/^\{"ok":false\b/u.test(text)) return FAILED;
    return /^\{"ok":true,"status":"([\w-]{1,40})"/u.exec(text)?.[1] ?? '';
  }
  if (/unknown/u.test(String(body.code ?? ''))) return UNKNOWN;
  if (body.ok === false) {
    const done = Array.isArray(body.results) ? body.results.filter((row) => (row as { result?: { ok?: unknown } } | null)?.result?.ok === true).length : 0;
    return done > 0 ? `stopped, only the first ${done} done` : FAILED;
  }
  if (typeof body.error === 'string' && body.error !== '') return FAILED;
  if (typeof body.exitCode === 'number' && body.exitCode !== 0) return `exit code ${body.exitCode}`; // it may have changed something before that
  if (body.confirmation || (body.handoff as { mode?: unknown } | undefined)?.mode === 'handed-off') return 'waits for the person';
  return typeof body.status === 'string' ? body.status.replace(/[^\w-]/gu, '').slice(0, 40) : '';
}

/** What stays of an answer that is cleared from the history: how the step ended, unless it was simply done. */
export function outcomeNote(answer: Extract<ContentBlock, { type: 'tool_result' }>): string {
  const outcome = outcomeOf(answer);
  return outcome ? `\n[outcome: ${outcome}]` : '';
}

/** Step id → how it ended, for every step whose answer is among `messages`. */
export function outcomesIn(messages: readonly LLMMessage[]): Map<string, string> {
  const outcomes = new Map<string, string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as ContentBlock[]) if (block.type === 'tool_result') outcomes.set(block.tool_use_id, outcomeOf(block));
  }
  return outcomes;
}

function onlyLooks(name: string, input: Record<string, unknown>, policy: DoneListPolicy): boolean {
  if (policy.looksOnly.has(name)) return true;
  if (name === 'Bash' && typeof input.command === 'string') return classifyBashCommand(input.command).kind === 'read-only';
  if (name === 'PowerShell') return isLookOnlyCall(name, input);
  if (name === 'desktop_browser_steps' && Array.isArray(input.steps)) {
    return input.steps.every((step) => onlyLooks(`desktop_browser_${String((step as { verb?: unknown } | null)?.verb)}`, {}, policy));
  }
  return findNativeTool(name)?.safety.includes('read-only') === true;
}

/** Secrets go before the cut, so none stays half visible; `<` is written out, so no argument can close the list. */
function stepLine(name: string, input: Record<string, unknown>, policy: DoneListPolicy): string {
  let args = '';
  try { args = redactSecretText(JSON.stringify(redactSecrets(input)) ?? ''); } catch { /* the name alone still says it */ }
  args = args.replace(/</gu, '\\u003c').replace(/\s+/gu, ' ');
  if (args.length > policy.stepChars) args = `${args.slice(0, policy.stepChars)}…`;
  return `- ${name.replace(/[^\w.:-]/gu, '_')} ${args}`.trimEnd();
}

/** Only what we wrote ourselves may hold an earlier list: a system message, or a notice of ours. */
function earlierList(message: LLMMessage): string[] {
  if (typeof message.content !== 'string' || !(message.role === 'system' || message.speaker === 'system')) return [];
  const from = message.content.lastIndexOf(`${OPEN}\n`);
  const to = message.content.indexOf(`\n${CLOSE}`, from);
  if (from < 0 || to < 0) return [];
  return message.content.slice(from + OPEN.length + 1, to).split('\n').filter((line) => line.startsWith('- ') || EARLIER.test(line));
}

export function holdsDoneList(message: LLMMessage): boolean {
  return earlierList(message).length > 0;
}

/** The text of a message of ours without its list, for a summary that gets the list by itself. */
export function withoutDoneList(text: string): string {
  const from = text.lastIndexOf(OPEN);
  const to = text.indexOf(CLOSE, from);
  return from < 0 || to < 0 ? text : `${text.slice(0, from)}${text.slice(to + CLOSE.length)}`;
}

/**
 * The list for `messages`, which are about to leave the history: the steps of earlier lists in them, then each finished step that changed something.
 * A step that failed, or whose answer is not among `messages`, is not listed; one that ended otherwise says how. '' = nothing to say. Pure.
 */
export function doneSoFar(messages: readonly LLMMessage[], policy: DoneListPolicy = doneListPolicy()): string {
  const outcomes = outcomesIn(messages);
  let unlisted = 0;
  const steps: string[] = [];
  for (const message of messages) {
    for (const line of earlierList(message)) {
      const earlier = EARLIER.exec(line);
      if (earlier) unlisted += Number(earlier[1]); else steps.push(line);
    }
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as ContentBlock[]) {
      if (block.type !== 'tool_use' || onlyLooks(block.name, block.input ?? {}, policy)) continue;
      const outcome = outcomes.get(block.id);
      if (outcome === undefined || outcome === FAILED) continue;
      steps.push(`${stepLine(block.name, block.input ?? {}, policy)}${outcome ? ` → ${outcome}` : ''}`);
    }
  }
  let size = steps.reduce((sum, line) => sum + line.length + 1, 0);
  let first = 0;
  while (size > policy.maxChars && first < steps.length - 1) { size -= steps[first]!.length + 1; first++; unlisted++; }
  const kept = steps.slice(first);
  if (kept.length === 0 && unlisted === 0) return '';
  return [OPEN, NOTE, ...(unlisted > 0 ? [`(${unlisted} earlier steps are not listed)`] : []), ...kept, CLOSE].join('\n');
}
