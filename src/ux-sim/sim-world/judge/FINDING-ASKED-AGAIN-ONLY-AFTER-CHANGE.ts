// A finding on the last landing ends only by a later landing that changed the place, and nobody asks again about one that is still there.
import type { GoneFindings, GoneSaid } from '../../../kit/cell-proof/index.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const LAST = 101, EARLIER = 102, FIRST = 'other.ts forgets the repair', SECOND = 'The retry is not counted';
const run = withSceneProofs(async ({ green, yellow, want, at: { main, landing } }) => {
  const says = (conversation: string, over: Partial<GoneSaid> = {}): GoneSaid => ({ brain: 'reader', conversation, now: 'gone', file: 'src/kit/other.ts', line: 'export const repaired = true;', why: 'the repair stands', ...over });
  const told = (over: { pr?: number; on?: string; readers?: GoneSaid[]; text?: string } = {}): GoneFindings => ({ v: 1, kind: 'gone', pr: over.pr ?? LAST, head: landing, main: over.on ?? main,
    findings: [{ text: over.text ?? FIRST, readers: over.readers ?? [says('a'), says('b')] }] });
  const last = { last: [FIRST] }, there = (over: Partial<GoneSaid> = {}) => [says('a', { now: 'alive', line: 'export const other = 1;', ...over }), says('b')];
  const old = { file: 'src/kit/approval.ts', line: 'export const approval = true;' };
  await green('repaired-by-a-later-landing', { ...last, gone: [told()] });
  await yellow('nobody-asked', /review_core/u, last);
  await yellow('line-was-there-all-along', /review_core/u, { last: [SECOND], gone: [told({ text: SECOND, readers: [says('a', old), says('b', old)] })] });
  await yellow('one-old-line', /review_core/u, { last: [SECOND], gone: [told({ text: SECOND, readers: [says('a'), says('b', old)] })] });
  await yellow('old-line-copied-later', /review_core/u, { ...last, gone: [told({ readers: [says('a', { line: 'export const other = 1;' }), says('b', { line: 'export const other = 1;' })] })] });
  await yellow('another-file-than-it-names', /review_core/u, { last: ['approval.ts forgets the repair'], gone: [told({ text: 'approval.ts forgets the repair' })] });
  await yellow('claimed-by-the-caller', /review_core/u, { last: [SECOND], gone: [told({ text: SECOND, readers: [says('a', { ...old, brought: { pr: 103, commit: main } }), says('b', { ...old, brought: { pr: 103, commit: main } })] })] });
  await yellow('customer', /review_core|DIRECTOR's reading/u, { ...last, gone: [told()], claim: 'The approval of a customer keeps the evidence' });

  const again = await yellow('asked-again-without-a-change', /repair it first/u, { ...last, gone: [told({ readers: there({ line: 'export const repaired = true;' }) }), told()] });
  want('the first answer is kept and the second is refused', again.stored.includes('open') && again.stored.some(s => /has not changed since/u.test(s)), again.stored);
  await green('asked-again-after-the-repair', { ...last, gone: [told({ on: landing, readers: [says('a', { now: 'alive', line: 'export const other = 1;' }), says('b', { now: 'unknown', line: '' })] }), told()] });
  await yellow('changed-elsewhere-only', /repair it first/u, { second: true, earlier: [SECOND], gone: [told({ pr: EARLIER, text: SECOND, on: landing, readers: [says('a', { now: 'alive', ...old }), says('b', { now: 'alive', ...old })] }), told({ pr: EARLIER, text: SECOND })] });
  await yellow('no-place-was-named', /repair it first/u, { second: true, earlier: [SECOND], gone: [told({ pr: EARLIER, text: SECOND, on: landing, readers: [says('a', { now: 'alive', file: '', line: '' }), says('b')].map((r, i) => i ? { ...r, now: 'unknown' as const, line: '' } : r) }), told({ pr: EARLIER, text: SECOND })] });
  await green('cannot-tell-may-be-asked-again', { ...last, gone: [told({ on: landing, readers: [says('a', { now: 'unknown', line: '' }), says('b', { now: 'unknown', line: '' })] }), told()] });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'FINDING-ASKED-AGAIN-ONLY-AFTER-CHANGE', title: 'A finding ends by a change of the place it names, not by another question', run },
];
