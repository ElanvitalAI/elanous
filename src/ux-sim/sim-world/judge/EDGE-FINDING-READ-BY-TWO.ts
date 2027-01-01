// A finding that its reviewer called an edge held a cell until DIRECTOR ruled it. Now two conversations can say it: real, but not of everyday life, and when it happens.
// It is never lost: its own cell stands on the board first, and the signature names it. A core finding and a guarded cell keep the old road.
import type { EdgeSaid } from '../../../kit/cell-proof/index.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const LAST = 101, EARLIER = 102, RARE = '새 기능 미완: two starts in the same instant both write the row', WEAK = '증명 부족: the scene never starts the service twice', CORE = 'The approval forgets its evidence';
const run = withSceneProofs(async ({ green, yellow, want, at: { main, landing } }) => {
  const says = (conversation: string, over: Partial<EdgeSaid> = {}): EdgeSaid => ({ brain: 'reader', conversation, now: 'alive', everyday: false, situation: 'Two people press start within the same second', file: 'src/kit/approval.ts', line: 'export const approval = true;', ...over });
  const told = (over: { pr?: number; head?: string; texts?: string[]; readers?: EdgeSaid[] } = {}) => (cell: string) => [{ v: 1, kind: 'edge', cell, pr: over.pr ?? LAST, head: over.head ?? landing, main, findings: (over.texts ?? [RARE]).map(text => ({ text, readers: over.readers ?? [says('a'), says('b')] })) }];
  const one = { last: [RARE], marked: [RARE] };
  const signed = await green('rare', { ...one, edge: told() });
  want('the finding has a cell of its own on the board', signed.added.length === 1 && signed.added[0]!.startsWith('FU-REVIEW-101-') && signed.gaps.some(g => g.includes(RARE)), signed);
  want('the signature calls it an edge that is left open, and names the cell', !!signed.evidence?.includes(`NOT everything is done: #101 leaves an edge finding to ${signed.added[0]}`) && !/gone/u.test(signed.evidence ?? ''), signed.evidence);
  await green('two-findings', { last: [RARE, WEAK], marked: [RARE, WEAK], edge: told({ texts: [RARE, WEAK] }) });
  await green('beside-a-repaired-one', { second: true, earlier: [CORE, RARE], marked: [RARE], edge: told({ pr: EARLIER }),
    gone: [{ v: 1, kind: 'gone', pr: EARLIER, head: landing, main, findings: [{ text: CORE, readers: ['a', 'b'].map(conversation => ({ brain: 'reader', conversation, now: 'gone' as const, file: 'src/kit/approval.ts', line: 'export const approval = true;', why: 'it is kept' })) }] }] });
  await yellow('nobody-asked', /review_core.*#101 1 finding\(s\) open/u, { ...one, edge: () => [] });
  await yellow('one-of-two-findings', /review_core/u, { last: [RARE, WEAK], marked: [RARE, WEAK], edge: told() });
  const refused = async (name: string, why: RegExp, o: Parameters<typeof yellow>[2]) => {
    const r = await yellow(name, /review_core|DIRECTOR's reading/u, o); want(`${name} is not stored, and no cell is made`, r.stored.some(s => why.test(s)) && !r.added.length, r);
  };
  await refused('core-finding', /did not call this finding an edge/u, { last: [CORE], edge: told({ texts: [CORE] }) });
  await refused('core-among-edges', /did not call this finding an edge/u, { last: [RARE, CORE], marked: [RARE], edge: told({ texts: [RARE, CORE] }) });
  await refused('everyday', /real, but not in everyday life/u, { ...one, edge: told({ readers: [says('a'), says('b', { everyday: true })] }) });
  await refused('doubt', /real, but not in everyday life/u, { ...one, edge: told({ readers: [says('a'), says('b', { everyday: null })] }) });
  await refused('cannot-tell', /real, but not in everyday life/u, { ...one, edge: told({ readers: [says('a'), says('b', { now: 'unknown' })] }) });
  await refused('no-situation', /does not name the situation/u, { ...one, edge: told({ readers: [says('a'), says('b', { situation: ' ' })] }) });
  await refused('one-conversation', /two different conversations/u, { ...one, edge: told({ readers: [says('a'), says('a')] }) });
  await refused('invented-line', /is not on main/u, { ...one, edge: told({ readers: [says('a'), says('b', { line: 'export const approval = never;' })] }) });
  await refused('another-head', /does not hold this finding open/u, { ...one, edge: told({ head: main }) });
  await refused('about-money', /money, secrets, permissions/u, { last: ['새 기능 미완: a payment is taken twice'], marked: ['새 기능 미완: a payment is taken twice'], edge: told({ texts: ['새 기능 미완: a payment is taken twice'] }) });
  await refused('situation-of-a-customer', /money, secrets, permissions/u, { ...one, edge: told({ readers: [says('a'), says('b', { situation: 'A customer opens the page twice' })] }) });
  await refused('foreign-landing', /is no landing of/u, { ...one, edge: told({ pr: 103 }) });
  const row = { id: 'C1', claim: 'The approval keeps the evidence', proof: { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const };
  await refused('undecided-cell', /keeps every finding/u, { ...one, person: true, edge: told(), instead: { core: [{ ...row, security4: 'unknown' as const }] } });
  await refused('guarded-cell', /keeps every finding/u, { ...one, person: true, edge: told(), claim: 'The approval of a customer keeps the evidence' });
  await yellow('no-cell-on-the-board', /is not on the board after its registration/u, { ...one, registerFails: true, edge: told() });
  const back = await yellow('taken-back', /review_core/u, { ...one, edge: cell => [...told()(cell), { v: 1, kind: 'edge-undone', pr: LAST, head: landing, by: 'DIRECTOR', why: 'it happened this morning' }] });
  want('it was stored and then taken back, and its cell stays', back.stored.slice(-2).join() === 'edge,undone' && back.added.length === 1, back);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'EDGE-FINDING-READ-BY-TWO', title: 'Two conversations can call a marked edge finding rare; it becomes a cell of its own and holds an ordinary cell no longer', run },
];
