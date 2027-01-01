// 12-30: 35 of 133 cells that passed their reading in four hours waited only for a clear review of their landings, and nobody asked for the review of the cell on today's main
// that the judge takes in its place. Real: the round, its graph and book, the judge's file of refusals, the door. Synthetic: the board, the proofs, the review command.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { reviewWaits } from '../../../kit/grid/cell-reviews.js';
import type { BoardCell } from '../../../kit/grid/green-state-live.js';
import { runDoor } from '../../../kit/grid/green-verify-live.js';
import { readVerifyBook, runGreenVerify, type DoorSaid } from '../../../kit/grid/green-verify.js';
import { appendRefusalCache } from '../../../kit/judge-refusal-cache/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, HOUR = 60 * MIN, MISSING = 'Complete review_core — missing r1 core review clear on #101@abc (#101 1 finding(s) open)', proof = { kind: 'sim', ref: 'supervisors/ONE', status: 'exists' } as const;
const promise = (claim: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof }], edges: [{ id: 'E1', case: 'nothing is there', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'it arrives', proof }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'THE-GRID-ASKS-FOR-THE-CELL-REVIEW', title: 'A cell that only misses a clear review is reviewed on main by itself', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'cell-reviews-')); let now = Date.parse('2026-12-30T04:00:00.000Z') + ctx.seed * MIN;
  const plain = Array.from({ length: 8 }, (_, i) => `PLAIN-${i}`), says = new Map<string, string>([...plain, 'MONEY', 'HELD', 'UNREAD', 'GREEN'].map(c => [c, MISSING]));
  says.set('OTHER', 'Complete core — missing C1'); says.set('REPAIRED', MISSING);
  const board: BoardCell[] = [...says.keys()].map(id => ({ id, status: id === 'GREEN' ? 'green' : 'yellow', evidence: '#101', contract: promise(id === 'MONEY' ? 'The money is counted' : `${id} is kept`) }));
  const say = (id: string, why: string): void => { appendRefusalCache(join(root, 'loop-agents/judge-butler'), { cell: id, key: `${id}-${why.length}`, parts: { head: '', receipt: '', scene: '', contract: '' }, why, at: new Date(now).toISOString() }); };
  for (const [id, why] of says) say(id, why);
  say('REPAIRED', 'Complete core — missing C1');   // the newest word counts
  const asked: string[] = [], commands: string[][] = [], open = new Map<string, () => DoorSaid>(); let most = 0, answer: (cell: string) => { line?: Record<string, unknown>; why: string } = () => ({ why: '', line: { reviewed: true, clear: true, reasons: [] } });
  const round = async (reviews = 6): Promise<void> => {
    await runGreenVerify(root, { now: () => now, cells: () => board.filter(c => c.status === 'yellow').map(c => ({ cell: c.id, promise: 'p', organ: 'src/kit', landings: '101', state: c.id === 'UNREAD' ? { state: 'waits' as const, next: 'read' as const, why: '' } : { state: 'accepted' as const, why: '' } }) as never), elsewhere: () => ['UNREAD'], hosts: () => [],
      prove: () => { throw new Error('nothing to prove'); }, read: () => { throw new Error('nothing to read'); }, said: id => open.get(id)!(), record: () => [],
      reviews: { waits: () => reviewWaits({ root, board, held: id => id === 'HELD' }), open: (id, cell, limitMs) => { asked.push(cell); open.set(id, () => runDoor({ kind: 'review', host: '', cells: [cell], version: '9.9.9', repo: root, stampRoot: root, limitMs }, undefined, ((args: string[]) => { commands.push([...args]); return answer(cell); }) as never)); } } },
      { doors: 1, cells: 20, readers: 0, reviews, attempts: 3, doorMs: 120 * MIN, cellMs: 15 * MIN, readMs: 30 * MIN, asideMs: 24 * HOUR });
    most = Math.max(most, readVerifyBook(root).doors.filter(d => d.kind === 'review').length); now += 5 * MIN;
  };
  const wrong: string[] = [], want = (name: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) wrong.push(`${name}: ${JSON.stringify(seen)}, expected ${JSON.stringify(expected)}`); };
  await round(0); want('nobody asks when the number is 0', asked, []);
  await round(); await round(); await round();
  want('each ordinary cell once, none about money, held, unread, green, or refused for another reason', [...asked].sort(), plain); want('at most six at once', most, 6);
  want('the review is one of the cell, by the subscription', commands.every(c => c.slice(0, 4).join(' ') === `self review --cell ${c[3]}` && c.join(' ').includes('--save cell') && c.join(' ').includes('--acp --acp-backend codex')), true);
  want('nothing is counted against the cell', [readVerifyBook(root).tries, readVerifyBook(root).aside], [{}, {}]);
  // No reviewer had room: asked again after the time of a door. A cell that belongs to a person: not again on the same day.
  asked.length = 0; now += 25 * HOUR; answer = cell => cell === 'PLAIN-0' ? { why: 'No reviewer available for cell' } : { why: '', line: { reviewed: false, failureReason: 'refused security-4, money, deletion or customer paths' } };
  await round(); await round(); await round(); const first = asked.length; now += 2 * HOUR; await round(); await round();
  want('only the cell without a reviewer is asked about again', [first, asked.slice(first)], [8, ['PLAIN-0']]);
  ctx.recorder.event('grid.cell-reviews', { asked: asked.length, most, book: Object.keys(readVerifyBook(root).reviews ?? {}).length });
  return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
} }];
