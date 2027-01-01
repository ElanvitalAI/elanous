// FLEET-LAUNCH-DOOR — one question before a body starts: can this goal run here, now? A «no» costs nothing: no body, no brain, no try.
// On 12-23 thirteen bodies were started where they could not work (an old build, no CPU, the same cell twice) and were counted as failures.
import { classifyDestructive } from '../ask-user-question/guardian.js';
import { GOAL_DATA_MARKER } from '../kit/fleet-conductor/goal-facts.js';
import { codexRefusedAccount } from '../kit/resource-facts/codex-account-refusal.js';
import { withoutQuotations } from './goal-quotation.js';

export type LaunchRefusalCode = 'no-input' | 'no-account' | 'already-running' | 'old-build' | 'no-slot' | 'slot-timeout' | 'main-unavailable' | 'head-mismatch';
export interface LaunchRefusal { readonly code: LaunchRefusalCode; readonly why: string }

/** What the caller measured. A field it leaves out was not asked here; a question it could not answer is `null` and never passes. */
export interface LaunchFacts {
  readonly goal: string;
  /** What the goal lacks to be worked on (no contract, no done-when, no test file). */
  readonly missing?: string;
  /** Who already works this cell. */
  readonly holder?: string;
  /** The commit the goal needs in the installed build of this host, and whether that build has it. */
  readonly build?: { readonly needs: string; readonly has: boolean | null };
  /** Free places on this host, and the measurement in words. */
  readonly room?: { readonly slots: number | null; readonly why: string };
}

/** The one door of every launch · null = go. The goal's own faults come first: another host does not heal them. */
export function judgeLaunch(f: LaunchFacts): LaunchRefusal | null {
  if (!f.goal.trim()) return { code: 'no-input', why: 'the goal has no text' };
  if (f.missing !== undefined) return { code: 'no-input', why: f.missing };
  const refused = refusedCheck(withoutQuotations(f.goal));
  if (refused) return { code: 'no-input', why: refused };
  if (f.holder !== undefined) return { code: 'already-running', why: f.holder };
  if (f.build && f.build.has !== true) {
    const needs = f.build.needs.slice(0, 12);
    return { code: 'old-build', why: f.build.has === null ? `cannot tell whether the installed build has ${needs}` : `the installed build does not have ${needs}` };
  }
  if (f.room && !((f.room.slots ?? 0) >= 1)) return { code: 'no-slot', why: f.room.why };
  return null;
}

