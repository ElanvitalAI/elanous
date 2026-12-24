// RAIL-ACTOR-LEDGER — kit/stage-ledger/rail unit facts (on the shared stage-ledger kit). Expectations are literals (rule 11): the row shapes, the refusal text
// fragments and the KPI numbers are written out, never rebuilt from the kit's own helpers.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadLiaisonMap } from '../liaison/index.js';
import { readStage, stageLedgerPath } from './index.js';
import { railServicePark, railServiceSnapshot } from '../../cli/rail-park-service-cli.js';
import { liveRailDoor } from './rail-live.js';
import { closeRequest, lastInstall, lastInstallLine, loadRailPolicy, openRequest, parseRailPolicy, projectRail, readRailRows, reconcileDeadRailRequests, resolveActor, railKpis, throughDoor, type RailIo } from './rail.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'stage-ledger-')); dirs.push(d); return d; };
const rail = () => { const r = loadRailPolicy(); if (!r.policy) throw new Error(r.errors.join(' · ')); return r.policy; };
const T = (min: number): Date => new Date(Date.parse('2026-11-30T17:00:00Z') + min * 60_000);

test('the real rail.yaml parses: owner RELEASE-ROCKET · seven kinds · actor env order · incident prefix', () => {
  const p = rail();
  expect(p.stage).toBe('rail');
  expect(p.owner).toBe('RELEASE-ROCKET');
  expect(p.kinds).toEqual(['rail', 'install', 'self-update', 'rollback', 'catch-up', 'auto', 'update-all']);
  expect(p.actorEnv).toEqual(['ELANOUS_ACTOR', 'ELANOUS_TRACK', 'ELANOUS_SEAT']);
  expect(p.terminalHuman).toBe(true);
  expect(p.incident).toEqual({ keyPrefix: 'rail-actor-missing', severity: 'P1' });
  expect(p.kpis.map(k => k.name)).toEqual(['installs_24h', 'rollbacks_24h', 'actorless_refusals_24h', 'rail_failures_24h', 'minutes_since_last_rail']);
});

test('rail.yaml owner and subscribers match the liaison-map event rail-actor-missing (one owner · one subscriber list)', () => {
  const ev = loadLiaisonMap()!.events.find(event => event.kind === 'rail-actor-missing')!;
  expect(ev.owner).toBe('RELEASE-ROCKET');
  expect(ev.subscribers).toEqual(['OP']);
  expect(ev.match.test('rail-actor-missing:host-a:rollback')).toBe(true);
  expect(rail().subscribers).toEqual(['OP']);
});

test('a broken rail YAML is refused with the field named (shared head ⊕ rail rules)', () => {
  const head = { boot: rail().doc.boot, version: 1, stage: 'rail', owner: 'RELEASE-ROCKET', door: 'RELEASE-ROCKET', paths: [{ id: 'rail', match: { kind: 'rail' } }, { id: 'other' }], actor: { env: ['ELANOUS_ACTOR'] }, incident: { key_prefix: 'rail-x' } };
  expect(parseRailPolicy({ ...head, boot: {} }).policy).toBeNull();
  expect(parseRailPolicy({ ...head, door: 'OP' }).errors).toEqual(['door: OP must be the owner RELEASE-ROCKET (one stage · one door · one owner)']);
  expect(parseRailPolicy({ ...head, install_kinds: ['nope'] }).errors).toEqual(['install_kinds: nope is not a path']);
  expect(parseRailPolicy({ ...head, actor: {} }).errors).toEqual(['actor.env: the env names that carry the actor']);
});

test('actor: first env name wins · a terminal person is human:<user> · a script with nothing is null · free text is refused', () => {
  const p = rail();
  expect(resolveActor(p, { ELANOUS_TRACK: 'OP', ELANOUS_ACTOR: 'RAIL-CANARY' }, { tty: false, user: 'joosung' })).toEqual({ actor: 'RAIL-CANARY', basis: 'env:ELANOUS_ACTOR' });
  expect(resolveActor(p, { ELANOUS_TRACK: 'OP' }, { tty: false, user: 'joosung' })).toEqual({ actor: 'OP', basis: 'env:ELANOUS_TRACK' });
  expect(resolveActor(p, {}, { tty: true, user: 'joosung' })).toEqual({ actor: 'human:joosung', basis: 'terminal' });
  expect(resolveActor(p, {}, { tty: false, user: 'joosung' })).toBe(null);
  expect(resolveActor(p, { ELANOUS_ACTOR: 'rm -rf /' }, { tty: true, user: 'joosung' })).toBe(null);
});

