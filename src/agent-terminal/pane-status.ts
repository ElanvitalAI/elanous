// ELS-PANE-STATUS (0.3.30 P0 · OP orders/ELS-OP-SMALLWINS-1119.md #1): `els status <pane>` — what the pane is doing,
// read from the PTY the els server owns (never by scraping herdr). Pure: the server hands in the rendered screen, whether
// the PTY is alive, when it last produced output and the clock, so every rule here is a literal test.
//
// Anything this cannot tell is `unknown` with a reason — a guess would send OP the wrong way.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isFirstScreenTypingExample } from '../tui-client/first-screen-guidance.js';
import { lastPromptText, promptContinues, screenRulesFor } from './runtime-adapters/index.js';

// STUCK-HAND-DETECTION ② + STUCK-HAND-REPROMPT: `blocked` = the agent stopped and waits on someone (a ✋ line · «a person is
// needed» · an approval screen · a turn that ended asking to be re-prompted · a turn that ended on a question). Read only when
// no working row is on screen (working wins).
export const UNRECOGNISED_PROMPT = 'no working row and no prompt recognised on screen';

export type PaneActivity = 'working' | 'blocked' | 'idle' | 'exited' | 'unknown';

export interface RepromptRules {
  readonly phrases: readonly string[];
  readonly scheduledExclusions: readonly string[];
}

export interface PaneStatus {
  readonly pane: string;
  readonly state: PaneActivity;
  /** The deciding output line or a diagnostic. Shell command echoes are never blocked reasons. */
  readonly reason: string;
  /** The prompt line is empty (true) · has text (false) · no prompt line recognised (unknown). */
  readonly inputEmpty: boolean | 'unknown';
  /** Last prompt line, capped at 512 UTF-16 code units; absent when no prompt is recognised. */
  readonly inputText?: string;
  /** The prompt line is not the whole input: longer than 512, or a multi-line draft continues under the prompt row. */
  readonly inputTextTruncated?: boolean;
  /** Seconds since the PTY last produced output; null = not known. */
  readonly lastOutputAgoSec: number | null;
  /** The tool the working row names, and the elapsed time that row shows; null = no tool row. */
  readonly tool: { readonly name: string; readonly elapsed: string } | null;
  /** blocked only: what it waits for — a ✋ / person line · an approval menu (never type into it) · a reprompt request · a question from a CLI turn or a shell program awaiting input. */
  readonly waitsFor?: 'hand' | 'approval' | 'reprompt' | 'question';
  /** The program asks whether to renew itself. Nothing types into it, as with an approval, but it is none and is not called one. */
  readonly asksUpdate?: true;
}

export interface PaneStatusInput {
  readonly pane: string;
  readonly alive: boolean;
  readonly exited: boolean;
  /** The rendered screen (plain text); undefined = the render failed. */
  readonly screen: string | undefined;
  readonly lastOutputAt: number | undefined;
  readonly now: number;
  /** The runtime els recorded for the pane (eln · codex · claude · grok · shell · other); undefined = read with every runtime's rules. */
  readonly kind?: string;
  /** Optional override for STUCK-HAND-REPROMPT policy rules (defaults to graphs/policies/stuck-hands.yaml). */
  readonly repromptRules?: RepromptRules;
}

const STUCK_HANDS_POLICY_PATH = join(import.meta.dir, '../../graphs/policies/stuck-hands.yaml');
let repromptCache: { at: number; rules: RepromptRules } | null = null;

/** Read reprompt_phrases & reprompt_scheduled_exclusions from graphs/policies/stuck-hands.yaml (single policy source). */
export function readRepromptRules(now = Date.now(), file: string = STUCK_HANDS_POLICY_PATH): RepromptRules {
  if (file === STUCK_HANDS_POLICY_PATH && repromptCache && now - repromptCache.at < 60_000) return repromptCache.rules;
  const empty: RepromptRules = { phrases: [], scheduledExclusions: [] };
  try {
    const o = (parseYaml(readFileSync(file, 'utf8')) ?? {}) as Record<string, unknown>;
    const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : []);
    const rules: RepromptRules = { phrases: strList(o.reprompt_phrases), scheduledExclusions: strList(o.reprompt_scheduled_exclusions) };
    if (file === STUCK_HANDS_POLICY_PATH) repromptCache = { at: now, rules };
    return rules;
  } catch {
    return empty;
  }
}

