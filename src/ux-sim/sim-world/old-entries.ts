import { isDeepStrictEqual } from 'node:util';

/** The entries of a list that a split or a move had to keep: gone or changed since. A new entry is none of them, so a list may grow. */
export function movedEntries(was: Readonly<Record<string, unknown>>, now: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(was).filter(name => !Object.hasOwn(now, name) || !isDeepStrictEqual(now[name], was[name]));
}

/** Every name with the same value, for a list whose names are what counts. Names stand in one text, divided by white space. */
export const named = <T>(names: string, value: T): Record<string, T> => Object.fromEntries(names.trim().split(/\s+/u).map(name => [name, value]));

export const OLD_ENTRY_HELP = 'Meant so? Then change or take out its name in this scene, and say why in the PR. A new entry needs no line here.';
