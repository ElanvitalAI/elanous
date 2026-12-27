// FLEET-LAUNCH-DOOR — one question before a body starts: can this goal run here, now? A «no» costs nothing: no body, no brain, no try.
// On 12-23 thirteen bodies were started where they could not work (an old build, no CPU, the same cell twice) and were counted as failures.
import { classifyDestructive } from '../ask-user-question/guardian.js';
import { codexRefusedAccount } from '../kit/resource-facts/codex-account-refusal.js';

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
  const refused = refusedCheck(f.goal);
  if (refused) return { code: 'no-input', why: refused };
  if (f.holder !== undefined) return { code: 'already-running', why: f.holder };
  if (f.build && f.build.has !== true) {
    const needs = f.build.needs.slice(0, 12);
    return { code: 'old-build', why: f.build.has === null ? `cannot tell whether the installed build has ${needs}` : `the installed build does not have ${needs}` };
  }
  if (f.room && !((f.room.slots ?? 0) >= 1)) return { code: 'no-slot', why: f.room.why };
  return null;
}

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
  const parts = goal.split(/```[^\n]*\n([\s\S]*?)```/u);   // odd = the text of a fence
  for (const [i, part] of parts.entries()) for (const command of i % 2 ? [part] : joined(part).split(/\n|(?<=\S[.!?])\s+/u)) {
    // Every text with a check in it goes to the guard: which programs delete is the guard's knowledge, not this file's.
    if (!CHECK.test(command)) continue;
    const intro = i % 2 ? (parts[i - 1]!.trimEnd().split(/\n|(?<=[.!?])\s+/u).at(-1) ?? '') : command.slice(0, command.search(CHECK));
    if (forbids(intro)) continue;
    const effective = i % 2 ? command : command.replace(/,\s*\b(?:never|do not|don't|must not|may not|avoid|without)\b[^;.]*/giu, '');
    const found = classifyDestructive(effective);
    if (found) return `the goal tells the body to run a check that the guard refuses (${found.reason}): ${command.trim().replace(/\s+/gu, ' ').slice(0, 160)}. Take the deletion out of the check`;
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
