// 수호자 — the THIN resident body (FEDERATION-ORG-SYSTEM-1127 v2 · GUARDIAN-CHARTER-1127 §4 ①): one LLM-0 pulse every trigger
// tick (≤ 2 min · trigger guardian-pulse) that only aggregates the world (host load/ncpu · supervisor heartbeats), keeps the
// sub-agent KPI table, decides which sub-agent to spawn (event or cadence — one spawn line each, the parent reaps) and makes
// the final load-switch decision (writes the route the 임대관 proposed). The heavy work runs inside the sub-agents.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { ButlerMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SEAT, GUARDIAN_SUPERVISOR, planGuardian, runGuardian, type GuardianPorts, type GuardianView } from './body.js';
import { pickHost, probeHost, type HostProbe } from './hosts.js';
import { dueSubAgents, memorySpawnLedger, runSubAgents, worldEvents, type KpiRow, type SubAgentId, type SubAgentRunner, type SubAgentResult } from './subagents.js';
import { subTick } from '../kit/loop-sub/sub-harvest.js';
import { accountEntries, annotateRoutes, judgeFuel, type FuelRoutes, type UsageSnapshot } from './fuel.js';
import { credentialEntries, judgeKeys, type CredentialIn, type ExposureIn } from './keys.js';
import { codexAuthMeta, credentialId, packCredentialHomes, refreshAdvanced, refreshDue, reloginCard, unrefreshedSoon, type KeyCard, type KeyRefreshResult } from '../kit/credential-keeper/index.js';
import { duplicateOwnerAccounts, judgeRemoteMirror, ownerAccountName, type OwnerAccount, type RemoteMirrorVerdict, type RemoteProbe } from '../kit/credential-keeper/remote-mirror.js';
import { diffWorld, hostEntries, readPulseSnapshot, supervisorEntries, writePulseSnapshot, type SupervisorIn, type WorldChange, type WorldEntry } from './world.js';
import { gp, guardianDef, type GuardianSub } from './def.js';
import { mergeLadder, reconcileDetector, type DetectorObs, type LadderResult } from './ladder.js';
import { openGuardianSmart, type GuardianSmartReport } from './smart.js';
import { runKpiRollup } from '../kit/kpi/rollup.js';
import { reconcileOpenRouterBalanceIncident } from '../kit/or-balance/index.js';
import { runResourceCheck, type ActResult, type Row, type RunResult } from '../loop-agent/v3/resource-check.js';
import { liveApprovalFacts, reconcileGuardianEnvHands, type GuardianApprovalFact, type GuardianEnvHandsReport, type HandRoutesTable } from '../kit/mail-route/index.js';
import type { MsgStore } from '../msg/msg-store.js';
import { evaluateStandbyBaseline, type StandbyBaselineItem, type StandbyBaselineProbe, type StandbyBaselineVerdict, standbyProbeFailedVerdict } from '../kit/hq-standby/baseline.js';
import { withVoiceDoor } from '../kit/mail-door/voice-door.js';
import * as organs from '../kit/res-organs/index.js';
import { handsUnknown } from '../worker/census.js';

export interface PulseDeps {
  readonly stateRoot: string;
  readonly now: Date;
  /** GUARDIAN-PULSE-BUDGET: wall clock (ms) for the pulse budget — absent = Date.now (sims pass one that advances per sub). */
  clock?(): number;
  readonly memory: ButlerMemory;
  /** the guardian package dir (agent.yaml) — absent = the shipped graphs/loop-agents/guardian (sims run an edited copy) */
  readonly defDir?: string;
  probes(): HostProbe[];
  /** LAND-LANE-ROOM-BY-CAPACITY: write this pulse's probes into the hosts' world rows (hosts.ts writeHostFacts · health · load1 ·
   *  ncpu · leases · factsAt) — kit/resource-facts and the land lane read them · absent = not written (sims). Returns rows written. */
  hostFacts?(probes: readonly HostProbe[]): number;
  /** HAND-WORKTREE-AGE-HYGIENE (macrophage `hand-wt-age` step): every host's last hand tree pass ⊕ the next one started there ⊕ the
   *  disk hold written into its world row (hosts.ts handDiskSweep) · absent / null = no rows (unknown). */
  handDisk?(): readonly import('../kit/reap/hand-wt-age.js').HandDiskRow[] | null;
  /** <state>/status/llm-usage.json (#40354) — null = none yet */
  fuelSnapshot(): UsageSnapshot | null;
  /** one bounded `eln usage status-cache` (the 연료관 refreshes a stale snapshot) */
  refreshFuel(): void;
  /** credential metadata (names · expiry · last refresh — never values) */
  credentials(): CredentialIn[];
  /** KEYS-PROACTIVE-REFRESH — refresh one credential home by the CLI's own flow (times in/out, never values) · absent = card only */
  refreshKey?(home: string): KeyRefreshResult;
  /** KEYS-PROACTIVE-REFRESH — one HITL card per ref in the decisions ledger (the id · null = not raised → mail fallback) */
  raiseKeyCard?(card: KeyCard, ref: string): string | null;
  /** the existing secret-exposure scan in shadow mode (logs · decisions · context) */
  scanSecrets(): ExposureIn[];
  /** REMOTE-CRED-MIRROR-FRESH — the remote tab hosts (the els host ledger) · absent = no remote check this install */
  remoteHosts?(): string[];
  /** one bounded metadata probe of a remote host's codex mirror ⊕ static lease metas (never a value) · null = not reachable */
  remoteProbe?(host: string): RemoteProbe | null;
  /** owner-side `eln codex mirror push <host>` (refresh-free access copies · the owner's single refresh stays home) */
  mirrorPush?(host: string): { ok: boolean; line: string };
  /** owner-side `eln secret lease <ENV,…> --to <host> --ttl <h>` (the allow-list decides · values never printed) */
  leaseRenew?(host: string, envNames: readonly string[]): { ok: boolean; line: string };
  /** OWNER-ACCOUNT-DISTINCT — a short hash of the account id in one owner CODEX_HOME (never the id) · null = unknown */
  accountTag?(home: string): string | null;
  supervisors(): SupervisorIn[];
  post(key: string, to: string, body: string): number | null;
  /** the heavy view (process lists per host · supply) — built only when a sub-agent needs it */
  heavy(): { view: GuardianView; ports: GuardianPorts; close(): void };
  beat(saw: number): void;
  /** ALLOCATION-BUDGET 임대관 — take back allocations whose TTL passed without a release (alloc.reclaim rows); returns ids */
  reclaimAllocations?(): string[];
  /** GUARDIAN-SUBS 우체국·레일지기 — the installed rail commit (install.json) · absent/null = unknown. */
  installedSha?(): string | null;
  /** GUARDIAN-SUBS 연료관 — per usage account (`codex:third`) whether the llm-accounts decision still routes its subscription
   *  (`routed`) or any path at all (`routable` · credits), by pack provider for the dry check · absent/null = unknown. */
  fuelRoutes?(): FuelRoutes | null;
  /** LLM-PHASE-BY-GUARDIAN — the 연료관's phase ports (absent = no phase evaluation, e.g. sim worlds without a pack). */
  fuelPhase?(sent: Readonly<Record<string, string>>, mark: (key: string, value: string) => void): import('./fuel-phase-run.js').FuelPhasePorts;
  /** GUARDIAN-STATE-STALE-CREDITS — the incident port of the llm-state stall watch (absent = no watch, e.g. sim worlds without
   *  a ledger of their own · null = the incident policy is unreadable: the KPI and the log row still show the stall). */
  stateWatchIo?(): import('../kit/incident/index.js').IncidentIo | null;
  /** HQ-STANDBY-ALWAYS-READY (0.4.3 P1): standby HQ readiness probe folded into Guardian host-baseline. */
  standbyBaseline?(): StandbyBaselineProbe | null;
  /** Optional bounded remediation per red standby baseline item before opening `hq-standby-not-ready`. */
  remediateStandbyItem?(host: string, itemId: StandbyBaselineItem['id']): { ok: boolean; detail: string };
  /** STATE-CONVERGE — the generic kind's target ports (exec on self / a federation host · the host ledger) · absent = the
   *  state-converge subs report «no port» (sims without hosts never ssh) */
  converge?(): Pick<import('../loop-agent/v3/state-converge.js').ConvergePorts, 'exec' | 'ledgerHosts' | 'selfHost' | 'appendLedger'>;
  /** GUARDIAN-HAND-SLA-ENV — mail store for direct env-reason ✋ self-answer ⊕ loopHands SLA handoff · absent = skipped. */
  envHandsStore?(): MsgStore | null;
  /** GUARDIAN-HAND-SLA-ENV — structured approval facts (decisions ledger) for APPROVAL_PENDING direct answers. */
  approvalFacts?(): readonly GuardianApprovalFact[];
  /** GUARDIAN-HAND-SLA-ENV — optional hand-routes table override (tests/sims). */
  handRoutesTable?(): HandRoutesTable;
  /** GUARDIAN-HAND-SLA-ENV — federation ladder parent lookup for loopHands coordinator fallback. */
  parentOf?(): ((seat: string) => string) | null;
  /** GUARDIAN-FULL-ELAN — the RES lease ledger dir (res-graphs resRoot) · absent = no vm organs (sims without RES). */
  resRoot?(): string;
  /** GUARDIAN-FULL-ELAN — the providers' live state of these cloud hosts (kit/res-organs/live) · null = unknown (never «absent»). */
  cloudStates?(hosts: readonly string[]): ReadonlyMap<string, import('../kit/res-organs/index.js').CloudState> | null;
  /** GUARDIAN-FULL-ELAN · WORKER-UNIFY: idle = the census — the ONE worker census (src/worker/census.ts liveWorkerCensus, read
   *  once before the sync pulse) · null / absent = hands unknown (no hand rows · supply idle unknown — never 0). */
  census?(): import('../worker/census.js').WorkerCensus | null;
  /** GUARDIAN-FULL-ELAN swarm — start one child Elan of a template, detached (`eln elan run <template> --goal …`) · absent = the
   *  child is not started (the guardian's own TTL reclaim still runs on the lease). */
  spawnElan?(template: string, goal: string): { ok: boolean; line: string };
  /** GUARDIAN-FULL-ELAN input cut — the stage's cap a consumer reads now (kit/stage-slots live readers) · null = unknown. */
  stageCap?(stage: string): number | null;
  /** GUARDIAN-V4 child (`eln loop guardian sub <id>`): run this one sub and return its result — the picks, the reclaim, the
   *  ✋ pass, the route and the snapshot stay the body's. */
  onlySub?: SubAgentId;
  /** GUARDIAN-V4 detached subs (agent.yaml sub_detached 1): the due subs leave as children (sub-harvest subTick) and are
   *  harvested on a later pulse · absent/null = inline, as before. */
  subLaunch?(): { dir: string; argvFor(agent: SubAgentId): readonly string[] | null; budgetMs: number; retryMax: number } | null;
  /** GUARDIAN-KPI-ACT (kit/review-host-caps) — the review wait ⊕ the routable hosts' facts and caps · absent / null = no rows. */
  reviewHostCaps?(): import('../kit/review-host-caps/live.js').ReviewHostCapsInputs | null;
  /** GUARDIAN-KPI-ACT — raise one host's heavy-slot review cap from → to (POOL-CAPS ⊕ caps-sync) · absent = no port. */
  setReviewHostCap?(host: string, from: number, to: number, policy: import('../kit/review-host-caps/index.js').ReviewHostCapsPolicy): { ok: boolean; line: string };
  /** GUARDIAN-KPI-ACT — one status line to the bus (kind status · kit/bus-post) · null = not posted · absent = no port. */
  busStatus?(key: string, body: string): number | string | null;
  /** GUARDIAN-KPI-ACT (kit/supervised-graphs) — the supervised graphs' registry state · null = registry unreadable. */
  supervisedGraphs?(supervises: readonly import('../kit/supervised-graphs/index.js').SupervisedIn[]): import('../kit/supervised-graphs/index.js').SupervisedGraph[] | null;
  /** GUARDIAN-KPI-ACT — register one supervised graph's declaration (create only · the register doors). */
  registerGraph?(file: string): { ok: boolean; line: string };
}

