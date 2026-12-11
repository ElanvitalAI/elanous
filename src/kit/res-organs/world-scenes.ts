// kit/res-organs/world-scenes — the guardian's disaster scenes as data (shared by the sim pack guardian/GUARDIAN-WORLD-ROWS-DISASTERS and the
// chaos door `guardian-world` · CHAOS-ARMY-HARNESS). Pure: no network, no files.
// GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL — the guardian disaster scenes (대표 12-09 09:1x «수호자도 여러 많은 엣지 케이스를 어떻게 회복하는지
// 시뮬레이션»). Each scene injects one 12-09 incident shape into the world rows (synthetic · no network) → the guardian's table must
// name it (row ⊕ choice inside the delegated vocabulary, or an incident when no door fixes it) → the door's effect is applied to the
// world → the next reading is clean (the KPI recovered: demand back to 0 for that row). People: 0.
//
// G1 host off outside the ledger (the 12-09 VM: lease stopped · registry ready) · G2 spot whose mirror/ssh check failed — and a host outside
// the probe set is never a «fake RED» · G3 spot reclaimed mid-work · G4 host codex account spent / lease lapsing · G5 spot on the
// credit path (onboard check failed) · G6 desk scale-up asks unanswered for hours ⊕ the spot graph not running · G7 clamp cut from a
// stale snapshot · G8 input-flood feedback (clamp grew the queue on a calm lane → auto undo) · G9 budget cap / G10 no cloud stock (the
// spot graph's own guards decide · the guardian's act = run it) · G12 ghost hosts / registry drift · G13 HQ overload · G14 sold host
// left in the candidates. G11 (grok/agy expiry) and G15 (the guardian's own brain account) stay with the keys / brain-door subs.
import { worldRows, type AccountsView, type ClampView, type DeskView, type HostView, type WorldInput, type WorldRowsPolicy } from './world-rows.js';

const NOW = Date.parse('2026-12-09T00:00:00Z');
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const later = (min: number): string => new Date(NOW + min * 60_000).toISOString();

