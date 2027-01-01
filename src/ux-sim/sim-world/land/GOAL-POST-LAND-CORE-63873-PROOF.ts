// The review of #63873: a scene that needs a tool the server lacks measured nothing there, and the whole server rested for the time of a door. With one cell
// to a door every such scene closed a good server. Real: the round and its book. Synthetic: the board, the servers' answers and the store.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readVerifyBook, runGreenVerify, type VerifyCell } from '../../../kit/grid/green-verify.js';
import type { ProofState } from '../../../kit/cell-proof/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, HOUR = 60 * MIN, OPEN: ProofState = { state: 'none' };
const LACKS = 'this server lacks what the scene needs: Playwright Chromium for the desktop screen is not installed', OLD = 'a commit of the ask is not on this server';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-POST-LAND-CORE-63873-PROOF', title: 'A scene that misses a tool goes to another server, and the server goes on with the other cells', async run(ctx) {
  const wrong: string[] = [], want = (name: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) wrong.push(`${name}: ${JSON.stringify(seen)}, expected ${JSON.stringify(expected)}`); };
  /** Two servers, one cell to a door. `cause` = what the first server says about SCREEN; the second one measures all. */
  const play = async (name: string, cause: string) => {
    const root = mkdtempSync(join(ctx.universeRoot, `${name}-`)), states = new Map<string, ProofState>([['SCREEN', OPEN], ['PLAIN', OPEN]]), doors = new Map<string, readonly [string, string]>(), asked: string[] = [];
    let now = Date.parse('2026-12-30T09:52:00.000Z') + ctx.seed * MIN, servers = ['host-a'];
    const round = async (): Promise<void> => {
      await runGreenVerify(root, { now: () => now, elsewhere: () => [], cells: () => [...states].map(([cell, state]) => ({ cell, promise: 'p', organ: 'grid', landings: '1', state }) as VerifyCell),
        hosts: () => servers, read: () => { throw new Error('nothing to read'); },
        prove: (id, host, cells) => { doors.set(id, [host, cells[0]!]); asked.push(`${host} ${cells[0]}`); },
        said: id => { const [host, cell] = doors.get(id)!; return { lines: [cell === 'SCREEN' && host === 'host-a' ? { cell, outcome: 'cannot-measure', cause } : { cell, outcome: 'proved' }] }; },
        record: lines => lines.map(l => { const cell = (l as { cell: string }).cell; states.set(cell, { state: 'accepted' } as ProofState); return { cell, kind: 'proof', stored: true } as never; }) },
        { doors: 1, cells: 1, readers: 0, attempts: 3, doorMs: HOUR, cellMs: MIN, readMs: 30 * MIN, asideMs: 24 * HOUR });
      now += 4 * MIN;
    };
    try {
      await round(); await round();   // SCREEN goes to host-a, and its answer comes back
      const rests = Object.keys(readVerifyBook(root).rests ?? {});
      await round();
      const first = [...asked];
      servers = ['host-a', 'host-b']; for (let i = 0; i < 4; i++) await round();
      return { rests, first, asked, plain: states.get('PLAIN')!.state, screen: states.get('SCREEN')!.state };
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const tool = await play('tool', LACKS), old = await play('old', OLD);
  want('a missing tool puts no server to rest', tool.rests, []);
  want('the same server measures the next cell', tool.first, ['host-a SCREEN', 'host-a PLAIN']);
  want('the scene is measured on the other server, and asked once on the first', [tool.screen, tool.plain, tool.asked.filter(a => a === 'host-a SCREEN').length, tool.asked.includes('host-b SCREEN')], ['accepted', 'accepted', 1, true]);
  want('a server whose own copy is old still rests', [old.rests, old.first], [['host-a'], ['host-a SCREEN']]);
  ctx.recorder.event('grid.rests', { tool, old });
  return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
} }];