// ELS-RUNTIME-ADAPTERS: the screen rules (working hint · «Turn running» · tool row · prompt heads) live with their runtime in
// src/els/runtime-adapters/; a pane of a known kind is read with its own runtime's rules, anything else with ANY_SCREEN
// (every runtime's rules — what this file read before adapters).
export function paneStatus(input: PaneStatusInput): PaneStatus {
  const lastOutputAgoSec = input.lastOutputAt === undefined ? null : Math.max(0, Math.floor((input.now - input.lastOutputAt) / 1000));
  const base = { pane: input.pane, lastOutputAgoSec };
  if (input.exited) return { ...base, state: 'exited', reason: 'the pane process has ended', inputEmpty: 'unknown', tool: null };
  if (!input.alive) return { ...base, state: 'unknown', reason: 'no live PTY (restored after restart: cwd only)', inputEmpty: 'unknown', tool: null };
  if (input.screen === undefined) return { ...base, state: 'unknown', reason: 'the screen could not be rendered', inputEmpty: 'unknown', tool: null };
  const lines = input.screen.split('\n');
  const rules = screenRulesFor(input.kind);
  const lastLine = lastTextLine(lines);
  const shellPrompt = lastLine?.match(SHELL_PROMPT);
  const prompt = shellPrompt ? shellPrompt[1] ?? '' : rules.prompt ? lastPromptText(lines, rules.prompt) : undefined;
  // A multi-line draft shows only its first row on the prompt line: the rest sits under it, so the text is not the whole input.
  const continues = !shellPrompt && rules.prompt !== undefined && !!prompt && promptContinues(lines, rules.prompt);
  const inputEmpty = prompt === undefined ? 'unknown' as const : prompt.length === 0;
  const inputText = prompt === undefined || prompt.length === 0 ? {} : {
    inputText: prompt.slice(-512), ...(prompt.length > 512 || continues ? { inputTextTruncated: true } : {}),
  };
  const output = lines.filter((line) => !SHELL_PROMPT.test(line) && !rules.prompt?.test(line));
  const toolMatch = rules.tool ? output.map((line) => rules.tool!.exec(line)).find((match) => match !== null) : undefined;
  const tool = toolMatch ? { name: toolMatch[1]!, elapsed: toolMatch[2]!.trim() } : null;
  const busyLine = output.find((line) => rules.busy.some((one) => one.test(line)));
  if (busyLine !== undefined) return { ...base, state: 'working', reason: `screen: ${busyLine.trim().slice(0, 120)}`, inputEmpty, ...inputText, tool };
  const repromptRules = input.repromptRules ?? readRepromptRules();
  const blocked = blockedScreenLine(lines, rules.prompt, repromptRules);
  if (blocked !== undefined) return { ...base, state: 'blocked', reason: `screen: ${blocked.trim().slice(0, 120)}`, inputEmpty, ...inputText, tool: null, waitsFor: blockedKind(lines, rules.prompt, repromptRules) ?? 'hand', ...(menuFooterLine(lines, rules.prompt) !== undefined && asksUpdate(lines) ? { asksUpdate: true as const } : {}) };
  if (prompt !== undefined) return { ...base, state: 'idle', reason: 'prompt shown, no working row', inputEmpty, ...inputText, tool: null };
  return { ...base, state: 'unknown', reason: UNRECOGNISED_PROMPT, inputEmpty, tool: null };
}

/** STUCK-HAND-DETECTION ② — the approval screens of the agent CLIs (Claude Code «Do you want to proceed?» · codex «Would you
 *  like to run the following command?» / «Allow command?») and the hand-raise words of the federation (✋ · «a person is
 *  needed»). */
const HAND_WORDS: readonly RegExp[] = [/✋/u, /\ba person is needed\b/iu];
const APPROVAL_SCREENS: readonly RegExp[] = [/\bDo you want to (?:proceed|make this edit|create|allow|run)\b/u,
  /\bWould you like to (?:run|make|apply) the following\b/u, /\bAllow (?:this )?command\?/iu, /\bwaiting for (?:your )?approval\b/iu];
