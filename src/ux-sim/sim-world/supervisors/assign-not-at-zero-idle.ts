import { liveStewardAssign } from '../../../resource-opt/steward-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASSIGN-NOT-AT-ZERO-IDLE', title: 'Fresh owner idle check at the resource steward',
  async run(ctx) {
    const row = { id: 'RO-1', kind: 'assign' as const, seat: 'HAND', idleMin: 20, cell: 'C', title: 'c', priority: 'P0', why: 'owner-idle' as const };
    let sent = 0;
    let panes: { seat: string; status: { state: string; since: number } }[] | null = [];
    const assign = liveStewardAssign('DSP', { now: () => 1_000_000, panes: async () => panes, send: async () => { sent++; return { ok: true }; } });
    panes = [{ seat: 'HAND', status: { state: 'IDLE', since: 999_000 } }];
    const short = await assign(row, '1');
    panes = null;
    const unknown = await assign(row, '1');
    panes = [{ seat: 'HAND', status: { state: 'IDLE', since: 400_000 } }];
    const idle = await assign(row, '1');
    ctx.recorder.event('owner-idle-check', { short, unknown, idle, sent });
    if (short.ok || short.code !== 'owner-idle-too-short' || unknown.ok || unknown.code !== 'owner-idle-unmeasured' || !unknown.reason || !idle.ok || sent !== 1)
      return simWorldFailure(`Expected short/unknown refusals and one send, got ${JSON.stringify({ short, unknown, idle, sent })}`);
    return { ok: true };
  },
}];
