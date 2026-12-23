// REMOTE-UPDATE-TRANSPORT (대표 11-30 08:0x «원격탭들도 마이그레이션되는 구조인지»): the 07:54 rail left every remote eln
// tab on its old build — «remote SSH update transport not configured» · herdr:* failed as a host · rc 1 and nothing owned it.
// These scenarios drive the product cores (parent + child updateAllElsTabs · translateRemoteRows · kit/incident raise/resolve)
// with the SSH hop replaced by a device; the real SSH run is separate evidence (seat-state/OP/evidence/20261130).
//   E-REMOTE-SEATLESS-MIGRATE   remote eln tabs listed without a seat (booted before seat identity) are named by their folder on
//                               the remote child, migrated to the desired build in the same session, and accepted by the parent;
//                               the herdr pseudo-host is skipped, never a failed remote update.
//   E-REMOTE-FAIL-INCIDENT      a remote host whose update fails raises ONE guardian incident (same key on a re-run · merged);
//                               the next run that updates the host resolves it.
//   E-REMOTE-CATCHUP-ACTOR      (12-01 01:49 · #41020) the parent's remote command carries the caller actor (ELANOUS_ACTOR →
//                               ELANOUS_TRACK → els-update-all:<seat>) on the catch-up line; the REAL rail ledger door fed that
//                               line's env opens a request whose row actor is that value · the old env (no actor) is refused.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRailDoor } from '../../../kit/stage-ledger/rail-live.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import type { FederatedHost } from '../../../els/hosts.js';
import { remoteUpdateActor, remoteUpdateCommand } from '../../../els/remote-update.js';
import { runSeatControl } from '../../../cli/seat-control-cli.js';
import { loadIncidentPolicy, raise, readIncidents, resolve, type IncidentIo } from '../../../kit/incident/index.js';
import { translateRemoteRows } from '../../../els/remote-update.js';
import { recordRemoteUpdateIncidents } from '../../../els/update-all-incident.js';
import { remoteUpdateIncidentKey, updateAllElsTabs, type UpdatePane, type UpdateResultRow, type UpdateSeatRow } from '../../../els/update-all.js';
import type { SimWorldScenario } from '../types.js';

const DESIRED = 'c'.repeat(40);
const OLD = 'd'.repeat(40);
const REMOTE = 'hostb';

/** The remote host: `n` seatless eln TUIs (HAND-17…) on OLD; a migrate request restarts each at its next tick on DESIRED. */
function remoteHost(n: number, mark: (kind: string, data?: Record<string, unknown>) => void) {
  const seats = Array.from({ length: n }, (_, i) => `HAND-${17 + i}`);
  let rows: UpdateSeatRow[] = seats.map((seat, i) => ({ id: `tui:${500 + i}`, ownerPid: 500 + i, alive: true, kind: 'tui', sessionId: `session-${seat}`,
    workdir: `/sim/seats/${seat}`, startedAt: 1, build: { sha: OLD, source: 'installed' } }));
  const asked = new Set<string>();
  let now = 0;
  let localPanes: UpdatePane[] = seats.map((seat, i) => ({ address: `${REMOTE}:w1/t${i}/p${i}`, host: REMOTE, reach: 'local', seat: null, state: 'working',
    cwd: `/sim/seats/${seat}`, pid: 500 + i, kind: 'eln', build: { sha: OLD, age: 'unknown' } }));
  return {
    seats,
    /** What the parent's listing shows: the same panes, seatless, no pid (the HTTP read window). */
    listed: (): UpdatePane[] => localPanes.map(({ pid: _pid, ...pane }) => ({ ...pane, reach: 'up' })),
    child: (onlyTabs?: readonly string[]) => updateAllElsTabs({
      sender: () => 'RES-INFRA', expectedDesired: DESIRED, localOnly: true,
      ...(onlyTabs ? { onlyTabs } : {}),
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: REMOTE, reach: 'local' }], panes: localPanes }),
      seats: () => rows,
      stampSeat: (id, seat) => { rows = rows.map(row => row.id === id && !row.seat ? { ...row, seat } : row); mark('seat-stamped', { id, seat }); return true; },
      migrate: (seat, expected) => runSeatControl(seat, 'migrate', { sender: () => 'RES-INFRA', rows: () => rows,
        send: async () => { asked.add(seat); mark('migrate-waiting', { seat }); return { status: 'success', reason: 'waiting' }; } }, expected),
      sleep: async () => {
        now += 1_000;
        rows = rows.map(row => row.seat && asked.has(row.seat) && row.build?.sha === OLD
          ? { ...row, id: `tui:${row.ownerPid + 100}`, ownerPid: row.ownerPid + 100, startedAt: 2, build: { sha: DESIRED, source: 'installed' } } : row);
      },
      now: () => now, timeoutMs: 5_000,
    }),
    completeTurn: () => {
      rows = rows.map(row => row.seat && asked.has(row.seat) && row.build?.sha === OLD
        ? { ...row, id: `tui:${row.ownerPid + 100}`, ownerPid: row.ownerPid + 100, startedAt: 2, build: { sha: DESIRED, source: 'installed' } } : row);
      localPanes = localPanes.map((pane, i) => {
        const row = rows[i];
        return row ? { ...pane, pid: row.ownerPid, state: 'idle', build: { sha: row.build?.sha ?? DESIRED, age: 'current' } } : pane;
      });
    },
  };
}

