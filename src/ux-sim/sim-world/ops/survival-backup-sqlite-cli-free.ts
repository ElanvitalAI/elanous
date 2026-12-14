import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { SimWorldScenario } from '../types.js';

const script = join(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');
const rel = 'release/features.sqlite';

function fixture(root: string, backend: 'bun' | 'cli' | 'unavailable') {
  const bin = join(root, 'bin');
  const src = join(root, 'src');
  const work = join(root, 'work');
  const standby = join(root, 'standby');
  const mirror = join(root, 'mirror');
  const graph = join(root, 'graph.json');
  const targets = join(work, 'fingerprint-targets.txt');
  const ledger = join(work, 'LEDGER.tsv');
  const cliLog = join(root, 'sqlite3.log');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(src, 'release'), { recursive: true });
  mkdirSync(join(src, 'decisions'), { recursive: true });

  // Allowlist tools so sqlite3 and Bun can genuinely be absent from PATH.
  const bash = Bun.which('bash');
  if (!bash) throw new Error('Missing backup fixture tool: bash');
  for (const command of ['cat', 'cut', 'date', 'dirname', 'find', 'head', 'ln', 'mkdir', 'mv', 'rm', 'rsync', 'sed', 'shasum', 'sort', 'tr', 'wc', 'xargs']) {
    const path = Bun.which(command);
    if (!path) throw new Error(`Missing backup fixture tool: ${command}`);
    symlinkSync(path, join(bin, command));
  }
  if (backend !== 'unavailable') symlinkSync(process.execPath, join(bin, 'bun'));
  if (backend === 'cli') {
    const sqlite = Bun.which('sqlite3');
    if (sqlite) {
      symlinkSync(sqlite, join(bin, 'sqlite3-real'));
      writeFileSync(join(bin, 'sqlite3'), `#!${bash}
printf '%s\n' "${'$'}{3:-$2}" >> "$SQLITE_LOG"
exec sqlite3-real "$@"
`, { mode: 0o755 });
    } else {
      // A CLI device for hosts without the executable. Python's SQLite performs
      // the online backup and checks the resulting database independently of Bun.
      const python = Bun.which('python3');
      if (!python) throw new Error('The SQLite CLI fixture requires sqlite3 or python3');
      writeFileSync(join(bin, 'sqlite3'), `#!${python}
import os, shlex, sqlite3, sys
path, *commands = sys.argv[1:]
with open(os.environ['SQLITE_LOG'], 'a') as log:
    print(commands[-1], file=log)
with sqlite3.connect(path, uri=True) as db:
    for cmd in commands:
        if cmd.startswith('.backup '):
            with sqlite3.connect(shlex.split(cmd)[1]) as snapshot:
                db.backup(snapshot)
        elif not cmd.startswith('.timeout '):
            for row in db.execute(cmd):
                print(row[0])
`, { mode: 0o755 });
    }
  }

  writeFileSync(join(src, 'decisions', 'policy.json'), '{"ok":true}\n');
  writeFileSync(graph, JSON.stringify([
    { host: 'sim-hq', path: rel, tags: ['backup', 't1', 'sqlite'] },
    { host: 'sim-hq', path: 'decisions', tags: ['backup', 't1', 'path'] },
  ]));

  const db = new Database(join(src, rel));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE features (id TEXT PRIMARY KEY);
    PRAGMA wal_checkpoint(TRUNCATE);
    INSERT INTO features VALUES ('committed-in-wal');
    BEGIN IMMEDIATE;
    INSERT INTO features VALUES ('uncommitted');`);

  const run = (command: 'full' | 'fingerprint') => {
    return spawnSync(bash, [script, command], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        NODE_ENV: 'test',
        PATH: bin,
        HOME: root,
        SQLITE_LOG: cliLog,
        HQ_BACKUP_SRC: src,
        HQ_BACKUP_HQ: join(root, 'hq'),
        HQ_BACKUP_WORK: work,
        HQ_BACKUP_GRAPH_FILE: graph,
        HQ_BACKUP_LOCAL_MODE: '1',
        HQ_BACKUP_STANDBY_ROOT: standby,
        HQ_BACKUP_MIRROR: mirror,
      },
    });
  };

  function inspect(path: string) {
    if (!existsSync(path)) return null;
    // Restore just the snapshot file to prove it does not need SQLite sidecars.
    const restored = path + '.restored';
    copyFileSync(path, restored);
    const snapshot = new Database(restored, { readonly: true });
    try {
      return {
        ids: snapshot.query('SELECT id FROM features ORDER BY id').values(),
        integrity: snapshot.query('PRAGMA quick_check').values(),
        journal: snapshot.query('PRAGMA journal_mode').values(),
      };
    } finally {
      snapshot.close();
    }
  }

  return {
    close: () => db.close(),
    run, targets, ledger, cliLog,
    sqliteOnPath: existsSync(join(bin, 'sqlite3')),
    tier: () => inspect(join(standby, 't1', 'latest', 'elanous', rel)),
    mirror: () => inspect(join(mirror, rel)),
  };
}

const expectedSnapshot = {
  ids: [['committed-in-wal']],
  integrity: [['ok']],
  journal: [['delete']],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SURVIVAL-BACKUP-SQLITE-CLI-FREE',
    title: 'Bun stages and mirrors a standalone SQLite snapshot',
    async run(ctx) {
      const hq = fixture(ctx.universeRoot, 'bun');
      try {
        const run = hq.run('full');
        const observed = { status: run.status, sqliteOnPath: hq.sqliteOnPath, tier: hq.tier(), mirror: hq.mirror() };
        const expected = { status: 0, sqliteOnPath: false, tier: expectedSnapshot, mirror: expectedSnapshot };
        ctx.recorder.event('survival-backup.snapshot', observed);
        return isDeepStrictEqual(observed, expected)
          ? { ok: true }
          : { ok: false, diff: `Expected ${JSON.stringify(expected)}; got ${JSON.stringify(observed)}; ${run.stderr}` };
      } finally {
        hq.close();
      }
    },
  },
  {
    id: 'SURVIVAL-BACKUP-SQLITE-CLI-FREE-EDGES',
    title: 'The SQLite CLI remains preferred and missing runtimes fail with a reason',
    async run(ctx) {
      const cliRoot = join(ctx.universeRoot, 'cli');
      const unavailableRoot = join(ctx.universeRoot, 'unavailable');
      const cli = fixture(cliRoot, 'cli');
      const unavailable = fixture(unavailableRoot, 'unavailable');
      try {
        const legacy = cli.run('full');
        const failure = unavailable.run('fingerprint');
        const calls = existsSync(cli.cliLog) ? readFileSync(cli.cliLog, 'utf8').trim().split('\n') : [];
        const observed = {
          cliStatus: legacy.status,
          cliCommands: calls.map((call) => call.startsWith('.backup ') ? '.backup' : call),
          tier: cli.tier(),
          mirror: cli.mirror(),
          failureStatus: failure.status,
          reason: failure.stderr.trim(),
        };
        const expected = {
          cliStatus: 0,
          cliCommands: ['.backup', 'pragma journal_mode=DELETE;', 'pragma quick_check'],
          tier: expectedSnapshot,
          mirror: expectedSnapshot,
          failureStatus: 1,
          reason: 'Bun is required to resolve backup targets and provides the SQLite fallback when sqlite3 is unavailable.',
        };
        ctx.recorder.event('survival-backup.backends', observed);
        return isDeepStrictEqual(observed, expected)
          ? { ok: true }
          : { ok: false, diff: `Expected ${JSON.stringify(expected)}; got ${JSON.stringify(observed)}; ${legacy.stderr}` };
      } finally {
        cli.close();
        unavailable.close();
      }
    },
  },
  {
    id: 'SURVIVAL-BACKUP-SQLITE-CLI-FREE-EVENT',
    title: 'The HQ fingerprint records its targets with sqlite3 absent',
    async run(ctx) {
      const hq = fixture(ctx.universeRoot, 'bun');
      try {
        const run = hq.run('fingerprint');
        const observed = {
          status: run.status,
          sqliteOnPath: hq.sqliteOnPath,
          targets: existsSync(hq.targets) ? readFileSync(hq.targets, 'utf8') : '',
          ledgerOk: existsSync(hq.ledger) && readFileSync(hq.ledger, 'utf8').includes('\tfingerprint\tOK\t'),
          summaryOk: /^fingerprint peer=sim-hq hash=[0-9a-f]{16} files=2 seconds=\d+$/m.test(run.stdout),
        };
        const expected = {
          status: 0,
          sqliteOnPath: false,
          targets: 'decisions/policy.json\nrelease/features.sqlite\n',
          ledgerOk: true,
          summaryOk: true,
        };
        ctx.recorder.event('survival-backup.fingerprint', observed);
        return isDeepStrictEqual(observed, expected)
          ? { ok: true }
          : { ok: false, diff: `Expected ${JSON.stringify(expected)}; got ${JSON.stringify(observed)}; ${run.stderr}` };
      } finally {
        hq.close();
      }
    },
  },
];
