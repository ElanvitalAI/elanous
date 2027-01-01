// TERMINAL-TEAM — when a team is put away, its terminals may go too. Only the ones the team opened itself and that have ended: never one the
// person typed in, and never one in which something still works or asks.
import { paneStatus } from '../agent-terminal/pane-status.js';
import { frontProgram } from '../terminal-hand/front.js';
import { personKeys } from '../terminal-hand/person-keys.js';
import type { Member } from './member.js';

export interface EndedTile { readonly name: string; readonly terminalId: string }
const OVER: readonly string[] = ['done', 'failed', 'stopped'];

export async function endedTiles(members: readonly Pick<Member, 'plan' | 'state' | 'opened'>[], stands: (terminalId: string) => Promise<boolean>, front: typeof frontProgram = frontProgram): Promise<EndedTile[]> {
  const rows = await Promise.all(members.map(async ({ plan, state, opened }): Promise<EndedTile[]> => {
    if (!opened || !OVER.includes(state)) return [];
    const { tile, terminalId } = opened, ended = [{ name: plan.name, terminalId }];
    if (personKeys(tile).at > 0 || !await stands(terminalId)) return [];
    if (!tile.isAlive) return ended;
    // The member's program resting at its box, or the bare shell it left behind. Anything else in front is work of somebody.
    const program = await front(tile.shellPid, plan.agent);
    if (program === 'shell') return ended;
    if (program !== plan.agent) return [];
    const status = paneStatus({ pane: '', alive: true, exited: false, screen: (await tile.cellsNow()).rows.map((row) => row.text).join('\n'), lastOutputAt: undefined, now: 0, kind: plan.agent });
    return status.state === 'working' || status.waitsFor === 'approval' ? [] : ended;
  }));
  return rows.flat();
}