test('actor: a terminal person whose account name is not plain ASCII still opens the door, and the name is not written (WIN-UPDATE-TERMINAL-ANY-NAME)', () => {
  const p = rail();
  for (const user of ['홍길동', 'John Smith', '3d-room', '山田 太郎']) {
    const actor = resolveActor(p, {}, { tty: true, user });
    expect(actor?.actor).toBe(user === '3d-room' ? 'human:3d-room' : 'human:terminal');
    expect(resolveActor(p, {}, { tty: false, user })).toBe(null);
  }
  expect(resolveActor(p, {}, { tty: true, user: null })).toBe(null);
});

test('no actor → one refused row ⊕ one incident to RELEASE-ROCKET · the work never runs', async () => {
  const root = tmp(); const incidents: Array<{ key: string; owner: string; severity: string }> = [];
  const io: RailIo = { stateRoot: root, policy: rail(), host: 'host-a', incident: i => { incidents.push({ key: i.key, owner: i.owner, severity: i.severity }); } };
  let ran = 0;
  const r = await throughDoor(io, { kind: 'rollback', door: 'eln self-update --rollback', actor: null }, async () => { ran++; return { value: 0, rc: 0 }; }, () => T(29));
  expect(r.refused).toBe(true);
  expect(ran).toBe(0);
  expect(incidents).toEqual([{ key: 'rail-actor-missing:host-a:rollback', owner: 'RELEASE-ROCKET', severity: 'P1' }]);
  const rows = readRailRows(root);
  expect(rows.map(x => [x.phase, x.path, x.actor, x.outcome, x.subject])).toEqual([['request', 'rollback', 'NO-ACTOR', 'refused', 'host-a']]);
  expect(readStage(root, 'rail').length).toBe(1);
  expect(projectRail(rows).last!.actor).toBe(null);
});

test('a pre-ledger --auto service (no env actor · no terminal) runs as its fallback actor AUTO-UPDATE · without a fallback it is refused', async () => {
  const root = tmp(); const incidents: string[] = []; let ran = 0;
  const seams = { stateRoot: root, host: 'host-b', env: {}, terminal: { tty: false, user: 'launchd' }, incident: (i: { key: string }) => { incidents.push(i.key); } };
  const ok = await liveRailDoor({ kind: 'auto', door: 'self-update --auto', target: null, fallbackActor: 'AUTO-UPDATE' }, async () => { ran++; return { value: 'v', rc: 0 }; }, seams);
  expect(ok.refused).toBe(false);
  const withEnv = await liveRailDoor({ kind: 'auto', door: 'self-update --auto', target: null, fallbackActor: 'AUTO-UPDATE' }, async () => { ran++; return { value: 'v', rc: 0 }; }, { ...seams, env: { ELANOUS_TRACK: 'REL' } });
  expect(withEnv.refused).toBe(false);
  const no = await liveRailDoor({ kind: 'self-update', door: 'self-update', target: null }, async () => { ran++; return { value: 'v', rc: 0 }; }, seams);
  expect(no.refused).toBe(true);
  expect(ran).toBe(2);
  expect(incidents).toEqual(['rail-actor-missing:host-b:self-update']);
  expect(readRailRows(root).filter(x => x.phase === 'request').map(x => [x.path, x.actor])).toEqual([['auto', 'AUTO-UPDATE'], ['auto', 'REL'], ['self-update', 'NO-ACTOR']]);
});