export interface PulseReport {
  readonly at: string; readonly level: string; readonly changes: WorldChange[]; readonly spawned: string[]; readonly reaped: string[]; readonly kpi: KpiRow[]; readonly route: string | null;
  /** GUARDIAN-PULSE-BUDGET: subs that were due but not started (the pulse was past pulse_budget_sec) · absent = none */
  readonly deferred?: string[];
  /** GUARDIAN-PULSE-BUDGET: wall time of the body (ms) ⊕ of each inline sub that ran (the slow one is named, not guessed) */
  readonly elapsedMs?: number;
  readonly subMs?: Readonly<Record<string, number>>;
  /** GUARDIAN-SUBS: detector ladders this pulse (kit/case-ledger guardian-<sub>) — opened · acting · resolved · escalated */
  readonly cases?: LadderResult;
  /** GUARDIAN-V3-SMART: plan lines that changed an action · lessons created · knowhow promoted · retro written */
  readonly smart?: GuardianSmartReport;
  /** GUARDIAN-HAND-SLA-ENV: direct fact-based env ✋ answers ⊕ loopHands SLA handoffs this pulse */
  readonly envHands?: GuardianEnvHandsReport;
  /** where the definition came from (agent.yaml · last-known-good) */
  readonly def?: string;
  /** HQ-STANDBY-ALWAYS-READY: evaluated standby HQ readiness baseline for the `hq_standby` board row. */
  readonly standbyBaseline?: StandbyBaselineVerdict;
  /** GUARDIAN-FULL-ELAN: what the resident organs read after the pulse (kit/elan-resident/pulse runPulseElan) — the sub-KPI
   *  breach count · the facet (demand the subs do not count ⊕ the body's own choices) · this pulse's OK acts · the picks it ran. */
  readonly elan?: { readonly value: number | null; readonly unobservable?: string; readonly facts: readonly string[]; readonly facet: GuardianElanFacet; readonly acted: Readonly<Record<string, string>>; readonly ranPicks: readonly string[] };
  /** GUARDIAN-V4 child: the one sub's result (onlySub) */
  readonly subResult?: SubAgentResult;
  /** GUARDIAN-V4 detached: subs whose retries ran out this pulse (one incident line each to the L0) */
  readonly subIncidents?: readonly string[];
}

/** The facet the guardian hands kit/elan-resident (ELAN-INTELLIGENCE-CONTRACT: ⊕ organ candidates · typed KPIs · declines · pick results). */
export type GuardianElanFacet = ReturnType<typeof organs.resourceFacet> & {
  readonly organChoices: ReadonlyArray<{ action: string; target: string; why: string }>;
  readonly kpis: readonly import('../kit/elan-resident/contract.js').ContractKpi[];
  readonly declined: Readonly<Record<string, string>>;
  readonly pickResults: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>>;
};

/** ELAN-INTELLIGENCE-CONTRACT: organs that act on sensor rows (organ → the row kind and the status that means «this row can be
 *  acted on») — the ladder runs them on a breach (GUARDIAN-KPI-ACT); the contract reads the rows for choices and declines. */
const ORGAN_ROWS: Readonly<Record<string, { kind: string; status: string }>> = { 'review-cap-raise': { kind: 'review-host', status: 'raise' } };
/** KPIs the facet leaves out: the card KPI (guardian-cli passes it as obs.kpi) and the contract's own defect file (written after). */
const CONTRACT_SELF_KPIS: ReadonlySet<string> = new Set(['subs_kpi_breached', 'elan_contract_defects']);

