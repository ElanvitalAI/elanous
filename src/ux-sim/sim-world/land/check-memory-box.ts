// CHECK-MEMORY-BOX. 12-22 one test process held 20.8 GB on aws3 and the server stopped answering; aws8 and aws10 went the same day.
// The scenes run the real check-box.sh through the real launch script. Only the Linux parts it asks (proc, systemd) and the ssh wire stand in.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { launchScript } from '../../../kit/gate-desk/detached.js';
import { decodeRemoteRun, runOnRemote } from '../../../self-implement/gate-remote.js';
import { liveRemoteIo, loadLandChecksPolicy, runRemoteCheck } from '../../../land-graph/land-checks-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
// The verdict comes first and the memory runs out after it; the last stderr line has no newline.
const RED = "echo TSC_PREFLIGHT result=failed; printf '\\n__GATE_REMOTE_RC=1\\n' >&2; [ -z \"$ELN_SIM_OVER\" ] || { printf half-a-line >&2; sleep 5; echo TSC_PREFLIGHT result=passed; }";

/** A Linux host of `gb` GB. `over` = its kernel ends a process of the scope that ran. `scope` = systemd gives user scopes. */
export function host(root: string, gb: number, over: boolean, scope = true) {
  const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  put('proc/meminfo', `MemTotal:       ${gb * 1048576} kB\n`); put('proc/self/oom_score_adj', '0');
  put(`var/lib/systemd/linger/${userInfo().username}`, '');
  // `over`: the kernel ends the whole scope a moment after the check has printed, as OOMPolicy=kill does.
  const run = over ? 'case "$*" in true) exec true;; esac\nexport ELN_SIM_OVER=1\n"$@" <&0 & p=$!; sleep 0.5; kill -9 $p; kill -9 $$' : 'exec "$@"';
  put('bin/systemd-run', `#!/bin/bash\ncase " $* " in *' --scope '*) ;; *) exit 1;; esac # the deleter of finished folders asks for a service, which this host does not give\necho "$*" >> '${root}/scopes'\n${scope ? `while [ "$1" != -- ]; do case "$1" in --unit=*) export ELN_SIM_SCOPE="\${1#--unit=}";; esac; shift; done; shift\n${run}` : 'exit 1'}\n`);
  put('bin/systemctl', `#!/bin/sh\ncase "$*" in *Result*) echo ${over ? 'oom-kill' : 'success'};; "--user stop "*) echo "$3" >> '${root}/stopped'; kill -9 $(cat '${root}'/members/"$3" 2>/dev/null) 2>/dev/null;; esac\n`);
  mkdirSync(join(root, 'members'), { recursive: true });
  // The remote end of the ssh call: the same command text, run on this host.
  put('wire/ssh', `#!/bin/sh\nexport ELN_BOX_ROOT='${root}' HOME='${root}' PATH='${root}/bin':"$PATH"\nfor c; do :; done\nexec sh -c "$c"\n`);
  for (const f of ['bin/systemd-run', 'bin/systemctl', 'wire/ssh']) chmodSync(join(root, f), 0o755);
  const env = { ...process.env, HOME: root, ELANOUS_GATE_RUNS_DIR: join(root, 'runs'), ELN_BOX_ROOT: root, PATH: `${root}/bin:${process.env.PATH}` };
  return {
    /** Launch as the desk does, wait for the receipt and read it as the desk does. */
    async desk(script: string) {
      const id = Bun.hash(root + script).toString(16).padStart(32, '0'), dir = join(root, 'runs', id);
      const r = spawnSync('sh', ['-s'], { input: launchScript(id, script, { keepDays: 1, deadlineMs: Date.now() + 60_000 }), env, encoding: 'utf8' });
      assert.equal(r.stdout.trim(), id, r.stderr);
      for (let i = 0; i < 400 && !(await Bun.file(join(dir, 'receipt')).exists()); i++) await Bun.sleep(25);
      const [rc, ms] = readFileSync(join(dir, 'receipt'), 'utf8').split(' ').map(Number);
      return decodeRemoteRun({ rc: rc!, stdout: readFileSync(join(dir, 'stdout')), stderr: readFileSync(join(dir, 'stderr')) }, HEAD, 'h', ms!);
    },
    /** The land check's own ssh call; only the wire is replaced. */
    land(script: string) {
      const file = join(root, 'check.sh'), path = process.env.PATH;
      writeFileSync(file, script);
      process.env.PATH = `${root}/wire:${path}`;
      try { return liveRemoteIo(loadLandChecksPolicy()).ssh('h', ['1', HEAD, HEAD, '-', ''], file, 60_000); } finally { process.env.PATH = path; }
    },
    /** One run through the door that evidence and single tests take: the real remote script; git, bun and the ssh wire stand in. */
    remote(argv: string[], box?: null) {
      for (const [name, text] of [['git', 'case "$1" in clone) for d; do :; done; mkdir -p "$d";; esac'], ['bun', ''], ['eln', '']] as const) {
        put(`.bun/bin/${name}`, `#!/bin/sh\n${text}\nexit 0\n`); chmodSync(join(root, '.bun/bin', name), 0o755);
      }
      return runOnRemote({ repo: '/', host: 'h', mirror: '~/m.git', commit: HEAD, mainCommit: HEAD, argv, slotDir: join(root, 'slots'), hostCap: 1, timeoutMs: 60_000, ...(box === null ? { box } : {}) }, {
        local: (_cmd, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit\n' : `${HEAD}\n`, stderr: '' }),
        ssh: (_h, script) => { const r = spawnSync('sh', ['-s'], { input: script, env }); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; },
      });
    },
    limit: () => /MemoryMax=(\d+)G/.exec(readFileSync(join(root, 'scopes'), 'utf8'))?.[1],
  };
}