test('request → result: projection joins them · KPIs from the YAML · last install line names the actor', async () => {
  const root = tmp();
  const io: RailIo = { stateRoot: root, policy: rail(), host: 'host-a' };
  await throughDoor(io, { kind: 'rail', door: 'eln rail run', actor: { actor: 'cron:rail-regular-2h', basis: 'env:ELANOUS_ACTOR' }, why: '정규 2시간 레일' }, async () => ({ value: 78, rc: 78 }), () => T(0));
  await throughDoor(io, { kind: 'install', door: 'eln self-update --dev', actor: { actor: 'REL', basis: 'env:ELANOUS_TRACK' }, target: 'a5472aaaaaaa' }, async () => ({ value: 0, rc: 0, target: 'versions/0.4.1-dev.a5472aaaaaaa' }), () => T(10));
  await throughDoor(io, { kind: 'rollback', door: 'eln self-update --rollback', actor: { actor: 'RAIL-CANARY', basis: 'env:ELANOUS_ACTOR' }, why: 'seat-panes regressed' }, async () => ({ value: 0, rc: 0, target: 'versions/0.4.1-dev.cdcf0f8a830b' }), () => T(29));
  const proj = projectRail(readRailRows(root));
  expect(proj.entries.map(e => [e.kind, e.actor, e.rc, e.outcome])).toEqual([['rail', 'cron:rail-regular-2h', 78, 'failed'], ['install', 'REL', 0, 'ok'], ['rollback', 'RAIL-CANARY', 0, 'ok']]);
  expect(proj.lastByKind.rail!.rc).toBe(78);
  // 출처: 내부 문서 `CONDUCTOR` (STAGE-LEDGER-1TO1 · graphs/policies/stage-ledger/rail.yaml kpis) — 1 ok install · 1 rollback · 0 refusals · 1 failed rail (rc 78) · last rail 60 min before T(60)
  expect(railKpis(rail(), proj, T(60))).toEqual({ installs_24h: 1, rollbacks_24h: 1, actorless_refusals_24h: 0, rail_failures_24h: 1, minutes_since_last_rail: 60 });
  const li = lastInstall(rail(), proj)!;
  expect(lastInstallLine({ at: li.requestedAt, host: li.host, kind: li.kind, outcome: li.outcome, actor: li.actor, target: li.target }))
    .toBe('마지막 설치 11-30 17:29Z host-a rollback ok · 행위자 RAIL-CANARY · cdcf0f8a830b');
});

test('a request with no result stays open · an unknown kind is refused without a row', () => {
  const root = tmp();
  const io: RailIo = { stateRoot: root, policy: rail(), host: 'host-b' };
  const a = openRequest(io, { kind: 'install', door: 'x', actor: { actor: 'OP', basis: 'env:ELANOUS_TRACK' } }, T(1));
  expect(a.ok).toBe(true);
  expect(projectRail(readRailRows(root)).last!.outcome).toBe('open');
  if (a.ok) closeRequest(io, { id: a.id, kind: 'install', door: 'x', actor: 'OP' }, { rc: 1 }, T(2));
  expect(projectRail(readRailRows(root), { host: 'host-b' }).last!.outcome).toBe('failed');
  expect(projectRail(readRailRows(root), { host: 'host-a' }).entries.length).toBe(0);
  const b = openRequest(io, { kind: 'deploy', door: 'x', actor: { actor: 'OP', basis: 'x' } }, T(3));
  expect(b.ok).toBe(false);
  expect(readRailRows(root).length).toBe(2);
});

test('a restarted rail cannot park the same work under another service', () => {
  const stateRoot = tmp();
  const work = { work: 'mission-a', version: 'before-install', epoch: '4', checkpoint: 'saved-checkpoint' };
  expect(railServicePark({ ...work, service: 'worker-a' }, { stateRoot, out: () => {} })).toBe(0);
  expect(railServicePark({ ...work, service: 'worker-b' }, { stateRoot, out: () => {}, err: () => {} })).toBe(2);
});

test('the snapshot recovers existing service rows without a lock database', () => {
  const stateRoot = tmp();
  const serviceDir = join(stateRoot, 'rail-park', 'legacy-worker');
  mkdirSync(serviceDir, { recursive: true });
  const legacy = {
    schema: 'rail-park@1', service: 'legacy-worker', workId: 'legacy-mission', startedVersion: 'older-build',
    epoch: 4, checkpointRef: 'older-checkpoint', state: 'parked', receipt: null,
  };
  writeFileSync(join(serviceDir, 'legacy-mission.json'), JSON.stringify(legacy));
  const result: string[] = [];
  expect(railServiceSnapshot({ stateRoot, out: line => result.push(line) })).toBe(0);
  expect(result.map(line => JSON.parse(line))).toEqual([{ ok: true, work: [legacy] }]);
});