export function runResidentPulse(d: PulseDeps): PulseReport {
  const at = d.now.toISOString(); const nowMs = d.now.getTime();
  // GUARDIAN-PULSE-BUDGET (12-06 03:01–04:31Z: six pulses in a row killed at the 600 s node timeout — nothing was recorded, so the
  // world rows · KPI · route went stale for the whole federation): past pulse_budget_sec no further sub starts this pulse — it is
  // named in `deferred`, keeps its last KPI row and is due again next pulse. The pulse always reaches its snapshot and route.
  const clock = d.clock ?? Date.now; const t0 = clock();
  const overBudget = (): boolean => clock() - t0 > gp('pulse_budget_sec') * 1000;
  const deferred: string[] = []; const subMs: Record<string, number> = {};
  const mem = d.memory; const level = mem.level().level;
  // GUARDIAN-V3-SMART: the ONE definition (graphs/loop-agents/guardian/agent.yaml) — refused → last-known-good ⊕ one L0 card
  const def = guardianDef({ stateRoot: d.stateRoot, ...(d.defDir ? { dir: d.defDir } : {}) });
  const l0 = (() => { try { return (require('../loop-agent/v3/agent-yaml.js') as typeof import('../loop-agent/v3/agent-yaml.js')).supervisorSeat(def.compiled?.supervisor ?? { duty: 'resource-supervision' }, GUARDIAN_SUPERVISOR); } catch { return GUARDIAN_SUPERVISOR; } })();
  if (def.source !== 'agent.yaml') {
    try { const r = (require('../loop-agent/v3/agent-yaml.js') as typeof import('../loop-agent/v3/agent-yaml.js')).refusalReport(GUARDIAN_ID, def.errors, l0); d.post(r.key, r.to, `${r.body} · 지금 ${def.source === 'last-known-good' ? '마지막 정상 정의(agent.lkg.json)로 돈다' : '정의 없음 — 맥박이 멈춘다'}`); } catch { /* the pulse still runs */ }
  }
  // GUARDIAN-FULL-ELAN voice: every line to the L0 / OP goes through the one door the agent.yaml declares (voice.door) — only
  // the first-class prefixes (budget · security · the ladder's last card) reach OP at once; the rest ride the COS bundle.
  d = { ...d, post: withVoiceDoor(def.compiled?.voice.door ?? null, [l0, 'OP'], d.post) };
  // ① aggregate (always — even shadow/off records the world)
  const prev = readPulseSnapshot(d.stateRoot);
  // 연료관: an account the llm-accounts decision already took off the subscription route is normalized (phase-set), not a miss
  const routes = (() => { try { return d.fuelRoutes?.() ?? null; } catch { return null; } })();
  let creds: CredentialIn[] = (() => { try { return d.credentials(); } catch { return []; } })();
  const probes = d.probes();
  // LAND-LANE-ROOM-BY-CAPACITY (12-01 18:17): the probes reached last-pulse.json only — the world registry never got a load, so
  // every land lane host was «unmeasured → 1 slot» (cap 4 with 169 ready). Write them each pulse (changed rows only · never throws).
  try { d.hostFacts?.(probes); } catch { /* the pulse still aggregates */ }
  let world: WorldEntry[] = [...hostEntries(probes, at), ...supervisorEntries(d.supervisors(), d.now), ...annotateRoutes(accountEntries(d.fuelSnapshot(), nowMs), routes), ...credentialEntries(creds, nowMs)];
  const changes = diffWorld(prev?.world ?? [], world, at);
  if (changes.length) mem.appendCase({ at, kind: 'world', subject: `${changes.length} change(s)`, why: changes.slice(0, 8).map(c => `${c.kind}:${c.id} ${c.from ?? '∅'}→${c.to ?? '∅'}`).join(' · '), decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR });
  let kpi: KpiRow[] = prev?.kpi ?? [];
  // HQ-STANDBY-ALWAYS-READY: fold standby HQ host-baseline checks into every pulse (with bounded auto-remediation).
  let standbyBaseline: StandbyBaselineVerdict | undefined = d.standbyBaseline
    ? undefined : standbyProbeFailedVerdict('standby-host', 'baseline probe not configured');
  if (d.standbyBaseline) {
    try {
      let probe = d.standbyBaseline();
      if (!probe) { standbyBaseline = standbyProbeFailedVerdict("standby-host", "probe returned null"); } else {
        let verdict = evaluateStandbyBaseline(probe);
        if (!verdict.ready && level !== 'off' && level !== 'shadow' && d.remediateStandbyItem) {
          let attempted = false;
          for (const item of verdict.items) {
            if (!item.ok) {
              attempted = true;
              try { d.remediateStandbyItem(probe.host, item.id); } catch { /* re-probe observes actual state */ }
            }
          }
          if (attempted) {
            const refreshed = d.standbyBaseline();
            if (refreshed) {
              probe = refreshed;
              verdict = evaluateStandbyBaseline(refreshed);
            } else {
              verdict = standbyProbeFailedVerdict(probe.host, 're-probe returned null');
            }
          }
        }
        standbyBaseline = verdict;
        if (!verdict.ready && verdict.incidentKey && level !== 'off' && level !== 'shadow') {
          const details = verdict.items.filter((i) => !i.ok).map((i) => `${i.id}(${i.detail})`).join(' · ');
          d.post(verdict.incidentKey, l0, `[수호자 · ${verdict.incidentKey}] ${verdict.situationLine}${details ? ` — ${details}` : ''}`);
        }
      }
    } catch (err) { standbyBaseline = standbyProbeFailedVerdict("standby-host", String((err as Error)?.message ?? err).slice(0, 120)); /* probe failure keeps the board row non-green without stopping the pulse */ }
  }
  const report = (spawned: string[], reaped: string[], route: string | null): PulseReport => ({
    at, level, changes, spawned, reaped, kpi, route,
    ...(standbyBaseline ? { standbyBaseline } : {}),
  });
  if (level === 'off' || level === 'shadow') { writePulseSnapshot(d.stateRoot, { at, world, kpi }); d.beat(changes.length); return report([], [], null); }
  // ② decide spawns
  const state = mem.readState();
  const lastSpawn: Record<string, string> = {};
  for (const [k, v] of Object.entries(state.sent)) if (k.startsWith('spawn:')) lastSpawn[k.slice(6)] = v;
  // LLM-PHASE-BY-GUARDIAN: LLM-0 probe every tick — a level/phase/floor change spawns the 연료관 at once (event fuel-level).
  const phaseMarks: Record<string, string> = {};
  const phasePorts = d.fuelPhase?.(state.sent, (k, v) => { phaseMarks[k] = v; });
  let fuelLevel = false;
  if (phasePorts) { try { fuelLevel = (require('./fuel-phase-run.js') as typeof import('./fuel-phase-run.js')).fuelPhaseDue(phasePorts); } catch { fuelLevel = false; } }
  // REMOTE-CRED-MIRROR-FRESH: an owner home whose last_refresh moved since the last pulse → the 열쇠지기 pushes the mirrors now
  const prevRefresh = new Map((prev?.world ?? []).filter(e => e.kind === 'credential').map(e => [e.id, e.lastSeen ?? null] as const));
  const ownerRefreshed = world.some(e => e.kind === 'credential' && !!e.lastSeen && !!prevRefresh.get(e.id) && Date.parse(e.lastSeen) > Date.parse(prevRefresh.get(e.id)!));
  const due = dueSubAgents(worldEvents(world, { fuelLevel, ownerRefreshed }), lastSpawn, nowMs);
  // ③ the subs (CODE-BODY-TO-KIND): every sub runs on its shared kind (agent.yaml subs[].kind) — kpi-rollup (kit/kpi) or
  // resource-check (src/loop-agent/v3/resource-check.ts). What a sub looks at, what normal is, which card goes to whom with
  // what text and how often, and how its KPI reads are its params block; this body only gives the kinds its sensors (rows)
  // and its action ports (the effects, named by the agent.yaml action ids). The heavy view is shared, built lazily, closed at the end.
  let heavy: ReturnType<PulseDeps['heavy']> | null = null;
  const H = () => (heavy ??= d.heavy());
  let proposedRoute: ReturnType<typeof pickHost> | null = null;
  const mine: Record<string, string> = {}; // sub-agents write their own state; the body merges only its marks at the end
  // GUARDIAN-SUBS: every detector of a sub reconciles what it saw (kit/case-ledger) · GUARDIAN-V3-SMART: plan ⊕ outcome rows
  const smart = (() => { try { return openGuardianSmart({ stateRoot: d.stateRoot, now: d.now, def, l0, address: GUARDIAN_SEAT }); } catch { return null; } })();
  const ladders: LadderResult[] = [];
  const lports = { stateRoot: d.stateRoot, now: d.now, l0, by: GUARDIAN_SEAT, post: (k: string, to: string, b: string) => d.post(k, to, b) };
  const ladder = (sub: SubAgentId, detector: string, obs: readonly DetectorObs[], o: { complete?: boolean; ownCard?: boolean } = {}) => {
    const spec = def.subs.find(x => x.id === sub); const det = spec?.detectors.find(x => x.id === detector);
    if (!spec || !det) return;
    try { ladders.push(reconcileDetector({ sub: { id: sub, name: spec.name }, det, obs, ports: lports, ...o })); } catch { /* fail-open: the subject is seen again next spawn */ }
  };
  // ── sensors: the world rows ⊕ the rows derived from them (usage summary · pack providers · CLI credential homes · the
  //    credential summary · the exposure scan · the reap result). Unknown here (no sensor this spawn) = null.
  let exposures: ExposureIn[] | null = null;
  const scan = (): ExposureIn[] => (exposures ??= d.scanSecrets());
  let reapRows: Row[] | null = null;
  let handDiskRows: Row[] | null = null;
  // REMOTE-CRED-MIRROR-FRESH sensors: the owner's own codex homes (names · exp · last_refresh) vs each remote tab host's disk
  const ownerAccounts = (): OwnerAccount[] => creds.flatMap(c => { const a = ownerAccountName(c.provider); return a ? [{ account: a, expiresAt: c.expiresAt, lastRefresh: c.lastRefresh, connected: c.connected }] : []; });
  const remotePolicy = () => ({ minLeftH: gp('remote_cred_min_left_h'), lagMin: gp('remote_cred_lag_min'), leaseRenewBeforeH: gp('remote_lease_renew_before_h') });
  let remote: Map<string, RemoteMirrorVerdict> | null = null;
  const judgeHost = (host: string): RemoteMirrorVerdict => {
    let probe: RemoteProbe | null; try { probe = d.remoteProbe!(host); } catch { probe = null; }
    return judgeRemoteMirror(host, probe, ownerAccounts(), nowMs, remotePolicy());
  };
  const remoteRows = (): Row[] | null => {
    if (!d.remoteHosts || !d.remoteProbe) return null;
    if (!remote) { let hosts: string[]; try { hosts = d.remoteHosts(); } catch { return null; } remote = new Map(hosts.map(h => [h, judgeHost(h)] as const)); }
    return [...remote.values()].map(v => ({ kind: 'remote-credential', id: v.host, owner: null, status: v.status,
      facts: { mirror: v.mirror, lease: v.lease, why: v.why, missing: v.missing, noConfig: v.noConfig, stale: v.stale, refreshLeak: v.refreshLeak, deadLeases: v.deadLeases, minLeftH: v.minLeftH } }));
  };
  // ── GUARDIAN-FULL-ELAN sensors (read once per pulse · null = unknown, never «none») ──
  const vmPolicy = (): organs.VmOrgansPolicy => ({ flapWindowMin: gp('vm_flap_window_min'), flapFails: gp('vm_flap_fails'), startFailWindowMin: gp('vm_start_fail_window_min'), drainStaleMin: gp('vm_drain_stale_min') });
  type VmView = { root: string; leases: organs.LeaseLike[]; catalog: organs.CatalogHostLike[]; cloud: ReadonlyMap<string, organs.CloudState> | null; hostRows: Row[] };
  let vmView: VmView | null | undefined;
  let cloudSeen: { states: ReadonlyMap<string, organs.CloudState> | null } | null = null;   // one cloud list per pulse
  const vm = (refresh = false): VmView | null => {
    if (vmView !== undefined && !refresh) return vmView;
    if (!d.resRoot) return (vmView = null);
    try {
      const root = d.resRoot();
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      const cap = require('../res-graphs/capacity.js') as typeof import('../res-graphs/capacity.js');
      const leases = burst.loadLeases(root); const catalog = cap.loadCatalog(root);
      const cloudHosts = catalog.filter(h => h.kind === 'cloud').map(h => h.host);
      cloudSeen ??= { states: (() => { try { return d.cloudStates?.(cloudHosts) ?? null; } catch { return null; } })() };
      const cloud = cloudSeen.states;
      const hostRows = organs.vmHostRows({ catalog, leases, holds: organs.activeHolds(root, nowMs), absent: organs.readAbsent(root), cloud, nowMs, policy: vmPolicy() });
      return (vmView = { root, leases, catalog, cloud, hostRows });
    } catch { return (vmView = null); }
  };
  // WORKER-UNIFY: idle = the census — hand rows ⊕ the supply idle read the one census; a census whose pane listing or hand pool
  // could not be read is unknown (null), never «0 idle»
  let censusSeen: { c: import('../worker/census.js').WorkerCensus | null } | null = null;
  const census = (): import('../worker/census.js').WorkerCensus | null => {
    if (censusSeen) return censusSeen.c;
    let c: import('../worker/census.js').WorkerCensus | null; try { c = d.census?.() ?? null; } catch { c = null; }
    if (c && handsUnknown(c)) c = null;   // census.ts handsUnknown — the one «hands unknown» rule
    return (censusSeen = { c }).c;
  };
  let handRows: Row[] | null | undefined;
  const hands = (): Row[] | null => {
    if (handRows !== undefined) return handRows;
    const c = census();
    if (!c) return (handRows = null);
    const cloudHosts = new Set((vm()?.catalog ?? []).filter(h => h.kind === 'cloud').map(h => h.host));
    return (handRows = organs.censusHandRows(c, c.policy, cloudHosts, nowMs));   // the census's own assignable rule
  };
  const supply = (): Row[] | null => {
    const c = census();
    type PoolSnap = { waiting?: { ready?: number } };
    const snap = ((): PoolSnap | null => { try { return JSON.parse(readFileSync(join(d.stateRoot, 'loop-agents', 'guardian', 'hand-pool.json'), 'utf8')) as PoolSnap; } catch { return null; } })();
    if (!snap && !c) return null;
    const w = snap?.waiting ?? {};
    return [organs.supplyRow(typeof w.ready === 'number' ? w.ready : null, c?.kpi ?? null, hands() ?? [])];
  };
  // GUARDIAN-KPI-ACT sensors — review_slot_wait_p50 → per-host review caps (kit/review-host-caps) · the supervised graphs that
  // were never registered (kit/supervised-graphs · their snapshot = a KPI «?» until they fire)
  type ReviewView = { inputs: import('../kit/review-host-caps/live.js').ReviewHostCapsInputs; plan: import('../kit/review-host-caps/index.js').ReviewHostPlan };
  let reviewView: ReviewView | null | undefined;
  const reviewDone: string[] = [];
  const review = (): ReviewView | null => {
    if (reviewView !== undefined) return reviewView;
    let inputs: ReviewView['inputs'] | null; try { inputs = d.reviewHostCaps?.() ?? null; } catch { inputs = null; }
    if (!inputs) return (reviewView = null);
    const rhc = require('../kit/review-host-caps/index.js') as typeof import('../kit/review-host-caps/index.js');
    return (reviewView = { inputs, plan: rhc.planReviewHostCaps({ waitP50: inputs.waitP50, target: gp('review_slot_wait_p50_max'), hosts: inputs.hosts, policy: inputs.policy }) });
  };
  let supervisedRows: Row[] | null | undefined;
  const supervised = (): Row[] | null => {
    if (supervisedRows !== undefined) return supervisedRows;
    if (!d.supervisedGraphs) return (supervisedRows = null);
    let got: import('../kit/supervised-graphs/index.js').SupervisedGraph[] | null;
    try { got = d.supervisedGraphs(def.compiled?.supervises ?? []); } catch { got = null; }
    return (supervisedRows = got ? got.map(g => ({ kind: 'supervised-graph', id: g.graph, owner: null, status: g.status, facts: { file: g.file, kpis: g.kpis.join(',') || '-' } })) : null);
  };
  const pctOf = (e: WorldEntry) => (typeof e.facts.used === 'number' ? `${Math.round((e.facts.used as number) * 100)}%` : '?');
  const rows = (kind: string): readonly Row[] | null => {
    if (kind === 'review-host') { const v = review(); return v ? v.plan.rows.map(r => ({ kind, id: r.host, owner: null, status: r.status, facts: { cap: r.cap, to: r.to, bound: r.bound, loadPerCpu: r.loadPerCpu, idle: r.idle, why: r.why, waitP50: v.plan.waitP50, target: v.plan.target } })) : null; }
    if (kind === 'review-rebalance') {
      const v = review(); if (!v) return null;
      const status = reviewDone.length ? 'raised' : v.plan.stuck ? 'stuck' : v.plan.violated ? 'violated' : 'ok';
      return [{ kind, id: 'review', owner: null, status, facts: { waitP50: v.plan.waitP50, target: v.plan.target, done: reviewDone.join(' · '), raises: reviewDone.length } }];
    }
    if (kind === 'supervised-graph') return supervised();
    if (kind === 'fuel') {
      const v = judgeFuel(world); const has = world.some(e => e.kind === 'account');
      return [{ kind, id: 'llm-usage', owner: null, status: v.stale ? 'stale' : has ? 'ok' : 'missing', facts: { value: v.value, stale: v.stale, has, stuck: v.stuck, low: v.low, dry: v.dry, floorGone: v.floorGone } }];
    }
    if (kind === 'provider') {
      if (!routes) return null;
      const dry = judgeFuel(world).dry;
      return Object.keys(routes.providers).map(prov => ({ kind, id: prov, owner: null, status: dry.includes(prov) ? 'dry' : 'ok',
        facts: { route: routes.providers[prov]!.join(' → ') || '(크레딧만)', accounts: world.filter(e => e.kind === 'account' && e.facts.pack === prov).map(e => `${e.id} ${pctOf(e)}${e.facts.resetsIn ? ` 리셋 ${String(e.facts.resetsIn)}` : ''}`).join(' · ') } }));
    }
    if (kind === 'credential-home') return creds.filter(c => c.home).map(c => {
      const due = refreshDue(c, nowMs, { beforeH: gp('key_refresh_before_h'), afterDays: gp('key_refresh_after_days') });
      return { kind, id: credentialId(c), owner: null, status: due ? 'due' : 'ok', facts: { home: c.home, refreshable: c.refreshable ?? null, refreshDue: due } };
    });
    if (kind === 'keys') return [{ kind, id: 'credentials', owner: null, status: 'ok', facts: { value: judgeKeys(world, scan()).value, soon: unrefreshedSoon(creds, nowMs, gp('key_refresh_before_h')).map(credentialId) } }];
    if (kind === 'exposure') return scan().map(x => ({ kind, id: `${x.store}:${x.rowId}`, owner: null, status: 'exposed', facts: { ...x, prefixLen: x.prefix.length } }));
    if (kind === 'reap-host') return reapRows;
    if (kind === 'hand-disk-host') return handDiskRows;
    if (kind === 'remote-credential') return remoteRows();
    if (kind === 'owner-account') {
      if (!d.accountTag) return null;
      const tagged = creds.flatMap(c => { const a = ownerAccountName(c.provider); if (!a || !c.home) return []; let tag: string | null; try { tag = d.accountTag!(c.home); } catch { tag = null; } return [{ account: a, tag }]; });
      const dups = duplicateOwnerAccounts(tagged);
      return [{ kind, id: 'owner-homes', owner: null, status: dups.length ? 'duplicate' : 'ok', facts: { dups, homes: tagged.length, unknown: tagged.filter(t => !t.tag).map(t => t.account) } }];
    }
    // GUARDIAN-FULL-ELAN receptors (kit/res-organs): the RES lease ledger · the cloud lists · the live panes → rows
    if (kind === 'vm-host') { const v = vm(); return v ? v.hostRows : null; }
    if (kind === 'vm-lease') { const v = vm(); return v ? organs.vmLeaseRows(v.leases, v.cloud, nowMs, vmPolicy()) : null; }
    if (kind === 'swarm-child') { const v = vm(); return v ? organs.swarmRows(organs.readSwarm(d.stateRoot), v.leases, nowMs, gp('swarm_reclaim_grace_min')) : null; }
    if (kind === 'hand') return hands();
    if (kind === 'supply') return supply();
    return world.filter(e => e.kind === kind);
  };
  // ── action ports (the effects only — when, on what and how often is the sub's params block) ──
  const firePorts: Record<string, (t: { region: string; key: string; fire?: string; cause?: string }, args: Readonly<Record<string, unknown>>) => ActResult> = {
    // ladder ② input cut — lower the consumer-read cap of the declared stages one step for a while (GATE-DESK pregate · DSP hands)
    'input-cut': (t, args) => {
      const stages = Array.isArray(args.stages) ? args.stages.filter((x): x is string => typeof x === 'string') : [];
      const done: string[] = [];
      for (const stage of stages) {
        let current: number | null; try { current = d.stageCap?.(stage) ?? null; } catch { current = null; }
        if (current !== null && current <= 1) continue;   // already at the floor — nothing to cut here
        const c = organs.writeClamp(d.stateRoot, { stage, current, step: gp('fire_input_cut_step'), untilMs: nowMs + gp('fire_input_cut_ttl_min') * 60_000, why: `${t.fire ?? t.key} ${t.cause ?? ''}`.trim(), at }, nowMs);
        done.push(`${stage} ${current ?? '?'}→${c.cap} (~${c.until.slice(11, 16)}Z)`);
      }
      smart?.record({ action: 'input-cut', target: t.key, kind: t.region, ok: done.length > 0, line: done.join(' · ') || 'every stage at its floor' });
      return { ok: done.length > 0, line: done.length ? `입력 줄이기 ${done.join(' · ')}` : '모든 단계가 이미 바닥 — 줄일 입력 없음' };
    },
    // ladder ③ VM burst — inside the month cap and the per-day count · the lease graph starts/verifies/stops it · one child Elan
    // carries its life (vm-burst template) · the guardian reclaims it at TTL whatever the child did (swarm-child rows)
    'vm-burst': (t) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음(이 설치)' };
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      const spendKit = require('../res-graphs/spend.js') as typeof import('../res-graphs/spend.js');
      const budget = spendKit.readResBudget(); const month = spendKit.monthSpend(v.leases as import('../res-graphs/burst.js').Lease[], d.now, budget);
      const ttlMin = gp('fire_vm_burst_ttl_min');
      const pick = organs.pickBurst({ catalog: v.catalog, leases: v.leases, hostRows: v.hostRows, spend: { estKrw: month.estKrw, capKrw: month.capKrw, usdKrw: month.usdKrw }, nowMs, requester: GUARDIAN_SEAT,
        policy: { ttlMin, perDayMax: gp('fire_vm_burst_per_day_max') } });
      if ('refused' in pick) { smart?.record({ action: 'vm-burst', target: t.key, kind: t.region, ok: false, line: pick.why }); return { ok: false, line: `VM 버스트 안 함(${pick.refused}) — ${pick.why}` }; }
      const lease = burst.requestLease(v.root, { host: pick.host, ttlMin, reason: `guardian ${t.fire ?? t.key} ${t.cause ?? ''}`.trim(), requester: GUARDIAN_SEAT, ratePerHourUsd: pick.rateUsd }, d.now);
      let spawn = 'no elan port';
      try { const r = d.spawnElan?.('vm-burst', `burst ${pick.host} lease ${lease.id} ttl ${ttlMin}m for ${t.key}`); if (r) spawn = r.line; } catch (e) { spawn = `spawn threw ${String(e).slice(0, 80)}`; }
      organs.recordChild(d.stateRoot, { id: `vm-burst:${lease.id}`, template: 'vm-burst', host: pick.host, lease: lease.id, startedAt: at, ttlMin, spawn });
      vm(true);
      smart?.record({ action: 'vm-burst', target: pick.host, kind: 'host', ok: true, line: `${lease.id} ₩${pick.costKrw} ${spawn}` });
      return { ok: true, line: `VM 버스트 ${pick.host} 임대 ${lease.id} · ${ttlMin}분 · ₩${pick.costKrw} 상한 안 · 자식 엘란 ${spawn}` };
    },
  };
  const actPorts: Record<string, (row: Row) => ActResult> = {
    // GUARDIAN-FULL-ELAN vm sub ports (kit/res-organs) — every effect has its undo (a hold expires · the overlay clears · the note)
    'flap-hold': (row) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      const why = row.status === 'start-failed' ? `start failed (${String(row.facts.reason)})` : `${String(row.facts.fails)} failed leases in ${String(row.facts.windowMin)}m`;
      const h = organs.writeHold(v.root, { host: row.id, untilMs: nowMs + gp('vm_flap_hold_min') * 60_000, why, by: GUARDIAN_SEAT, at }, nowMs);
      vm(true);
      smart?.record({ action: 'flap-hold', target: row.id, kind: 'vm-host', ok: true, line: `until ${h.until}` });
      return { ok: true, line: `hold ${row.id} until ${h.until.slice(11, 16)}Z — ${why}`, log: `flap-hold ${row.id}` };
    },
    'catalog-mark': (row) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      if (row.status === 'returned') { const ok = organs.clearAbsent(v.root, row.id); vm(true); return { ok, line: `${row.id} listed again — the catalog offers it`, log: `catalog-clear ${row.id}` }; }
      const a = organs.setAbsent(v.root, row.id, `cloud list (${String(row.facts.cloud)})`, at); vm(true);
      smart?.record({ action: 'catalog-mark', target: row.id, kind: 'vm-host', ok: true, line: `absent since ${a.since}` });
      return { ok: true, line: `${row.id} not leasable — absent from the cloud list since ${a.since}`, log: `catalog-mark ${row.id}` };
    },
    'lease-close': (row) => {
      const verdict = organs.closeVerdict(row);
      if (!verdict.ok) return { ok: false, line: verdict.why };
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      let done = false;
      try {
        done = burst.withLeaseLock(v.root, 'guardian', () => {
          const l = burst.loadLeases(v.root).find(x => x.id === row.id);
          if (!l || l.state !== 'draining') return false;
          burst.updateLease(v.root, row.id, { state: 'stopped', stoppedAt: at, note: verdict.note });
          burst.receipt(v.root, { kind: 'lease-auto-closed', lease: row.id, host: row.facts.host, by: GUARDIAN_SEAT, undo: verdict.undo }, d.now);
          try { burst.revokePermit(v.root, String(row.facts.host)); burst.unregisterBurstHost(v.root, String(row.facts.host)); } catch { /* no permit / room line */ }
          return true;
        });
      } catch { done = false; }
      vm(true);
      smart?.record({ action: 'lease-close', target: row.id, kind: 'vm-lease', ok: done, line: verdict.note });
      return done ? { ok: true, line: verdict.note, log: `lease-close ${row.id}` } : { ok: false, line: 'lease lock busy or the lease moved — next spawn' };
    },
    'swarm-reclaim': (row) => {
      const v = vm(); if (!v) return { ok: false, line: '임대 원장 없음' };
      const burst = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      let line: string;
      try { const l = burst.markRequesterDone(v.root, String(row.facts.lease), d.now); line = `${l.id} ${l.state} (TTL ${String(row.facts.ttlMin)}m 지남 → 반납)`; }
      catch (e) { return { ok: false, line: `반납 실패 ${String(e).slice(0, 80)}` }; }
      organs.markReclaimed(d.stateRoot, row.id, line, at); vm(true);
      smart?.record({ action: 'swarm-reclaim', target: row.id, kind: 'swarm-child', ok: true, line });
      return { ok: true, line, log: `swarm-reclaim ${row.id}` };
    },
    // GUARDIAN-KPI-ACT — one host's review cap +step inside its own bound (the plan) · the port writes POOL-CAPS ⊕ caps-sync
    ...(d.setReviewHostCap ? { 'review-cap-raise': (row: Row): ActResult => {
      const v = review(); const plan = v?.plan.raises.find(x => x.host === row.id);
      if (!v || !plan) return { ok: false, line: `${row.id} 계획 없음` };
      let r: { ok: boolean; line: string };
      try { r = d.setReviewHostCap!(plan.host, plan.from, plan.to, v.inputs.policy); } catch (e) { r = { ok: false, line: `raise threw ${String(e).slice(0, 80)}` }; }
      if (r.ok) reviewDone.push(`${plan.host} ${plan.from}→${plan.to}`);
      smart?.record({ action: 'review-cap-raise', target: plan.host, kind: 'review-host', ok: r.ok, line: r.line.slice(0, 200), why: String(row.facts.why) });
      return { ok: r.ok, line: r.line, log: `review-cap-raise ${plan.host} ${r.ok ? `${plan.from}→${plan.to}` : 'failed'}` };
    } } : {}),
    ...(d.registerGraph ? { 'register-graph': (row: Row): ActResult => {
      const file = typeof row.facts.file === 'string' ? row.facts.file : null;
      if (!file) return { ok: false, line: `${row.id} 선언 파일 없음` };
      let r: { ok: boolean; line: string };
      try { r = d.registerGraph!(file); } catch (e) { r = { ok: false, line: `register threw ${String(e).slice(0, 80)}` }; }
      smart?.record({ action: 'register-graph', target: row.id, kind: 'supervised-graph', ok: r.ok, line: r.line.slice(0, 200) });
      if (r.ok) supervisedRows = (supervisedRows ?? []).map(x => (x.id === row.id ? { ...x, status: 'registered' } : x));   // the rows re-read after an act
      return { ok: r.ok, line: r.line, log: `register-graph ${row.id} ${r.ok ? 'ok' : 'failed'}` };
    } } : {}),
    'route-away': (row) => {
      const routeTo = (proposedRoute ??= planGuardian(H().view).route).host;
      return { ok: !!routeTo && routeTo !== row.id, line: routeTo && routeTo !== row.id ? `new work → ${routeTo}` : 'no other host to route to' };
    },
    'refresh-fuel': () => {
      let refreshed: { ok: boolean; line: string };
      try { d.refreshFuel(); refreshed = { ok: true, line: 'eln usage status-cache' }; } catch (e) { refreshed = { ok: false, line: `refresh failed — ${(e instanceof Error ? e.message : String(e)).slice(0, 100)}` }; /* keep the old numbers */ }
      world = [...world.filter(e => e.kind !== 'account'), ...annotateRoutes(accountEntries(d.fuelSnapshot(), nowMs), routes)];
      const stale = judgeFuel(world).stale;
      smart?.record({ action: 'refresh-fuel', target: 'llm-usage', kind: 'fuel', ok: refreshed.ok && !stale, line: refreshed.ok && stale ? 'refreshed but still stale' : refreshed.line });
      return { ...refreshed, ...(refreshed.ok ? { log: 'refresh' } : {}) };
    },
    // KEYS-PROACTIVE-REFRESH: the CLI's own refresh → verified on disk (last_refresh moved) · a home this install cannot refresh has no port
    ...(d.refreshKey ? { 'refresh-key': (row: Row): ActResult => {
      const c = creds.find(x => credentialId(x) === row.id)!;
      let r: KeyRefreshResult;
      try { r = d.refreshKey!(c.home!); } catch (e) { r = { ok: false, before: { lastRefresh: c.lastRefresh, expiresAt: c.expiresAt }, after: { lastRefresh: c.lastRefresh, expiresAt: c.expiresAt }, line: `refresh threw (${String(e).slice(0, 80)})` }; }
      const ok = r.ok && refreshAdvanced(r);
      smart?.record({ action: 'refresh-key', target: row.id, kind: 'credential', ok, line: r.line.slice(0, 200), why: String(row.facts.refreshDue) });
      if (ok) {
        creds = creds.map(x => (x === c ? { ...x, expiresAt: r.after.expiresAt, lastRefresh: r.after.lastRefresh } : x));
        world = [...world.filter(e => e.kind !== 'credential'), ...credentialEntries(creds, nowMs)];
      }
      return { ok, line: r.line, log: `refresh ${row.id} ${ok ? 'ok' : 'failed'}` };
    } } : {}),
    // REMOTE-CRED-MIRROR-FRESH: push the owner's access mirrors → re-probe the host → normal only when the disk says so
    ...(d.mirrorPush && d.remoteProbe ? { 'mirror-push': (row: Row): ActResult => {
      let r: { ok: boolean; line: string };
      try { r = d.mirrorPush!(row.id); } catch (e) { r = { ok: false, line: `mirror push threw (${String(e).slice(0, 80)})` }; }
      const after = judgeHost(row.id); remote?.set(row.id, after);
      const ok = r.ok && after.mirror !== 'partial' && after.mirror !== 'stale' && after.mirror !== 'unreachable';
      smart?.record({ action: 'mirror-push', target: row.id, kind: 'credential', ok, line: `${r.line.slice(0, 120)} → ${after.why.slice(0, 80)}`, why: String(row.facts.why) });
      return { ok, line: `${r.line.slice(0, 120)} → ${after.why}`, log: `mirror-push ${row.id} ${ok ? 'ok' : 'failed'}` };
    } } : {}),
    // REMOTE-CRED-MIRROR-FRESH: an expired static lease makes the remote key resolver fail closed (every turn) → renew it
    ...(d.leaseRenew && d.remoteProbe ? { 'lease-renew': (row: Row): ActResult => {
      const names = (row.facts.deadLeases as readonly string[] | undefined) ?? [];
      let r: { ok: boolean; line: string };
      try { r = d.leaseRenew!(row.id, names); } catch (e) { r = { ok: false, line: `lease renew threw (${String(e).slice(0, 80)})` }; }
      const after = judgeHost(row.id); remote?.set(row.id, after);
      const ok = r.ok && after.lease === 'ok';
      smart?.record({ action: 'lease-renew', target: row.id, kind: 'credential', ok, line: `${names.join(',')} ${r.line.slice(0, 100)}`, why: String(row.facts.why) });
      return { ok, line: `${names.join(',')} ${r.line.slice(0, 120)} → ${after.why}`, log: `lease-renew ${row.id} ${ok ? 'ok' : 'failed'}` };
    } } : {}),
  };
  // GUARDIAN-FULL-ELAN: every OK act of this pulse is stamped `${action}:${target}` (the resident self-check's «acted» — acting = not stuck)
  const actedNow: Record<string, string> = {};
  for (const [k, f] of Object.entries(actPorts)) actPorts[k] = (row) => { const r = f(row); if (r.ok) actedNow[`${k}:${row.id}`] = at; return r; };
  for (const [k, f] of Object.entries(firePorts)) firePorts[k] = (t, args) => { const r = f(t, args); if (r.ok) actedNow[`${k}:${t.region}:${t.key}`] = at; return r; };
  // GUARDIAN-STATE-STALE-CREDITS: the age of the ONE llm-state fact vs llm/accounts.yaml levels.state_max_age_min → raise /
  // resolve the `guardian-llm-state-stale` incident (owner RUN-DOCTOR). Read after the pass, so a pass that just wrote is fresh.
  const stateWatch = (cause: string | null): { stale: boolean; ageMin: number | null; maxMin: number; outcome: string } | null => {
    if (!d.stateWatchIo) return null;
    try {
      const dec = require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js');
      const acc = require('../kit/resource-facts/llm-accounts.js') as typeof import('../kit/resource-facts/llm-accounts.js');
      const w = require('../kit/resource-facts/llm-state-watch.js') as typeof import('../kit/resource-facts/llm-state-watch.js');
      dec.resetLlmDecisionCache();
      const st = dec.latestState(dec.readLlmPolicyEvents(nowMs).events);
      const maxMin = acc.loadLlmAccountPack().pack?.levels.stateMaxAgeMin;
      if (maxMin === undefined) return null;
      const v = w.judgeStateAge(st?.at ?? null, maxMin, nowMs);
      if (v.stale) { try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'state-stale', { at: v.at, ageMin: v.ageMin, maxMin, by: 'pulse', cause }, { level: 'error' }); } catch { /* */ } }
      const outcome = w.watchStateAge(d.stateWatchIo!(), v, { by: GUARDIAN_SEAT, cause, resolveOnFresh: true, now: new Date(nowMs) });
      return { stale: v.stale, ageMin: v.ageMin, maxMin, outcome };
    } catch { return null; }
  };
  const runPorts: Record<string, () => RunResult | null> = {
    'scale-proposal': () => {
      const h = H(); const r = runGuardian(h.view, h.ports, new Set(['scale']));
      proposedRoute = planGuardian(h.view).route;
      return { facts: { maxRatio: r.kpi.maxRatio, overloaded: r.kpi.overloaded, route: proposedRoute.host }, log: [...r.proposals, ...r.escalations] };
    },
    reap: () => {
      const h = H(); const before = planGuardian(h.view).reap; const r = runGuardian(h.view, h.ports, new Set(['sanitize']));
      const n = Object.values(r.reaped).reduce((a, b) => a + b, 0);
      reapRows = [...h.view.procs.keys()].filter(host => h.view.procs.get(host) !== null).map(host => {
        const cands = before.get(host)?.length ?? 0; const killed = r.reaped[host] ?? 0; const skipped = r.skipped[host] ?? 0; const left = Math.max(0, cands - killed);
        if (cands) smart?.record({ action: 'reap', target: host, kind: 'host', ok: killed > 0 || skipped === 0, line: `killed ${killed} · skipped ${skipped} of ${cands}`, ...(killed === 0 && skipped ? { cause: `exact-PID reap skipped ${skipped} (changed/gone)` } : {}) });
        return { kind: 'reap-host', id: host, owner: null, status: left ? 'orphans' : 'ok', facts: { cands, killed, skipped, left } };
      });
      return { facts: { n, byHost: Object.entries(r.reaped).map(([k, v]) => `${k} ${v}`).join(' '), left: r.kpi.orphansOver2h - n }, log: n ? [`reaped ${n}`] : [] };
    },
    // HAND-WORKTREE-AGE-HYGIENE — harvest every host's last hand tree pass, start the next, hold / release its world row
    'hand-wt-age': () => {
      if (!d.handDisk) return null;
      let got: readonly import('../kit/reap/hand-wt-age.js').HandDiskRow[] | null; try { got = d.handDisk(); } catch { got = null; }
      if (!got) return null;
      handDiskRows = got.map(r => ({ kind: 'hand-disk-host', id: r.host, owner: null, status: r.status, facts: { ...r.facts, change: r.change, holdSince: r.hold?.since ?? null } }));
      for (const r of got) if (r.facts.removed || r.change !== 'none') smart?.record({ action: 'hand-wt-age', target: r.host, kind: 'host', ok: r.status !== 'held', line: `${r.status} free ${r.facts.freeMbNow ?? '?'}MB · removed ${r.facts.removed} · salvaged ${r.facts.salvaged}` });
      const mb = (b: number) => Math.round(b / 2 ** 20);
      return { facts: {
        hosts: got.length, held: got.filter(r => r.status === 'held').map(r => r.host).join(' '), heldN: got.filter(r => r.status === 'held').length,
        freedMb: got.reduce((a, r) => a + mb(r.facts.freedBytes), 0), removed: got.reduce((a, r) => a + r.facts.removed, 0),
        byHost: got.map(r => `${r.host} ${r.facts.freeMbNow ?? '?'}MB${r.facts.removed ? `(-${r.facts.removed})` : ''}`).join(' '),
      }, log: got.filter(r => r.change !== 'none' && r.change !== 'kept').map(r => `${r.change} ${r.host}`) };
    },
    // LLM-PHASE-BY-GUARDIAN — levels ⊕ phase ⊕ floor overrides ⊕ CEO card (fuel-phase-run.ts) · no phase ports = not run
    'phase-set': () => {
      if (!phasePorts) return null;
      // GUARDIAN-STATE-STALE-CREDITS (대표 12-02 P0): a failed pass is a red KPI with its error and a log row (12-02 it threw for
      // 5 h behind a green KPI) · the stall watch runs on every pass, success or failure (llm-state-watch.ts).
      let facts: { value: string; ok: boolean | null }; let log: string[]; let cause: string | null = null;
      try {
        const ph = (require('./fuel-phase-run.js') as typeof import('./fuel-phase-run.js')).runFuelPhase(phasePorts);
        facts = { value: ph.kpi.value, ok: ph.kpi.ok }; log = [...ph.actions];
      } catch (e) {
        cause = String(e).slice(0, 200);
        facts = { value: `phase pass failed — ${cause}`, ok: false }; log = [`phase-failed ${cause.slice(0, 80)}`];
        try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'phase-failed', { error: cause }, { level: 'error' }); } catch { /* */ }
      }
      const st = stateWatch(cause);
      if (st) { facts = { value: `${facts.value}${st.stale ? ` · ⚠ llm-state ${st.ageMin ?? '?'}m old (> ${st.maxMin}) — incident ${st.outcome}` : ''}`, ok: st.stale ? false : facts.ok }; if (st.outcome !== 'fresh') log.push(`state-watch ${st.outcome}`); }
      return { facts, log };
    },
  };
  const cardPorts: Record<string, (row: Row, act: ActResult | null) => { ref: string | null; log?: string }> = {
    // GUARDIAN-KPI-ACT — ONE bus status line for the raises of this pulse (the card's mark ⊕ every_min = the dedupe window)
    ...(d.busStatus ? { 'review-rebalance-status': (row: Row) => {
      const key = `guardian-review-rebalance:${at.slice(0, 16)}`;
      const body = (require('../kit/review-host-caps/index.js') as typeof import('../kit/review-host-caps/index.js'))
        .rebalanceStatusLine({ waitP50: typeof row.facts.waitP50 === 'number' ? row.facts.waitP50 : null, target: Number(row.facts.target), done: reviewDone });
      let id: number | string | null; try { id = d.busStatus!(key, body); } catch { id = null; }
      return id === null ? { ref: null } : { ref: `bus:${key}`, log: `review-rebalance-status ${reviewDone.length}` };
    } } : {}),
    // not refreshed: ONE relogin card (decisions ledger · mail when the ledger is not reachable)
    'relogin-card': (row, act) => {
      const ref = `guardian-key-relogin:${row.id}:${at}`;
      const owner = (() => { try { const co = require('../nexus/config/secrets/cred-owner.js') as typeof import('../nexus/config/secrets/cred-owner.js'); return co.readCredentialOwner(co.CODEX_CREDENTIAL_SLOT)?.ownerHost ?? null; } catch { return null; } })();
      const card = reloginCard(row.id, String(row.facts.home), String(row.facts.refreshDue), act?.line ?? '', owner ?? (require('node:os') as typeof import('node:os')).hostname().split('.')[0]!);
      const raised = (() => { try { return d.raiseKeyCard?.({ ...card, refs: [ref] }, ref) ?? null; } catch { return null; } })();
      const via = raised ?? (d.post(ref, 'OP', `[수호자·열쇠지기 · 재로그인 필요] ${card.title} — ${card.scqa.s} ${card.scqa.c} ${card.scqa.a}`) !== null ? `mail:${ref}` : null);
      return via ? { ref: raised ? `decision:${raised}` : via, log: `relogin-card ${row.id}` } : { ref: null };
    },
  };
  const runSub = (s: GuardianSub): ReturnType<SubAgentRunner> => {
    if (s.kind === 'kpi-rollup') {
      if (!s.kpiRollup) return { kpi: { value: `${s.id}: agent.yaml kpi_rollup 없음`, ok: null }, actions: [] };
      return { kpi: runKpiRollup(s.kpiRollup, { stateRoot: d.stateRoot, now: d.now, rows: world, installedSha: () => d.installedSha?.() ?? null }), actions: [] };
    }
    if (s.kind === 'resource-check' && s.resourceCheck) return runResourceCheck(s.resourceCheck, {
      at, nowMs, policies: def.policies, rows, sent: state.sent, mark: (k, v) => { mine[k] = v; }, post: (k, to, b) => d.post(k, to, b),
      act: (a, r) => actPorts[a]?.(r), run: a => runPorts[a]?.(), card: (a, r, x) => cardPorts[a]?.(r, x), ladder: (det, obs, o) => ladder(s.id, det, obs, o),
    });
    if (s.kind === 'state-converge' && s.stateConverge) {
      if (!d.converge) return { kpi: { value: `${s.id}: 수렴 포트 없음 (이 우주)`, ok: null }, actions: [] };
      const sc = require('../loop-agent/v3/state-converge.js') as typeof import('../loop-agent/v3/state-converge.js');
      const pre = `converge:${s.id}:`; const sent = Object.fromEntries(Object.entries(state.sent).filter(([k]) => k.startsWith(pre)).map(([k, v]) => [k.slice(pre.length), v]));
      const r = sc.runStateConverge(s.stateConverge, { ...d.converge(), at, nowMs, stateRoot: d.stateRoot, sent, mark: (k, v) => { mine[`${pre}${k}`] = v; }, post: (k, to, b) => d.post(k, to, b), ladder: (det, obs, o) => ladder(s.id, det, obs, o) });
      return { kpi: r.kpi, actions: [...r.actions] };
    }
    // GUARDIAN-TO-ELAN: the shared fire kind (kit/fire) on the world rows ⊕ this body's action ports (route-away …)
    if (s.kind === 'fire' && s.fire) {
      const f = (require('../kit/fire/index.js') as typeof import('../kit/fire/index.js')).runFire(s.fire, {
        stateRoot: d.stateRoot, agent: GUARDIAN_ID, sub: s.id, now: d.now, rows: (k) => rows(k), post: (k, to, b) => d.post(k, to, b),
        act: (port, t, args) => firePorts[port]?.(t, args ?? {}) ?? actPorts[port]?.({ kind: t.region, id: t.key, owner: null, status: 'fired', facts: {} }),
      });
      return { kpi: f.kpi, actions: [...f.actions] };
    }
    return { kpi: { value: `${s.id}: sub kind ${s.kind ?? '—'} 없음 (agent.yaml subs[].kind)`, ok: null }, actions: [] };
  };
  // GUARDIAN-FULL-ELAN ③ brain picks: the resident organs' picks of the last pulse (kit/elan-resident/pulse · the shared closed
  // table = this body's own action × current target) run first, through the same ports — a pick on a row that healed is a no-op
  const ranPicks: string[] = [];
  const pickResults: Record<string, { ok: boolean; line: string }> = {};
  if (!d.onlySub) try {
    const { takePulseElanPicks } = require('../kit/elan-resident/pulse.js') as typeof import('../kit/elan-resident/pulse.js');
    const fireSpec = def.subs.find(x => x.kind === 'fire')?.fire ?? null;
    const kindOf: Record<string, string> = { 'flap-hold': 'vm-host', 'catalog-mark': 'vm-host', 'lease-close': 'vm-lease', 'swarm-reclaim': 'swarm-child', 'review-cap-raise': 'review-host' };
    for (const p of takePulseElanPicks(d.stateRoot, GUARDIAN_ID, nowMs, gp('elan_pick_max_age_min'))) {
      let r: ActResult | undefined;
      if (p.action === 'assign-proposal') r = { ok: d.post(`guardian-elan-assign:${at.slice(0, 13)}`, 'DSP', `[수호자 · 엘란 두뇌 → DSP] ${p.why} — 준비 칸을 쉬는 손(새 VM 손 포함)에 배정`) !== null, line: 'DSP 배정 요청' };
      else if (firePorts[p.action]) { const i = p.target.indexOf(':'); r = firePorts[p.action]!({ region: p.target.slice(0, i), key: p.target.slice(i + 1), fire: 'elan-brain', cause: 'elan' }, fireSpec?.actions[p.action]?.args ?? {}); }
      else if (actPorts[p.action] && kindOf[p.action]) { const row = rows(kindOf[p.action]!)?.find(x => x.id === p.target); r = row ? actPorts[p.action]!(row) : { ok: false, line: `${p.target} 없음(이미 정상)` }; }
      ranPicks.push(`${p.action} ${p.target} → ${r ? `${r.ok ? 'ok' : 'no'} ${r.line.slice(0, 80)}` : '포트 없음'}`);
      pickResults[`${p.action}:${p.target}`] = r ? { ok: r.ok, line: r.line.slice(0, 200) } : { ok: false, line: '포트 없음' };
    }
    if (ranPicks.length) mem.appendCase({ at, kind: 'elan-pick', subject: `brain ${ranPicks.length}`, why: ranPicks.join(' · ').slice(0, 400), decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR });
  } catch { /* picks are an extra · the rules ran anyway */ }
  const runners: Partial<Record<SubAgentId, SubAgentRunner>> = Object.fromEntries(def.subs.map(s => [s.id, (): SubAgentResult => {
    if (overBudget()) { deferred.push(s.id); return { kpi: { value: `deferred — pulse past pulse_budget_sec ${gp('pulse_budget_sec')}s`, ok: null }, actions: [] }; }
    const st = clock();
    try { return runSub(s); } finally { subMs[s.id] = clock() - st; }
  }]));
  // GUARDIAN-V4 child: this process IS one sub — run it, merge its own marks, hand the result back; a throw exits non-zero
  // (the body harvests it as a failure of this sub alone)
  if (d.onlySub) {
    const spec = def.subs.find(s => s.id === d.onlySub);
    let subResult: SubAgentResult;
    try { subResult = spec ? runSub(spec) : { kpi: { value: `${d.onlySub}: agent.yaml subs 에 없음`, ok: false }, actions: [] }; }
    finally { (heavy as { close(): void } | null)?.close(); }
    const fresh = mem.readState(); fresh.sent = { ...fresh.sent, ...mine, ...phaseMarks }; mem.writeState(fresh);
    if (smart) smart.finish(null);
    return { ...report([d.onlySub], [], null), kpi: [], cases: mergeLadder(ladders), subResult, def: def.source };
  }
  const launch = (() => { try { return d.subLaunch?.() ?? null; } catch { return null; } })();
  const ledger = memorySpawnLedger(mem);
  let ran: KpiRow[] = []; let reaped: string[] = []; let subIncidents: string[] = [];
  try {
    if (launch) {
      // GUARDIAN-V4 detached: harvest what earlier children left, relaunch / incident, launch the due — never wait on a sub
      const t = subTick(launch.dir, { due: due.map(x => ({ agent: x.spec.id, line: x.spec.id })), argvFor: launch.argvFor, budgetMs: launch.budgetMs, retryMax: launch.retryMax, nowMs });
      ran = t.harvested.filter(h => h.ok || !t.launched.some(l => l.agent === h.agent)).map(h => {
        const spec = def.subs.find(s => s.id === h.agent);
        return { agent: h.agent, name: spec?.name ?? h.agent, kpi: spec?.kpi ?? '', value: h.result.kpi.value, ok: h.result.kpi.ok, lastSpawn: at, why: `${h.end} #${h.attempt} ${h.ms}ms` };
      });
      for (const l of t.launched) mine[`spawn:${l.agent}`] = at;
      subIncidents = t.incidents.map(String);
      for (const a of subIncidents) d.post(`guardian-sub-incident:${a}:${at.slice(0, 13)}`, l0, `[수호자 · 서브 사건] ${a} — 재시도 ${launch.retryMax}회 뒤에도 실패(예외·예산 초과) · 본체와 다른 서브는 계속 돈다 (GUARDIAN-V4)`);
    } else {
      ({ ran, reaped } = runSubAgents({ due, runners, ledger, now: d.now, resource: (spec) => ((spec as GuardianSub).resource === 'hosts' ? `hosts:${((rf) => rf.sanitizeHosts(rf.resourceFacts().hosts))(require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).join(',')}` : 'local') }));
    }
  } finally { (heavy as { close(): void } | null)?.close(); }
  ran = ran.filter(r => !deferred.includes(r.agent)); // a deferred sub keeps its last KPI row and its spawn mark (due again next pulse)
  if (!launch) for (const r of ran) mine[`spawn:${r.agent}`] = at;
  // ③b 임대관 — ALLOCATION-BUDGET leases past their TTL go back (LLM 0 · one ledger lock · fail-open)
  const reclaimed = (() => { try { return d.reclaimAllocations?.() ?? []; } catch { return []; } })();
  if (reclaimed.length) mem.appendCase({ at, kind: 'reap', subject: `alloc ${reclaimed.length}`, why: `TTL 지난 할당 회수: ${reclaimed.slice(0, 8).join(' ')}`, decidedBy: GUARDIAN_SEAT, supervisedBy: GUARDIAN_SUPERVISOR });
  // ③c 연료관 — OR-BALANCE-ALERT (0.4.3 P1): reconcile hq-or-balance-low from uses.yaml alerts.openrouter_balance (fail-soft)
  try {
    reconcileOpenRouterBalanceIncident({
      stateRoot: d.stateRoot,
      now: d.now,
      snap: d.fuelSnapshot(),
      post: (k, to, b) => d.post(k, to, b),
    });
  } catch { /* fail-soft: never block pulse on alert reconciliation */ }
  // ③d GUARDIAN-HAND-SLA-ENV — answer env-reason ✋ from guardian's own facts directly, else hand off past SLA via loopHands (0 OP beacon)
  let envHands: GuardianEnvHandsReport | undefined;
  if (d.envHandsStore) {
    try {
      const store = d.envHandsStore();
      if (store) {
        const approvals = (() => { try { return d.approvalFacts?.() ?? []; } catch { return []; } })();
        const table = (() => { try { return d.handRoutesTable?.(); } catch { return undefined; } })();
        const parentOf = (() => { try { return d.parentOf?.() ?? null; } catch { return null; } })();
        envHands = reconcileGuardianEnvHands(store, {
          nowMs,
          facts: { world, routes, approvals },
          ...(table ? { table } : {}),
          parentOf,
        });
        if (envHands.closedCount > 0) {
          mem.appendCase({
            at,
            kind: envHands.answered.length > 0 ? 'hand-answer' : 'hand-escalate',
            subject: `env-hand ${envHands.closedCount}`,
            why: envHands.line,
            decidedBy: GUARDIAN_SEAT,
            supervisedBy: GUARDIAN_SUPERVISOR,
          });
        }
      }
    } catch { /* fail-open: the next pulse or TUI tick reconciles the remaining open hands */ }
  }
  kpi = [...kpi.filter(k => !ran.some(r => r.agent === k.agent)), ...ran];
  // ③e ELAN-INTELLIGENCE-CONTRACT — KPI → organs (agent.yaml elan.contract.organs): the ladder already ran a breached KPI's organ
  // (GUARDIAN-KPI-ACT · stamped in actedNow = the contract's action record) · every row that can be acted on is a brain choice
  // (organChoices) · a breach with no such row = declined[organ] with the rows' reasons (a missing-organ record — never silence).
  const organChoices: Array<{ action: string; target: string; why: string }> = [];
  const declined: Record<string, string> = {};
  const agentHome = join(d.stateRoot, 'loop-agents', GUARDIAN_ID);
  const { contractKpiReadings } = require('../loop-agent/v3/listed.js') as typeof import('../loop-agent/v3/listed.js');
  try {
    const contract = def.compiled?.elan?.contract ?? null;
    const { kpiBreached } = require('../kit/elan-resident/contract.js') as typeof import('../kit/elan-resident/contract.js');
    for (const [kpiName, list] of Object.entries(contract?.organs ?? {})) for (const organ of list) {
      const sensor = ORGAN_ROWS[organ]; const k = def.kpis.find(x => x.name === kpiName);
      if (!sensor || !k) continue;
      const [reading] = contractKpiReadings([k], agentHome, nowMs, gp('elan_kpi_max_age_min'));
      if (!reading || kpiBreached(reading) !== true || reading.reading?.kind !== 'value') continue;
      const seen = rows(sensor.kind);
      if (seen === null) { declined[organ] = `${sensor.kind} 감지 포트 없음(이 설치)`; continue; }
      const cands = seen.filter(r => r.status === sensor.status);
      for (const c of cands) organChoices.push({ action: organ, target: c.id, why: `${kpiName} ${reading.reading.value} > ${k.target} · ${String(c.facts.why)}` });
      if (Object.keys(actedNow).some(x => x.startsWith(`${organ}:`))) continue;
      declined[organ] = cands.length ? `${cands.length} 후보가 있으나 이번 맥박에 안 돎(쿨다운·사다리 재시도 대기)` : `올릴 호스트 없음 — ${seen.map(r => `${r.id} ${String(r.facts.why)}`).join(' · ').slice(0, 300) || `${sensor.kind} 행 없음`}`;
    }
    // Graph organs (elan.contract.graph_organs): a procedure graph acts and writes its organ file — its acts and declines join this pulse.
    // A graph run is reported once: the run times already read live in organs/seen.json (the act is stamped on the first pulse that sees it).
    const seenPath = join(agentHome, 'organs', 'seen.json');
    const seen = (() => { try { return JSON.parse(readFileSync(seenPath, 'utf8')) as Record<string, string>; } catch { return {}; } })();
    const g = (require('../kit/elan-resident/contract.js') as typeof import('../kit/elan-resident/contract.js')).readGraphOrgans(contract?.graphOrgans, agentHome, nowMs, gp('elan_kpi_max_age_min'), seen);
    for (const k of Object.keys(g.acted)) actedNow[k] = at;
    if (Object.keys(contract?.graphOrgans ?? {}).length) { mkdirSync(dirname(seenPath), { recursive: true }); writeFileSync(seenPath, JSON.stringify(g.seen)); }
    for (const [organ, why] of Object.entries(g.declined)) declined[organ] ??= why;
  } catch (e) { declined['contract-organs'] = `organ pass threw ${String(e).slice(0, 120)}`; }
  // ④ final load-switch decision: the body writes the route the 임대관 proposed (RES policy = thresholds; money = OP)
  const route = proposedRoute as ReturnType<typeof pickHost> | null;
  if (route && heavy) (heavy as { ports: GuardianPorts }).ports.writeRoute({ ...route, at });
  const fresh = mem.readState(); fresh.sent = { ...fresh.sent, ...mine, ...phaseMarks }; mem.writeState(fresh);
  writePulseSnapshot(d.stateRoot, { at, world, kpi });
  // GUARDIAN-V3-SMART: reflect → learn → knowhow · KPI history · retro (sub actions are judged when they return)
  const cases = mergeLadder(ladders);
  let smartReport: GuardianSmartReport | undefined;
  const un = (() => { try { return (require('../kit/case-ledger/index.js') as typeof import('../kit/case-ledger/index.js')).unnormalizedCases(d.stateRoot, d.now)?.open ?? null; } catch { return null; } })();
  if (smart) smartReport = smart.finish(un);
  d.beat(changes.length + ran.length + reaped.length);
  // GUARDIAN-FULL-ELAN: the facet the resident organs read after the pulse (self-check: subs green while the world says otherwise)
  const elan = (() => {
    try {
      const base = organs.resourceFacet({ hands: hands(), supply: supply()?.[0] ?? null, vmHosts: vm()?.hostRows ?? null, vmLeases: rows('vm-lease'), swarm: rows('swarm-child'), idleAlarmMin: gp('hand_idle_alarm_min') });
      // ELAN-INTELLIGENCE-CONTRACT: every declared KPI but the card's own (obs.kpi) and the contract's own file — a value or why not
      const measured = probes.filter(p => p.reachable && p.load1 !== null && !!p.ncpu);
      const own: Record<string, number | { unobservable: string }> = {
        host_load_per_cpu: measured.length ? Math.round(Math.max(...measured.map(p => p.load1! / p.ncpu!)) * 100) / 100 : { unobservable: `이번 맥박 load·ncpu 잰 호스트 0 (probe ${probes.length})` },
        ...(typeof un === 'number' ? { unnormalized_cases: un } : {}),
      };
      const kpis = contractKpiReadings(def.kpis.filter(k => !CONTRACT_SELF_KPIS.has(k.name)), agentHome, nowMs, gp('elan_kpi_max_age_min'), own);
      const facet: GuardianElanFacet = { ...base, organChoices, kpis, declined, pickResults };
      const known = kpi.filter(k => k.ok !== null);
      return { value: known.length ? known.filter(k => k.ok === false).length : null, ...(!known.length ? { unobservable: 'No sub-agent KPIs are observable' } : {}), facts: kpi.map(k => `${k.agent} ${k.ok === false ? '✗' : k.ok ? '✓' : '?'} ${k.value}`.slice(0, 160)), facet, acted: actedNow, ranPicks };
    } catch { return undefined; }
  })();
  return { ...report(ran.map(r => `${r.agent}(${r.why})`), reaped, route?.host ?? null), cases, ...(deferred.length ? { deferred } : {}), elapsedMs: clock() - t0, subMs, ...(subIncidents.length ? { subIncidents } : {}), ...(smartReport ? { smart: smartReport } : {}), ...(envHands ? { envHands } : {}), ...(elan ? { elan } : {}), def: def.source };
}

