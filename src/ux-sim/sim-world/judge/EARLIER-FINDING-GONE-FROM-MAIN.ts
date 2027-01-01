// The review of the last landing decides. A finding on an earlier landing only asks whether it is still on main.
import type { GoneFindings, GoneSaid } from '../../../kit/cell-proof/index.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const EARLIER = 102, LAST = 101, FIRST = 'The approval forgets its evidence', SECOND = 'The retry is not counted';
const run = withSceneProofs(async ({ green, yellow, want, at: { elsewhere, productMoved, main, landing } }) => {
  const says = (conversation: string, over: Partial<GoneSaid> = {}): GoneSaid => ({ brain: 'reader', conversation, now: 'gone', file: 'src/kit/approval.ts', line: 'export const approval = true;', why: 'the evidence is kept', ...over });
  const told = (over: { pr?: number; head?: string; readers?: GoneSaid[]; texts?: string[] } = {}): GoneFindings => ({ v: 1, kind: 'gone', pr: over.pr ?? EARLIER, head: over.head ?? landing, main,
    findings: (over.texts ?? [FIRST, SECOND]).map(text => ({ text, readers: over.readers ?? [says('a'), says('b')] })) });
  const two = { second: true, earlier: [FIRST, SECOND] };
  await green('both-gone', { ...two, gone: [told()] });
  await green('kept-by-another-landing', { ...two, gone: [told()], at: elsewhere });
  await yellow('nobody-asked', /review_core.*#102 2 finding\(s\) open/u, two);
  await yellow('one-still-there', /review_core/u, { ...two, gone: [told({ readers: [says('a'), says('b', { now: 'alive', line: '' })] })] });
  await yellow('cannot-tell', /review_core/u, { ...two, gone: [told({ readers: [says('a'), says('b', { now: 'unknown', line: '' })] })] });
  await yellow('one-of-two-asked', /review_core/u, { ...two, gone: [told({ texts: [FIRST] })] });
  await yellow('another-head', /review_core/u, { ...two, gone: [told({ head: main })] });
  const one = await yellow('one-conversation', /review_core/u, { ...two, gone: [told({ readers: [says('a'), says('a')] })] });
  want('answers of one conversation are not stored', one.stored.some(s => /two different conversations/u.test(s)), one.stored);
  const made = await yellow('invented-line', /review_core/u, { ...two, gone: [told({ readers: [says('a'), says('b', { line: 'export const approval = never;' })] })] });
  want('a line that is not on main is not stored', made.stored.some(s => /is not on main/u.test(s)), made.stored);
  await yellow('last-landing', /review_core/u, { second: true, last: [FIRST], gone: [told({ pr: LAST, texts: [FIRST] })] });
  await yellow('customer', /DIRECTOR's reading|review_core/u, { ...two, gone: [told()], claim: 'The approval of a customer keeps the evidence' });
  await yellow('customer-read', /review_core/u, { ...two, gone: [told()], claim: 'The approval of a customer keeps the evidence', person: true });
  await yellow('money-read', /review_core/u, { ...two, gone: [told()], claim: 'The approval of a payment keeps the evidence', person: true });
  await yellow('secret-read', /review_core/u, { ...two, gone: [told()], claim: 'The approval of a credential keeps the evidence', person: true,
    instead: { core: [{ id: 'C1', claim: 'The approval of a credential keeps the evidence', security4: 'secret', proof: { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } }] } });
  await yellow('deletion-read', /review_core/u, { ...two, gone: [told()], claim: 'The approval of deletion keeps the evidence', person: true });
  await yellow('product-moved', /the product changed after the scene proof/u, { ...two, gone: [told()], at: productMoved });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'EARLIER-FINDING-GONE-FROM-MAIN', title: 'A finding on an earlier landing holds a cell only while it is still on main', run },
];
