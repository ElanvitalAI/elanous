import { spawn, spawnSync } from 'node:child_process';
import { finishLaunch, listLaunches, pinRoot, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readlinkSync, realpathSync, statSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { packageFixture } from '../../../../scripts/lib/install-test-package.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The fake Bun handles package acquisition and simulates an OS without directory exchange.
// All other installer code, including the publication decision, runs unmodified.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-VERSION-DIR-ATOMIC-REST-REMAINING-REST-U1',
  title: 'A failed atomic exchange leaves the live version intact',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'atomic-install');
    const home = join(root, 'home');
    const prefix = join(root, 'prefix');
    const bin = join(root, 'bin');
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    packageFixture(root, '1.2.3');
    const graphDir = join(root, 'package', 'graphs', 'triggers');
    mkdirSync(graphDir, { recursive: true });
    writeFileSync(join(graphDir, 'sim-reinstall.yaml'), 'graph_id: sim-reinstall\n');
    const archive = join(root, 'elanous-fixture.tgz');
    const packed = spawnSync('tar', ['-czf', archive, '-C', root, 'package'], { encoding: 'utf8' });
    if (packed.status !== 0) return simWorldFailure('fixture packaging failed', packed.stderr);
    const bun = join(bin, 'bun');
    writeFileSync(bun, `#!/bin/bash
if [ "$1" = "-e" ] && [ "$2" = 'process.stdout.write(process.execPath)' ]; then printf '%s' "$0"; exit 0; fi
if [ "$1" = add ]; then
  case "$PWD" in */.stage-*) if [ "${'$'}{SIM_PAUSE_STAGE:-0}" = 1 ]; then touch "${root}/stage-ready"; sleep 1; fi ;; esac
  mkdir -p node_modules
  tar -xzf "${archive}" -C node_modules || exit 1
  mv node_modules/package node_modules/elanous
  exit $?
fi
if [ "$1" = -e ] && [[ "$2" == *'renameat2'* ]]; then
  if [ "${'$'}{SIM_UNSUPPORTED_EXCHANGE:-0}" != 1 ]; then touch "${root}/exchange-ready"; exec "${process.execPath}" "$@"; fi
  code=$(printf '%s' "$2" | sed 's/require("bun:ffi")/null/')
  shift 2
  exec "${process.execPath}" -e "$code" "$@"
fi
exec "${process.execPath}" "$@"
`, { mode: 0o755 });
    const env = { ...process.env, HOME: home, BUN_INSTALL: join(home, '.bun'), ELANOUS_OWN_BUN: '0',
      ELANOUS_INSTALL_LANG: 'en', PATH: `${bin}:${process.env.PATH}`, ELANOUS_INSTALL_PREFIX: prefix };
    const args = [resolve('scripts/install.sh'), '--yes', '--no-setup', '--no-modify-path', '--source', archive];
    const first = runInstaller(args, env);
    const live = join(prefix, 'versions/1.2.3/node_modules/elanous/bin/elanous.mjs');
    if (first.status !== 0 || !existsSync(live)) return simWorldFailure('initial install failed', `rc=${first.status} ${first.stderr}`);
    const before = readFileSync(live, 'utf8');
    const second = runInstaller(args, { ...env, SIM_UNSUPPORTED_EXCHANGE: '1' });
    const intact = existsSync(live) && readFileSync(live, 'utf8') === before;
    ctx.recorder.event('unsupported-exchange', { first: first.status, second: second.status, intact });
    if (second.status !== 1 || !intact) return simWorldFailure('unsupported exchange must fail with live tree intact', `rc=${second.status} intact=${intact}`);
    const stateRoot = join(root, 'state');
    const db = openTriggerRegistry(stateRoot);
    const clock0 = Date.parse('2026-11-30T12:00:00Z');
    const decl = JSON.parse(readFileSync(resolve('src/ux-sim/worlds/fixtures/release/install-version-dir-trigger.json'), 'utf8')) as TriggerDecl;
    const timeouts: RunTimeoutPolicy = { defaultSec: 300, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 12 };
    let clock = clock0;
    let started = 0;
    const errors: string[] = [];
    const events: string[] = [];
    const current = join(prefix, 'current/node_modules/elanous');
    const child = spawn('bash', args, { env: { ...env, SIM_PAUSE_STAGE: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    let exited = false;
    const completion = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveDone, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => { exited = true; resolveDone({ code, signal }); });
    });
    try {
      registerTrigger(db, decl, { now: new Date(clock0 - 60_000) });
      for (let i = 0; i < 200 && !existsSync(join(root, 'stage-ready')) && !exited; i++) await sleep(10);
      if (!existsSync(join(root, 'stage-ready'))) return simWorldFailure('reinstall never reached staging', stderr);
      let exchangeSeen = false;
      let startsAfterExchange = 0;
      while (!exited) {
        if (existsSync(join(root, 'exchange-ready'))) exchangeSeen = true;
        const beforeTick = started;
        const deps: TriggerTickDeps = { now: () => new Date(clock), vars: { seatState: root, stateRoot },
          runGraph: async () => { throw new Error('unexpected in-process graph'); },
          postCard: async () => 'card', scheduleAction: async () => {},
          launcher: { root: pinRoot(current), timeouts,
            start: async launch => {
              try { readFileSync(launch.graphPath, 'utf8'); }
              catch (error) { errors.push(String(error)); throw error; }
              mkdirSync(join(stateRoot, 'goals'), { recursive: true });
              writeFileSync(join(stateRoot, 'goals/sim-reinstall.json'), '{}');
              started++;
              return { pid: 10000 + started, pidStartedAt: new Date(clock).toISOString() };
            }, alive: () => true, stop: () => 'stopped' } };
        const tick = await tickTriggers(db, deps);
        if (exchangeSeen) startsAfterExchange += started - beforeTick;
        events.push(...tick.map(e => `${e.event} ${e.detail ?? ''}`));
        for (const row of listLaunches(db, { limit: 100 })) {
          if (row.status === 'running') finishLaunch(db, row.runId, 'done', new Date(clock).toISOString());
        }
        clock += 60_000;
        await sleep(25);
      }
      const result = await completion;
      const enoent = errors.filter(e => e.includes('ENOENT')).length;
      ctx.recorder.event('triggers-during-reinstall', { started, exchangeSeen, startsAfterExchange, enoent, events, exit: result.code });
      if (result.code !== 0 || result.signal || started < 2 || !exchangeSeen || startsAfterExchange < 1 || errors.length !== 0 || events.some(e => /ENOENT|deferred|exception/.test(e)))
        return simWorldFailure('trigger launches during reinstall failed', JSON.stringify({ result, started, exchangeSeen, startsAfterExchange, errors, events, stderr }));
    } finally {
      if (!exited) { child.kill('SIGTERM'); await completion; }
      db.close();
    }
    const u1Root = join(ctx.universeRoot, 'atomic-install-u1');
    const u1Home = join(u1Root, 'home');
    const u1Prefix = join(u1Root, 'prefix');
    const u1Bin = join(u1Root, 'bin');
    const u1Pkg1 = join(u1Root, 'pkg1');
    const u1Pkg2 = join(u1Root, 'pkg2');
    mkdirSync(u1Home, { recursive: true });
    mkdirSync(u1Bin, { recursive: true });
    mkdirSync(u1Pkg1, { recursive: true });
    mkdirSync(u1Pkg2, { recursive: true });
    const u1Archive1 = packageFixture(u1Pkg1, '1.2.3');
    packageFixture(u1Pkg2, '1.2.3');
    writeFileSync(join(u1Pkg2, 'package', 'u1-marker.txt'), 'reinstalled-v2\n');
    const u1Archive2 = join(u1Root, 'elanous-fixture-v2.tgz');
    const u1Packed2 = spawnSync('tar', ['-czf', u1Archive2, '-C', u1Pkg2, 'package'], { encoding: 'utf8' });
    if (u1Packed2.status !== 0) return simWorldFailure('u1 v2 fixture packaging failed', u1Packed2.stderr);
    const u1Bun = join(u1Bin, 'bun');
    writeFileSync(u1Bun, `#!/bin/bash
if [ "$1" = "-e" ] && [ "$2" = 'process.stdout.write(process.execPath)' ]; then printf '%s' "$0"; exit 0; fi
if [ "$1" = add ]; then
  case "$PWD" in */.stage-*)
    printf '%s' "$PWD" > "${u1Root}/stage-dir"
    "${process.execPath}" -e 'process.stdout.write(String(require("node:fs").statSync(".").ino))' > "${u1Root}/stage-ino"
  ;; esac
  tarball=""
  for a in "$@"; do tarball="$a"; done
  mkdir -p node_modules
  tar -xzf "$tarball" -C node_modules || exit 1
  mv node_modules/package node_modules/elanous
  exit $?
fi
if [ "$1" = -e ] && [[ "$2" == *'renameat2'* ]]; then
  if [ "${'$'}{SIM_UNSUPPORTED_EXCHANGE:-0}" != 1 ]; then exec "${process.execPath}" "$@"; fi
  code=$(printf '%s' "$2" | sed 's/require("bun:ffi")/null/')
  shift 2
  exec "${process.execPath}" -e "$code" "$@"
fi
exec "${process.execPath}" "$@"
`, { mode: 0o755 });
    const u1Env = { ...process.env, HOME: u1Home, BUN_INSTALL: join(u1Home, '.bun'), ELANOUS_OWN_BUN: '0',
      ELANOUS_INSTALL_LANG: 'en', PATH: `${u1Bin}:${process.env.PATH}`, ELANOUS_INSTALL_PREFIX: u1Prefix };
    const u1Args1 = [resolve('scripts/install.sh'), '--yes', '--no-setup', '--no-modify-path', '--source', u1Archive1];
    const u1Args2 = [resolve('scripts/install.sh'), '--yes', '--no-setup', '--no-modify-path', '--source', u1Archive2];
    const u1First = runInstaller(u1Args1, u1Env);
    const u1VersionDir = join(u1Prefix, 'versions', '1.2.3');
    const u1Live = join(u1VersionDir, 'node_modules', 'elanous', 'bin', 'elanous.mjs');
    const u1Marker = join(u1VersionDir, 'node_modules', 'elanous', 'u1-marker.txt');
    if (u1First.status !== 0 || !existsSync(u1Live)) {
      return simWorldFailure('u1 initial install failed', `expected rc=0 and live binary, observed rc=${u1First.status} ${u1First.stderr}`);
    }
    const u1BeforeIno = statSync(u1VersionDir).ino;
    const u1BeforeContent = readFileSync(u1Live, 'utf8');
    const u1Blocked = runInstaller(u1Args2, { ...u1Env, SIM_UNSUPPORTED_EXCHANGE: '1' });
    const u1BlockedIno = existsSync(u1VersionDir) ? statSync(u1VersionDir).ino : -1;
    const u1BlockedIntact = existsSync(u1Live) && readFileSync(u1Live, 'utf8') === u1BeforeContent && !existsSync(u1Marker) && u1BlockedIno === u1BeforeIno;
    ctx.recorder.event('u1-unsupported-exchange', { status: u1Blocked.status, intact: u1BlockedIntact, beforeIno: u1BeforeIno, afterIno: u1BlockedIno });
    if (u1Blocked.status !== 1 || !u1BlockedIntact) {
      return simWorldFailure(
        'unsupported exchange must fail and leave the existing installation untouched',
        `expected rc=1 and intact version dir (ino=${u1BeforeIno}, no u1-marker.txt), observed rc=${u1Blocked.status}, ino=${u1BlockedIno}, markerExists=${existsSync(u1Marker)}`,
      );
    }
    const u1Reinstall = runInstaller(u1Args2, u1Env);
    const u1AfterIno = existsSync(u1VersionDir) ? statSync(u1VersionDir).ino : -1;
    const u1StageDir = existsSync(join(u1Root, 'stage-dir')) ? readFileSync(join(u1Root, 'stage-dir'), 'utf8') : '';
    const u1StageIno = existsSync(join(u1Root, 'stage-ino')) ? readFileSync(join(u1Root, 'stage-ino'), 'utf8') : '';
    const u1MarkerText = existsSync(u1Marker) ? readFileSync(u1Marker, 'utf8') : '';
    const u1CurrentLink = existsSync(join(u1Prefix, 'current')) ? readlinkSync(join(u1Prefix, 'current')) : '';
    const u1CurrentReal = existsSync(join(u1Prefix, 'current')) ? realpathSync(join(u1Prefix, 'current')) : '';
    const u1VersionReal = existsSync(u1VersionDir) ? realpathSync(u1VersionDir) : '';
    ctx.recorder.event('u1-atomic-reinstall', {
      status: u1Reinstall.status,
      beforeIno: u1BeforeIno,
      afterIno: u1AfterIno,
      stageIno: u1StageIno,
      stageLeftover: u1StageDir ? existsSync(u1StageDir) : false,
      markerPublished: u1MarkerText === 'reinstalled-v2\n',
      currentLink: u1CurrentLink,
    });
    if (
      u1Reinstall.status !== 0 ||
      u1MarkerText !== 'reinstalled-v2\n' ||
      String(u1AfterIno) !== u1StageIno ||
      u1AfterIno === u1BeforeIno ||
      !u1StageDir.includes('/.stage-') ||
      existsSync(u1StageDir) ||
      u1CurrentLink !== 'versions/1.2.3' ||
      u1CurrentReal !== u1VersionReal
    ) {
      return simWorldFailure(
        'same-version reinstall must publish the new tree via atomic temporary-directory exchange and keep current pinned',
        `expected rc=0, marker="reinstalled-v2", ino=${u1StageIno} (!=${u1BeforeIno}), stage removed, current=versions/1.2.3; observed rc=${u1Reinstall.status}, marker=${JSON.stringify(u1MarkerText)}, ino=${u1AfterIno}, stageDir=${u1StageDir}, current=${u1CurrentLink}`,
      );
    }
    return { ok: true };
  },
}];

function runInstaller(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync('bash', args, { env, encoding: 'utf8' });
}