/** 연료관 live routes: the llm-accounts decision (the same one the router · codex rotation read) → per usage account. */
export function liveFuelRoutes(now: Date = new Date()): FuelRoutes | null {
  try {
    const { llmAccountDecision } = require('../kit/resource-facts/llm-decide.js') as typeof import('../kit/resource-facts/llm-decide.js');
    const { USAGE_TO_PACK_PROVIDER } = require('./fuel-phase.js') as typeof import('./fuel-phase.js');
    const d = llmAccountDecision('guardian-fuel', now);
    if (!d.revision) return null;
    const back = Object.fromEntries(Object.entries(USAGE_TO_PACK_PROVIDER).map(([u, pk]) => [pk, u] as const));
    const accounts: Record<string, FuelRoutes['accounts'][string]> = {};
    for (const a of d.accounts) accounts[`${back[a.provider] ?? a.provider}:${a.account}`] = { pack: a.provider, routed: a.subscriptionRoutable, routable: a.routable, level: a.level };
    const providers: Record<string, string[]> = {};
    // the SUBSCRIPTION route (skipped accounts stay in llm-decide `route` only for their credits path)
    for (const a of d.accounts) providers[a.provider] = (d.route[a.provider] ?? []).filter(acc => d.accounts.some(x => x.provider === a.provider && x.account === acc && x.subscriptionRoutable));
    return { accounts, providers };
  } catch { return null; }
}