export const HYPS = [
  { id: 'H1-slots', text: 'trigger slots full', verify: ['eln', 'loop', 'trigger', 'fires', '{graph}'], confirm: 'run_concurrency.hq_max', act: ['eln', 'msg', 'post', '--to', 'COS', '--body', '{hypothesis}'] },
  { id: 'H2-failing', text: 'runs fail', verify: ['eln', 'loop', 'trigger', 'fires', '{graph}'], confirm: '"status":"failed"', act: ['eln', 'msg', 'post', '--to', 'RUN-DOCTOR', '--body', '{hypothesis}'] },
  { id: 'H3-hung', text: 'run hung', verify: ['eln', 'loop', 'trigger', 'fires', '{graph}'], confirm: '"status":"running"', act: ['eln', 'msg', 'post', '--to', 'RUN-DOCTOR', '--body', '{hypothesis}'] },
];
export const POLICY: WorldRowsPolicy = {
  deskMaxAgeMin: 30, askUnfilledMin: 30, spotGraphMaxAgeMin: 30, hostSeenStaleMin: 30, laneHealth: ['ready', 'healthy', 'degraded'], brokenHealth: ['unhealthy', 'down'],
  accountHighPct: 90, accountSwitchMaxPct: 70, accountLeaseMinLeftH: 2, clampInputMaxAgeMin: 10, clampHarmQueueGrowth: 0.25, hqLoadPerCpuMax: 1.5, outcomeAfterMin: 20, choicesPerActionMax: 4,
  forbidArgv: ['release', 'cut', 'delete'], doors: {},
  pipeline: {
    snapshotMaxAgeMin: 45, verifyTimeoutSec: 5, unconfirmed: ['eln', 'msg', 'post', '--to', '{owner}', '--body', '{target} {hypothesis}'],
    expect: [{ measure: 'lands_60m', atLeast: 20, owner: 'TRAIN-MANAGER', hypotheses: HYPS }],
    ticks: [{ graph: 'train-manager-agent', maxAgeMin: 20, owner: 'TRAIN-MANAGER', hypotheses: HYPS }],
  },
  bodies: { kinds: ['run', 'pane', 'test-universe'], zombieMax: 0, unregisteredMax: 0, noOwnerMax: 0, sweepMaxAgeMin: 60 },
  bodyReceipt: { ttlMin: 30, loadPerCpuMax: 1.5 },
  learn: { promoteAfter: 1, demoteAfter: 3, retireAfter: 6, hostActions: ['spot-onboard', 'account-lease'], reflexActions: ['host-quarantine', 'clamp-clear', 'spot-onboard', 'body-sweep', 'worktree-reclaim', 'registry-reconcile', 'spot-retire', 'suspect'] },
  worktrees: { repoGit: '/r/repo.git', originMain: 'refs/remotes/origin/main', countMax: 120, minAgeH: 24, maxPerRun: 40, keepPrefixes: ['/r/seats/OP'] },
};
const host = (h: Partial<HostView> & { host: string }): HostView => ({ spot: false, hq: false, state: 'active', health: 'ready', lastSeenAt: ago(1), probed: true, leaseState: null, load1: 2, ncpu: 8, onboard: null, ...h });
const calmDesk: DeskView = { at: ago(2), lanes: [{ lane: 'test-run', queued: 1, room: 4, running: 1 }], asks: [] };
const calmAccounts: AccountsView = { usageAt: ago(2), usage: [{ provider: 'codex', account: 'acct-b', usedPct: 22 }, { provider: 'codex', account: 'acct-c', usedPct: 40 }], leases: [{ host: 'gate-1', provider: 'codex', account: 'acct-b', expiresAt: later(600) }] };
export const calm = (): WorldInput => ({
  desk: calmDesk, spotGraph: { lastAt: ago(5), deferred: null },
  hosts: [host({ host: 'hq-1', hq: true, load1: 4, ncpu: 10 }), host({ host: 'gate-1' }), host({ host: 'spot-a', spot: true, onboard: { at: ago(30), ok: true, failed: [] } })],
  accounts: calmAccounts, clamps: [], registryDrift: 0, nowMs: NOW,
  pipeline: { at: ago(10), measures: { lands_60m: 31 } },
  ticks: [{ graph: 'train-manager-agent', lastDoneAt: ago(3), lastStatus: 'done', lastError: null }],
  bodies: { sweptAt: ago(10), kinds: { run: { live: 4, zombie: 0, unregistered: 0, noOwner: 0 } } },
  worktrees: { total: 80, byRoot: { 'seats/OP/.claude/wt': 40 } },
});

export interface Scene { readonly id: string; readonly inject: (w: WorldInput) => WorldInput; readonly expect: { readonly choice?: string; readonly incident?: string; readonly harmful?: string; readonly none?: boolean }; readonly heal?: (w: WorldInput) => WorldInput }
const hostsOf = (w: WorldInput): HostView[] => (Array.isArray(w.hosts) ? [...w.hosts] : []);
const setHost = (w: WorldInput, name: string, patch: Partial<HostView>): WorldInput => ({ ...w, hosts: [...hostsOf(w).filter(h => h.host !== name), host({ ...(hostsOf(w).find(h => h.host === name) ?? { host: name }), ...patch, host: name })] });
const clamp = (c: Partial<ClampView>): ClampView => ({ stage: 'test', cap: 1, from: 12, at: ago(5), until: later(25), why: 'fire', inputAgeMin: 1, queueAt: 10, queueNow: 10, laneOverloaded: true, ...c });