test('RAIL-DEAD-REQUEST-END-ROW: dead pid gets one lost result row · running, other-host, and reused-pid stay open', async () => {
  const root = tmp();
  const policy = rail();
  const host = 'local-host';

  // Spawn two real child processes and open their requests while both are alive.
  const termProc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const termReq = openRequest({ stateRoot: root, policy, host, pid: termProc.pid }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(1));
  expect(termReq.ok).toBe(true);

  const killProc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const killReq = openRequest({ stateRoot: root, policy, host, pid: killProc.pid }, { kind: 'update-all', door: 'els update-all', actor: { actor: 'OP', basis: 'test' } }, T(2));
  expect(killReq.ok).toBe(true);

  // A running process (current test process) and a request from another host stay open.
  const runningReq = openRequest({ stateRoot: root, policy, host, pid: process.pid }, { kind: 'rail', door: 'rail run', actor: { actor: 'OP', basis: 'test' } }, T(3));
  expect(runningReq.ok).toBe(true);
  const otherHostReq = openRequest({ stateRoot: root, policy, host: 'other-host', pid: 999_999_991, isPidAlive: () => false }, { kind: 'rail', door: 'rail run', actor: { actor: 'OP', basis: 'test' } }, T(4));
  expect(otherHostReq.ok).toBe(true);

  // Terminate the two install processes with SIGTERM and SIGKILL.
  termProc.kill('SIGTERM');
  killProc.kill('SIGKILL');
  await Promise.all([termProc.exited, killProc.exited]);

  // Reconcile twice: SIGTERM and SIGKILL requests each get exactly one lost result row.
  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(5) })).toBe(2);
  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(6) })).toBe(0);

  const rows = readRailRows(root);
  const resultRowsFor = (id: string) => rows.filter(r => r.id === id && r.phase === 'result');
  if (termReq.ok) {
    expect(resultRowsFor(termReq.id).map(r => r.outcome)).toEqual(['lost']);
  }
  if (killReq.ok) {
    expect(resultRowsFor(killReq.id).map(r => r.outcome)).toEqual(['lost']);
  }
  if (runningReq.ok) {
    expect(resultRowsFor(runningReq.id)).toEqual([]);
  }
  if (otherHostReq.ok) {
    expect(resultRowsFor(otherHostReq.id)).toEqual([]);
  }

  // A reused pid (isPidAlive returns true) is not closed.
  const reusedReq = openRequest({ stateRoot: root, policy, host, pid: 424242, isPidAlive: () => true }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(7));
  expect(reusedReq.ok).toBe(true);
  expect(reconcileDeadRailRequests(root, { policy, localHost: host, isPidAlive: pid => pid === 424242 || pid === process.pid, now: T(8) })).toBe(0);
  if (reusedReq.ok) {
    expect(resultRowsFor(reusedReq.id)).toEqual([]);
  }
});

