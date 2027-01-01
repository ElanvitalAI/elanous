// 12-30, 04:00–07:00: the servers proved 240 scenes, nobody read them, 74 cells waited, and every number that was watched looked busy.
// Real: the grid's round that counts the waiting cells, the store file, the silence watch that writes the letter. Synthetic: the clock, the cells, the mail.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readVerifyBook, runGreenVerify, verifyBookPath, type VerifyCell } from '../../../kit/grid/green-verify.js';
import { readUnreadProofs } from '../../../kit/silence-sources/index.js';
import { createBody, type SilenceDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'UNREAD-PROOFS-RAISE-AN-ALARM', MIN = 60_000, WAITING = 25, FEW = 5;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Proven scenes that nobody reads for half an hour raise one alarm an hour', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'unread-')); let now = Date.parse('2026-12-29T19:00:00.000Z') + ctx.seed * MIN, waiting = WAITING;
  try {
    const cells = (): VerifyCell[] => Array.from({ length: waiting }, (_, i) => ({ cell: `C-${i}`, promise: 'p', organ: 'judge', state: { state: 'waits', next: 'read', why: 'the scene proof is not read yet' } }) as VerifyCell);
    const none = () => { throw new Error('no door opens in this scene'); };
    const round = () => runGreenVerify(root, { now: () => now, cells, elsewhere: () => [], hosts: () => [], prove: none, read: none, said: () => 'runs', record: () => [] },
      { doors: 1, cells: 1, readers: 0, attempts: 3, doorMs: MIN, cellMs: MIN, readMs: MIN, asideMs: MIN });
    const reading = (talk: string) => { mkdirSync(join(root, 'undo-records'), { recursive: true }); appendFileSync(join(root, 'undo-records/cell-proofs.jsonl'), `${JSON.stringify({ v: 1, kind: 'reading', cell: 'C-X', at: new Date(now).toISOString(), readers: [{ conversation: talk }] })}\n`); };
    const letters = new Map<string, string>(), card = readGraphBody('silence-watch-agent').card, memory = fileAgentMemory(root, card.id, card.supervisor);
    const deps: SilenceDeps = { overdue: () => null, readers: () => new Map(), stalled: () => [], ring: () => true, post: (key, to, body) => { letters.set(key, `${to}: ${body}`); return letters.size; }, unreadProofs: at => readUnreadProofs(root, at) };
    const body = createBody({ stateRoot: root, card }, deps);
    const look = async (minutes: number): Promise<number> => { now += minutes * MIN; await round(); await withPolicies(card.policies, async () => body.observe({ now: new Date(now), card, state: memory.readState(), recall: null, level: 'live' })); return letters.size; };
    reading('old'); const start = await look(0), early = await look(20); reading('old'); const late = await look(15), first = [...letters.values()][0] ?? '', again = await look(2);
    reading('new'); const read = await look(20), counted = letters.size;
    waiting = FEW; const few = await look(90);
    const book = readVerifyBook(root); book.unread = undefined; book.followUps = { 'C-1': { why: 'the board says no', since: now - 40 * MIN, at: now } }; writeFileSync(verifyBookPath(root), JSON.stringify(book)); waiting = 0;
    await withPolicies(card.policies, async () => body.observe({ now: new Date(now), card, state: memory.readState(), recall: null, level: 'live' })); const refused = [...letters.values()].at(-1) ?? '';
    ctx.recorder.event('grid.unread-proofs', { start, early, late, again, read, few, first });
    const wrong = [start || early ? `an alarm before 30 minutes (${start}, ${early})` : '', late === 1 ? '' : `${late} letters after 35 minutes without a reading, expected 1`,
      first.startsWith('DIRECTOR: ') && first.includes(`${WAITING} proven cells`) ? '' : `the letter says «${first}»`, again === 1 ? '' : `a second letter in the same hour (${again})`,
      read === counted && read === again ? '' : 'an alarm 20 minutes after a reading', few === read ? '' : `an alarm for ${FEW} waiting cells`, refused.includes('the board says no') ? '' : `no letter for a good reading whose follow-up cell is refused («${refused}»)`].filter(Boolean);
    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
} }];
