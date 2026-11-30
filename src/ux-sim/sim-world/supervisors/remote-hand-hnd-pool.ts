// SIM-WORLD supervisors · REMOTE-HAND-HND-POOL (대표 11-30 09:4x «원격 탭도 이모지 + 소속을 표현하고, 이제 HND 풀 안으로») — a remote
// hand is a hand of the ONE pool: counted, watched and drawn with the local hands.
//   P1 the remote hand door's own command (`zsh -lc '… exec eln'`) is an agent, not a terminal — the origin names its seat
//   P2 HQ's federated `els ls`: every remote hand row carries its seat (an origin that names none → the agent pane's seat folder)
//      and, from an origin that sends it, its space name (HND)
//   P3 hand pool: local L ⊕ remote 2×M hands all live (none «no pane») — the same count the guardian's scale reads
//   P4 fed snapshot → hand tab health: every remote hand is a hand row with its pane state (it was NO-PANE → never judged)
//   P5 HQ els side list: the remote hands sit under the local HND band (not «HOSTA»/«HOSTB») with the seat-roles.yaml display
//      names «🖐️ HAND-01» · «🛰️ HAND-21 · hosta» — the id stays the row key
// Seeded: L, M, pane states and whether the origin is new (names seat ⊕ space) or old (seat null, no space) — the outcome must
// not change. Only the outside is faked (the local owner's answer · each host's /els/ls body); federation, the pool, the
// snapshot, the tab judge, the side list and the policy file are the product's. LLM 0 · no network · no files written.
import { readFileSync } from 'node:fs';
import { createFederation } from '../../../els/federation.js';
import { shellExecsAgent } from '../../../els/core.js';
import { parsePaneRows, parseRemoteRows, type PaneRow } from '../../../els/attach-view.js';
import { layoutSpaceList, withCommands } from '../../../els/space-tabs-view.js';
import { buildHandPool } from '../../../seat/hand-pool.js';
import { paneStatesOf } from '../../../seat/hand-pool-live.js';
import { panesFromListing } from '../../../fed-observe/sources-live.js';
import { buildFedSnapshot } from '../../../fed-observe/snapshot.js';
import { judgeTabs, tabPolicy } from '../../../kit/tab-health/index.js';
import { parseSeatRoles, seatRolesPath } from '../../../kit/seat-area/index.js';
import { isGeneralHand, seatDisplayName } from '../../../kit/seat-area/display.js';
import { remoteHandCommand } from '../../../kit/remote-hand/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const SEATS = '/h/seats';
const pad = (n: number): string => `HAND-${String(n).padStart(2, '0')}`;