test('RAIL-DEAD-REQUEST-END-ROW: concurrent reconcile processes write exactly one lost result row', async () => {
  const root = tmp();
  const policy = rail();
  const host = 'local-host';

  const deadProc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const req = openRequest({ stateRoot: root, policy, host, pid: deadProc.pid }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(1));
  expect(req.ok).toBe(true);
  deadProc.kill('SIGTERM');
  await deadProc.exited;

  const ready1 = join(root, 'ready-1');
  const ready2 = join(root, 'ready-2');
  const go = join(root, 'go');
  const railMod = join(import.meta.dir, 'rail.ts');
  const workerScript = `
    import { existsSync, writeFileSync } from 'node:fs';
    import { reconcileDeadRailRequests } from ${JSON.stringify(railMod)};
    const [root, host, readyFile, goFile] = process.argv.slice(1);
    writeFileSync(readyFile, '1');
    const deadline = Date.now() + 5000;
    while (!existsSync(goFile) && Date.now() < deadline) {}
    reconcileDeadRailRequests(root, { localHost: host });
  `;

  const w1 = Bun.spawn(['bun', '-e', workerScript, root, host, ready1, go], { stdout: 'ignore', stderr: 'pipe' });
  const w2 = Bun.spawn(['bun', '-e', workerScript, root, host, ready2, go], { stdout: 'ignore', stderr: 'pipe' });
  const deadline = Date.now() + 5000;
  while ((!existsSync(ready1) || !existsSync(ready2)) && Date.now() < deadline) {
    await Bun.sleep(5);
  }
  writeFileSync(go, '1');

  const [rc1, rc2] = await Promise.all([w1.exited, w2.exited]);
  expect(rc1).toBe(0);
  expect(rc2).toBe(0);

  const rows = readRailRows(root);
  if (req.ok) {
    expect(rows.filter(r => r.id === req.id && r.phase === 'result').map(r => r.outcome)).toEqual(['lost']);
  }
});

test('RAIL-DEAD-REQUEST-END-ROW: open request pushed past 5000 rows still gets lost result row on reconcile', async () => {
  const root = tmp();
  const policy = rail();
  const host = 'local-host';

  const oldProc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const oldReq = openRequest({ stateRoot: root, policy, host, pid: oldProc.pid }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(1));
  expect(oldReq.ok).toBe(true);

  // Push oldReq beyond the 5000-row tail window with 5050 closed rows.
  const fillerLines: string[] = [];
  for (let i = 0; i < 5050; i++) {
    fillerLines.push(JSON.stringify({
      schema: 'stage-ledger/1',
      stage: 'rail',
      id: `rail-filler-${i}`,
      phase: 'result',
      at: T(2).toISOString(),
      actor: 'OP',
      reason: 'rc=0',
      path: 'install',
      subject: host,
      outcome: 'done',
      meta: { kind: 'install', host, door: 'eln self-update', rc: 0 },
    }));
  }
  writeFileSync(stageLedgerPath(root, 'rail'), `${fillerLines.join('\n')}\n`, { flag: 'a' });

  oldProc.kill('SIGKILL');
  await oldProc.exited;

  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(10) })).toBe(1);
  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(11) })).toBe(0);

  const rows = readRailRows(root);
  if (oldReq.ok) {
    expect(rows.filter(r => r.id === oldReq.id && r.phase === 'result').map(r => r.outcome)).toEqual(['lost']);
  }
});

test('RAIL-DEAD-REQUEST-END-ROW: open request rotated past AUDIT_KEEP generations still gets lost result row', async () => {
  const root = tmp();
  const policy = rail();
  const host = 'local-host';

  const oldProc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const oldReq = openRequest({ stateRoot: root, policy, host, pid: oldProc.pid }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(1));
  expect(oldReq.ok).toBe(true);

  // Simulate rotation past AUDIT_KEEP (5) generations: overwrite base and .1..5 with filler rows so the original request row is gone from all retained files.
  const base = stageLedgerPath(root, 'rail');
  const filler = `${JSON.stringify({
    schema: 'stage-ledger/1', stage: 'rail', id: 'rail-rotated-filler', phase: 'result',
    at: T(2).toISOString(), actor: 'OP', reason: 'rc=0', path: 'install', subject: host, outcome: 'done',
    meta: { kind: 'install', host, door: 'eln self-update', rc: 0 },
  })}\n`;
  writeFileSync(base, filler);
  for (let i = 1; i <= 5; i++) writeFileSync(`${base}.${i}`, filler);

  oldProc.kill('SIGKILL');
  await oldProc.exited;

  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(10) })).toBe(1);
  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(11) })).toBe(0);

  const rows = readRailRows(root);
  if (oldReq.ok) {
    expect(rows.filter(r => r.id === oldReq.id && r.phase === 'result').map(r => r.outcome)).toEqual(['lost']);
  }
});