/** Exclude only the single closed JSON value written as goal facts; any suffix remains instructions. */
function withoutGoalData(goal: string): string {
  return goal.split('\n').map(line => {
    const marker = line.indexOf(GOAL_DATA_MARKER);
    if (marker < 0 || line.slice(0, marker) === 'Cell body') return line;
    const start = marker + GOAL_DATA_MARKER.length;
    const first = line[start];
    if (first !== '"' && first !== '{') return line;
    let inString = false, escaped = false, depth = 0;
    for (let i = start; i < line.length; i++) {
      const c = line[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') depth--;
      if (!inString && depth === 0) {
        try {
          const value: unknown = JSON.parse(line.slice(start, i + 1));
          if (typeof value !== 'string' && (value === null || typeof value !== 'object' || Array.isArray(value))) return line;
          return line.slice(0, start) + line.slice(i + 1);
        } catch { return line; }
      }
    }
    return line;
  }).join('\n');
}

/** How the text guard's refusal starts, for whoever reads a goal that it ended. */
export const TEXT_REFUSED = 'the goal tells the body to run a check that the guard refuses';
/** A check the goal tells the body to run, that also deletes a folder: no person answers a body, so the guard refuses it and the body ends there
 *  (eight bodies on 12-23). A fenced block is one command; outside it a sentence is read, with or without backticks. The guard's own rule
 *  decides what a deletion is; a sentence that forbids the command, or only speaks about deleting, is not one of these. */
function refusedCheck(goal: string): string | null {
  const CHECK = /\b(?:bun|eln|elanous)\s+\S/u;
  const forbids = (words: string): boolean => {
    const clause = (words.split(/[;,.!?]/u).at(-1) ?? '').trim();
    return /\b(?:do not|don't|never|must not|may not|avoid|without)(?:\s+(?:(?:run|running|execute|executing|use|using|call|calling|invoke|invoking|start|starting|try|trying)(?:\s+(?:this|these|it|the following))?|this|these|the following))?\s*:?$/iu.test(clause);
  };
  // Lines that follow each other and are not sentences are one check, also with no fence around them. A command begins with a small letter,
  // a path or a variable, whatever program it is.
  const LINE = /^\s*(?:(?:[-*]|\d+[.)])\s+)?(?:\$\s+)?(?:[a-z~./$\\"'({[]|[A-Za-z_]\w*=).*(?:(?<![.:!?])|(?<=\s\.))$/u;   // a path dot (`bun test .`) ends a command, not a sentence
  const joined = (text: string): string => {
    const all: string[] = []; let before = '';
    for (const line of text.split('\n').map(l => l.replaceAll('`', '')).filter(l => l.trim())) {   // an empty line does not end a check
      if (all.length && LINE.test(line) && LINE.test(before)) all[all.length - 1] += ` ; ${line.trim().replace(/^(?:[-*]|\d+[.)])\s+/u, '').replace(/^\$\s+/u, '')}`;
      else if (all.length && LINE.test(line) && /:\s*$/u.test(before)) all[all.length - 1] += ` ${line.trim()}`;   // the words that announce the commands: «Never run these:»
      else all.push(line);
      before = line;
    }
    return all.join('\n');
  };
  const parts = withoutGoalData(goal).split(/```[^\n]*\n([\s\S]*?)```/u);   // odd = the text of a fence
  for (const [i, part] of parts.entries()) {
    // A generated contract is JSON data whose individual strings may themselves contain instructions.
    // Do not merge unrelated claims into one shell command; malformed contracts fall back to the normal guard.
    if (i % 2 && /(?:^|\n)## CONTRACT\s*$/u.test(parts[i - 1] ?? '')) {
      try {
        const contract: unknown = JSON.parse(part);
        const strings = (value: unknown): string[] => typeof value === 'string' ? [value]
          : Array.isArray(value) ? value.flatMap(strings)
          : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
        for (const value of strings(contract)) {
          const refusal = refusedCheck(value);
          if (refusal) return refusal;
          // A separate claim can order an additional command even when the check is in another claim.
          // Only an explicitly historical description without execution syntax is data; ambiguous text stays guarded.
          if (CHECK.test(part) && !CHECK.test(value)) {
            const historical = /\b(?:historical|previously|prior|past|old)\b/iu.test(value)
              && /\b(?:evidence|fixture|fixtures|finding|findings|receipt|receipts|log|history|record)\b/iu.test(value)
              && !/\b(?:run|execute|invoke|start)\b|[;|&`]/iu.test(value);
            const found = historical ? null : classifyDestructive(value);
            if (found) return `${TEXT_REFUSED} (${found.reason}): ${value.trim().replace(/\s+/gu, ' ').slice(0, 160)}. Remove the refused command from the check`;
          }
        }
        continue;
      } catch { /* Not a generated JSON contract: keep the original conservative scan. */ }
    }
    for (const command of i % 2 ? [part] : joined(part).split(/\n|(?<=\S[.!?])\s+/u)) {
    // Every text with a check in it goes to the guard: which programs delete is the guard's knowledge, not this file's.
    if (!CHECK.test(command)) continue;
    const intro = i % 2 ? (parts[i - 1]!.trimEnd().split(/\n|(?<=[.!?])\s+/u).at(-1) ?? '') : command.slice(0, command.search(CHECK));
    if (forbids(intro)) continue;
    // A named historical finding is prose data, not a sudo invocation. Only remove this bounded noun phrase;
    // commands before or after it, including shell chains and cell-body instructions, remain visible to the guardian.
    const evidence = command.replace(/\b(?:historical|prior|past|old)\s+sudo\s+(?:evidence|finding|findings|fixture|fixtures|receipt|receipts)\b/giu, 'historical evidence');
    let effective = i % 2 ? evidence : evidence.replace(/,\s*\b(?:never|do not|don't|must not|may not|avoid|without)\b[^;.]*/giu, '');
    if (!(i % 2)) {
      // A descriptive evidence clause and a separately announced check are not one shell command.
      // Never discard a clause that itself announces execution or contains shell operators.
      const separate = /^(.*?)(?:,\s*(?:then\s+)?|;\s*(?:then\s+)?|\s+and\s+(?:then\s+)?)(?=(?:run|execute|invoke|start|(?:a\s+)?separate\b)\b)/iu.exec(effective);
      if (separate && /\b(?:evidence|fixture|fixtures|finding|findings|receipt|receipts|log|history|record)\b/iu.test(separate[1]!)
        && !/\b(?:run|execute|invoke|start)\b|[;|&`]/iu.test(separate[1]!)) effective = effective.slice(separate[0].length);
    }
    const found = classifyDestructive(effective);
    if (found) {
      const guidance = found.reason === 'recursive rm' ? 'Take the deletion out of the check' : 'Remove the refused command from the check';
      return `${TEXT_REFUSED} (${found.reason}): ${command.trim().replace(/\s+/gu, ' ').slice(0, 160)}. ${guidance}`;
    }
    }
  }
  return null;
}

/** No brain, because this host may not use the account that was asked for. Another host may hold it. */
export function accountRefusal(attempts: readonly { readonly brain: string; readonly ok: boolean; readonly reason: string }[]): LaunchRefusal | null {
  const accounts = attempts.map(a => a.ok ? null : codexRefusedAccount(a.reason));
  if (!accounts.length || accounts.includes(null)) return null;
  return { code: 'no-account', why: `this host cannot use the account of ${[...new Set(attempts.map(a => a.brain))].join(', ')}: it is not signed in to it, and its own login (${[...new Set(accounts)].join(', ')}) is refused` };
}

const ELSEWHERE: readonly unknown[] = ['old-build', 'no-slot', 'slot-timeout', 'no-account', 'main-unavailable', 'head-mismatch'];
/** The host said no, not the goal: the same goal goes to another host and no try is counted. */
export const launchElsewhere = (code: unknown): boolean => ELSEWHERE.includes(code);

/** Does the installed build have this commit? null = git could not say (the commit or the build is unknown here). */
export function buildHas(needs: string, installed: string, git: (args: readonly string[]) => { readonly status: number | null }): boolean | null {
  if (!/^[0-9a-f]{7,40}$/u.test(needs) || !installed) return null;
  const s = git(['merge-base', '--is-ancestor', needs, installed]).status;
  return s === 0 ? true : s === 1 ? false : null;
}
