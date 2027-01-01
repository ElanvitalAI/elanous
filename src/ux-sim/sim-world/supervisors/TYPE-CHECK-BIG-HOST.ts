// TYPE-CHECK-BIG-HOST — a type check never starts on a server of 32 GB or less; larger servers take as many as their memory holds, as before.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { createTscSlotReserve, runRemoteCheck, type LandCheckKind, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const probeOf = (totalGb: number, freeGb: number, typeChecks: number) => [totalGb * 1048576, freeGb * 1048576, typeChecks, 0].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TYPE-CHECK-BIG-HOST',
  title: 'Type checks skip servers of 32 GB, and only those',
  async run(ctx) {
    try {
      const calls: string[] = [];
      const probes: Record<string, string> = { small: probeOf(32, 30, 0), busy: probeOf(128, 100, 2), large: probeOf(64, 60, 0) };
      const io: RemoteIo = {
        createBundle: () => null, copy: () => false, removeLocal: () => {}, now: () => 1000,
        ssh: host => { calls.push(host); return { status: 0, stdout: 'TSC_PREFLIGHT result=passed\nISOLATION_PREFLIGHT result=passed', stderr: '' }; },
        probe: host => ({ status: 0, stdout: probes[host] ?? '' }),
      };
      const slots = { memReserveGb: 6, memGb: { tsc: 21, isolation: 4 } };
      const check = (kind: LandCheckKind, hosts: string[]) => {
        calls.length = 0;
        return runRemoteCheck(kind, { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: ctx.universeRoot, hosts }, io,
          { sshConnectTimeoutSec: 10, copyTimeoutSec: 60, timeoutSec: { tsc: 900, isolation: 900 }, slots });
      };
      strictEqual(check('tsc', ['small', 'large']).host, 'large');
      deepStrictEqual(calls, ['large']);
      strictEqual(check('tsc', ['small', 'busy']).host, 'busy', 'a large server with two type checks and room for a third takes it');
      const refused = check('tsc', ['small']);
      strictEqual(refused.status, 'unmeasured');
      strictEqual(refused.line.includes('reason=no-free-slot'), true, refused.line);
      deepStrictEqual(calls, []);
      strictEqual(check('isolation', ['small']).host, 'small', 'the small server keeps the other checks');
      const reserve = createTscSlotReserve({ slots, probe: async host => ({ status: 0, stdout: probes[host] ?? '' }) });
      const both = await Promise.all([1, 2].map(() => reserve.acquire(['small', 'large'], { timeoutMs: 50 })));
      deepStrictEqual(both.map(r => r.ok && r.host), ['large', 'large'], 'two type checks fit on the larger server');
      for (const r of both) if (r.ok) r.release();
      ctx.recorder.event('type-check-big-host', { smallRefused: true, twoOnLarge: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
