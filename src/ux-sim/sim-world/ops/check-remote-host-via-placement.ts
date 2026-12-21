// CHECK-REMOTE-HOST-VIA-PLACEMENT scene (대표 12-21 «왜 msb1 만 쓰나 · 폴백은 다른 원격으로 · 돌리기 전에 부하 확인»).
// Real code: dispatchHeavyCheck (src/self-implement/gate-remote.ts) and the HQ guard (scripts/ci-typecheck-changed.ts). Fakes = the
// git/ssh boundary only (a runner whose ssh answers per host).
//   S1 the first placement candidate's remote fails (mirror fetch / ssh) → the next candidate runs it → its rc · local 0
//   S2 every candidate fails → unmeasured (rc 1) · local 0 · «no local fallback»
//   S3 any checkout on the ledger's HQ machine is an HQ shell (the 12-21 incident: a checkout outside the seat tree ran tsgo on the HQ)
//   S4 the msb1 «remote-fetch» root cause: a stale worktree entry in the stable slot checkout — the real remote script prunes it before fetching
//   M1 mutation: the same S2 without noLocalFallback runs the local check — the option, not luck, keeps the HQ clean
import { isHeadquartersTypecheckShell } from '../../../../scripts/ci-typecheck-changed.js';
import { dispatchHeavyCheck, GATE_REMOTE_DEFAULTS, remoteScript, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const ok = { rc: 0, stdout: 'checked\n', stderr: '\n__GATE_REMOTE_RC=0\n' };
const down = { rc: 255, stdout: '', stderr: 'ssh: connect to host port 22: Connection refused\n' };

function runner(answers: Record<string, typeof ok>): GateRemoteRunner & { sshHosts: string[] } {
  const sshHosts: string[] = [];
  return {
    sshHosts,
    local(_cmd, args) {
      if (args[0] === 'status') return { rc: 0, stdout: '', stderr: '' };
      if (args[0] === 'cat-file') return { rc: 0, stdout: 'commit\n', stderr: '' };
      if (args[0] === 'rev-parse') return { rc: 0, stdout: `${HEAD}\n`, stderr: '' };
      if (args[0] === 'config') return { rc: 1, stdout: '', stderr: '' };
      return { rc: 0, stdout: '', stderr: '' };
    },
    ssh(host) { sshHosts.push(host); return answers[host] ?? down; },
  };
}

async function run(candidates: string[], answers: Record<string, typeof ok>, noLocalFallback: boolean) {
  const r = runner(answers); let local = 0; const err: string[] = [];
  const rc = await dispatchHeavyCheck({
    tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: candidates[0]! }, remoteArgv: ['check'],
    candidates: () => candidates, noLocalFallback, runLocal: () => { local++; return 9; },
  }, { runner: r, settings: { ...GATE_REMOTE_DEFAULTS, slotWaitSeconds: 0 }, env: { NODE_ENV: 'production' }, load1: 1,
    write: { out: () => undefined, err: (d) => { err.push(typeof d === 'string' ? d : Buffer.from(d).toString()); } } });
  return { rc, local, ssh: r.sshHosts, err: err.join('') };
}

export async function checkRemoteScene() {
  const s1 = await run(['gate-fetchfail', 'spot-ok'], { 'spot-ok': ok }, true);
  const s2 = await run(['gate-a', 'gate-b'], {}, true);
  const m1 = await run(['gate-a', 'gate-b'], {}, false);
  const hq = (h: string) => h === 'hq-machine';
  const s3 = { outside: isHeadquartersTypecheckShell('hq-machine', '/tmp/any-checkout', hq), worker: isHeadquartersTypecheckShell('worker', '/tmp/any-checkout', hq) };
  const script = remoteScript({ mirror: '~/mirror/x.git', commit: HEAD, fetchShas: [HEAD], argv: ['check'], installPwa: false, stableCheckout: true });
  const s4 = { prune: script.indexOf('git worktree prune'), fetch: script.indexOf('git fetch -q origin') };
  return { s1, s2, s3, s4, m1 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'CHECK-REMOTE-HOST-VIA-PLACEMENT', title: 'A failed remote moves to the next placement candidate · all failed = unmeasured, never local · any checkout on the ledger HQ is an HQ shell', async run(ctx) {
    const r = await checkRemoteScene();
    ctx.recorder.event('check.remote', { s1: { ...r.s1, err: r.s1.err.slice(-300) }, s2: { ...r.s2, err: r.s2.err.slice(-300) }, s3: r.s3, s4: r.s4, m1: { rc: r.m1.rc, local: r.m1.local } });
    const want: [string, boolean][] = [
      [`S1 next candidate ran: rc ${r.s1.rc} · local ${r.s1.local} · ssh ${r.s1.ssh.join('→')}`, r.s1.rc === 0 && r.s1.local === 0 && r.s1.ssh.includes('spot-ok') && r.s1.err.includes('next candidate spot-ok')],
      [`S2 all failed → unmeasured: rc ${r.s2.rc} · local ${r.s2.local}`, r.s2.rc === 1 && r.s2.local === 0 && r.s2.err.includes('no local fallback')],
      [`S3 HQ shell by the ledger: ${JSON.stringify(r.s3)}`, r.s3.outside && !r.s3.worker],
      [`S4 stale worktrees pruned before the fetch: ${JSON.stringify(r.s4)}`, r.s4.prune > 0 && r.s4.prune < r.s4.fetch],
      [`M1 without noLocalFallback the local check runs: local ${r.m1.local}`, r.m1.local === 1],
    ];
    const bad = want.filter(([, okk]) => !okk).map(([d]) => d);
    return bad.length ? simWorldFailure(bad.join('\n'), bad[0]) : { ok: true };
  } },
];
