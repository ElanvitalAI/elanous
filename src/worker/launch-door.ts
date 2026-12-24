// FLEET-LAUNCH-DOOR — one question before a body starts: can this goal run here, now? A «no» costs nothing: no body, no brain, no try.
// On 12-23 thirteen bodies were started where they could not work (an old build, no CPU, the same cell twice) and were counted as failures.
export type LaunchRefusalCode = 'no-input' | 'already-running' | 'old-build' | 'no-slot' | 'slot-timeout' | 'main-unavailable' | 'head-mismatch';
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
  if (f.holder !== undefined) return { code: 'already-running', why: f.holder };
  if (f.build && f.build.has !== true) {
    const needs = f.build.needs.slice(0, 12);
    return { code: 'old-build', why: f.build.has === null ? `cannot tell whether the installed build has ${needs}` : `the installed build does not have ${needs}` };
  }
  if (f.room && !((f.room.slots ?? 0) >= 1)) return { code: 'no-slot', why: f.room.why };
  return null;
}

const ELSEWHERE: readonly unknown[] = ['old-build', 'no-slot', 'slot-timeout', 'main-unavailable', 'head-mismatch'];
/** The host said no, not the goal: the same goal goes to another host and no try is counted. */
export const launchElsewhere = (code: unknown): boolean => ELSEWHERE.includes(code);

/** Does the installed build have this commit? null = git could not say (the commit or the build is unknown here). */
export function buildHas(needs: string, installed: string, git: (args: readonly string[]) => { readonly status: number | null }): boolean | null {
  if (!/^[0-9a-f]{7,40}$/u.test(needs) || !installed) return null;
  const s = git(['merge-base', '--is-ancestor', needs, installed]).status;
  return s === 0 ? true : s === 1 ? false : null;
}