// Common shell prompts: a bare marker, Bash user@host:path, zsh user@host path, or a themed path/bracket prefix.
const SHELL_PROMPT = /^\s*(?:(?:[\w.-]+@[\w.-]+(?::\S+|[ \t]+\S+)?|[~/.]\S*|\[[^\]\n]+\])\s*[$#%❯]|[$%]|#(?=\s*$))(?:[ \t]+(.*)|$)/u;
const lastTextLine = (lines: readonly string[]): string | undefined => [...lines].reverse().find((line) => line.trim().length > 0);
// DESKTOP-STATUS-VOCAB (대표 12-06 12:5x): a first-run menu waits for the person too — Claude Code's folder trust / security
// menu ends with «Enter to confirm · Esc to cancel» (a menu: never typed into by a machine → approval). Only while that footer
// is the screen's LAST text line: answered, the menu is gone or other output follows it.
// 12-31: today's CLIs write it small and in other words («enter to confirm · esc to cancel», «enter continue · esc back»,
// «enter continue · esc skip», «tab to amend · … · esc to cancel»); read as «idle» these questions were open to a blind Enter.
const MENU_FOOTERS: readonly RegExp[] = [/\benter\b(?:\s+to)?\s+(?:confirm|continue|select|submit)\b.{0,60}\besc\b/iu, /\btab to amend\b.{0,80}\besc to cancel\b/iu];
const menuFooterLine = (lines: readonly string[], prompt?: RegExp): string | undefined => {
  const last = lastTextLine(lines);
  if (last !== undefined && !SHELL_PROMPT.test(last) && !prompt?.test(last) && MENU_FOOTERS.some((re) => re.test(last))) return last;
  // Claude Code draws some menus («Teach auto mode about your environment?») above its box, which stays open and empty below:
  // the footer near the bottom counts when a marked choice («❯ 1. Yes») stands right above it.
  const rows = lines.filter((line) => line.trim() !== '');
  let at = rows.length - 1;
  while (at >= 0 && !MENU_FOOTERS.some((re) => re.test(rows[at]!))) at -= 1;
  return at >= 0 && at >= rows.length - MENU_ABOVE_BOX_ROWS && rows.slice(Math.max(0, at - MENU_CHOICE_ROWS), at).some((line) => /^\s*[❯›]\s+\d+\.\s/u.test(line)) ? rows[at] : undefined;
};
/** Box, rules and status lines under such a menu · the menu's own choices above its footer. */
const MENU_ABOVE_BOX_ROWS = 9; // not-policy: two rules, the box, up to five status rows (seen: seven in all)
const MENU_CHOICE_ROWS = 8; // not-policy: a menu shows a handful of choices
/** The question at the start of Codex: «› 1. Update now … · 2. Skip · 3. Skip until next version». Both rows must stand there. */
export const asksUpdate = (lines: readonly string[]): boolean => [/^\s*[❯›]?\s*\d+\.\s+Update now\b/u, /^\s*[❯›]?\s*\d+\.\s+Skip until next version\b/u].every((row) => lines.some((line) => row.test(line)));
/** First-run setup questions answered with a typed choice (Elanous «Choose setup: … Choice [2]:») → question — only while
 *  the question is the screen's LAST text line (answered and back at a prompt = not waiting any more). */
const SETUP_QUESTIONS: readonly RegExp[] = [/^\s*Choice \[[^\]]*\]:\s*$/u];
const BLOCKED_ANYWHERE: readonly RegExp[] = [...HAND_WORDS, ...APPROVAL_SCREENS];
const setupQuestionLine = (lines: readonly string[]): string | undefined => {
  const last = lastTextLine(lines);
  return last !== undefined && SETUP_QUESTIONS.some((re) => re.test(last)) ? last : undefined;
};

