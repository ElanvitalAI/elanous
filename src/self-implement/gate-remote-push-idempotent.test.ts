// GATE-PUSH-REF-IDEMPOTENT (12-06 · 대표 «초록 확인도 플릿으로»): the gate desk's sim-scene / e4 runs died at the push stage —
// «(reference already exists)» on minim5 when two jobs pushed the same sha at once, «(shallow update not allowed)» on spot
// mirrors. Gate refs are content-addressed, so an existing ref naming the same sha is success; a shallow mirror is unshallowed
// once and the push retried exactly once.
import { expect, test } from 'bun:test';
import { pushGateRefs, runOnRemote, type ExecResult, type GateRemoteRunner } from './gate-remote.js';

const A = 'a'.repeat(40); const B = 'b'.repeat(40); const C = 'c'.repeat(40);
const TARGET = 'minim5:mirror/elanous-agent.git';

function runner(script: { push: ExecResult[]; lsRemote?: string; ssh?: number }): GateRemoteRunner & { calls: string[][] } {
  const calls: string[][] = []; let pushes = 0;
  return {
    calls,
    local(cmd, args) {
      calls.push([cmd, ...args]);
      if (args[0] === 'push') return script.push[Math.min(pushes++, script.push.length - 1)]!;
      if (args[0] === 'ls-remote') return { rc: 0, stdout: script.lsRemote ?? '', stderr: '' };
      if (args[0] === 'rev-parse') return { rc: 0, stdout: `${args.at(-1)!.startsWith('HEAD') ? A : B}\n`, stderr: '' };
      if (args[0] === 'status') return { rc: 0, stdout: '', stderr: '' };
      if (args[0] === 'config') return { rc: 1, stdout: '', stderr: '' };
      return { rc: 0, stdout: '', stderr: '' };
    },
    ssh(host, s) {
      calls.push(['ssh', host, s]);
      if (s.includes('--unshallow')) return { rc: script.ssh ?? 0, stdout: '', stderr: '' };
      return { rc: 0, stdout: '', stderr: '\n__GATE_REMOTE_RC=0\n' };
    },
  };
}
const exists = (sha: string): ExecResult => ({ rc: 1, stdout: '', stderr: ` ! [remote rejected] ${sha} -> refs/elanous/gate/${sha} (reference already exists)\nerror: failed to push some refs to '${TARGET}'` });
const shallow: ExecResult = { rc: 1, stdout: '', stderr: ` ! [remote rejected] ${A} -> refs/elanous/gate/${A} (shallow update not allowed)\nerror: failed to push some refs` };
const ok: ExecResult = { rc: 0, stdout: '', stderr: '' };
const push = (r: GateRemoteRunner) => pushGateRefs(r, { repo: '/r', host: 'minim5', mirror: '~/mirror/elanous-agent.git', pushTarget: TARGET, shas: [A, B] });

test('(a) «reference already exists» with every ref naming its own sha → success (content-addressed)', () => {
  const r = runner({ push: [exists(A)], lsRemote: `${A}\trefs/elanous/gate/${A}\n${B}\trefs/elanous/gate/${B}\n` });
  expect(push(r).rc).toBe(0);
  expect(r.calls.filter((c) => c[1] === 'push')).toHaveLength(1);
  expect(r.calls.find((c) => c[1] === 'ls-remote')).toEqual(['git', 'ls-remote', TARGET, `refs/elanous/gate/${A}`, `refs/elanous/gate/${B}`]);
});

test('(b) an existing ref naming another sha (or a missing ref) stays a failure', () => {
  expect(push(runner({ push: [exists(A)], lsRemote: `${C}\trefs/elanous/gate/${A}\n${B}\trefs/elanous/gate/${B}\n` })).rc).toBe(1);
  expect(push(runner({ push: [exists(A)], lsRemote: `${A}\trefs/elanous/gate/${A}\n` })).rc).toBe(1);
});

test('(c) a shallow mirror is unshallowed once on the host, then the push is retried once and succeeds', () => {
  const r = runner({ push: [shallow, ok] });
  expect(push(r).rc).toBe(0);
  const ssh = r.calls.filter((c) => c[0] === 'ssh' && String(c[2]).includes('--unshallow'));
  expect(ssh).toHaveLength(1);
  expect(ssh[0]![2]).toContain(`git -C "$HOME"/'mirror/elanous-agent.git' fetch --quiet --unshallow origin`);
  expect(r.calls.filter((c) => c[1] === 'push')).toHaveLength(2);
});

test('(d) shallow and the retry fails too → one failure, no loop · unshallow failing → failure naming it', () => {
  const r = runner({ push: [shallow, shallow, shallow] });
  expect(push(r).rc).toBe(1);
  expect(r.calls.filter((c) => c[1] === 'push')).toHaveLength(2);
  const d = runner({ push: [shallow], ssh: 128 });
  const out = push(d);
  expect(out.rc).toBe(1);
  expect(out.stderr).toContain('unshallow minim5:~/mirror/elanous-agent.git failed rc=128');
  expect(d.calls.filter((c) => c[1] === 'push')).toHaveLength(1);
});

test('runOnRemote: a concurrent same-sha push no longer ends the run as infra', () => {
  const r = runner({ push: [exists(A)], lsRemote: `${A}\trefs/elanous/gate/${A}\n${B}\trefs/elanous/gate/${B}\n` });
  const o = runOnRemote({ repo: '/r', host: 'minim5', mirror: '~/mirror/elanous-agent.git', argv: ['true'] }, r);
  expect(o.kind).not.toBe('infra');
  expect(r.calls.some((c) => c[0] === 'ssh' && !String(c[2]).includes('--unshallow'))).toBe(true);
});