/** 열쇠지기 live credentials — metadata only. A named codex account's elanous row only points at its CODEX_HOME (no expiry,
 *  lastRefresh = the import time): its real refresh time and access expiry live in `<codexHome>/auth.json` (last_refresh ·
 *  the access JWT's `exp` claim — the payload is decoded for that one number, the token never leaves this function). */
/** Test seam: the store rows, the auth.json reader and the pack homes (defaults = live). */
type CredSources = {
  rows?: () => Array<{ provider: string; connected: boolean; expiresAt: number | null; lastRefresh: string | null; home: string | null }>;
  readAuth?: (path: string) => string;
  packHomes?: () => Array<{ account: string; home: string }>;
  real?: (h: string) => string;
};
export function liveCredentials(src: CredSources = {}): CredentialIn[] {
  const out: CredentialIn[] = [];
  const { realpathSync } = require('node:fs') as typeof import('node:fs');
  const real = src.real ?? ((h: string) => { try { return realpathSync(h); } catch { return h; } });
  const seen = new Set<string>();
  const meta = (h: string) => codexHomeMeta(h, src.readAuth);
  const storeRows = src.rows ?? (() => {
    const o = require('../oauth/store.js') as typeof import('../oauth/store.js');
    return o.listProviders().map(p => { const c = o.oauthConnectionStatus(p); return { provider: p, connected: c.connected, expiresAt: c.expiresAt, lastRefresh: c.lastRefresh, home: (() => { try { return o.loadTokens(p)?.codexHome ?? null; } catch { return null; } })() }; });
  });
  try {
    for (const c of storeRows()) {
      const p = c.provider; const home = c.home;
      const cli = home ? meta(home) : null;
      // Terra #40656 r1 ①: a CODEX_HOME row whose auth.json cannot be read is disconnected/unknown — never the store's numbers —
      // and is not `seen` (a pack-declared home at that path is still checked below)
      if (home && !cli) { out.push({ provider: p, connected: false, expiresAt: null, lastRefresh: null, home, refreshable: false }); continue; }
      if (home) seen.add(real(home));
      // Terra #40656 r2 ①: a readable CODEX_HOME is the only truth for its login — an undecodable exp / missing last_refresh stays
      // null (unknown), never the store row's numbers
      out.push(cli ? { provider: p, connected: cli.connected, expiresAt: cli.expiresAt, lastRefresh: cli.lastRefresh, home: home!, refreshable: cli.refreshable }
        : { provider: p, connected: c.connected, expiresAt: c.expiresAt, lastRefresh: c.lastRefresh });
    }
  } catch { /* store unreadable → only the pack-declared homes below */ }
  // KEYS-PROACTIVE-REFRESH: the homes the seats actually run on (llm-accounts pack · providers.<p>.accounts.<a>.homes · overlay)
  for (const h of (src.packHomes ?? packCredentialHomes)()) {
    if (seen.has(real(h.home))) continue;
    seen.add(real(h.home));
    const cli = meta(h.home);
    // Terra #40656 r1 ②: the id carries the normalized full path — two homes with one basename never share a cooldown
    out.push({ provider: `codex-home:${h.account}:${real(h.home)}`, connected: !!cli?.connected, expiresAt: cli?.expiresAt ?? null, lastRefresh: cli?.lastRefresh ?? null, home: h.home, refreshable: cli?.refreshable ?? false });
  }
  return out;
}
/** `<codexHome>/auth.json` → {connected · expiresAt (JWT exp ms) · lastRefresh · refreshable} — null when unreadable. Values never returned. */
export function codexHomeMeta(home: string, read?: (p: string) => string): { connected: boolean; expiresAt: number | null; lastRefresh: string | null; refreshable: boolean } | null {
  return codexAuthMeta(home, read);
}

