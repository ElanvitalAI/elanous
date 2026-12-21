// READINESS-SANITY-LOOP scene (대표 12-21 «새너티 · 준비 기능 — 준비 실패·원장 어긋남 → 자동 격리·배치 제외 가 한 루프로»).
// One world ledger, the real doors only: GUARDIAN's real readiness sweep (sweepReadiness · a fake ssh = the machine) → the one readiness
// writer (liveWriteRows) → resource facts → the one admission check (eligibility); GUARDIAN sanity (hostLedgerSanity) reads the same sweep
// → the one registry writer (writeHost).
//   R1 (12-21 08:56 regression) a gate worker with role:hand but no gh/git identity: the base verdict stays ready — test-run takes it,
//      only the lanes those checks guard (hand · fleet) close; sanity reports the gap without degrading (it still serves test)
//   A1 (12-21 aws5 shape) a fixed gate VM with role:hand, no git identity and no official pregate guard: test-run · tsc (test-shard) open,
//      pregate held on gate_runtime only, hand/fleet closed — never «not-ready» for the whole host
//   L2 a hand-only host with the same gap: every role it serves fails → sanity degrades it through writeHost → zero lanes
//   L3 repaired (fresh sweep all ok · health restored by the same writer) → admitted again
// No spawned process in this scene: proc-lifecycle (setsid · double-fork · sync-busy · reaper · windows · inherited-fd) N/A.
import { join } from 'node:path';
import { hostLedgerSanity } from '../../../guardian/host-sanity.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshPort, type SweepReport } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility, type RoutePurpose } from '../../../kit/resource-facts/route.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GATE = 'worker-gate-sim'; const HAND = 'worker-hand-sim'; const FIXED = 'worker-fixed-sim';
const LANES: readonly RoutePurpose[] = ['test-run', 'ta-launch', 'hand-placement', 'pregate', 'tsc'];
const BASE = { tailnet: 'ok', bun: '1.3', node: 'v26.1.0', git: 'git 2', repo: '/r', head_epoch: '1', modules: '/r', native: 'ok',
  root_free_kb: '209715200', data_disk: 'ok', remote_peer: 'ok', tailnet_name: 'ok', gate_mirror: 'ok', pty_spawn: 'ok', disk_free_kb: String(200 * 1048576), mem_total_kb: String(32 * 1048576), gate_runtime: 'ok', work_tree: 'true', eln_version: '0.4.22' };
const GAP = { gh: 'missing', codex: 'ok', git_identity: 'missing' };
const OK = { gh: 'ok', codex: 'ok', git_identity: 'ok', git_name: 'w', git_email: 'w@example.invalid' };

