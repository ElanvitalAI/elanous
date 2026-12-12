// RAIL-ACTOR-LEDGER — kit/stage-ledger/rail unit facts (on the shared stage-ledger kit). Expectations are literals (rule 11): the row shapes, the refusal text
// fragments and the KPI numbers are written out, never rebuilt from the kit's own helpers.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readStage } from './index.js';
import { railServicePark, railServiceSnapshot } from '../../cli/rail-park-service-cli.js';
import { liveRailDoor } from './rail-live.js';
import { closeRequest, lastInstall, lastInstallLine, loadRailPolicy, openRequest, parseRailPolicy, projectRail, readRailRows, resolveActor, railKpis, throughDoor, type RailIo } from './rail.js';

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
  const map = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/liaison-map.yaml'), 'utf8')) as { events: Record<string, { match: string; owner: string; subscribers: string[] }> };
  const ev = map.events['rail-actor-missing']!;
  expect(ev.owner).toBe('RELEASE-ROCKET');
  expect(ev.subscribers).toEqual(['RAIL-CANARY', 'OP']);
  expect(new RegExp(ev.match).test('rail-actor-missing:host-a:rollback')).toBe(true);
  expect(rail().subscribers).toEqual(['RAIL-CANARY', 'OP']);
});

test('a broken rail YAML is refused with the field named (shared head ⊕ rail rules)', () => {
  const head = { version: 1, stage: 'rail', owner: 'RELEASE-ROCKET', door: 'RELEASE-ROCKET', paths: [{ id: 'rail', match: { kind: 'rail' } }, { id: 'other' }], actor: { env: ['ELANOUS_ACTOR'] }, incident: { key_prefix: 'rail-x' } };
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