/** Live supervisors: the trigger registry (graph-backed loops · the registry refires and cards) ⊕ watcher heartbeats. */
export function liveSupervisors(stateRoot: string, now: Date): SupervisorIn[] {
  const out: SupervisorIn[] = [];
  let retired: ReadonlySet<string> | null = null; // a retired (absorbed) trigger is history — neither its row nor its old beat is a supervisor
  try {
    const tr = require('../loops/trigger-registry.js') as typeof import('../loops/trigger-registry.js');
    const db = tr.openTriggerRegistry(stateRoot);
    try {
      const outcomes = tr.listOutcomes(db);
      retired = tr.retiredTriggerIds(db);
      for (const t of tr.listLiveTriggers(db)) {
        out.push({ id: t.graphId, owner: t.owner ?? null, everyMin: t.cron ? null : (t.condition?.maxWaitMin ?? null), lastAt: t.lastAt, lastStatus: t.lastStatus,
          badSince: outcomes.get(t.graphId)?.bad ? outcomes.get(t.graphId)!.badSince : null, via: 'trigger' });
      }
    } finally { db.close(); }
  } catch { /* registry unreadable → no trigger rows this pulse */ }
  try {
    const hb = require('../kit/heartbeat/index.js') as typeof import('../kit/heartbeat/index.js');
    for (const v of hb.judgeWatchers(hb.readBeats(), now, () => null, { retired })) out.push({ id: `beat:${v.name}`, owner: null, everyMin: v.everyMin, lastAt: new Date(now.getTime() - v.ageMin * 60_000).toISOString(), lastStatus: v.status, badSince: null, via: 'beat', watcherStatus: v.status });
  } catch { /* no beats */ }
  return out;
}

