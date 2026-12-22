// Test files that already called the real GitHub when the block came (TESTS-NEVER-CALL-GITHUB · 12-22). Their calls are blocked like all others.
// They are only not turned red for it, because they never looked at the answer. Give the file a fake gh and remove its line.
// github-block.test.ts holds the number of these files, so it can only go down.
import { afterAll, beforeAll } from 'bun:test';

const flag = Symbol.for('elanous.known-github-caller');
const state = globalThis as unknown as Record<symbol, boolean | undefined>;
export const isKnownGithubCaller = (): boolean => state[flag] === true;
/** Call once at the top of the file. It ends with the file. */
export function knownGithubCaller(): void {
  beforeAll(() => { state[flag] = true; });
  afterAll(() => { state[flag] = false; });
}