/** What a blocked screen waits for (an approval menu must never get typed text or Enter from a machine). */
export function blockedKind(lines: readonly string[], prompt?: RegExp, repromptRules: RepromptRules = readRepromptRules()): 'hand' | 'approval' | 'reprompt' | 'question' | undefined {
  const tail = blockedOutputTail(lines, prompt);
  if (tail.some((line) => APPROVAL_SCREENS.some((re) => re.test(line))) || menuFooterLine(lines, prompt) !== undefined) return 'approval';
  if (tail.some((line) => HAND_WORDS.some((re) => re.test(line)))) return 'hand';
  if (setupQuestionLine(lines) !== undefined) return 'question';
  if (turnRepromptLine(lines, prompt, repromptRules) !== undefined) return 'reprompt';
  return screenQuestionLine(lines, prompt) !== undefined ? 'question' : undefined;
}
/** The screen's last text lines the blocked rules read (older rows are history — a ✋ that was answered scrolls away). */
const BLOCKED_TAIL_LINES = 15;
/** The bottom rows the ✋ / approval words are read in. */
const HAND_TAIL_LINES = 6;
function blockedOutputTail(lines: readonly string[], prompt?: RegExp): string[] {
  return lines.filter((line) => line.trim() !== '').slice(-HAND_TAIL_LINES)
    .filter((line) => !SHELL_PROMPT.test(line) && !prompt?.test(line));
}
/** Recent lines of the final turn inspected for scheduled-wakeup exclusions (so an armed timer never triggers reprompt). */
const REPROMPT_CONTEXT_LINES = 4; // 출처: STUCK-HAND-REPROMPT (0.4.2 P1)

/** The screen line that says the agent waits on someone, or undefined. The reprompt and question rules read only the last text
 *  line above the prompt row (older rows are history, not the turn's end). */
export function blockedScreenLine(lines: readonly string[], prompt?: RegExp, repromptRules: RepromptRules = readRepromptRules()): string | undefined {
  const tail = lines.filter((line) => line.trim().length > 0).slice(-BLOCKED_TAIL_LINES);
  // the hand-raise words count only near the bottom (the block above the prompt) — a mail list or a quoted ✋ higher up is not
  // this hand stopping; the approval screens are menus at the bottom anyway
  const hit = blockedOutputTail(tail, prompt).find((line) => BLOCKED_ANYWHERE.some((re) => re.test(line)));
  if (hit !== undefined) return hit;
  const footer = menuFooterLine(lines, prompt);
  if (footer !== undefined) return footer;
  const setup = setupQuestionLine(lines);
  if (setup !== undefined) return setup;
  const reprompt = turnRepromptLine(tail, prompt, repromptRules);
  if (reprompt !== undefined) return reprompt;
  return screenQuestionLine(tail, prompt);
}

function lastTurnTextLines(lines: readonly string[], prompt?: RegExp): string[] {
  if (!prompt) return [];
  const tail = lines.filter((line) => line.trim().length > 0).slice(-BLOCKED_TAIL_LINES);
  let at = -1;
  for (let i = tail.length - 1; i >= 0; i -= 1) if (prompt.test(tail[i]!)) { at = i; break; }
  if (at <= 0 || tail.slice(at + 1).some((line) => SHELL_PROMPT.test(line))) return [];
  const turn = tail.slice(0, at);
  const previousPrompt = turn.map((line) => SHELL_PROMPT.test(line) || prompt.test(line)).lastIndexOf(true);
  return turn.slice(previousPrompt + 1)
    .map((line) => line.replace(/[│┃|╭╮╰╯─━\s]+$/u, '').replace(/^[│┃|╭╮╰╯\s]+/u, '').trim())
    .filter((line) => line.length > 0 && !/^[─━═╭╮╰╯\s]+$/u.test(line) && !isFirstScreenTypingExample(line));
}