/** The package root this guardian runs from (its graphs/ declarations · src/guardian-agent → ../..). */
const guardianPackageRoot = (): string => (require('node:path') as typeof import('node:path')).resolve(import.meta.dir, '../..');

export function livePulseDeps(now: Date = new Date()): PulseDeps & { close(): void } {
  const stateRoot = effectiveInstanceRoot();
  const { fileMemory } = require('../judge-butler/memory.js') as typeof import('../judge-butler/memory.js');
  const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  let store: import('../msg/msg-store.js').MsgStore | null = null;
  const msg = () => { if (!store) { const m = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js'); store = m.openMsgStore(m.defaultMsgStorePath()); } return store; };
  // GUARDIAN-PULSE-BUDGET: this pulse's probes, taken once — the heavy view reuses them and every per-host ssh sweep skips the
  // hosts they found unreachable (12-06: 13 retired spot rows × 3 sweeps × ConnectTimeout = 218 s + 90 s of a 600 s node budget)
  let probed: HostProbe[] | null = null;
  const sweepHosts = (hosts: readonly string[]): string[] => (require('../kit/resource-facts/route.js') as typeof import('../kit/resource-facts/route.js')).reachableForSweep(hosts, probed).hosts;
  return {
    stateRoot, now, memory,
    probes: () => {
      // VM-ROLES 12-02: approved, unreserved paid VMs are probed too (their load reaches the world rows → real lane room).
      // CLOUD-HQ-FORMAL: the probe set is the facts' capacity hosts — no office host list (facts unreadable → the code defaults).
      const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
      return (probed = rf.pulseProbeHosts(rf.resourceFacts().hosts).map(h => probeHost(h)));
    },
    hostFacts: (probes) => (require('./hosts.js') as typeof import('./hosts.js')).writeHostFacts(probes, now),
    // HAND-WORKTREE-AGE-HYGIENE: every sanitized host (the macrophage's own host set · a reserved host too — it must come back)
    handDisk: () => {
      const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
      const hs = require('./hosts.js') as typeof import('./hosts.js');
      const { hostname } = require('node:os') as typeof import('node:os');
      const me = new Set([hostname().split('.')[0]!.toLowerCase()]);
      try { const n = (require('../hq/hq.js') as typeof import('../hq/hq.js')).hqLocalHostName(); if (n) me.add(n); } catch { /* OS hostname */ }
      return (require('../kit/reap/hand-wt-age.js') as typeof import('../kit/reap/hand-wt-age.js')).sweepHandDisk(sweepHosts(rf.sanitizeHosts(rf.resourceFacts().hosts)),
        { isLocal: (h) => me.has(h), actorOf: (h) => ({ id: `${hs.isPaid(h) ? 'vm' : 'host'}:${h}`, kind: hs.isPaid(h) ? 'vm' : 'host' }), now });
    },
    fuelSnapshot: () => {
      try {
        const u = require('../statusline/sources/llm-usage.js') as typeof import('../statusline/sources/llm-usage.js');
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        return u.parseLlmUsageSnapshot(readFileSync(u.llmUsageCachePath(), 'utf8')) as UsageSnapshot | null;
      } catch { return null; }
    },
    credentials: () => liveCredentials(),
    // KEYS-PROACTIVE-REFRESH: the CLI's own refresh, bounded, in a child (`eln loop guardian key-refresh --home <dir> --json`)
    refreshKey: (home) => {
      // the child is bounded by key_refresh_timeout_sec (agent.yaml); this spawn waits that plus the child's own start-up
      const r = require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'loop', 'guardian', 'key-refresh', '--home', home, '--json'], { encoding: 'utf8', timeout: (gp('key_refresh_timeout_sec') + gp('key_refresh_timeout_sec')) * 1000 }) as { stdout?: string; status: number | null; error?: Error };
      try { return JSON.parse(String(r.stdout ?? '').trim().split('\n').pop() ?? '') as KeyRefreshResult; }
      catch { const m = codexHomeMeta(home); const t = { lastRefresh: m?.lastRefresh ?? null, expiresAt: m?.expiresAt ?? null }; return { ok: false, before: t, after: t, line: `key-refresh child rc=${r.status ?? '?'}${r.error ? ` ${r.error.message.slice(0, 60)}` : ''}` }; }
    },
    raiseKeyCard: (card, ref) => {
      try { const m = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js'); return new m.DecisionLedger({ stateDir: stateRoot }).raiseOnce({ ...card, options: [...card.options], refs: [...card.refs], raisedBy: { ...card.raisedBy } } as Parameters<InstanceType<typeof m.DecisionLedger>['raiseOnce']>[0], ref).id; }
      catch { return null; }
    },
    // GUARDIAN-PULSE-BUDGET: the exposure scan reads 24 h of logs.db (61 s under load 88 on 12-06) — it runs at most every
    // secret_scan_every_min; between runs the pulse reads the last result (coordinates ⊕ a 4-char prefix only · never a value)
    scanSecrets: () => {
      const path = join(stateRoot, 'loop-agents', GUARDIAN_ID, 'secret-scan.json');
      return (require('../kit/guard/secret-exposure-scan.js') as typeof import('../kit/guard/secret-exposure-scan.js')).cachedScan(path, now.getTime(), gp('secret_scan_every_min') * 60_000, () => {
        try { return (require('../kit/guard/secret-exposure-scan.js') as typeof import('../kit/guard/secret-exposure-scan.js')).scanSecretExposures({ publish: false }).candidates; }
        catch { return null; }
      });
    },
    refreshFuel: () => { require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'usage', 'status-cache'], { stdio: 'ignore', timeout: 75_000 }); },
    // REMOTE-CRED-MIRROR-FRESH: remote tab hosts = the els host ledger · probe = ssh metadata only · push/renew = the owner's own CLI
    accountTag: (home) => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).codexAccountTag(home),
    remoteHosts: () => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).remoteTabHosts(stateRoot),
    remoteProbe: (host) => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).remoteMirrorProbe(host, gp('remote_cred_probe_timeout_sec')),
    mirrorPush: (host) => {
      const r = require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'agent-mission', 'mirror', 'push', host], { encoding: 'utf8', timeout: gp('remote_cred_push_timeout_sec') * 1000 }) as { status: number | null; stdout?: string; stderr?: string };
      const last = `${String(r.stdout ?? '')}\n${String(r.stderr ?? '')}`.trim().split('\n').filter(Boolean).pop() ?? '';
      return { ok: r.status === 0, line: `mirror push rc=${r.status ?? '?'} ${last.slice(0, 160)}` };
    },
    leaseRenew: (host, envNames) => {
      if (!envNames.length) return { ok: false, line: 'no lease named' };
      const r = require('node:child_process').spawnSync(process.execPath, [process.argv[1]!, 'secret', 'lease', envNames.join(','), '--to', host, '--ttl', `${gp('remote_lease_ttl_h')}h`, '--json'], { encoding: 'utf8', timeout: gp('remote_cred_push_timeout_sec') * 1000 }) as { status: number | null; stdout?: string };
      // the JSON carries ok/reason per item only (values are never printed by the CLI)
      const rows = (() => { try { return JSON.parse(String(r.stdout ?? '').trim().split('\n').pop() ?? '[]') as Array<{ ok?: boolean; reason?: string; id?: string }>; } catch { return []; } })();
      const bad = rows.filter(x => x.ok !== true);
      return { ok: r.status === 0 && rows.length > 0 && !bad.length, line: `lease renew rc=${r.status ?? '?'}${bad.length ? ` refused ${bad.map(x => `${x.id ?? '?'}:${x.reason ?? '?'}`).join(',')}` : ''}` };
    },
    supervisors: () => liveSupervisors(stateRoot, now),
    installedSha: () => { try { const { installJsonCommit } = require('../land-graph/rail-watch.js') as typeof import('../land-graph/rail-watch.js'); return installJsonCommit((require('../cli/self-update.js') as typeof import('../cli/self-update.js')).defaultInstallRoot()); } catch { return null; } },
    fuelRoutes: () => liveFuelRoutes(now),
    reclaimAllocations: () => (require('../allocation/alloc.js') as typeof import('../allocation/alloc.js')).reclaimExpired({ by: 'loop:guardian', now: () => now }),
    post: (key, to, body) => {
      try { const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js'); const w = appendOnce(msg(), key, () => ({ from: GUARDIAN_SEAT, to, body, kind: 'request', intent: 'decision', refs: [key] })); return w.fresh ? w.mail.id : 0; }
      catch { return null; }
    },
    heavy: () => { const { guardianLive } = require('./live.js') as typeof import('./live.js'); return guardianLive(now, probed ?? undefined); },
    beat: (saw) => { try { (require('../kit/heartbeat/index.js') as typeof import('../kit/heartbeat/index.js')).beatSafe({ name: 'guardian-pulse', saw, everyMin: 2, last: now.toISOString() }); } catch { /* fail-open */ } },
    // CREDIT-PACE-METERING: the live body must hand the 연료관 its phase ports — without this line (lost in the #40510 main
    // merge) no level/phase was ever evaluated live: «no guardian state yet» at 100 % with credits burning.
    fuelPhase: (sent, mark) => liveFuelPhasePorts(stateRoot, memory, now, sent, mark),
    stateWatchIo: () => (require('../kit/resource-facts/llm-state-watch.js') as typeof import('../kit/resource-facts/llm-state-watch.js')).liveStateWatchIo(stateRoot, GUARDIAN_SEAT),
    // STATE-CONVERGE: self = local python3 · a federation host = ssh BatchMode python3 · hosts = the els host ledger
    converge: () => {
      const sc = require('../loop-agent/v3/state-converge.js') as typeof import('../loop-agent/v3/state-converge.js');
      return { exec: sc.liveConvergeExec, ledgerHosts: () => (require('../kit/credential-keeper/remote-mirror.js') as typeof import('../kit/credential-keeper/remote-mirror.js')).remoteTabHosts(stateRoot),
        // self's real name = the HQ host of the resource facts (host-baseline.yaml carries only the `hq` label · no host name in YAML)
        selfHost: () => (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).hqHosts()[0] ?? null };
    },
    // GUARDIAN-HAND-SLA-ENV: reuse the already-managed lazy MsgStore so every live pulse directly closes fact-answerable
    // env ✋ and hands off remaining overdue env ✋ via hand-routes.yaml loopHands.
    envHandsStore: () => { try { return msg(); } catch { return null; } },
    approvalFacts: () => liveApprovalFacts(stateRoot),
    parentOf: () => {
      try {
        const { loadFederationLadder } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
        return loadFederationLadder().parentOf;
      } catch { return null; }
    },
    // GUARDIAN-FULL-ELAN — the RES lease ledger · the live cloud lists (eln secret creds, bounded) · child Elans · the
    // consumer-read stage caps (the worker census comes from the pulse CLI, read once before the pulse — els is async)
    resRoot: () => { const { resRoot } = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js'); const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js'); return resRoot(seatStateRoot()); },
    cloudStates: (hosts) => { const { seatStateRoot } = require('../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../loop-agent/bodies/run-lifecycle-shared.js'); return (require('../kit/res-organs/live.js') as typeof import('../kit/res-organs/live.js')).liveCloudStates(seatStateRoot(), hosts, gp('vm_cloud_list_timeout_sec') * 1000); },
    spawnElan: (template, goal) => {
      try {
        const { spawnElanous } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
        const child = spawnElanous(['elan', 'run', template, '--goal', goal], { ...(process.argv[1] ? { bin: process.argv[1] } : {}), detached: true, stdio: 'ignore', env: { ...process.env, ELANOUS_TRACK: GUARDIAN_SEAT } });
        child.on('error', () => { /* the pid check reports it */ });
        if (child.pid === undefined || child.pid === null) return { ok: false, line: 'spawn gave no pid' };
        child.unref();
        return { ok: true, line: `pid ${child.pid}` };
      } catch (e) { return { ok: false, line: `spawn failed ${String(e).slice(0, 80)}` }; }
    },
    stageCap: (stage) => {
      const sl = require('../kit/stage-slots/live.js') as typeof import('../kit/stage-slots/live.js');
      const r = stage === 'test' ? sl.liveTestSlots({ stateRoot }) : stage === 'impl' ? sl.liveImplSlots({ stateRoot }) : null;
      return r ? r.cap : null;
    },
    subLaunch: () => gp('sub_detached') === 1 ? {
      dir: join(stateRoot, 'loop-agents', GUARDIAN_ID, 'subs'),
      argvFor: (agent) => [process.execPath, process.argv[1]!, 'loop', 'guardian', 'sub', agent],
      budgetMs: gp('sub_tick_budget_sec') * 1000,
      retryMax: gp('sub_retry_max'),
    } : null,
    // GUARDIAN-KPI-ACT — review_slot_wait_p50 → per-host review caps · the status line rides the same bus door as the 30-min digest
    reviewHostCaps: () => (require('../kit/review-host-caps/live.js') as typeof import('../kit/review-host-caps/live.js')).liveReviewHostCapsInputs(stateRoot),
    setReviewHostCap: (host, from, to, policy) => (require('../kit/review-host-caps/live.js') as typeof import('../kit/review-host-caps/live.js')).liveSetReviewHostCap(host, from, to, policy),
    busStatus: (key, body) => {
      const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
      const port = (require('../kit/bus-post/index.js') as typeof import('../kit/bus-post/index.js')).liveBusNoticePort(GUARDIAN_ID, GUARDIAN_SEAT, (k: string, to: string, b: string, kind = 'status'): number | null => {
        try { const w = appendOnce(msg(), k, () => ({ from: GUARDIAN_SEAT, to, body: b, kind, intent: 'info', refs: [k] })); return w.fresh ? w.mail.id : 0; } catch { return null; }
      }, { stateRoot, mailHas: (k) => { try { return msg().findByProvenanceKey(k) !== null; } catch { return false; } } });
      return port(key, GUARDIAN_SUPERVISOR, body, 'status');
    },
    // GUARDIAN-KPI-ACT — the guardian's own supervised graphs that never got a registry row (their KPI reads «?» until they fire)
    supervisedGraphs: (supervises) => (require('../kit/supervised-graphs/index.js') as typeof import('../kit/supervised-graphs/index.js')).liveSupervisedGraphs(guardianPackageRoot(), stateRoot, supervises),
    registerGraph: (file) => (require('../kit/supervised-graphs/index.js') as typeof import('../kit/supervised-graphs/index.js')).liveRegisterSupervised(guardianPackageRoot(), stateRoot, file),
    close: () => { (store as { close(): void } | null)?.close(); },
  };
}

