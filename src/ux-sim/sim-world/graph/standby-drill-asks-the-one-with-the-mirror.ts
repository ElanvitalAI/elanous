// STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR — The standby drill and the readiness check ask the standby that really holds the mirror
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHqReadinessPolicy } from '../../../hq/standby-policy.js';
import { liveDrillIo, liveReadinessIo, readHqReady } from '../../../hq/standby-readiness-live.js';
import { runDrill, runReadinessTick } from '../../../hq/standby-readiness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FED_TWO_STANDBYS = [
  'hq:',
  '  authorityLocation: hq-host',
  '  standby:',
  '    cloud: cloud-sb',
  '    warm: warm-sb',
  '',
].join('\n');

const REMOTE_GREEN = 'agy✓ claude✓ codex✓|✓|promote --partial';

const makeSimOut = (peer: string): string => [
  `universe=${join(tmpdir(), 'hqsim-Ab12')}`,
  `lease holder ${peer}`,
  '3 msg post+readback rc=0 found=1',
  '4 checklist status 0.4.30 items=2 green=2',
  'mirror_age=3m',
  '',
].join('\n');

const createFakeReturnDb = (_peer: string, _universe: string, localDb: string): boolean => {
  const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
  const db = new Database(localDb);
  db.exec("CREATE TABLE msg_messages (body TEXT); INSERT INTO msg_messages (body) VALUES ('[HQ-SIM] ok');");
  db.close();
  return true;
};

const firstScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR',
    title: 'The standby drill and the readiness check ask the standby that really holds the mirror',
    async run(ctx) {
      const policy = loadHqReadinessPolicy();
      const now = new Date(2026, 11, 13 + (ctx.seed - 1) * 7, 5, 30, 0);
      const appliedSec = Math.floor(now.getTime() / 1000) - 3 * 60;
      const peerEnv = {};

      // Case 1 (C1 + C3): first standby does not answer, second holds the mirror
      const c1Root = join(ctx.universeRoot, `c1-s${ctx.seed}`);
      const c1Cfg = join(c1Root, 'cfg');
      const c1State = join(c1Root, 'state');
      const c1Ledger = join(c1Root, 'ledger');
      mkdirSync(c1Cfg, { recursive: true });
      mkdirSync(c1State, { recursive: true });
      mkdirSync(c1Ledger, { recursive: true });
      writeFileSync(join(c1Cfg, 'federation.yaml'), FED_TWO_STANDBYS);
      const simScript = join(c1Root, 'switch-sim.sh');
      writeFileSync(simScript, '#!/bin/bash\necho sim\n');

      const c1Promotes: string[] = [];
      const c1Ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (peer === 'cloud-sb') return { status: 255, stdout: '' };
        if (script.includes('.mirror-applied')) return { status: 0, stdout: `${appliedSec} 20261213-052700\n` };
        if (script.includes('KEEP=1 bash -s')) { c1Promotes.push(peer); return { status: 0, stdout: makeSimOut(peer) }; }
        if (script.includes('.backup')) return { status: 0, stdout: '' };
        return { status: 0, stdout: REMOTE_GREEN };
      };

      const peerSources = { env: peerEnv, configDir: c1Cfg, userConfigStandby: () => undefined };
      const readyIo = liveReadinessIo({ stateRoot: c1State, ledgerDir: c1Ledger }, policy, now, { dryRun: true, peerSources, ssh: c1Ssh });
      const tick = runReadinessTick(readyIo, policy, now);
      const readyRec = readHqReady(c1State);

      const drillIo = liveDrillIo({ stateRoot: c1State, ledgerDir: c1Ledger, simScript }, policy, {
        peerSources,
        ssh: c1Ssh,
        fetchReturnDb: createFakeReturnDb,
      });
      const drill1 = runDrill(drillIo, now);
      const drillLog1 = readFileSync(join(c1Ledger, 'DRILL.tsv'), 'utf8');

      if (c1Promotes.length !== 1 || c1Promotes[0] !== 'warm-sb') {
        return simWorldFailure('c1-promote-target', `expected promote on warm-sb only, got ${JSON.stringify(c1Promotes)}`);
      }
      if (drill1.result !== 'OK' || !drill1.row.includes('standby=warm-sb') || !drill1.row.includes('skipped=cloud-sb:no-answer')) {
        return simWorldFailure('c1-drill-row', `C1 drill row mismatch: ${drill1.row}`);
      }
      if (!tick.readiness.line.startsWith('대기 본부 warm-sb: ') || readyRec?.peer !== 'warm-sb' || !drillLog1.includes('standby=warm-sb')) {
        return simWorldFailure('c3-same-standby', `C3 mismatch: line=${tick.readiness.line} readyPeer=${readyRec?.peer} drill=${drill1.row}`);
      }

      // Case 2 (E1): first standby answers without an applied mirror, second holds the mirror
      const e1Root = join(ctx.universeRoot, `e1-s${ctx.seed}`);
      const e1Cfg = join(e1Root, 'cfg');
      const e1State = join(e1Root, 'state');
      const e1Ledger = join(e1Root, 'ledger');
      mkdirSync(e1Cfg, { recursive: true });
      mkdirSync(e1State, { recursive: true });
      mkdirSync(e1Ledger, { recursive: true });
      writeFileSync(join(e1Cfg, 'federation.yaml'), FED_TWO_STANDBYS);
      const e1Promotes: string[] = [];
      const e1Ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (peer === 'cloud-sb') return { status: 0, stdout: '__NO_MIRROR__\n' };
        if (script.includes('.mirror-applied')) return { status: 0, stdout: `${appliedSec} 20261213-052700\n` };
        if (script.includes('KEEP=1 bash -s')) { e1Promotes.push(peer); return { status: 0, stdout: makeSimOut(peer) }; }
        if (script.includes('.backup')) return { status: 0, stdout: '' };
        return { status: 0, stdout: REMOTE_GREEN };
      };
      const e1Drill = runDrill(liveDrillIo({ stateRoot: e1State, ledgerDir: e1Ledger, simScript }, policy, {
        peerSources: { env: peerEnv, configDir: e1Cfg, userConfigStandby: () => undefined },
        ssh: e1Ssh,
        fetchReturnDb: createFakeReturnDb,
      }), now);
      if (e1Promotes.length !== 1 || e1Promotes[0] !== 'warm-sb' || !e1Drill.row.includes('skipped=cloud-sb:no-mirror')) {
        return simWorldFailure('e1-no-mirror-skip', `E1 mismatch: promotes=${JSON.stringify(e1Promotes)} row=${e1Drill.row}`);
      }

      // Case 3 (C2): no usable standby -> FAIL and says why for each
      const c2Root = join(ctx.universeRoot, `c2-s${ctx.seed}`);
      const c2Cfg = join(c2Root, 'cfg');
      const c2State = join(c2Root, 'state');
      const c2Ledger = join(c2Root, 'ledger');
      mkdirSync(c2Cfg, { recursive: true });
      mkdirSync(c2State, { recursive: true });
      mkdirSync(c2Ledger, { recursive: true });
      writeFileSync(join(c2Cfg, 'federation.yaml'), FED_TWO_STANDBYS);
      let c2Promotes = 0;
      const c2Ssh = (peer: string, script: string): { status: number | null; stdout: string } => {
        if (script.includes('KEEP=1 bash -s')) c2Promotes++;
        if (peer === 'cloud-sb') return { status: 255, stdout: '' };
        return { status: 0, stdout: '__NO_MIRROR__\n' };
      };
      const c2DrillIo = liveDrillIo({ stateRoot: c2State, ledgerDir: c2Ledger, simScript }, policy, {
        peerSources: { env: peerEnv, configDir: c2Cfg, userConfigStandby: () => undefined },
        ssh: c2Ssh,
      });
      const c2Drill = runDrill({ ...c2DrillIo, mail: () => {} }, now);
      if (c2Promotes !== 0 || c2Drill.result !== 'FAIL' || !c2Drill.row.includes('\tFAIL\t0\t0\tno_usable_standby candidates=cloud-sb:no-answer,warm-sb:no-mirror')) {
        return simWorldFailure('c2-no-usable-standby', `C2 mismatch: promotes=${c2Promotes} row=${c2Drill.row}`);
      }

      ctx.recorder.event('standby-drill:mirror-select', {
        seed: ctx.seed,
        c1Row: drill1.row,
        c3Line: tick.readiness.line,
        e1Row: e1Drill.row,
        c2Row: c2Drill.row,
      });
      return { ok: true };
    },
  },
];

// Standby selection is driven through the live IO constructors; SSH and return transport are fake devices.
import { Database } from 'bun:sqlite';
import { pathToFileURL } from 'node:url';