const scene = (id: string, title: string, run: (root: (n: string) => string) => Promise<void>): SimWorldScenario => ({ id, title,
  async run({ universeRoot }) { try { await run(n => join(universeRoot, n)); return { ok: true }; } catch (e) { return simWorldFailure(String(e), 'the memory box did not keep its word'); } } });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('CHECK-MEMORY-BOX-OVER', 'A check that goes over its memory is not measured, even with a red verdict already printed, and the next host is asked', async root => {
    const big = host(root('big'), 63, true), ok = host(root('ok'), 63, false);
    const over = await big.desk(RED);
    assert.deepEqual([over.kind, over.kind === 'infra' && over.reason], ['infra', 'memory: over 24 GB']);
    const red = await ok.desk(RED);   // the same red inside its memory stays a red
    assert.deepEqual([red.kind, red.kind === 'ran' && red.rc], ['ran', 1]);
    const land = runRemoteCheck('tsc', { pr: '1', head: HEAD, main: HEAD, tree: '/', hosts: ['big', 'ok'] }, {
      createBundle: () => null, copy: () => false, removeLocal: () => {}, now: () => 0,
      ssh: h => (h === 'big' ? big : ok).land(h === 'big' ? RED : 'echo TSC_PREFLIGHT result=passed'),
    }, { sshConnectTimeoutSec: 1, copyTimeoutSec: 1, timeoutSec: { tsc: 1, isolation: 1 } });
    assert.deepEqual([land.status, land.tried], ['passed', [{ host: 'big', status: 'unmeasured', why: 'memory: over 24 GB' }, { host: 'ok', status: 'passed' }]]);
  }),
  scene('REMOTE-RUN-HAS-ITS-BOX', 'An evidence run gets the memory box of every other check: over it nothing was measured, inside it the answer stays', async root => {
    // 12-30: one evidence scene started four type checks of 11 GB each on a server that had counted it as one small job.
    const big = host(root('big'), 63, true), ok = host(root('ok'), 63, false), own = host(root('own'), 63, false);
    const over = big.remote(['sh', '-c', 'echo verdict; sleep 5']);
    assert.deepEqual([over.kind, over.kind === 'infra' && over.reason], ['infra', 'memory: over 24 GB']);
    const red = ok.remote(['sh', '-c', 'echo "$ELANOUS_GATE_REMOTE_CHILD ${ELANOUS_STATE_DIR##*/}"; exit 7']);
    assert.deepEqual([red.kind, red.kind === 'ran' && [red.rc, red.stdout.toString()]], ['ran', [7, '1 state\n']]);
    assert.equal(ok.limit(), '24');
    const gate = own.remote(['true'], null);   // a full gate sizes its own shards
    assert.deepEqual([gate.kind, existsSync(join(root('own'), 'scopes'))], ['ran', false]);
  }),
  scene('CHECK-MEMORY-BOX-SMALL-HOST', 'On a small server the box shrinks to what is left beside the reserve', async root => {
    for (const [gb, limit] of [[63, '24'], [32, '16'], [16, '8']] as const) {
      const h = host(root(String(gb)), gb, false);
      assert.equal((await h.desk("printf '\\n__GATE_REMOTE_RC=0\\n' >&2")).kind, 'ran');
      assert.equal(h.limit(), limit);
    }
  }),
  scene('CHECK-MEMORY-BOX-NO-SCOPE', 'A host without user scopes still runs the check, says there is no box, and keeps its exit code', async root => {
    const h = host(root('old'), 63, true, false);
    const r = h.land('exit 7');
    assert.deepEqual([r.status, r.stderr.trim()], [7, 'CHECK_BOX none: no user scope on this host']);
    assert.equal(readFileSync(join(root('old'), 'proc/self/oom_score_adj'), 'utf8').trim(), '500');   // still the first to go
    // a scope would die with the ssh session here; the script leaves the server's setting alone
    const off = host(root('off'), 63, true);
    rmSync(join(root('off'), 'var'), { recursive: true });
    const s = off.land('exit 7');
    assert.deepEqual([s.status, s.stderr.trim(), existsSync(join(root('off'), 'var'))], [7, 'CHECK_BOX none: linger is off on this host', false]);
    // a host that is not Linux says so too
    const mac = host(root('mac'), 63, true);
    rmSync(join(root('mac'), 'proc'), { recursive: true });
    const m = mac.land('exit 7');
    assert.deepEqual([m.status, m.stderr.trim()], [7, 'CHECK_BOX none: not a Linux host']);
  }),
  scene('CHECK-ENDS-WITH-ITS-CHILDREN', 'What a check left running in a session of its own ends with the check; a neighbour and the exit code stay', async root => {
    // The child leaves its parent's process group, as a pane holder does; the stand-in for the kernel notes which scope it is in.
    const leave = (at: string) => `perl -MPOSIX -e 'POSIX::setsid(); exec "sleep", "60"' >/dev/null 2>&1 </dev/null & echo $! >> '${at}'/members/"$ELN_SIM_SCOPE.scope"`;
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const pids = (at: string) => readdirSync(join(at, 'members')).flatMap(f => readFileSync(join(at, 'members', f), 'utf8').trim().split('\n').map(Number));
    const neighbour = Bun.spawn(['sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'] });
    try {
      for (const [name, rc] of [['green', 0], ['red', 7]] as const) {
        const at = root(name), h = host(at, 63, false);
        writeFileSync(join(at, 'members', 'other.scope'), String(neighbour.pid));
        assert.equal(h.land(`${leave(at)}\nexit ${rc}`).status, rc);
        const left = pids(at).filter(p => p !== neighbour.pid);
        assert.equal(left.length, 1);
        for (let i = 0; i < 80 && alive(left[0]!); i++) await Bun.sleep(25);
        assert.deepEqual([alive(left[0]!), alive(neighbour.pid)], [false, true]);
        const stopped = readFileSync(join(at, 'stopped'), 'utf8').trim().split('\n');
        assert.equal(stopped.length, 1); assert.match(stopped[0]!, /^eln-check-\d+-\d+\.scope$/);   // its own scope and no other
      }
    } finally { neighbour.kill(); }
  }),
];