async function runRemoteHandHndPool(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const now = 1_796_000_000_000;
  const local = 2 + Math.floor(ctx.random() * 4);           // L 2..5
  const perHost = 2 + Math.floor(ctx.random() * 4);         // M 2..5
  const newOrigin = ctx.random() < 0.5;                     // origin names seat ⊕ space, or an older one names neither
  const state = (): 'WORKING' | 'IDLE' => (ctx.random() < 0.5 ? 'WORKING' : 'IDLE');
  const policy = parseSeatRoles(readFileSync(seatRolesPath(), 'utf8'));

  // P1 — the door's command is an agent at the origin (a bare shell is still a terminal).
  const door = remoteHandCommand('HAND-21', `${SEATS}/HAND-21`);
  if (!shellExecsAgent(door) || shellExecsAgent(['/bin/zsh']) || shellExecsAgent(['/bin/zsh', '-lc', 'echo hi'])) return fail('P1-door-is-agent', door);

  // The outside: HQ's local owner (OP ⊕ HND with L hands) and two hosts' /els/ls bodies (HND with M hands each).
  const localPanes = [{ address: 'wop/top/pop', pane: 'pop', tab: 'top', title: 'OP', seat: 'OP', workspace: 'OP', kind: 'eln', cwd: `${SEATS}/OP`, state: 'idle', status: { state: 'WORKING', since: now - 60_000, source: 'reported' } },
    ...Array.from({ length: local }, (_, i) => ({ address: `whnd/t${i}/p${i}`, pane: `p${i}`, tab: `t${i}`, title: pad(i + 1), seat: pad(i + 1), workspace: 'HND', kind: 'eln', cwd: `${SEATS}/${pad(i + 1)}`, state: 'idle', status: { state: state(), since: now - 120_000, source: 'reported' } }))];
  const localBody = { workspaces: [{ id: 'wop', name: 'OP', role: 'coordinator' }, { id: 'whnd', name: 'HND' }], tabs: [], panes: localPanes };
  const hosts = ['hosta', 'hostb'];
  const remoteSeats: string[] = [];
  const bodies = new Map(hosts.map((host, h) => [host, { host, workspaces: [], panes: Array.from({ length: perHost }, (_, i) => {
    const seat = pad(17 + h * 8 + i);
    remoteSeats.push(seat);
    return { ws: `wr${h}`, tab: `tr${h}${i}`, pane: `pr${h}${i}`, title: seat, cwd: `${SEATS}/${seat}`, state: 'idle', kind: 'eln', build: { sha: 'b', age: 'current' },
      seat: newOrigin ? seat : null, ...(newOrigin ? { workspace: 'HND' } : {}), status: { state: state(), since: now - 300_000, source: 'reported' } };
  }) }]));
  const fed = createFederation({ localHost: 'hq', registry: { hosts: hosts.map((name) => ({ name, baseUrl: `http://${name}:8790` })), rejected: [] },
    askLocal: async () => ({ exitCode: 0, message: JSON.stringify(localBody) }),
    fetchJson: async (host) => ({ status: 200, body: bodies.get(host.name) }) });
  const listed = await fed.list();
  if (listed.exitCode !== 0) return fail('P2-list', listed.message);
  const listing = JSON.parse(listed.message) as { panes: Record<string, unknown>[]; workspaces: Record<string, unknown>[] };

  // P2 — every remote hand row has its seat (and its space name when the origin sends one).
  const remoteRows = listing.panes.filter((p) => p.reach === 'up');
  const seatsSeen = remoteRows.map((p) => p.seat).join(',');
  const spaces = [...new Set(remoteRows.map((p) => p.workspace ?? '-'))].join(',');
  if (seatsSeen !== remoteSeats.join(',') || spaces !== (newOrigin ? 'HND' : '-')) return fail('P2-remote-seat', { seatsSeen, want: remoteSeats, spaces, newOrigin });

  // P3 — the hand pool counts local ⊕ remote hands, all live.
  const allHands = [...Array.from({ length: local }, (_, i) => pad(i + 1)), ...remoteSeats];
  const ladder = { hq: 'OP', parentOf: (s: string) => (s === 'OP' ? 'CEO' : 'OP'), depthOf: (s: string) => (s === 'OP' ? 1 : 3) };
  const pool = buildHandPool({ now, seats: new Set(['OP', ...allHands]), ladder, cells: [], history: [], panes: paneStatesOf(listing.panes) });
  const noPane = pool.filter((h) => h.state === 'no-pane').map((h) => h.seat);
  if (pool.length !== local + 2 * perHost || noPane.length) return fail('P3-pool', { pool: pool.length, want: local + 2 * perHost, noPane });

  // P4 — the fed snapshot rows carry the remote hands' panes → the tab judge sees them.
  const panes = panesFromListing(listing, () => null);
  const snap = buildFedSnapshot({ now: new Date(now), installedSha: null, panes, pool: pool.map((h) => ({ seat: h.seat, home: h.home, state: h.state })) } as unknown as Parameters<typeof buildFedSnapshot>[0]);
  const judged = new Set(judgeTabs(snap.seats as Parameters<typeof judgeTabs>[0], tabPolicy(() => 15), new Date(now)).map((v) => v.seat));
  const unseen = remoteSeats.filter((s) => !judged.has(s) || snap.seats.find((r) => r.seat === s)?.pane === 'NO-PANE');
  if (unseen.length) return fail('P4-tab-health', { unseen });

  // P5 — HQ's side list: remote hands under the local HND band, with the policy's display names.
  const hands = { isHand: (s: string) => isGeneralHand(s, policy), home: policy.hands?.homeWorkspace ?? 'HND' };
  const named = (rows: PaneRow[]): PaneRow[] => rows.map((r) => { const display = r.seat ? seatDisplayName(r.seat, r.remote, policy) : undefined; return display ? { ...r, display } : r; });
  const rows = [...named(parsePaneRows(JSON.stringify(localBody))), ...named(parseRemoteRows(listed.message, hands))];
  const layout = layoutSpaceList(withCommands(rows, listed.message), undefined, 64, 200);
  const lines = layout.lines.map((l) => l.replace(/\u001b\[[0-9;]*m/gu, '').trimEnd()); // the band's paint is not its text
  const bandAt = (name: string): number => lines.findIndex((l) => new RegExp(`^ [⌄›⊟⊞▾▸] ${name} `, 'u').test(l));
  const hnd = bandAt('HND');
  const strays = ['HOSTA', 'HOSTB', 'HAND'].filter((n) => bandAt(n) >= 0);
  const firstRemote = seatDisplayName(remoteSeats[0]!, 'hosta', policy)!;
  const lastRemote = seatDisplayName(remoteSeats.at(-1)!, 'hostb', policy)!;
  const at = (text: string): number => lines.findIndex((l) => l.includes(text));
  const nextBand = lines.findIndex((l, i) => i > hnd && /^ [⌄›⊟⊞▾▸] /u.test(l));
  const inside = (i: number): boolean => i > hnd && (nextBand < 0 || i < nextBand);
  if (hnd < 0 || strays.length || !inside(at(firstRemote)) || !inside(at(lastRemote)) || !inside(at(seatDisplayName('HAND-01', undefined, policy)!)))
    return fail('P5-side-list', { hnd, strays, firstRemote: at(firstRemote), lastRemote: at(lastRemote), nextBand, lines: lines.filter(Boolean).slice(0, 40) });
  if (firstRemote !== `🛰️ ${remoteSeats[0]} · hosta` || seatDisplayName('HAND-01', undefined, policy) !== '🖐️ HAND-01' || seatDisplayName('OP', undefined, policy) !== undefined)
    return fail('P5-display', { firstRemote });
  ctx.recorder.event('sup:remote-hand-hnd-pool', { local, remote: 2 * perHost, newOrigin, pool: pool.length });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REMOTE-HAND-HND-POOL', title: 'remote hands are hands of the one HND pool: the door\'s `zsh -lc … exec eln` is the seat · HQ\'s federated list names every remote hand\'s seat (and space) · the pool counts them live · the fed snapshot hands them to the tab judge · the HQ side list draws them under HND as «🛰️ HAND-nn · host»', run: runRemoteHandHndPool },
];
