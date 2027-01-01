import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Fake transport only: staging, tier transfer, and mirror application are the real script.
export function exerciseRemoteBackup(root: string, mode: 'default' | 'absolute' | 'blocked' = 'default') {
  const hqHome = join(root, 'Users', 'a');
  const remoteHome = join(root, 'home', 'b');
  const bin = join(root, 'bin');
  const src = join(hqHome, '.elanous');
  const hq = join(hqHome, 'elanous-hq');
  const standby = join(remoteHome, mode === 'absolute' ? "custom standby's root" : 'elanous-hq-standby');
  const mirrorParent = join(remoteHome, "mirror path's state");
  const mirror = mode === 'default' ? join(remoteHome, '.elanous-hqstate-mirror') : join(mirrorParent, 'state');
  const work = join(hqHome, 'work');
  mkdirSync(src, { recursive: true });
  mkdirSync(join(hq, 'seat-state', 'OP', 'tools'), { recursive: true });
  mkdirSync(remoteHome, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(src, 'federation.yaml'), 'version: 1\n');
  writeFileSync(join(hq, 'seat-state', 'OP', 'tools', 'safe.sh'), 'remote tool\n');
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash\nshift 5\nexport HOME="$FAKE_REMOTE_HOME"\ncd "$HOME" || exit 1\nexec bash -c "$*"\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'eln'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 }); // an eln installed on this machine must not judge the made-up declaration
  const promote = (tag: string) => spawnSync('bash', [resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh'), 'full', '--event', 'promote'], {
    cwd: hqHome,
    env: { ...process.env, HOME: hqHome, PATH: `${bin}:${process.env.PATH}`, FAKE_REMOTE_HOME: remoteHome,
      HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: hq, HQ_BACKUP_WORK: work, HQ_BACKUP_LEDGER: join(work, 'LEDGER.tsv'), HQ_BACKUP_PEER: 'standby',
      HQ_BACKUP_LOCAL_MODE: '0', HQ_BACKUP_STANDBY_ROOT: mode === 'absolute' ? standby : '',
      HQ_BACKUP_MIRROR: mode === 'default' ? '' : mirror,
      HQ_BACKUP_STANDBY_SEAT_STATE: 'seat-state', HQ_BACKUP_TAG: tag },
    encoding: 'utf8', timeout: 30000,
  });
  const first = promote('promote');
  let run = first;
  if (mode === 'blocked' && first.status === 0) {
    renameSync(mirrorParent, join(remoteHome, 'previous-mirror'));
    writeFileSync(mirrorParent, 'not a directory\n');
    run = promote('retry');
  }
  const file = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : null;
  const ledger = file(join(work, 'LEDGER.tsv'));
  return { status: run.status, firstStatus: first.status, stdout: run.stdout, stderr: run.stderr,
    lastT1Result: ledger?.trimEnd().split('\n').at(-1)?.split('\t')[3],
    mirror: file(join(mirror, 'federation.yaml')),
    marker: existsSync(join(mirror, '.mirror-applied')),
    tier: file(join(standby, 't1', 'latest', 'elanous', 'federation.yaml')),
    tool: file(join(remoteHome, 'seat-state', 'OP', 'tools', 'safe.sh')),
    wrongHome: existsSync(join(hqHome, 'elanous-hq-standby')) || existsSync(join(hqHome, '.elanous-hqstate-mirror')) };
}