function simIncidentIo(stateRoot: string): IncidentIo {
  const { policy, error } = loadIncidentPolicy();
  if (!policy) throw new Error(`incident policy: ${error}`);
  return { stateRoot, policy, notify: () => {} };
}

const seatlessMigrate: SimWorldScenario = {
  id: 'E-REMOTE-SEATLESS-MIGRATE',
  title: 'seatless remote eln tabs are folder-named on the remote child, migrated in the next wave and accepted by the parent; herdr is skipped',
  async run(ctx) {
    const n = 1 + Math.floor(ctx.random() * 3);
    const events: string[] = [];
    const mark = (kind: string, data: Record<string, unknown> = {}) => { events.push(kind); ctx.recorder.event(kind, data); };
    const host = remoteHost(n, mark);
    const herdrPane: UpdatePane = { address: 'herdr:w1A/t1/p1', host: 'herdr', reach: 'up', state: 'working', cwd: '/sim/seats/OP' };
    let herdrCalls = 0;
    const runParentWave = () => updateAllElsTabs({
      sender: () => 'OP', expectedDesired: DESIRED,
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'hosta', reach: 'local' }, { name: REMOTE, reach: 'up' }, { name: 'herdr', reach: 'up' }], panes: [...host.listed(), herdrPane] }),
      seats: () => [], migrate: async () => { throw new Error('remote tabs must not use the parent ledger'); },
      remoteUpdate: async (h, panes, desired) => {
        if (h.name === 'herdr') { herdrCalls++; throw new Error('registered host missing from listing snapshot'); }
        const onlyTabs = panes.map(p => p.address.slice(p.address.indexOf(':') + 1));
        const receipt = await host.child(onlyTabs);
        mark('child-receipt', { ok: receipt.ok, rows: receipt.rows });
        // the SSH parent's own translation of the child's rows (the product function, not a copy)
        const translated = translateRemoteRows(h.name, panes, receipt.rows);
        const result = translated.some(r => r.result === 'failed') ? 'failed'
          : translated.some(r => r.result === 'waiting') ? 'waiting' : 'updated';
        return { result: receipt.ok ? result : 'failed', detail: `${OLD.slice(0, 12)}→${desired.slice(0, 12)}; SSH simulated`, panes: translated };
      },
      sleep: async () => {}, now: () => 0,
    });
    const wave1 = await runParentWave();
    host.completeTurn();
    const wave2 = await runParentWave();
    ctx.recorder.event('els-remote-seatless-result', { ok: wave2.ok, wave1Ok: wave1.ok, wave1Rows: wave1.rows, rows: wave2.rows, herdrCalls, n });
    const w1Remote = wave1.rows.filter(row => row.tab.startsWith(`${REMOTE}:w`));
    const remoteRows = wave2.rows.filter(row => row.tab.startsWith(`${REMOTE}:w`));
    const deferred = w1Remote.length === n && w1Remote.every(row => row.result === 'waiting' && row.seat.startsWith('HAND-'));
    const named = remoteRows.map(row => row.seat).join(',') === host.seats.join(',');
    const updated = remoteRows.length === n && remoteRows.every(row => row.result === 'updated');
    const herdrSkipped = herdrCalls === 0 && wave2.rows.some(row => row.tab === herdrPane.address && row.result === 'skipped') && !wave2.rows.some(row => row.tab === 'herdr:*');
    return wave2.ok && deferred && named && updated && herdrSkipped ? { ok: true } : {
      ok: false, reason: 'remote seatless tab not migrated, renamed or herdr counted as a failed host',
      diff: JSON.stringify({ wave1, wave2, herdrCalls }),
    };
  },
};

