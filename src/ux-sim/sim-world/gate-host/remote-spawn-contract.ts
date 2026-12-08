import { dispatchHeavyCheck, GATE_REMOTE_DEFAULTS, type GateRemoteRunner, type SshResult } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMOTE-SPAWN-CONTRACT',
  title: 'Live remote spawning handles placement and injected failures',
  async run(ctx) {
    const cases: { name: string; ssh: SshResult; expected: string }[] = [
      { name: 'placed', ssh: { rc: 0, stdout: 'done', stderr: '\n__GATE_REMOTE_RC=3\n' }, expected: 'placed:placed-host:3:0:done' },
      { name: 'unreachable', ssh: { rc: 255, stdout: '', stderr: 'connection refused' }, expected: 'unreachable:placed-host:7:1:' },
      { name: 'lost', ssh: { rc: 255, stdout: 'partial', stderr: '\n__GATE_REMOTE_RC=0\n' }, expected: 'lost:placed-host:7:1:' },
      { name: 'oversized', ssh: { rc: null, stdout: '', stderr: '', error: 'spawnSync ssh ENOBUFS' }, expected: 'oversized:placed-host:7:1:' },
    ];
    for (const item of cases) {
      let host = '', local = 0, output = '';
      const runner: GateRemoteRunner = {
        local(_cmd, args) {
          return { rc: 0, stdout: args[0] === 'rev-parse' ? `${'a'.repeat(40)}\n` : '', stderr: '' };
        },
        ssh(selected) { host = selected; return item.ssh; },
      };
      const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: 'placed-host' },
        remoteArgv: ['check'], runLocal: () => { local++; return 7; } },
      { runner, settings: { ...GATE_REMOTE_DEFAULTS, slotWaitSeconds: 0 }, env: { NODE_ENV: 'test' }, load1: 1,
        write: { out: (text) => { output += Buffer.from(text).toString(); }, err: () => {} } });
      const actual = `${item.name}:${host}:${rc}:${local}:${output}`;
      ctx.recorder.event('gate.remote.contract', { actual });
      if (actual !== item.expected) return { ok: false, reason: `${item.name} contract mismatch`, diff: `expected ${item.expected}; got ${actual}` };
    }
    return { ok: true };
  },
}];