const secondScenarios: readonly SimWorldScenario[] = [{
  id: 'STANDBY-DRILL-ASKS-THE-ONE-WITH-THE-MIRROR',
  title: 'Standby readiness and drill select the mirror holder',
  async run(ctx) {
    const root = join(ctx.universeRoot, `standby-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'federation.yaml'), 'hq:\n  authorityLocation: primary\n  standby:\n    cloud: first\n    warm: second\n');
    const peerSources = { env: {}, configDir: root, userConfigStandby: () => undefined };
    const policy = loadHqReadinessPolicy();
    const now = new Date('2026-12-26T12:00:00Z');
    let mode: 'unreachable' | 'missing' | 'none' | 'first-online' = 'unreachable';
    const remote = (host: string, script: string, _options: { input?: string; timeoutMs: number }) => {
      if (host === 'first' && mode !== 'first-online') return mode === 'missing' ? { status: 0, stdout: '__NO_MIRROR__' } : { status: 255, stdout: '' };
      if (mode === 'none') return { status: 0, stdout: '__NO_MIRROR__' };
      if (script.includes('KEEP=1 bash -s') || script.includes('.backup') || script.includes('hq lease release')) {
        const result = spawnSync('ssh', [host, script], { input: _options.input, encoding: 'utf8', timeout: _options.timeoutMs });
        return { status: result.status, stdout: result.stdout ?? '' };
      }
      return { status: 0, stdout: script.includes('.mirror-applied') ? '1798286400 applied\n' : 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
    };
    const paths = { stateRoot: root, ledgerDir: root, simScript: join(root, 'sim.sh') };
    const readyIo = liveReadinessIo(paths, policy, now, { peerSources, ssh: remote });
    const ready = runReadinessTick({ ...readyIo, mail: () => {}, raiseIncident: () => 'none', resolveIncident: () => 'none' }, policy, now);
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
    const log = join(root, 'transport.log');
    const input = join(root, 'sent-script');
    const fixture = join(root, 'return-fixture.db');
    const db = new Database(fixture);
    db.exec("CREATE TABLE msg_messages (body TEXT); INSERT INTO msg_messages VALUES ('[HQ-SIM] from standby');");
    db.close();
    writeFileSync(paths.simScript, '# simulated remote switch script\n');
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nprintf 'ssh %s\\n' "$*" >> ${quoted(log)}\ncase "$*" in\n  *'KEEP=1 bash -s'*) /bin/cat > ${quoted(input)}; printf '%s\\n' 'universe=/tmp/hqsim-abc' '2 lease holder second' '3 msg post+readback rc=0 found=1' '4 checklist status 0.4.3 items=2 green=2' 'mirror_age=3m';;\n  *) exit 0;;\nesac\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'rsync'), `#!/bin/sh\nprintf 'rsync %s\\n' "$*" >> ${quoted(log)}\n[ "$2" = 'second:/tmp/hqsim-abc/return.db' ] || exit 1\n/bin/cp ${quoted(fixture)} "$3"\n`, { mode: 0o755 });
    mode = 'first-online'; // Another observation would now prefer first, but the minute's selection is shared.
    const io = liveDrillIo(paths, policy, { peerSources, ssh: remote, now: new Date(now.getTime() + 59_000) });
    const priorPath = process.env.PATH;
    let drill: ReturnType<typeof runDrill>;
    try {
      process.env.PATH = `${bin}:${priorPath ?? ''}`;
      drill = runDrill({ ...io, mail: () => {} }, now);
    } finally {
      if (priorPath === undefined) delete process.env.PATH; else process.env.PATH = priorPath;
    }
    const calls = readFileSync(log, 'utf8');
    const sent = readFileSync(input, 'utf8');
    if (io.peer !== 'second' || drill.result !== 'OK' || !drill.row.includes('candidates=first=unreachable,second=mirror-applied') ||
        !calls.includes('second KEEP=1 bash -s') || !calls.includes('rsync -a second:/tmp/hqsim-abc/return.db ') ||
        !calls.includes('hq lease release --expected-holder') || sent !== '# simulated remote switch script\n' || drill.returnRows !== 1) {
      return simWorldFailure('C1', `drill ${drill.row}; calls ${calls}; sent ${sent}`);
    }
    if (!ready.readiness.line.includes('대기 본부 second:') || !drill.row.includes('standby=second')) return simWorldFailure('C3', `readiness ${ready.readiness.line}; drill ${drill.row}`);
    mode = 'none';
    const lostIo = liveDrillIo(paths, policy, { peerSources, ssh: remote, now });
    const lost = runDrill({ ...lostIo, get selectionDetail() { return lostIo.selectionDetail; }, mail: () => {} }, now);
    if (lost.result !== 'FAIL' || !lost.row.includes('standby=second') || !lost.row.includes('recheck:second=no-applied-mirror')) return simWorldFailure('C3-lost-mirror', lost.row);
    const nextMinute = new Date(now.getTime() + 60_000);
    const failedIo = liveDrillIo(paths, policy, { peerSources, ssh: remote, now: nextMinute });
    const failed = runDrill({ ...failedIo, mail: () => {} }, nextMinute);
    if (failed.result !== 'FAIL' || !failed.row.includes('candidates=first=unreachable,second=no-applied-mirror')) return simWorldFailure('C2', failed.row);
    mode = 'missing';
    const missingIo = liveDrillIo(paths, policy, { peerSources, ssh: remote, now: new Date(now.getTime() + 120_000) });
    if (missingIo.peer !== 'second' || missingIo.selectionDetail !== 'first=no-applied-mirror,second=mirror-applied') return simWorldFailure('E1', String(missingIo.selectionDetail));
    const brokenRoot = join(root, 'broken');
    const selectionDir = join(brokenRoot, 'hq-standby', 'selection-minutes');
    mkdirSync(selectionDir, { recursive: true });
    writeFileSync(join(selectionDir, `${Math.floor(now.getTime() / 60_000)}.json`), '{broken');
    const bad = liveDrillIo({ ...paths, stateRoot: brokenRoot }, policy, { peerSources, ssh: remote, now });
    if (bad.peer !== null || bad.selectionDetail !== 'selection=unreadable-record') return simWorldFailure('C3-unreadable', String(bad.selectionDetail));
    const throwingRemote = (host: string, script: string, options: { input?: string; timeoutMs: number }) => {
      if (host === 'first') throw Error('fake network timeout');
      return remote(host, script, options);
    };
    const afterTimeout = liveDrillIo({ ...paths, stateRoot: join(root, 'timeout') }, policy, { peerSources, ssh: throwingRemote, now });
    if (afterTimeout.peer !== 'second' || afterTimeout.selectionDetail !== 'first=unreachable,second=mirror-applied') return simWorldFailure('C1-timeout', String(afterTimeout.selectionDetail));
      // Two real processes observe different usable candidates concurrently in a fresh universe.
      const raceRoot = join(root, 'race');
      mkdirSync(raceRoot, { recursive: true });
      const liveUrl = pathToFileURL(join(import.meta.dir, '../../../hq/standby-readiness-live.ts')).href;
      const coreUrl = pathToFileURL(join(import.meta.dir, '../../../hq/standby-readiness.ts')).href;
      const policyUrl = pathToFileURL(join(import.meta.dir, '../../../hq/standby-policy.ts')).href;
      const worker = `
        import { existsSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { liveDrillIo, liveReadinessIo } from ${JSON.stringify(liveUrl)};
        import { runDrill, runReadinessTick } from ${JSON.stringify(coreUrl)};
        import { loadHqReadinessPolicy } from ${JSON.stringify(policyUrl)};
        const [root, peer] = process.argv.slice(1);
        const now = new Date('2026-12-26T12:00:00Z');
        const paths = { stateRoot: root, ledgerDir: root, simScript: join(root, 'no-script') };
        const remote = () => {
          writeFileSync(join(root, peer), 'ready');
          const end = Date.now() + 5000;
          while (!existsSync(join(root, peer === 'first' ? 'second' : 'first-done'))) {
            if (Date.now() > end) throw Error('barrier timeout');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
          }
          return { status: 0, stdout: '1798286400 applied' };
        };
        const policy = loadHqReadinessPolicy();
        if (peer === 'first') {
          const io = liveReadinessIo(paths, policy, now, { peer, ssh: remote });
          const safe = { ...io, mail: () => {}, raiseIncident: () => 'none', resolveIncident: () => 'none' };
          console.log(JSON.stringify({peer: io.peer, line: runReadinessTick(safe, policy, now).readiness.line}));
          writeFileSync(join(root, 'first-done'), 'done');
        } else {
          const io = liveDrillIo(paths, policy, { peer, ssh: remote, now });
          console.log(JSON.stringify({peer: io.peer, line: runDrill({ ...io, mail: () => {} }, now).row}));
        }`;
      const children = ['first', 'second'].map(peer => Bun.spawn([process.execPath, '-e', worker, raceRoot, peer], { stdout: 'pipe', stderr: 'pipe' }));
      const results = await Promise.all(children.map(async child => ({ code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() })));
      if (results.some(r => r.code !== 0)) return simWorldFailure('C3-race-process', JSON.stringify(results));
      const racingReady = JSON.parse(results[0]!.out) as { peer: string; line: string };
      const racingDrill = JSON.parse(results[1]!.out) as { peer: string; line: string };
      if (!['first', 'second'].includes(racingReady.peer) || racingReady.peer !== racingDrill.peer ||
          !racingReady.line.includes(`대기 본부 ${racingReady.peer}:`) || !racingDrill.line.includes(`standby=${racingReady.peer}`)) {
        return simWorldFailure('C3-race', JSON.stringify(results));
      }
      ctx.recorder.event('standby-mirror', { seed: ctx.seed, selected: io.peer, failed: failed.row });
      return { ok: true };
    },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...firstScenarios[0]!,
  async run(ctx) {
    const first = await firstScenarios[0]!.run(ctx);
    if (!first.ok) return first;
    return secondScenarios[0]!.run(ctx);
  },
}];