const failIncident: SimWorldScenario = {
  id: 'E-REMOTE-FAIL-INCIDENT',
  title: 'a failed remote host raises one update-all incident owned by RELEASE-ROCKET (liaison map) (merged on re-run) and the run that updates it resolves the key',
  async run(ctx) {
    const io = simIncidentIo(ctx.universeRoot);
    const door = { raise: (input: Parameters<typeof raise>[1], now: Date) => raise(io, input, now), resolve: (key: string, m: { by: string; why: string }, now: Date) => resolve(io, key, m, now) };
    const failures = 1 + Math.floor(ctx.random() * 3);
    const pane: UpdatePane = { address: `${REMOTE}:w1/t1/p1`, host: REMOTE, reach: 'up', seat: null, state: 'working', cwd: '/sim/seats/HAND-17' };
    const run = (fail: boolean) => updateAllElsTabs({
      sender: () => 'OP', expectedDesired: DESIRED, target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'hosta', reach: 'local' }, { name: REMOTE, reach: 'up' }], panes: [pane] }),
      seats: () => [], migrate: async () => { throw new Error('unexpected local migration'); },
      remoteUpdate: async () => {
        if (fail) throw new Error(`${REMOTE}: remote SSH update transport not configured`);
        return { result: 'updated', detail: 'SSH simulated', panes: [{ tab: pane.address, seat: 'HAND-17', result: 'updated', detail: DESIRED.slice(0, 12) } satisfies UpdateResultRow] };
      },
      sleep: async () => {}, now: () => 0,
    });
    const lines: string[] = [];
    let t = Date.parse('2026-11-30T00:00:00Z');
    for (let i = 0; i < failures; i++) {
      const r = await run(true);
      if (r.ok) return { ok: false, reason: 'a failed remote host returned ok', diff: JSON.stringify(r.rows) };
      lines.push(...recordRemoteUpdateIncidents(r.rows, door, new Date(t += 60_000)));
    }
    const key = remoteUpdateIncidentKey(REMOTE);
    const open = readIncidents(io).filter(i => i.key === key && i.state !== 'resolved');
    const healed = await run(false);
    lines.push(...recordRemoteUpdateIncidents(healed.rows, door, new Date(t += 60_000)));
    const after = readIncidents(io).filter(i => i.key === key);
    ctx.recorder.event('els-remote-fail-incident', { failures, lines, open: open.length, owner: open[0]?.owner ?? null, after: after.map(i => i.state) });
    const ok = open.length === 1 && open[0]?.owner === 'RELEASE-ROCKET' && healed.ok && after.length >= 1 && after.every(i => i.state === 'resolved')
      && lines.filter(l => l.endsWith('resolved')).length === 1;
    return ok ? { ok: true } : { ok: false, reason: 'remote host failure not owned as one RELEASE-ROCKET incident, or not resolved on update', diff: JSON.stringify({ lines, open, after }) };
  },
};

const catchUpActor: SimWorldScenario = {
  id: 'E-REMOTE-CATCHUP-ACTOR',
  title: 'the remote catch-up line carries the caller actor; the real rail ledger door records it (and refuses the old actor-less env)',
  async run(ctx) {
    const cases = [
      { env: { ELANOUS_ACTOR: 'cron:rail-regular-2h', ELANOUS_TRACK: 'OP' }, sender: 'OP', want: 'cron:rail-regular-2h' },
      { env: { ELANOUS_TRACK: 'OP' }, sender: 'OP', want: 'OP' },
      { env: {}, sender: 'RES-INFRA', want: 'els-update-all:RES-INFRA' },
    ];
    const pick = cases[Math.floor(ctx.random() * cases.length)]!;
    const dir = join(ctx.universeRoot, 'remote-actor'); mkdirSync(dir, { recursive: true });
    const known = join(dir, 'known_hosts'); writeFileSync(known, '100.64.0.7 ssh-ed25519 AAAA\n', { mode: 0o600 });
    const host: FederatedHost = { name: REMOTE, baseUrl: 'http://100.64.0.7:8790', update: { sshTarget: 'joosung@100.64.0.7', knownHostsFile: known, catchUpSeat: 'TC' } };
    const actor = remoteUpdateActor(pick.env, pick.sender);
    const line = remoteUpdateCommand(host, DESIRED, actor).script.split('\n').find(row => row.includes(' self-update --catch-up ')) ?? '';
    // the remote child's env = exactly the env words on its catch-up line (no inherited ELANOUS_* — the SSH child has none)
    const childEnv = Object.fromEntries([...line.matchAll(/([A-Z_]+)=(?:'([^']*)'|(\S+))/g)].map(m => [m[1]!, m[2] ?? m[3] ?? '']));
    const incidents: string[] = [];
    const seams = { stateRoot: dir, host: REMOTE, terminal: { tty: false, user: null }, incident: (i: { key: string }) => { incidents.push(i.key); } };
    let ran = 0;
    const door = await liveRailDoor({ kind: 'catch-up', door: 'self-update --catch-up', target: DESIRED }, async () => { ran++; return { value: 0, rc: 0, target: DESIRED }; }, { ...seams, env: childEnv });
    const old = await liveRailDoor({ kind: 'catch-up', door: 'self-update --catch-up', target: DESIRED }, async () => { ran++; return { value: 0, rc: 0 }; }, { ...seams, env: { COORD_ID: 'RES-INFRA' } });
    const entries = projectRail(readRailRows(dir), { host: REMOTE }).entries.map(e => `${e.kind}|${e.actor}|${e.outcome}`).sort();
    ctx.recorder.event('els-remote-catchup-actor', { pick: pick.want, actor, childEnv, entries, incidents, ran });
    const ok = actor === pick.want && childEnv.ELANOUS_ACTOR === pick.want && childEnv.COORD_ID === 'RES-INFRA' && !door.refused && old.refused && ran === 1
      && JSON.stringify(entries) === JSON.stringify([`catch-up|null|refused`, `catch-up|${pick.want}|ok`].sort())
      && JSON.stringify(incidents) === JSON.stringify([`rail-actor-missing:${REMOTE}:catch-up`]);
    return ok ? { ok: true } : { ok: false, reason: 'remote catch-up actor not forwarded or not recorded on the rail ledger', diff: JSON.stringify({ actor, childEnv, entries, incidents, ran }) };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [seatlessMigrate, failIncident, catchUpActor];