export async function readinessSanityLoop(root: string) {
  const ledger = resourceLedgerPath(root);
  let clock = Date.now();
  const now = () => new Date(clock += 60_000);
  const declare = (host: string, roles: string[]) => recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: now().toISOString(),
    actor: { id: `host:${host}`, kind: 'host', host, registered: true, declaredState: 'live', mode: 'owner',
      meta: { registryState: 'active', registryHealth: 'ready', tags: roles.map(r => `role:${r}`), roles, ncpu: 8 } } }], ledger);
  declare(GATE, ['test', 'hand']); declare(HAND, ['hand']); declare(FIXED, ['gate', 'test', 'test-shard', 'hand']);
  const policy = loadReadinessPolicy();
  const actors = () => foldWorld(readResourceLedger(ledger), new Date(clock)).actors;
  const facts = () => resolveFacts({ actors: actors(), now: new Date(clock), ledger: null, policy: null });
  const sweep = async (answers: Record<string, Record<string, string>>): Promise<SweepReport> => {
    const ssh: SshPort = async (host) => { const startMs = Date.now();
      const lines = { ...BASE, ...answers[host], epoch: String(Math.floor(Date.now() / 1000)) };
      return { status: 0, stdout: Object.entries(lines).map(([k, v]) => `${k}=${v}`).join('\n'), stderr: '', startMs, endMs: Date.now() }; };
    return sweepReadiness({ policy, done: null, hosts: facts().hosts.filter(h => answers[h.host]), ssh, now, tipEpoch: null,
      role: { hqVersion: '0.4.22-dev.0', maxPatchLag: 1 }, writeRows: rows => liveWriteRows(rows, ledger, new Date(clock)) });
  };
  const lanes = (host: string) => {
    const f = facts().hosts.find(h => h.host === host);
    return Object.fromEntries(LANES.map(l => [l, f ? (eligibility(f, l).ok ? null : eligibility(f, l).why) : 'absent']));
  };
  const sanity = (report: SweepReport) => hostLedgerSanity({ policy: { interval_min: 30, disk_passes: 3, pane_timeout_ms: 1000, max_age_min: 90, roles: policy.roleChecks ?? {} },
    registry: facts().hosts, actors: actors(), readiness: report, disks: new Map() });
  const apply = (findings: ReturnType<typeof hostLedgerSanity>, host: string) => {
    const f = findings.find(x => x.kind === 'readiness-gap' && x.host === host);
    return f?.action === 'degrade' ? writeHost({ host, by: 'GUARDIAN', reason: `readiness-gap ${f.detail}`, op: 'set', health: 'degraded' }, { ledgerPath: ledger, now: now() }).result : 'none';
  };
  const s1 = await sweep({ [GATE]: GAP, [HAND]: GAP, [FIXED]: { gh: 'ok', codex: 'ok', git_identity: 'missing', gate_runtime: 'missing:guard' } });
  const a1 = { verdict: s1.results.find(r => r.host === FIXED)?.outcome, lanes: lanes(FIXED) };
  const f1 = sanity(s1);
  const r1 = { verdict: s1.results.find(r => r.host === GATE)?.outcome, gap: f1.find(f => f.host === GATE && f.kind === 'readiness-gap') ?? null, applied: apply(f1, GATE), lanes: lanes(GATE) };
  const l2 = { gap: f1.find(f => f.host === HAND && f.kind === 'readiness-gap') ?? null, applied: apply(f1, HAND), lanes: lanes(HAND) };
  await sweep({ [HAND]: OK });
  const restored = writeHost({ host: HAND, by: 'GUARDIAN', reason: 'readiness repaired', op: 'set', health: 'ready' }, { ledgerPath: ledger, now: now() }).result;
  await sweep({ [HAND]: OK });
  return { r1, a1, l2, l3: { restored, lanes: lanes(HAND) } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'READINESS-SANITY-LOOP', title: 'A role-check gap closes that role\'s lanes only (base verdict stays ready · no degrade while another role is served) · a host whose every role fails is degraded through the registry writer · repaired → admitted again', async run(ctx) {
    const r = await readinessSanityLoop(join(ctx.universeRoot, 'loop'));
    ctx.recorder.event('readiness.sanity.loop', r);
    const want: [string, boolean][] = [
      [`R1 base verdict ready · test-run admitted · hand/fleet closed: ${r.r1.verdict} ${JSON.stringify(r.r1.lanes)}`, r.r1.verdict === 'ready' && r.r1.lanes['test-run'] === null
        && r.r1.lanes['hand-placement'] !== null && !!r.r1.lanes['ta-launch']?.includes('git_identity')],
      [`R1 gap reported, no degrade: ${JSON.stringify(r.r1.gap)} · ${r.r1.applied}`, !!r.r1.gap && !r.r1.gap.action && r.r1.applied === 'none'],
      [`A1 aws5 shape: ready · test-run/tsc open · pregate held on gate_runtime: ${r.a1.verdict} ${JSON.stringify(r.a1.lanes)}`, r.a1.verdict === 'ready'
        && r.a1.lanes['test-run'] === null && r.a1.lanes.tsc === null && !!r.a1.lanes.pregate?.includes('gate_runtime') && r.a1.lanes['hand-placement'] !== null],
      [`L2 hand-only host degraded → zero lanes: ${JSON.stringify(r.l2)}`, r.l2.gap?.action === 'degrade' && r.l2.applied === 'applied' && Object.values(r.l2.lanes).every(v => v !== null)],
      [`L3 repaired → admitted: ${JSON.stringify(r.l3)}`, r.l3.restored === 'applied' && r.l3.lanes['hand-placement'] === null && r.l3.lanes['ta-launch'] === null],
    ];
    const bad = want.filter(([, ok]) => !ok).map(([d]) => d);
    return bad.length ? simWorldFailure(bad.join('\n'), bad[0]) : { ok: true };
  } },
];