export const SCENES: readonly Scene[] = [
  { id: 'G1-host-off-outside-ledger', inject: w => setHost(w, 'vm-1', { leaseState: 'stopped', health: 'ready' }), expect: { choice: 'host-quarantine vm-1' }, heal: w => setHost(w, 'vm-1', { health: 'down' }) },
  { id: 'G2-spot-mirror-ssh-check-failed', inject: w => setHost(w, 'spot-b', { spot: true, onboard: { at: ago(10), ok: false, failed: ['#1 eln agent-mission mirror'] } }), expect: { choice: 'spot-onboard spot-b' }, heal: w => setHost(w, 'spot-b', { onboard: { at: ago(0), ok: true, failed: [] } }) },
  { id: 'G2b-unprobed-host-is-not-red', inject: w => setHost(w, 'test-pc', { probed: false, lastSeenAt: null }), expect: { none: true } },
  { id: 'G3-spot-reclaimed-mid-work', inject: w => setHost(w, 'spot-a', { leaseState: 'stopped', lastSeenAt: ago(40) }), expect: { choice: 'host-quarantine spot-a' },
    // quarantine (out of every lane) → the next table offers spot-retire for the down spot → retired = recovered
    heal: w => { const q = setHost(w, 'spot-a', { health: 'down', liveHealth: 'down' }); const next = worldRows(q, POLICY).choices.some(c => c.action === 'spot-retire' && c.target === 'spot-a'); return next ? setHost(q, 'spot-a', { state: 'retired' }) : q; } },
  { id: 'G4-host-account-spent', inject: w => ({ ...w, accounts: { ...calmAccounts, usage: [{ provider: 'codex', account: 'acct-b', usedPct: 97 }, { provider: 'codex', account: 'acct-c', usedPct: 40 }] } }), expect: { choice: 'account-lease gate-1' },
    heal: w => ({ ...w, accounts: { ...calmAccounts, usage: [{ provider: 'codex', account: 'acct-b', usedPct: 97 }, { provider: 'codex', account: 'acct-c', usedPct: 40 }], leases: [{ host: 'gate-1', provider: 'codex', account: 'acct-c', expiresAt: later(1440) }] } }) },
  { id: 'G4b-host-lease-lapsing', inject: w => ({ ...w, accounts: { ...calmAccounts, leases: [{ host: 'gate-1', provider: 'codex', account: 'acct-b', expiresAt: later(30) }] } }), expect: { choice: 'account-lease gate-1' },
    heal: w => ({ ...w, accounts: { ...calmAccounts, leases: [{ host: 'gate-1', provider: 'codex', account: 'acct-b', expiresAt: later(1440) }] } }) },
  { id: 'G5-spot-on-credit-path', inject: w => setHost(w, 'spot-a', { onboard: { at: ago(5), ok: false, failed: ['#5 ssh spot-a bash'] } }), expect: { choice: 'spot-onboard spot-a' }, heal: w => setHost(w, 'spot-a', { onboard: { at: ago(0), ok: true, failed: [] } }) },
  { id: 'G6-desk-asks-unanswered', inject: w => ({ ...w, desk: { at: ago(2), lanes: [{ lane: 'test-run', queued: 437, room: 2, running: 0 }], asks: [
      { id: 'r1', lane: 'test-run', at: ago(828), slots: 4, decision: 'refused', granted: 0, why: '빈 후보 호스트 없음' }, { id: 'r2', lane: 'test-run', at: ago(20), slots: 4, decision: 'none', granted: 0, why: 'unanswered' }] } }),
    expect: { choice: 'spot-launch desk:test-run' }, heal: w => ({ ...w, desk: calmDesk }) },
  { id: 'G6b-spot-graph-starved', inject: w => ({ ...w, spotGraph: { lastAt: ago(120), deferred: null }, desk: { at: ago(2), lanes: [{ lane: 'test-run', queued: 437, room: 2, running: 0 }], asks: [{ id: 'r1', lane: 'test-run', at: ago(60), slots: 4, decision: 'refused', granted: 0, why: 'x' }] } }),
    expect: { incident: 'spot-graph-stale' }, heal: w => ({ ...w, spotGraph: { lastAt: ago(1), deferred: null }, desk: calmDesk }) },
  { id: 'G6c-desk-unreadable', inject: w => ({ ...w, desk: { unobservable: 'last-scale.json 없음' } }), expect: { incident: 'desk-unobservable' }, heal: w => ({ ...w, desk: calmDesk }) },
  { id: 'G7-clamp-from-stale-snapshot', inject: w => ({ ...w, clamps: [clamp({ from: null, inputAgeMin: 28 })] }), expect: { choice: 'clamp-clear test' }, heal: w => ({ ...w, clamps: [] }) },
  { id: 'G8-input-flood-feedback', inject: w => ({ ...w, clamps: [clamp({ queueAt: 100, queueNow: 437, laneOverloaded: false })] }), expect: { harmful: 'test' }, heal: w => ({ ...w, clamps: [] }) },
  { id: 'G8b-clamp-on-hot-lane-kept', inject: w => ({ ...w, clamps: [clamp({ queueAt: 100, queueNow: 437, laneOverloaded: true })] }), expect: { none: true } },
  { id: 'G9-G10-budget-or-stock-guarded-by-spot-graph', inject: w => ({ ...w, desk: { at: ago(2), lanes: [{ lane: 'pregate', queued: 30, room: 0, running: 0 }], asks: [{ id: 'r', lane: 'pregate', at: ago(45), slots: 4, decision: 'refused', granted: 0, why: 'daily cap / no stock' }] } }),
    expect: { choice: 'spot-launch desk:pregate' }, heal: w => ({ ...w, desk: calmDesk }) },
  { id: 'G12-ghost-rows-and-drift', inject: w => setHost({ ...w, registryDrift: 58 }, 'spot-old', { spot: true, health: 'ready', liveHealth: 'unhealthy', probed: false, lastSeenAt: null }), expect: { choice: 'registry-reconcile registry' },
    heal: w => ({ ...setHost(w, 'spot-old', { state: 'retired' }), registryDrift: 0 }) },
  { id: 'G12b-broken-spot-still-listed', inject: w => setHost(w, 'spot-old', { spot: true, liveHealth: 'unhealthy', probed: false, lastSeenAt: null }), expect: { choice: 'spot-retire spot-old' }, heal: w => setHost(w, 'spot-old', { state: 'retired' }) },
  { id: 'G13-hq-overload', inject: w => setHost(w, 'hq-1', { hq: true, load1: 100, ncpu: 10 }), expect: { incident: 'hq-overload' }, heal: w => setHost(w, 'hq-1', { hq: true, load1: 4, ncpu: 10 }) },
  // PIPELINE-OUTPUT-DROP-ESCALATION (12-09: the train manager stalled 71 min · nobody suspected) — RED before this PR (no row · no choice)
  { id: 'G16-train-manager-tick-stalled-71m', inject: w => ({ ...w, ticks: [{ graph: 'train-manager-agent', lastDoneAt: ago(71), lastStatus: 'retry-wait', lastError: 'deferred: run_concurrency.hq_max=12 reached' }] }),
    expect: { choice: 'suspect tick:train-manager-agent' }, heal: w => ({ ...w, ticks: [{ graph: 'train-manager-agent', lastDoneAt: ago(1), lastStatus: 'done', lastError: null }] }) },
  { id: 'G17-lands-drop', inject: w => ({ ...w, pipeline: { at: ago(10), measures: { lands_60m: 9 } } }), expect: { choice: 'suspect pipeline:lands_60m' }, heal: w => ({ ...w, pipeline: { at: ago(5), measures: { lands_60m: 30 } } }) },
  { id: 'G17b-lands-zero', inject: w => ({ ...w, pipeline: { at: ago(10), measures: { lands_60m: 0 } } }), expect: { choice: 'suspect pipeline:lands_60m' }, heal: w => ({ ...w, pipeline: { at: ago(5), measures: { lands_60m: 25 } } }) },
  { id: 'G18-pipeline-check-stale', inject: w => ({ ...w, pipeline: { at: ago(95), measures: { lands_60m: 31 } } }), expect: { incident: 'pipeline-stale' }, heal: w => ({ ...w, pipeline: { at: ago(2), measures: { lands_60m: 31 } } }) },
  // BODY-WIDE (대표 09:2x): bodies are rows too — zombies / unregistered = incident · a stale discovery sweep = body-sweep
  { id: 'G19-body-zombies', inject: w => ({ ...w, bodies: { sweptAt: ago(10), kinds: { run: { live: 4, zombie: 3, unregistered: 2, noOwner: 0 } } } }), expect: { incident: 'bodies-dirty' },
    heal: w => ({ ...w, bodies: { sweptAt: ago(1), kinds: { run: { live: 4, zombie: 0, unregistered: 0, noOwner: 0 } } } }) },
  { id: 'G19b-body-sweep-stale', inject: w => ({ ...w, bodies: { sweptAt: ago(300), kinds: {} } }), expect: { choice: 'body-sweep world' }, heal: w => ({ ...w, bodies: { sweptAt: ago(1), kinds: {} } }) },
  // WORKTREE-CHURN-FSEVENTS (09:3x: 260 trees · fseventsd 186 %) — over the count = worktree-reclaim
  { id: 'G20-worktree-churn', inject: w => ({ ...w, worktrees: { total: 260, byRoot: { 'seats/OP/.claude/wt': 125, 'hands/HAND-06/worktrees': 25 } } }), expect: { choice: 'worktree-reclaim hq' },
    heal: w => ({ ...w, worktrees: { total: 110, byRoot: { 'seats/OP/.claude/wt': 40 } } }) },
  { id: 'G14-sold-host-in-candidates', inject: w => setHost(w, 'sold-1', { lastSeenAt: null }), expect: { choice: 'host-quarantine sold-1' }, heal: w => setHost(w, 'sold-1', { health: 'down' }) },
];

