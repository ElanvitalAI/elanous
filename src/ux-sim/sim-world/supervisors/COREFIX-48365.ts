import { join } from 'node:path';
import { loadDrLadderPolicy } from '../../../hq/dr-ladder.js';
import { liveBoardInput, loadBoardPolicy, writeBoardSeen } from '../../../kit/res-organs/situation-board-live.js';
import { situationBoard } from '../../../kit/res-organs/situation-board.js';
import type { DrReaders } from '../../../kit/res-organs/situation-board-dr.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COREFIX-48365',
  title: 'A blind tailnet pulse does not reset the collision handoff clock',
  async run(ctx) {
    const now = Date.parse('2026-12-19T00:00:00Z');
    const root = join(ctx.universeRoot, 'corefix-48365');
    const policy = loadBoardPolicy();
    const target = loadDrLadderPolicy().promotion.cloudTarget;
    const success = (stdout: string) => ({ status: 0, stdout, stderr: '' });
    const readers: DrReaders = {
      gcloud: args => success(`421 2026-12-17T18:00:00Z ${args[3]}`),
      ledger: () => [17, 18, 19].map(day => JSON.stringify({ at: `2026-12-${day} 09:00:00 KST`, broken: ['backup'], unmeasured: [] })).join('\n'),
      tailscale: () => success(JSON.stringify({ Peer: { one: { HostName: target }, two: { HostName: target + '-1' } } })),
    };
    const pulse = (at: number, io: DrReaders) => {
      const result = situationBoard(liveBoardInput({ stateRoot: root, resRoot: null, seatState: root, installed: null, nowMs: at, policy, hosts: null, readers: io }), policy);
      writeBoardSeen(root, result.seen, new Date(at).toISOString());
      return result;
    };
    const key = 'dr:tailnet-name:-';
    const first = pulse(now, readers);
    const blind = pulse(now + 60_000, { ...readers, tailscale: () => ({ status: null, stdout: '', stderr: 'timeout' }) });
    const elapsed = Math.max(policy.actAfterMin, 2);
    const recovered = pulse(now + elapsed * 60_000, readers);
    const row = recovered.due.find(r => r.id === 'tailnet-name');
    const expected = new Date(now).toISOString();
    const problems: string[] = [];
    const check = (part: string, condition: boolean, expectedValue: unknown, observed: unknown) => {
      if (!condition) problems.push(`${part}: expected ${String(expectedValue)}, observed ${String(observed)}`);
    };
    check('C1', blind.seen[key] === expected && row?.since === expected && row?.ageMin === elapsed, `first seen ${expected} and due age ${elapsed}m`, `blind seen ${blind.seen[key]}, due since ${row?.since}, age ${row?.ageMin}`);
    check('E1', blind.lines.join('\n').includes('Standby name unmeasured (tailscale timeout)') && row?.since === expected && row?.ageMin === elapsed, `timeout reported then due since ${expected} age ${elapsed}m`, `timeout reported ${blind.lines.join('\n').includes('Standby name unmeasured (tailscale timeout)')}, due since ${row?.since}, age ${row?.ageMin}`);
    check('U1', first.seen[key] === expected && recovered.seen[key] === expected && row?.ageMin === elapsed, `live input and situationBoard cache retain ${expected} and due age ${elapsed}m`, `first ${first.seen[key]}, recovered ${recovered.seen[key]}, due age ${row?.ageMin}`);
    const healthy = pulse(now + (elapsed + 1) * 60_000, { ...readers, tailscale: () => success(JSON.stringify({ Peer: { one: { HostName: target } } })) });
    check('E1-normal', healthy.seen[key] === undefined && healthy.lines.join('\n').includes('Standby name OK'), 'healthy reading clears collision and says OK', `seen ${healthy.seen[key]}, OK ${healthy.lines.join('\n').includes('Standby name OK')}`);
    if (problems.length) return { ok: false, reason: problems.join('\u2028'), diff: problems.join('\u2028') };
    ctx.recorder.event('collision-clock-retained', { first: expected, ageMin: row?.ageMin });
    return { ok: true };
  },
}];