test('RAIL-DEAD-REQUEST-END-ROW: interrupted claim before result is recovered', async () => {
  const root = tmp();
  const policy = rail();
  const host = 'local-host';
  const proc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const req = openRequest({ stateRoot: root, policy, host, pid: proc.pid }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(1));
  expect(req.ok).toBe(true);
  if (!req.ok) throw new Error('request refused');
  proc.kill('SIGKILL');
  await proc.exited;
  const claims = join(dirname(stageLedgerPath(root, 'rail')), 'rail-claims');
  mkdirSync(claims, { recursive: true });
  writeFileSync(join(claims, `${encodeURIComponent(req.id)}.claim`), String(proc.pid));
  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(10) })).toBe(1);
  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(11) })).toBe(0);
  expect(readRailRows(root).filter(r => r.id === req.id && r.phase === 'result').map(r => r.outcome)).toEqual(['lost']);
});

test('RAIL-DEAD-REQUEST-END-ROW: empty lock left by SIGKILL after openSync wx recovers and reconciles', async () => {
  const root = tmp();
  const policy = rail();
  const host = 'local-host';

  const deadProc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const req = openRequest({ stateRoot: root, policy, host, pid: deadProc.pid }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(1));
  expect(req.ok).toBe(true);
  deadProc.kill('SIGKILL');
  await deadProc.exited;

  const lockPath = join(dirname(stageLedgerPath(root, 'rail')), 'rail-reconcile.lock');
  const crashLockProc = Bun.spawn(['bun', '-e', `
    import { openSync } from 'node:fs';
    openSync(process.argv[1], 'wx');
    process.kill(process.pid, 'SIGKILL');
  `, lockPath], { stdout: 'ignore', stderr: 'ignore' });
  await crashLockProc.exited;
  expect(existsSync(lockPath)).toBe(true);

  expect(reconcileDeadRailRequests(root, { policy, localHost: host, now: T(10) })).toBe(1);
  const rows = readRailRows(root);
  if (req.ok) {
    expect(rows.filter(r => r.id === req.id && r.phase === 'result').map(r => r.outcome)).toEqual(['lost']);
  }
});

test('RAIL-DEAD-REQUEST-END-ROW: concurrent reconcile with stale dead-pid lock writes exactly one lost row', async () => {
  const root = tmp();
  const policy = rail();
  const host = 'local-host';

  const deadProc = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  const req = openRequest({ stateRoot: root, policy, host, pid: deadProc.pid }, { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'test' } }, T(1));
  expect(req.ok).toBe(true);
  deadProc.kill('SIGKILL');
  await deadProc.exited;

  const lockPath = join(dirname(stageLedgerPath(root, 'rail')), 'rail-reconcile.lock');
  writeFileSync(lockPath, String(deadProc.pid));

  const ready1 = join(root, 'stale-ready-1');
  const ready2 = join(root, 'stale-ready-2');
  const go = join(root, 'stale-go');
  const railMod = join(dirname(fileURLToPath(import.meta.url)), 'rail.ts');
  const workerScript = `
    import { existsSync, writeFileSync } from 'node:fs';
    import { reconcileDeadRailRequests } from ${JSON.stringify(railMod)};
    const [stateRoot, localHost, readyFile, goFile] = process.argv.slice(1);
    writeFileSync(readyFile, '1');
    const deadline = Date.now() + 5000;
    while (!existsSync(goFile) && Date.now() < deadline) {}
    reconcileDeadRailRequests(stateRoot, { localHost });
  `;

  const w1 = Bun.spawn(['bun', '-e', workerScript, root, host, ready1, go], { stdout: 'ignore', stderr: 'pipe' });
  const w2 = Bun.spawn(['bun', '-e', workerScript, root, host, ready2, go], { stdout: 'ignore', stderr: 'pipe' });
  const deadline = Date.now() + 5000;
  while ((!existsSync(ready1) || !existsSync(ready2)) && Date.now() < deadline) {
    await Bun.sleep(5);
  }
  writeFileSync(go, '1');
  const [rc1, rc2] = await Promise.all([w1.exited, w2.exited]);
  expect(rc1).toBe(0);
  expect(rc2).toBe(0);

  const rows = readRailRows(root);
  if (req.ok) {
    expect(rows.filter(r => r.id === req.id && r.phase === 'result').map(r => r.outcome)).toEqual(['lost']);
  }
});