/** LLM-PHASE-BY-GUARDIAN live ports: the usage snapshot, codex credit balances (rotation candidates), the decision ledger, the
 *  guardian journal. Every reader fails open into «unknown» (a level with unknown input stays where it was). */
export function liveFuelPhasePorts(stateRoot: string, memory: ButlerMemory, now: Date, sent: Readonly<Record<string, string>>, mark: (key: string, value: string) => void): import('./fuel-phase-run.js').FuelPhasePorts {
  const j = require('../loop-agent/journal.js') as typeof import('../loop-agent/journal.js');
  const tz = (() => { try { return j.readJournalPolicy().tz; } catch { return 'Asia/Seoul'; } })();
  const decisions = () => { const m = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js'); return new m.DecisionLedger({ stateDir: stateRoot }); };
  return {
    now, day: j.dayKey(now, tz), sent, mark,
    usage: () => {
      try {
        const u = require('../statusline/sources/llm-usage.js') as typeof import('../statusline/sources/llm-usage.js');
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        return (u.parseLlmUsageSnapshot(readFileSync(u.llmUsageCachePath(), 'utf8')) as UsageSnapshot | null)?.accounts ?? null;
      } catch { return null; }
    },
    credits: () => {
      try {
        const s = require('../oauth/codex-account-store.js') as typeof import('../oauth/codex-account-store.js');
        return Object.fromEntries(s.inspectCodexRotation().candidates.map(c => [`openai-codex:${c.name}`, typeof c.creditBalance === 'number' ? c.creditBalance : null]));
      } catch { return {}; }
    },
    // No global maintenance signal yet: OP/CEO enter it with `eln policy override set --scope '*' --action mode:maintenance`.
    maintenance: () => false,
    raise: (card, ref) => { try { return decisions().raiseOnce({ ...card, options: [...card.options], refs: [...card.refs, ref], raisedBy: { ...card.raisedBy } }, ref).id; } catch { return null; } },
    decided: (id) => {
      try {
        const e = decisions().list({ status: 'all' }).find(x => x.id === id);
        if (!e || e.status === 'open') return null;
        if (e.status === 'withdrawn') return { choice: 'withdrawn', human: false };
        return { choice: e.choice ?? '', human: e.decidedBy?.kind === 'human' };
      } catch { return null; }
    },
    journal: (rows) => { j.appendJournal(memory.root, rows); },
  };
}