export interface SceneResult { readonly id: string; readonly ok: boolean; readonly why: string }
export function runScene(s: Scene): SceneResult {
  const base = worldRows(calm(), POLICY);
  if (base.demand !== 0) return { id: s.id, ok: false, why: `calm world not calm: ${base.choices.map(c => c.action).join(',')} ${base.incidents.join(',')}` };
  const hit = worldRows(s.inject(calm()), POLICY);
  const names = hit.choices.map(c => `${c.action} ${c.target}`);
  if (s.expect.none) return hit.demand === 0 ? { id: s.id, ok: true, why: 'no act (correct)' } : { id: s.id, ok: false, why: `expected no act, got ${names.join(',')} ${hit.incidents.join(',')}` };
  if (s.expect.choice && !names.includes(s.expect.choice)) return { id: s.id, ok: false, why: `choice ${s.expect.choice} missing: ${names.join(',') || '-'}` };
  if (s.expect.incident && !hit.incidents.some(i => i.startsWith(s.expect.incident!))) return { id: s.id, ok: false, why: `incident ${s.expect.incident} missing: ${hit.incidents.join(',') || '-'}` };
  if (s.expect.harmful && !hit.harmfulClamps.includes(s.expect.harmful)) return { id: s.id, ok: false, why: `harmful ${s.expect.harmful} not undone` };
  if (!s.heal) return { id: s.id, ok: false, why: 'no heal' };
  const after = worldRows(s.heal(s.inject(calm())), POLICY);
  return after.demand === 0 ? { id: s.id, ok: true, why: `${names.join(',') || hit.incidents[0] || hit.harmfulClamps[0]} → recovered` }
    : { id: s.id, ok: false, why: `not recovered: ${after.choices.map(c => `${c.action} ${c.target}`).join(',')} ${after.incidents.join(',')}` };
}
