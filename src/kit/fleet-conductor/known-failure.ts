// A-KNOWN-FAILURE-GETS-ITS-TURN. S: 177 goals about repeated failures waited for a cause nobody writes (12-30: 0 an hour, 502 of this kind done before).
// Q: 71 of them already name the file or the error. A: only a goal whose own record names neither is held. The others go, few at a time and newest
// first; the body writes the cause down before it repairs, and an end without that line does not close the record.
// Observation: the `known-failure` and `repair-without-cause` events. Decision: board.cause_first. Recovery: the record stays open with the reason.
import { SENSITIVE_TOPIC_RE } from '../../release-loop/fault-gone.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { redTestFile, sceneNamed } from '../../worker/already-green.js';
import type { FailureFact } from './goal-facts.js';
import type { GoalRow } from './graph-nodes.js';

const FILE = /[\w@.-]+(?:\/[\w@.-]+)+\.(?:[cm]?[jt]sx?|ya?ml|json|sh|py|swift|html|css)\b/gu;
const ERROR = /\b\w*Error\b|\berror:|\bE[A-Z]{4,}\b|\bfatal:|\bexit(?:ed)?(?: with)?(?: code)? [1-9]/u;
export type Known = { readonly test?: string; /** the goals whose end this failure was */ readonly from?: readonly string[] } | 'sensitive' | null;

/** What the record itself says: a file or an error, with the test when its message names exactly one. The files of the goal's text do not count: a search
 *  picked them. Money, secrets, permissions, deletion and customers stay with a person. */
export function knownFailure(row: Pick<FailureFact, 'line' | 'ref'> & { readonly evidence?: string; readonly fleetSources?: readonly string[] } | undefined): Known {
  const text = row ? `${row.line} ${row.evidence ?? ''}` : '', files = text.match(FILE) ?? [];
  if (!files.length && !ERROR.test(text)) return null;
  if (SENSITIVE_TOPIC_RE.test(text) || security4Hits(files).length) return 'sensitive';
  const tests = [...new Set((row!.line.match(FILE) ?? []).flatMap(f => redTestFile(f) ?? []))];
  const from = (row!.fleetSources ?? []).flatMap(s => /^\["[^"]*","([^"]+)"\]$/u.exec(s)?.[1] ?? []);
  const test = tests.length === 1 ? tests[0]! : tests.length ? null : sceneNamed(row!.line);
  return { ...(test ? { test } : {}), ...(from.length ? { from } : {}) };
}
const ENDED = ['done', 'failed', 'card', 'carded'];
/** A failure that was the end of another goal is that goal's own work while it goes on. Once it delivered, only a test can say what is left: after its
 *  pull request landed the worker runs that test on main first, green ends the goal and red repairs it. */
export function waitsForItsGoal(known: Exclude<Known, 'sensitive' | null>, goals: Readonly<Record<string, GoalRow>>, prOf: (g: GoalRow) => number | null, landed: () => ReadonlySet<number> | null): string | null {
  const of = (known.from ?? []).flatMap(id => goals[id] ?? []), open = of.find(g => !ENDED.includes(g.status)), out = of.filter(g => g.status === 'done' && prOf(g));
  if (open) return 'a repeated failure waits for its cause: the goal it ended is tried again first';
  if (out.some(g => !landed()?.has(prOf(g)!))) return 'a repeated failure waits for its cause: its goal has delivered since, and that pull request has not landed';
  return out.length && !known.test ? 'a repeated failure waits for its cause: its goal has delivered since, and the record names no test to run on main' : null;
}

/** The line of a body that says what broke: `CAUSE: <file> — <why>`. The words of the instruction itself are no answer. */
export function causeLine(said: string): string | null {
  for (const m of said.replaceAll('\\n', '\n').matchAll(/^[ \t>*-]*CAUSE:\**[ \t]+([^\s<]*[./][^\s<]*(?:[ \t]*\([^)\n]*\))?)[ \t]+(?:—|–|-|:)[ \t]+(\S+[ \t]+\S[^\n]*)$/gmu)) return `${m[1]} — ${m[2]!.trim()}`;
  return null;
}
const ASK = 'CAUSE: <file> — <why it failed>';
export const causeInstruction = (g: Pick<GoalRow, 'turn' | 'cause' | 'causeOf' | 'external'>): string => (!g.turn && !g.causeOf) || (g.causeOf && g.external) ? ''
  : `\nThis failure came back and nobody has written down why. ${g.cause ? `An earlier body wrote: ${g.cause.replace(/\s+/gu, ' ')}\nCheck that first. ` : ''}Before you change anything, find the cause and write it as one line with the file and the reason:\n${ASK}\nRepeat that line in the pull request and in your final result. A repair without it does not count.\n`;
/** The one question about a repair that landed without its line. It changes nothing, so it needs no pull request. */
export const causeQuestion = (g: GoalRow, now: Date): GoalRow => ({ id: `${g.id}-CAUSE`, version: g.version, kind: 'implement', world: g.world, priority: g.priority, title: `What broke in ${g.id}`,
  done: 'One line says which file broke and why.', route: 'goal', why: '', status: 'verified', at: now.toISOString(), attempts: 0, triedHosts: [], external: true, causeOf: g.id,
  goal: `Say what broke before the repair of ${g.id}.\n\nTask: Pull request #${g.pr} repaired ${g.id} and is on main, but its body never said what broke. Find its commit on main (git log --grep '(#${g.pr})'), read what it changed, and write one line. Change no file and open no pull request.\nEnd your final result with that line, the file and the reason in place of the marks:\n${ASK}\n` } as unknown as GoalRow);
/** A repair of this kind that never said what broke: its failure record stays open. */
export const withoutCause = (g: Pick<GoalRow, 'turn' | 'cause'> | undefined): boolean => !!g?.turn && !g.cause;
