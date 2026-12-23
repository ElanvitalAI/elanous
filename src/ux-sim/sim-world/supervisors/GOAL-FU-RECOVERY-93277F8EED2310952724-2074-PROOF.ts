import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runCommandLine } from '../../../loops/host-schedule-run.js';
import type { SimWorldScenario } from '../types.js';

const script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-93277F8EED2310952724-2074-PROOF',
  title: 'Persistent SSH ControlMaster spawned by t1 does not hold copy.advisory.lock and block t2',
  async run(ctx) {
    const root = join(ctx.universeRoot, 't2-lock-leak');
    rmSync(root, { recursive: true, force: true });
    const src = join(root, 'source');
    const work = join(root, 'work');
    const standby = join(root, 'standby');
    const bin = join(root, 'bin');
    const graph = join(root, 'graph.json');
    const daemonPidFile = join(root, 'ssh-daemon.pid');
    mkdirSync(src, { recursive: true });
    mkdirSync(standby, { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(src, 'data'), 'fixture data\n');
    writeFileSync(graph, JSON.stringify([
      { host: 'fixture', path: 'data', tags: ['backup', 't1', 'path'] },
      { host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] },
    ]));

    // Fake ssh boundary: simulates OpenSSH ControlMaster/ControlPersist daemonizing on first call
    // and outliving the backup script, while handling the remote push/apply commands locally.
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash
if [ ! -f '${daemonPidFile}' ]; then
  nohup /bin/sleep 20 >/dev/null 2>&1 </dev/null &
  echo $! > '${daemonPidFile}'
fi
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift 2 ;;
    standby-fixture) shift; break ;;
    *) shift ;;
  esac
done
if [ $# -gt 0 ]; then
  exec /bin/bash -c "$*"
fi
exec /bin/bash -s
`);
    chmodSync(join(bin, 'ssh'), 0o755);

    // Fake rsync boundary: copies local staging to the standby directory when invoked with peer:dest.
    writeFileSync(join(bin, 'rsync'), `#!/bin/bash
args=()
for a in "$@"; do
  case "$a" in
    standby-fixture:*)
      dest="\${a#standby-fixture:}"
      dest="\${dest#\\\'}"
      dest="\${dest%\\\'}"
      args+=("$dest")
      ;;
    *) args+=("$a") ;;
  esac
done
exec /usr/bin/rsync "\${args[@]}"
`);
    chmodSync(join(bin, 'rsync'), 0o755);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: root,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HQ_BACKUP_SRC: src,
      HQ_BACKUP_HQ: join(root, 'hq'),
      HQ_BACKUP_GRAPH_FILE: graph,
      HQ_BACKUP_LOCAL_MODE: '0',
      HQ_BACKUP_PEER: 'standby-fixture',
      HQ_BACKUP_WORK: work,
      HQ_BACKUP_STANDBY_ROOT: standby,
      HQ_BACKUP_MIRROR: join(root, 'mirror'),
      HQ_BACKUP_SUPERVISED: '1',
    };

    try {
      const t1 = await runCommandLine({ command: `/bin/bash '${script}' t1`, cwd: root, timeoutSec: 15 }, { env });
      const daemonAlive = existsSync(daemonPidFile);
      const t2 = await runCommandLine({ command: `/bin/bash '${script}' t2`, cwd: root, timeoutSec: 6 }, { env });
      const t2Repeat = await runCommandLine({ command: `/bin/bash '${script}' t2`, cwd: root, timeoutSec: 6 }, { env });
      const ledger = existsSync(join(work, 'LEDGER.tsv')) ? readFileSync(join(work, 'LEDGER.tsv'), 'utf8') : '';
      const t2OkCount = ledger.split('\n').filter(l => l.includes('\tt2\tOK\t')).length;

      const seen = {
        t1Outcome: t1.outcome,
        t1Exit: t1.exitCode,
        t1Stderr: t1.stderrTail.slice(-300),
        daemonAlive,
        t2Outcome: t2.outcome,
        t2Exit: t2.exitCode,
        t2TimedOut: t2.timedOut,
        t2RepeatOutcome: t2Repeat.outcome,
        t2OkCount,
      };
      ctx.recorder.event('backup.t2.lock-leak.evidence', seen);

      if (t1.outcome !== 'ok' || !daemonAlive || t2.outcome !== 'ok' || t2Repeat.outcome !== 'ok' || t2OkCount !== 2) {
        return {
          ok: false,
          reason: `t2 failed after t1 spawned persistent ssh daemon (t1=${t1.outcome}/${t1.exitCode}, t2=${t2.outcome}/${t2.exitCode}/timedOut=${t2.timedOut}, t2OkCount=${t2OkCount})`,
          diff: JSON.stringify(seen),
        };
      }
      return { ok: true };
    } finally {
      if (existsSync(daemonPidFile)) {
        const pid = Number(readFileSync(daemonPidFile, 'utf8').trim());
        if (Number.isFinite(pid) && pid > 0) {
          try { process.kill(pid, 'SIGKILL'); } catch {}
        }
      }
    }
  },
}];
