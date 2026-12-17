// TEST-RUN-SCALEUP-REFUSED (0.4.18 P0 · 12-17 08:2x KST · OP): test-run 110~169 queued (e4-evidence ⊕ sim-scene · capability:userns) ·
// 120 min over target · every desk ask refused «빈 후보 호스트 없음 · 카탈로그·보류 검사 통과 0» while two userns spot workers sat idle.
// Cause: kit/reap listProcs ran `ps -U <this process's login name>` on the remote host — a spot worker (login ubuntu) has no such
// user → ps rc 1 → «ssh ps failed» → JOB-OVERRUN-REAPER marked every Linux host unmeasured → the desk dropped them from the room.
// Scene (only the ssh boundary is stubbed — a remote login shell whose user differs: stub `ssh` runs the script under stub `id` ⊕ `ps`):
//   E1 the old command shape exits 1 on that remote · the shipped psCommand (kit/reap) exits 0 there.
//   E2 the REAL reaper observe pass (job-overrun node · live io · real liveSnapshot → listProcs → runShell → ssh):
//      remote unreachable → the pass marks it unmeasured → the real desk dispatch drops it → capable candidates 0 (capability-wait) ·
//      remote reachable with a different login → the pass measures it → the desk keeps it → candidates ≥ 1 → the sim-scene launches there.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { unmeasuredHosts } from '../../../kit/job-overrun/live.js';
import { liveOverrunIo, runOverrunNode } from '../../../kit/job-overrun/node.js';
import { psCommand } from '../../../kit/reap/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const CAP = 'capability:userns';
const SPOT = 'sim-spot-userns';     // synthetic spot worker (no real host name)
const REMOTE_USER = 'simremote';    // the spot's login — never this process's user

const run: SimWorldScenario['run'] = async (ctx) => {
  const root = ctx.universeRoot;
  const saved = { ...process.env };
  try {
    // the remote: `id -un` → simremote · `ps -U <x>` exits 1 unless x is simremote (procps «user name does not exist») · its own HOME
    const remote = join(root, 'remote-bin'); const home = join(root, 'remote-home'); const sshBin = join(root, 'ssh-bin');
    for (const d of [remote, home, sshBin]) mkdirSync(d, { recursive: true });
    writeFileSync(join(remote, 'id'), `#!/bin/sh\n[ "$1" = "-un" ] && { echo ${REMOTE_USER}; exit 0; }\nexit 1\n`);
    writeFileSync(join(remote, 'ps'), `#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = "-U" ]; then shift; [ "$1" = "${REMOTE_USER}" ] || { echo "error: user name does not exist" >&2; exit 1; }; fi; shift; done\necho "    1     0     1 01:00:00  0.0 /sbin/init"\n`);
    // stub ssh: `ssh -o … -o … <host> <script>` → the script in the remote's shell · SIM_SSH_DOWN=1 = unreachable (rc 255)
    writeFileSync(join(sshBin, 'ssh'), `#!/bin/sh\n[ "$SIM_SSH_DOWN" = "1" ] && { echo "ssh: connect to host $3 port 22: timed out" >&2; exit 255; }\nwhile [ "$1" = "-o" ]; do shift 2; done\nshift\nexec env HOME="${home}" PATH="${remote}:$PATH" sh -c "$1"\n`);
    for (const f of [join(remote, 'id'), join(remote, 'ps'), join(sshBin, 'ssh')]) chmodSync(f, 0o755);
    process.env.PATH = `${sshBin}:${saved.PATH ?? ''}`;

    // E1: the command shapes on that remote
    const oldShape = `ps -U ${JSON.stringify(userInfo().username)} -axo pid=,ppid=,pgid=,etime=,pcpu=,command=`;
    const viaSsh = (script: string) => spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', SPOT, script], { encoding: 'utf8' }).status;
    const shapes = { oldShapeRc: viaSsh(oldShape), shippedRc: viaSsh(psCommand), shippedNamesLocalUser: psCommand.includes(userInfo().username) };
    ctx.recorder.event('E1:remote-ps', shapes);

    // facts: the spot carries capability:userns (world ledger row)
    process.env.RESOURCE_FACTS_POLICY = join(root, 'host-policy.json');
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'world-ledger.jsonl');
    process.env.ELANOUS_PHASE_OFF = '1';
    process.env.ELANOUS_STATE_DIR = root;
    writeFileSync(process.env.RESOURCE_FACTS_POLICY, '{}');
    recordWorldEvents([{ event: 'world-actor' as const, at: new Date().toISOString(), by: 'loop:guardian', actor: {
      id: `host:${SPOT}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host: SPOT, owner: 'GUARDIAN',
      meta: { roles: ['test', 'hand'], health: 'healthy', registryHealth: 'ready', tags: ['billing:spot', CAP, 'role:test'] },
    } }], process.env.RESOURCE_FACTS_LEDGER);
    resetResourceFactsCache();
    const kinds = loadJobKinds();

    // E2: the real observe pass (live io · only the host list is this one spot) → the real desk dispatch on the same state root
    const leg = (name: string, down: boolean) => {
      const state = join(root, name); mkdirSync(state, { recursive: true });
      if (down) process.env.SIM_SSH_DOWN = '1'; else delete process.env.SIM_SSH_DOWN;
      const io = { ...liveOverrunIo(state), hosts: () => ({ hosts: [{ host: SPOT, factor: 1.5, local: false }] }) };
      const pass = runOverrunNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: state } } }, io);
      const unmeasured = [...unmeasuredHosts(state)];
      const store = liveDeskStore(state);
      submit(store, kinds, { kind: 'sim-scene', by: 'SIM', params: { world: 'ops', scene: 'test-run-scaleup-refused', pr: '1', head: 'a'.repeat(40) } }, Date.now());
      const r = liveDispatch(state, Date.now(), { room: (lane) => lane === 'test-run' ? [{ host: SPOT, free: 2 }] : [], launch: () => process.pid });
      const capable = (r.capabilityWaiting?.[0]?.hosts ?? []).filter((h) => h.tags.includes(CAP)).length;
      return { passUnmeasured: pass.unmeasured, unmeasured, launched: r.launched.map((x) => x.host), capabilityWaiting: r.capabilityWaiting?.length ?? 0, candidates: r.launched.length ? r.launched.length : capable };
    };
    const refused = leg('unreachable', true);
    const repaired = leg('reachable-other-login', false);
    ctx.recorder.event('E2:reaper-pass-to-desk', { refused, repaired });
    const ok = shapes.oldShapeRc === 1 && shapes.shippedRc === 0 && !shapes.shippedNamesLocalUser
      && refused.unmeasured.join() === SPOT && refused.launched.length === 0 && refused.capabilityWaiting === 1 && refused.candidates === 0
      && repaired.unmeasured.length === 0 && repaired.launched.join() === SPOT && repaired.candidates >= 1;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ shapes, refused, repaired }) };
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    resetResourceFactsCache();
  }
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'TEST-RUN-SCALEUP-REFUSED', title: 'A spot whose login differs stays measured by the reaper pass and in the desk room (remote ps resolves its own user)', run }];
export { run };
