/**
 * THE-WORD-UNKNOWN-IS-DECIDED — one more thing the rows door can write: which of the guarded subjects a core row touches.
 *
 * S: 1,648 open cells of 0.4.33 carried «unknown» (12-30), a word a contract gets when nobody looked. C: it counts as guarded, so ordinary work
 *    waited for DIRECTOR's reading, and the word could be changed nowhere with a record. A: this door turns «unknown» into the word that the
 *    changed lines of the landed work show. A writer and a checker, two conversations, read those lines and name the same word; each names lines,
 *    and the door looks them up in the landing itself. A word that somebody already gave is never changed here, so nothing guarded becomes ordinary.
 *    `raiseWord` goes the other way only: a cell whose word says too little gets a stricter one, by one person with a reason. It is not undone by the rows door.
 *    A cell that DIRECTOR refused by name keeps its word: it must not turn green by a changed word.
 */
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { CliUserError } from '../cli/cli-user-error.js';
import { evidencePrRefs } from './green-triage.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import { stricter } from '../kit/goal-contract/word-of-source.js';
import { directorRefused } from '../kit/requirement-judge/edge-ruling.js';
import { cellOf, MARK, write } from './amend-rows.js';

type Word = GoalContract['core'][number]['security4'];
const WORDS: readonly Word[] = ['none', 'secret', 'authz', 'exec-approval', 'data-loss'];
export interface WordReader { readonly brain: string; readonly conversation: string; readonly word: string; readonly lines: readonly { readonly pr: number; readonly line: string }[]; readonly why: string }
export interface AmendWordInput {
  readonly version: string; readonly id: string;
  /** the contract the readers read; another contract on the board refuses the write */
  readonly expected: GoalContract;
  /** the core row whose word is «unknown» */
  readonly row: string;
  /** every landed pull request whose changed lines both conversations read */
  readonly read: readonly number[];
  readonly writer: WordReader; readonly checker: WordReader;
}
/** The changed product lines of one landed pull request; null = main has no landing of it. */
export type ChangedLines = (pr: number) => ReadonlySet<string> | null;

const TESTS = /\.test\.[cm]?[jt]sx?$|^src\/ux-sim\/|^tests?\/|^docs\//u;
export const changedLinesIn = (repo: string, main = 'origin/main'): ChangedLines => pr => {
  const git = (...args: string[]): string => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 60_000 }); // not-policy: one local git read
    const trouble = r.stderr || String(r.error ?? '');
    if (r.status !== 0) throw new Error(`git ${args[0]} could not be read: ${trouble.trim().slice(0, 200)}`); // not-policy: length of a message
    return r.stdout;
  };
  const end = `(#${pr})`, sha = git('log', main, '-F', `--grep=${end}`, '--format=%H %s').split('\n').find(l => l.endsWith(end))?.split(' ')[0];
  if (!sha) return null;
  const files = git('diff', '--name-only', '-z', `${sha}^`, sha).split('\0').filter(f => f && !TESTS.test(f));
  return new Set(files.length ? git('diff', '-U0', `${sha}^`, sha, '--', ...files).split('\n').filter(l => /^[+-](?![+-]{2} )/u.test(l)).map(l => l.slice(1).trim()).filter(Boolean) : []);
};

export function amendWord(input: AmendWordInput, by: string, changed: ChangedLines, refused: (cell: string) => boolean = directorRefused): GoalContract {
  const no = (why: string, next: string): never => { throw new CliUserError(`${input.id}: ${why}`, next); };
  const { writer, checker } = input, word = writer.word.trim() as Word;
  if (![writer, checker].every(r => r.brain.trim() && r.conversation.trim() && r.why.trim())) no('a reader has no name, conversation or reason', 'Give brain, conversation and why of both');
  if (writer.conversation.trim() === checker.conversation.trim()) no('the writer and the checker are one conversation', 'Let another conversation read the same lines');
  if (word !== checker.word.trim()) no(`the two readers name different words: ${writer.word} and ${checker.word}`, 'The word stays «unknown»');
  if (!WORDS.includes(word)) no(`«${word}» decides nothing`, `The words are ${WORDS.join(', ')}; anything else leaves the cell as it is`);
  if (refused(input.id)) no('DIRECTOR refused this cell by name, so its word stays', 'Only his row «SCENE-PROOF-<CELL>-NO-LIFTED» opens it again');
  const { item } = cellOf(input.version, input.id), old = item.contract, row = old.core.find(r => r.id === input.row);
  if (!isDeepStrictEqual(old, input.expected)) no('the contract changed after it was read', 'Read it again');
  if (row?.security4 !== 'unknown') return no(`row ${input.row} is not «unknown»`, 'A word that was given stays; only «unknown» is decided here');
  const landed = new Map<number, ReadonlySet<string>>();
  for (const pr of evidencePrRefs(item.evidence ?? '')) { const lines = changed(pr); if (lines) landed.set(pr, lines); }
  const unread = [...landed.keys()].filter(pr => !input.read.includes(pr));
  if (![...landed.values()].some(lines => lines.size)) no('no landed work of this cell changed a product line', 'The word stays until there is something to read');
  if (unread.length) no(`its landed work ${unread.map(pr => `#${pr}`).join(', ')} was not read`, 'Read the changed lines of all of them');
  for (const reader of [writer, checker]) {
    if (!reader.lines.length) no('a reader names no changed line', 'Name the lines that touch the subject, or for «none» those that come nearest to one');
    for (const { pr, line } of reader.lines) if (!landed.get(pr)?.has(line.trim())) no(`#${pr} did not change this line: ${line.trim()}`, 'Copy a changed line of the landed work');
  }
  const named = [...new Set([...writer.lines, ...checker.lines].map(l => `#${l.pr} «${l.line.trim()}»`))].join(' · ');
  return write(input.version, item, { ...old, core: old.core.map(r => r === row ? { ...r, security4: word } : r) }, by,
    `${MARK} the word of ${row.id}: unknown → ${word} · written by ${writer.brain} (${writer.conversation}): ${writer.why.trim()} · checked by ${checker.brain} (${checker.conversation}): ${checker.why.trim()} · lines: ${named}`);
}

export interface RaiseWordInput { readonly version: string; readonly id: string; readonly expected: GoalContract; /** the stricter word for every core row */ readonly raise: string; readonly why: string }
/** A stricter word asks for more before a signature, so it needs no second reader. */
export function raiseWord(input: RaiseWordInput, by: string): GoalContract {
  const no = (why: string, next: string): never => { throw new CliUserError(`${input.id}: ${why}`, next); };
  const word = input.raise.trim() as Word, { item } = cellOf(input.version, input.id), old = item.contract;
  if (word === 'none' || !WORDS.includes(word)) no(`«${input.raise}» is no guarded word`, `The words are ${WORDS.slice(1).join(', ')}`);
  if (!input.why.trim()) no('no reason is given', 'Say what the cell touches');
  if (!isDeepStrictEqual(old, input.expected)) no('the contract changed after it was read', 'Read it again');
  if (!old.core.some(r => stricter(r.security4, word) !== r.security4)) no(`its word is as strict as «${word}» already`, 'A word only rises here');
  return write(input.version, item, { ...old, core: old.core.map(r => ({ ...r, security4: stricter(r.security4, word) })) }, by,
    `word raised: ${old.core.map(r => `${r.id} ${r.security4}`).join(', ')} → at least ${word}: ${input.why.trim()}`);
}