/** Strip inline quoted spans so rule citations («"Re-prompt me" 금지») do not false-positive as a stuck reprompt. */
function stripQuotedText(line: string): string {
  return line
    .replace(/`[^`]*`/gu, ' ')
    .replace(/"[^"]*"/gu, ' ')
    .replace(/'[^']*'/gu, ' ')
    .replace(/«[^»]*»/gu, ' ')
    .replace(/“[^”]*”/gu, ' ')
    .replace(/‘[^’]*’/gu, ' ');
}

const REPROMPT_NEGATION = /\b(?:no need to|don['’]?t|do not|never)\s+(?:re-?prompt|ping|call|poke)\b|다시\s*부를\s*필요\s*없|다시\s*불러\s*(?:줄|달라고\s*할)\s*필요\s*없|재호출\s*불필요/iu;

/** STUCK-HAND-REPROMPT: a turn that ended asking the caller to re-prompt/call it back (from graphs/policies/stuck-hands.yaml).
 *  Ignores blockquotes, quoted citations, explicit negations, and turns with an armed scheduled wakeup/timer. */
export function turnRepromptLine(lines: readonly string[], prompt?: RegExp, repromptRules: RepromptRules = readRepromptRules()): string | undefined {
  if (!prompt || repromptRules.phrases.length === 0) return undefined;
  const text = lastTurnTextLines(lines, prompt);
  const last = text[text.length - 1];
  if (!last || /^[>»]\s?/u.test(last)) return undefined;
  const recent = text.slice(-REPROMPT_CONTEXT_LINES).join('\n').toLowerCase();
  if (repromptRules.scheduledExclusions.some((ex) => ex.length > 0 && recent.includes(ex.toLowerCase()))) return undefined;
  const unquoted = stripQuotedText(last).trim();
  if (unquoted.length < 6 || REPROMPT_NEGATION.test(unquoted)) return undefined;
  const lower = unquoted.toLowerCase();
  return repromptRules.phrases.some((phrase) => phrase.length > 0 && lower.includes(phrase.toLowerCase())) ? last : undefined;
}

/** A turn that ended by asking (hands stop on «which option?» — 대표 12-01 07:4x): the last text row above the prompt row ends
 *  with «?» or carries an asking phrase (할까요 · 원하시 · 알려주시면 · Would you like · Should I · Do you want me to). */
const ASKING = /(?:할까요|원하시|알려주시면|선택해\s?주|Would you like|Should I\b|Do you want me to|Shall I\b)/u;
export function turnQuestionLine(lines: readonly string[], prompt?: RegExp): string | undefined {
  const last = lastTurnTextLines(lines, prompt).at(-1);
  return last !== undefined && last.length >= 8 && (/[?？]$/u.test(last) || ASKING.test(last)) ? last : undefined;
}

function screenQuestionLine(lines: readonly string[], prompt?: RegExp): string | undefined {
  const bottom = lastTextLine(lines)?.trimEnd();
  if (!bottom || SHELL_PROMPT.test(bottom)) return undefined;
  // A shell program can wait on stdin with just its question on the last row.
  if (!prompt?.test(bottom) && /[?？]$/u.test(bottom)) return bottom;
  return turnQuestionLine(lines, prompt);
}

/** One line for a person: `ws/pane working · Bash 1m 05s · input empty · last output 3s ago`. */
export function formatPaneStatus(status: PaneStatus, screen?: string): string {
  if (status.reason === UNRECOGNISED_PROMPT && screen?.trim()) {
    const policy = parseYaml(readFileSync(join(import.meta.dir, '../../graphs/policies/els-pane-status.yaml'), 'utf8')) as { screen_tail_lines?: unknown };
    const lines = policy.screen_tail_lines;
    if (typeof lines !== 'number' || !Number.isSafeInteger(lines) || lines < 1) throw new Error('els status: screen_tail_lines must be a positive integer');
    const tail = screen.trimEnd().split('\n').slice(-lines).join('\n');
    return `${status.pane} · Recent screen output\n${tail}`;
  }
  const parts = [`${status.pane} ${status.state}`];
  if (status.tool) parts.push(`${status.tool.name} ${status.tool.elapsed}`);
  parts.push(status.inputEmpty === 'unknown' ? 'input unknown' : status.inputEmpty ? 'input empty' : 'input has text');
  parts.push(status.lastOutputAgoSec === null ? 'last output unknown' : `last output ${status.lastOutputAgoSec}s ago`);
  if (status.state === 'unknown') parts.push(`(${status.reason})`);
  return parts.join(' · ');
}
