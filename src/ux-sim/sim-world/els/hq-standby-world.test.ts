// SIM-WORLD els · HQ-STANDBY-MSB1 — Full HQ Warm Standby, Failback & Tier-2 Cloud VM Rehearsal.
// Synthetic test universe (zero real hosts, zero SSH, zero network, zero real VMs):
//   hq-a (primary HQ) · hq-b (tier-1 warm standby) · hq-c (tier-2 emergency cloud VM via pinned golden image)
//   worker-1 (HAND-17) · worker-2 (HAND-25) remote hands resolving HQ address strictly from federation.yaml.
// Seeds 1-5 × two engines:
//   - `legacy`: direct promotion apply (`dryRunFirst: false`)
//   - `graph`: dry-run plan verification first, then exact step-matched apply (`dryRunFirst: true`)
// Proves every criterion of HQ-STANDBY-MSB1:
//   hard outage of HQ A -> guardian silence detection -> approval gate -> tier-1 promotion ->
//   seat tabs · loop bodies · services · mail ledger · cell ledger restored · remote hands auto-reconnect ->
//   zero data loss at snapshot boundary (with explicit RPO & RTO) -> failback to HQ A (1x, reverse-replicated, zero loss) ->
//   tier-2 emergency cloud VM failover (1x, pinned golden image, same procedure, zero loss + RPO/RTO).
import { describe, expect, test } from 'bun:test';
import { parseWorkspaceConfig, type WorkspaceConfig } from '../../../els/workspace-config.js';
import { federationUp, type UpPorts, type UpResult } from '../../../federation/up.js';
import type { Observed } from '../../../federation/up-plan.js';
import { seededRandom } from '../fed-org/model.js';
import { loadHqStandbyPolicy } from '../../../hq/standby-policy.js';
import {
  detectHqSilence,
  failbackToPrimary,
  promoteStandbyHq,
  replicateToStandby,
  type GoldenImagePin,
  type LedgerCellRecord,
  type LedgerEntryRecord,
  type LedgerMailRecord,
  type StandbyGeneration,
  type StandbyStateBundle,
  type WarmStandbyPorts,
} from '../../../hq/warm-standby.js';

const BASE_FEDERATION_YAML = `version: 1
root: /hq
hosts:
  hq-a: { ssh: hq-a.sim }
  hq-b: { ssh: hq-b.sim }
  hq-c: { ssh: hq-c.sim }
  worker-1: { ssh: worker-1.sim }
  worker-2: { ssh: worker-2.sim }
hq:
  authorityLocation: hq-a
  address: ssh://hq-a.sim
  standby:
    warm: hq-b
    cloud: hq-c
services:
  els: { launchd: dev.elanous.els }
  postoffice: { launchd: com.elanous.postoffice }
  nexus: { launchd: com.elanous.nexus }
  train-manager: { launchd: com.elanous.train-manager }
loops:
  steward-mail: { space: OP }
  dsp: { space: OP }
  guardian: { space: SUP }
  land-steward: { space: SUP }
seats:
  OP: { provider: openai-codex, model: terra }
  BRD: {}
  TC: {}
  JUD: {}
  HAND-01: {}
  HAND-02: {}
  HAND-17: { host: worker-1, remote: { allowed: true, hosts: [worker-1] } }
  HAND-25: { host: worker-2, remote: { allowed: true, hosts: [worker-2] } }
spaces:
  OP: { coordinator: OP, seats: [BRD, TC] }
  JUD: { coordinator: JUD }
  HND: { seats: [HAND-01, HAND-02, HAND-17, HAND-25] }
`;

const EXPECTED_VIEWS: Record<string, string> = {
  'steward-mail': 'OP',
  'dsp': 'OP',
  guardian: 'SUP',
  'land-steward': 'SUP',
};
const LOOP_NAMES: Record<string, string[]> = {
  'steward-mail': ['COS', 'STEWARD-MAIL'],
  'dsp': ['HAND-STEWARD', 'DSP'],
  guardian: ['GUARDIAN'],
  'land-steward': ['LAND-STEWARD'],
};
const REMOTE_HANDS = ['HAND-17', 'HAND-25'] as const;

type Pane = {
  host: string;
  workspace: string;
  tab: string;
  pane: string;
  seat: string | null;
  state: string;
  command: string[] | null;
};

interface HostRuntime {
  alive: boolean;
  activeHq: boolean;
  fencedSeq: number;
  buildSha: string;
  servicesUp: Record<string, boolean>;
  registeredLoops: Set<string>;
  panes: Pane[];
  spaces: Set<string>;
  bundle: StandbyStateBundle;
  standbyGenerations: StandbyGeneration[];
  secretsMirrored: boolean;
  seq: number;
}

class SyntheticHqUniverse {
  clockMs = 1_764_550_000_000;
  readonly hosts = new Map<string, HostRuntime>();
  readonly remoteHandEndpoints = new Map<string, string>();
  publishedFederationYaml = BASE_FEDERATION_YAML;
  activeHqHistory: Array<{ atMs: number; active: string[] }> = [];
  private paneCounter = 0;

  constructor(readonly seed: number, readonly random: () => number, readonly buildSha: string) {
    const initialBundle = this.buildInitialBundle();
    const emptyBundle: StandbyStateBundle = {
      mail: [], cells: [], landLedger: [], stageLedger: [], nexusLedger: [], memory: [],
      seatState: {}, federationYaml: BASE_FEDERATION_YAML,
    };
    this.hosts.set('hq-a', {
      alive: true, activeHq: true, fencedSeq: 0, buildSha,
      servicesUp: { els: true, postoffice: true, nexus: true, 'train-manager': true },
      registeredLoops: new Set(Object.keys(EXPECTED_VIEWS)),
      panes: [], spaces: new Set(['OP', 'JUD', 'HND', 'SUP']),
      bundle: initialBundle, standbyGenerations: [], secretsMirrored: true, seq: 1,
    });
    this.seedLivePanes('hq-a');

    // Warm standby host (tier 1): same build, pre-warmed els + nexus standby services, ready to promote
    this.hosts.set('hq-b', {
      alive: true, activeHq: false, fencedSeq: 0, buildSha,
      servicesUp: { els: true, postoffice: true, nexus: true, 'train-manager': true },
      registeredLoops: new Set(),
      panes: [], spaces: new Set(),
      bundle: emptyBundle, standbyGenerations: [], secretsMirrored: false, seq: 0,
    });

    // Cloud VM host (tier 2): unprovisioned until emergency golden-image boot
    this.hosts.set('hq-c', {
      alive: false, activeHq: false, fencedSeq: 0, buildSha: '',
      servicesUp: { els: false, postoffice: false, nexus: false, 'train-manager': false },
      registeredLoops: new Set(),
      panes: [], spaces: new Set(),
      bundle: emptyBundle, standbyGenerations: [], secretsMirrored: false, seq: 0,
    });

    for (const hand of REMOTE_HANDS) this.remoteHandEndpoints.set(hand, 'ssh://hq-a.sim');
    this.recordActiveHqs();
  }

  private buildInitialBundle(): StandbyStateBundle {
    const mailCount = 4 + Math.floor(this.random() * 5);
    const cellCount = 3 + Math.floor(this.random() * 4);
    const mail: LedgerMailRecord[] = [];
    for (let i = 1; i <= mailCount; i++) {
      mail.push({ id: i, from: i % 2 === 0 ? 'DSP' : 'OP', to: i % 2 === 0 ? 'HAND-17' : 'DSP', body: `seed-${this.seed}-msg-${i}`, atMs: this.clockMs - (mailCount - i) * 1000 });
    }
    const cells: LedgerCellRecord[] = [];
    for (let i = 1; i <= cellCount; i++) {
      cells.push({ id: `CELL-${this.seed}-${i}`, status: i === 1 ? 'green' : 'yellow', owner: 'OP', writer: i % 2 === 0 ? 'HAND-17' : 'HAND-25', updatedAtMs: this.clockMs - i * 500 });
    }
    const mk = (prefix: string): LedgerEntryRecord[] => [
      { id: `${prefix}-${this.seed}-1`, kind: prefix, payload: `state-${this.seed}`, atMs: this.clockMs - 1000 },
    ];
    return {
      mail,
      cells,
      landLedger: mk('land'),
      stageLedger: mk('stage'),
      nexusLedger: mk('nexus'),
      memory: mk('mem'),
      seatState: { 'OP/cursor.json': `{"seed":${this.seed}}`, 'HAND-17/work.json': '{"active":true}' },
      federationYaml: BASE_FEDERATION_YAML,
    };
  }

  private addPane(hostName: string, paneHost: string, ws: string, seat: string | null, state: string, command: string[] | null = ['eln']): void {
    const h = this.hosts.get(hostName)!;
    h.spaces.add(ws);
    const k = ++this.paneCounter;
    h.panes.push({ host: paneHost, workspace: ws, tab: `t${k}`, pane: `p${k}`, seat, state, command });
  }

  private seedLivePanes(hostName: string): void {
    const localSeats: Array<[string, string]> = [
      ['OP', 'OP'], ['BRD', 'OP'], ['TC', 'OP'], ['JUD', 'JUD'], ['HAND-01', 'HND'], ['HAND-02', 'HND'],
    ];
    for (const [seat, ws] of localSeats) this.addPane(hostName, hostName, ws, seat, 'working');
    this.addPane(hostName, 'worker-1', 'HND', 'HAND-17', 'working');
    this.addPane(hostName, 'worker-2', 'HND', 'HAND-25', 'working');
    for (const [agent, ws] of Object.entries(EXPECTED_VIEWS)) {
      this.addPane(hostName, hostName, ws, null, 'working', ['bun', 'elanous.mjs', 'loop', 'view', agent]);
    }
  }

  recordActiveHqs(): void {
    const active = [...this.hosts.entries()].filter(([, h]) => h.alive && h.activeHq).map(([name]) => name);
    this.activeHqHistory.push({ atMs: this.clockMs, active });
  }

  maxConcurrentActiveHqs(): number {
    return Math.max(0, ...this.activeHqHistory.map(row => row.active.length));
  }

  hardCrashHost(hostName: string): number {
    const h = this.hosts.get(hostName)!;
    h.alive = false;
    h.activeHq = false;
    h.panes = h.panes.map(p => (p.host === hostName ? { ...p, state: 'exited' } : p));
    h.registeredLoops.clear();
    this.recordActiveHqs();
    return this.clockMs;
  }

  recoverHostAsStandby(hostName: string): void {
    const h = this.hosts.get(hostName)!;
    h.alive = true;
    h.activeHq = false;
    h.servicesUp = { els: true, postoffice: true, nexus: true, 'train-manager': true };
    this.recordActiveHqs();
  }

  mutateActiveHost(hostName: string, extraMailBody: string, extraCellId: string): void {
    const h = this.hosts.get(hostName)!;
    const nextMailId = Math.max(0, ...h.bundle.mail.map(m => m.id)) + 1;
    h.seq += 1;
    h.bundle = {
      ...h.bundle,
      mail: [...h.bundle.mail, { id: nextMailId, from: 'HAND-17', to: 'DSP', body: extraMailBody, atMs: this.clockMs }],
      cells: [...h.bundle.cells, { id: extraCellId, status: 'yellow', owner: 'OP', writer: 'HAND-17', updatedAtMs: this.clockMs }],
      landLedger: [...h.bundle.landLedger, { id: `land-new-${h.seq}`, kind: 'land', payload: extraCellId, atMs: this.clockMs }],
    };
  }

  private upPortsFor(hostName: string): UpPorts {
    const h = this.hosts.get(hostName)!;
    return {
      observe: async (): Promise<Observed> => ({
        localHost: hostName,
        services: Object.fromEntries(Object.entries(h.servicesUp).map(([k, up]) => [k, { up }])),
        tickDriver: true,
        loops: Object.fromEntries(
          Object.keys(EXPECTED_VIEWS).map(agent => [
            agent,
            {
              registered: h.registeredLoops.has(agent),
              state: h.registeredLoops.has(agent) ? 'alive' : 'never',
              ageMin: null,
              names: LOOP_NAMES[agent]!,
            },
          ]),
        ),
        workspaces: [...h.spaces].map(s => ({ id: `ws-${s}`, name: s })),
        panes: [...h.panes].sort(() => this.random() - 0.5),
      }),
      registerLoop: async (agent) => { h.registeredLoops.add(agent); return null; },
      openLoopView: async (agent, space) => {
        this.addPane(hostName, hostName, space, null, 'working', ['bun', 'elanous.mjs', 'loop', 'view', agent]);
        return null;
      },
      openSeat: async (step) => {
        this.addPane(hostName, step.host === 'local' ? hostName : step.host, step.space, step.seat, 'working', [...step.command]);
        return null;
      },
      moveTab: async (tab, space) => {
        h.spaces.add(space);
        h.panes = h.panes.map(p => (p.tab === tab ? { ...p, workspace: space } : p));
        return null;
      },
      closePane: async (pane) => { h.panes = h.panes.filter(p => p.pane !== pane); return null; },
      closeSpace: async (id) => {
        const name = id.replace(/^ws-/, '');
        h.spaces.delete(name);
        h.panes = h.panes.filter(p => p.workspace !== name || p.host !== hostName);
        return null;
      },
      print: () => {},
    };
  }

  liveLayout(hostName: string): Record<string, string> {
    const h = this.hosts.get(hostName)!;
    return Object.fromEntries(
      h.panes
        .filter(p => p.seat && p.state !== 'exited')
        .map(p => [p.seat!, `${p.host}:${p.workspace}`])
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  }

  liveViews(hostName: string): Record<string, string> {
    const h = this.hosts.get(hostName)!;
    return Object.fromEntries(
      h.panes
        .filter(p => p.command?.[3] === 'view' && p.state !== 'exited')
        .map(p => [p.command![4]!, p.workspace])
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  }

  ports(): WarmStandbyPorts {
    return {
      nowMs: () => this.clockMs,
      readHostBuildSha: async (host) => {
        const h = this.hosts.get(host);
        return h && h.alive ? h.buildSha : null;
      },
      readHostSnapshot: async (host) => {
        const h = this.hosts.get(host)!;
        return { seq: h.seq, bundle: structuredClone(h.bundle) };
      },
      writeHostSnapshot: async (targetHost, generation) => {
        const h = this.hosts.get(targetHost)!;
        h.standbyGenerations.push(structuredClone(generation));
        this.clockMs += 1_500;
      },
      mirrorSecretsViaKeykeeper: async (_source, targetHost) => {
        const h = this.hosts.get(targetHost);
        if (!h || !h.alive) return { ok: false, detail: 'target-not-alive' };
        h.secretsMirrored = true;
        this.clockMs += 500;
        return { ok: true };
      },
      checkStandbyServices: async (host, required) => {
        const h = this.hosts.get(host);
        if (!h || !h.alive) return { ok: false, missing: [...required] };
        const missing = required.filter(name => !h.servicesUp[name]);
        return { ok: missing.length === 0, missing };
      },
      fenceHost: async (host, generationSeq) => {
        const h = this.hosts.get(host)!;
        h.activeHq = false;
        h.fencedSeq = Math.max(h.fencedSeq, generationSeq);
        this.clockMs += 1_000;
        this.recordActiveHqs();
        return { ok: true };
      },
      provisionCloudVm: async (host, pin: GoldenImagePin) => {
        const h = this.hosts.get(host)!;
        h.alive = true;
        h.buildSha = pin.buildSha;
        h.servicesUp = { els: true, postoffice: true, nexus: true, 'train-manager': true };
        h.registeredLoops.clear();
        h.panes = [];
        h.spaces.clear();
        this.clockMs += 12_000; // golden-image fast boot
        return { ok: true, address: `ssh://${host}.sim` };
      },
      restoreStateBundle: async (targetHost, bundle) => {
        const h = this.hosts.get(targetHost)!;
        h.bundle = structuredClone(bundle);
        h.seq += 1;
        this.clockMs += 2_000;
        return structuredClone(h.bundle);
      },
      applyFederationUp: async (targetHost, config: WorkspaceConfig, opts): Promise<UpResult> => {
        const h = this.hosts.get(targetHost)!;
        const upPorts = this.upPortsFor(targetHost);
        if (opts.dryRunFirst) {
          const plan = await federationUp(config, upPorts, { dryRun: true });
          const applied = await federationUp(config, upPorts);
          expect(applied.steps.map(s => s.kind)).toEqual(plan.steps.map(s => s.kind));
          h.activeHq = applied.exitCode === 0;
          this.clockMs += 3_000;
          this.recordActiveHqs();
          return applied;
        }
        const applied = await federationUp(config, upPorts);
        h.activeHq = applied.exitCode === 0;
        this.clockMs += 3_000;
        this.recordActiveHqs();
        return applied;
      },
      publishFederationDeclaration: async (yamlText) => {
        this.publishedFederationYaml = yamlText;
        this.clockMs += 500;
      },
      reconnectRemoteHand: async (handId, endpoint) => {
        this.remoteHandEndpoints.set(handId, endpoint.address);
        this.clockMs += 250;
        return { ok: true };
      },
    };
  }
}

function expectedLayoutFor(hqHost: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries({
      OP: `${hqHost}:OP`,
      BRD: `${hqHost}:OP`,
      TC: `${hqHost}:OP`,
      JUD: `${hqHost}:JUD`,
      'HAND-01': `${hqHost}:HND`,
      'HAND-02': `${hqHost}:HND`,
      'HAND-17': 'worker-1:HND',
      'HAND-25': 'worker-2:HND',
    }).sort(([a], [b]) => a.localeCompare(b)),
  );
}

for (const engine of ['legacy', 'graph'] as const) {
  describe(`hq-warm-standby sim world · engine ${engine}`, () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      test(`seed ${seed} · full rehearsal: A crash -> detect -> approve -> tier-1 warm standby -> failback -> tier-2 cloud VM`, async () => {
        const policy = loadHqStandbyPolicy();
        const buildSha = `build-sha-seed-${seed}`;
        const u = new SyntheticHqUniverse(seed, seededRandom(seed * 17), buildSha);
        const ports = u.ports();
        const dryRunFirst = engine === 'graph';

        // 1. Continuous warm-standby replication (hq-a -> hq-b)
        const rep = await replicateToStandby({ sourceHost: 'hq-a', targetHost: 'hq-b' }, policy, ports);
        expect(rep.ok).toBe(true);
        const gen1 = rep.generation!;
        expect(u.hosts.get('hq-b')!.secretsMirrored).toBe(true);

        // Advance virtual clock between last replication and outage (seeded RPO gap: 10s..90s)
        const rpoGapMs = 10_000 + Math.floor(seededRandom(seed * 31)() * 80_000);
        const lastHeartbeatAtMs = u.clockMs;
        u.clockMs += rpoGapMs;

        // 2. Hard crash of HQ A
        const outageAtMs = u.hardCrashHost('hq-a');
        expect(u.hosts.get('hq-a')!.alive).toBe(false);

        // 3. Guardian silence detection: healthy before threshold, silent at threshold
        const beforeThreshold = detectHqSilence(
          { primaryHost: 'hq-a', lastHeartbeatAtMs, nowMs: lastHeartbeatAtMs + (policy.silenceThresholdSec - 1) * 1000, tier: 'warm-standby' },
          policy,
        );
        expect(beforeThreshold.silent).toBe(false);

        u.clockMs = lastHeartbeatAtMs + policy.silenceThresholdSec * 1000;
        const detected = detectHqSilence(
          { primaryHost: 'hq-a', lastHeartbeatAtMs, nowMs: u.clockMs, tier: 'warm-standby' },
          policy,
        );
        expect(detected.silent).toBe(true);
        expect(detected.action).toBe('request-approval');

        // 4. Default policy refuses promotion before OP/CROWN approval (zero split-brain)
        const refused = await promoteStandbyHq(
          {
            previousHqHost: 'hq-a', targetHost: 'hq-b', targetAddress: 'ssh://hq-b.sim',
            tier: 'warm-standby', generation: gen1, outageAtMs,
            remoteHands: REMOTE_HANDS, dryRunFirst,
          },
          policy,
          ports,
        );
        expect(refused.ok).toBe(false);
        expect(refused.reason).toBe('approval-required');
        expect(u.hosts.get('hq-b')!.activeHq).toBe(false);

        // 5. OP/CROWN approval card -> Tier-1 Warm Standby Promotion (node-b role)
        const tier1 = await promoteStandbyHq(
          {
            previousHqHost: 'hq-a', targetHost: 'hq-b', targetAddress: 'ssh://hq-b.sim',
            tier: 'warm-standby', generation: gen1, outageAtMs,
            approval: {
              id: `APR-T1-${seed}`, approver: seed % 2 === 0 ? 'CROWN' : 'OP',
              targetHost: 'hq-b', tier: 'warm-standby', issuedAtMs: u.clockMs,
              reason: `hq-a hard crash rehearsal seed ${seed}`,
            },
            remoteHands: REMOTE_HANDS, dryRunFirst,
            standbyDecl: { warm: 'hq-a', cloud: 'hq-c' },
          },
          policy,
          ports,
        );
        expect(tier1.ok).toBe(true);
        expect(tier1.metrics!.zeroDataLossAtSnapshot).toBe(true);
        expect(tier1.metrics!.rpoMs).toBeGreaterThanOrEqual(0);
        expect(tier1.metrics!.rtoMs).toBeGreaterThan(0);
        expect(tier1.metrics!.restoredServices).toBe(4);
        expect(tier1.metrics!.restoredLoops).toBe(4);
        expect(tier1.metrics!.restoredSeats).toBe(8);
        expect(tier1.metrics!.restoredMailCount).toBe(gen1.bundle.mail.length);
        expect(tier1.metrics!.restoredCellCount).toBe(gen1.bundle.cells.length);
        expect(tier1.metrics!.reconnectedHands).toEqual([...REMOTE_HANDS]);
        expect(u.liveLayout('hq-b')).toEqual(expectedLayoutFor('hq-b'));
        expect(u.liveViews('hq-b')).toEqual(Object.fromEntries(Object.entries(EXPECTED_VIEWS).sort(([a], [b]) => a.localeCompare(b))));
        expect(u.remoteHandEndpoints.get('HAND-17')).toBe('ssh://hq-b.sim');
        expect(u.remoteHandEndpoints.get('HAND-25')).toBe('ssh://hq-b.sim');
        // Verify published federation.yaml parses cleanly and advertises hq-b
        const parsedAfterT1 = parseWorkspaceConfig(u.publishedFederationYaml, '/hq/.elanous/federation.yaml', '/hq');
        expect(parsedAfterT1.errors).toEqual([]);
        expect(parsedAfterT1.config!.hq!.address).toBe('ssh://hq-b.sim');

        // 6. New live mutations written on temporary HQ (hq-b) during outage window
        u.clockMs += 5_000;
        u.mutateActiveHost('hq-b', `written-on-standby-seed-${seed}`, `CELL-STANDBY-${seed}`);
        const mailCountOnB = u.hosts.get('hq-b')!.bundle.mail.length;
        const cellCountOnB = u.hosts.get('hq-b')!.bundle.cells.length;
        expect(mailCountOnB).toBe(gen1.bundle.mail.length + 1);
        expect(cellCountOnB).toBe(gen1.bundle.cells.length + 1);

        // 7. Failback (1x): hq-a returns -> reverse-replicate -> fence hq-b -> federation up on hq-a -> remote hands reconnect
        u.recoverHostAsStandby('hq-a');
        const back = await failbackToPrimary(
          {
            temporaryHqHost: 'hq-b', primaryHost: 'hq-a', primaryAddress: 'ssh://hq-a.sim',
            remoteHands: REMOTE_HANDS, dryRunFirst,
            standbyDecl: { warm: 'hq-b', cloud: 'hq-c' },
          },
          policy,
          ports,
        );
        expect(back.ok).toBe(true);
        expect(back.zeroDataLoss).toBe(true);
        expect(back.totalMailRestored).toBe(mailCountOnB);
        expect(back.totalCellsRestored).toBe(cellCountOnB);
        expect(back.reconnectedHands).toEqual([...REMOTE_HANDS]);
        expect(u.hosts.get('hq-b')!.activeHq).toBe(false);
        expect(u.hosts.get('hq-a')!.activeHq).toBe(true);
        expect(u.hosts.get('hq-a')!.bundle.mail.some(m => m.body === `written-on-standby-seed-${seed}`)).toBe(true);
        expect(u.hosts.get('hq-a')!.bundle.cells.some(c => c.id === `CELL-STANDBY-${seed}`)).toBe(true);
        expect(u.liveLayout('hq-a')).toEqual(expectedLayoutFor('hq-a'));
        expect(u.remoteHandEndpoints.get('HAND-17')).toBe('ssh://hq-a.sim');
        expect(u.remoteHandEndpoints.get('HAND-25')).toBe('ssh://hq-a.sim');

        // 8. Re-sync standby after failback, then simulate double outage -> Tier-2 Cloud VM Emergency Failover (1x)
        const rep2 = await replicateToStandby({ sourceHost: 'hq-a', targetHost: 'hq-b' }, policy, ports);
        expect(rep2.ok).toBe(true);
        const gen2 = rep2.generation!;

        u.clockMs += 15_000;
        const cloudOutageAtMs = u.hardCrashHost('hq-a');
        u.hardCrashHost('hq-b');

        const cloudApproval = {
          id: `APR-T2-${seed}`, approver: 'CROWN',
          targetHost: 'hq-c', tier: 'cloud-vm' as const, issuedAtMs: u.clockMs,
          reason: `both local HQ hosts down seed ${seed}`,
        };

        // Unpinned cloud image must be refused fail-closed
        const refusedCloud = await promoteStandbyHq(
          {
            previousHqHost: 'hq-a', targetHost: 'hq-c', tier: 'cloud-vm',
            generation: gen2, outageAtMs: cloudOutageAtMs, approval: cloudApproval,
            remoteHands: REMOTE_HANDS, dryRunFirst,
          },
          policy,
          ports,
        );
        expect(refusedCloud.ok).toBe(false);
        expect(refusedCloud.reason).toBe('golden-image-unpinned');

        // Pinned golden image (CLOUD-VM-IMAGE) succeeds through the exact same procedure
        const tier2 = await promoteStandbyHq(
          {
            previousHqHost: 'hq-a', targetHost: 'hq-c', targetAddress: 'ssh://hq-c.sim',
            tier: 'cloud-vm', generation: gen2, outageAtMs: cloudOutageAtMs,
            approval: cloudApproval,
            goldenImage: { imageId: `golden-img-seed-${seed}`, buildSha, pinnedAtMs: u.clockMs - 60_000, verified: true },
            remoteHands: REMOTE_HANDS, dryRunFirst,
            standbyDecl: { warm: 'hq-b', cloud: 'hq-c' },
          },
          policy,
          ports,
        );
        expect(tier2.ok).toBe(true);
        expect(tier2.metrics!.zeroDataLossAtSnapshot).toBe(true);
        expect(tier2.metrics!.rpoMs).toBeGreaterThanOrEqual(0);
        expect(tier2.metrics!.rtoMs).toBeGreaterThan(0);
        expect(tier2.metrics!.restoredServices).toBe(4);
        expect(tier2.metrics!.restoredLoops).toBe(4);
        expect(tier2.metrics!.restoredSeats).toBe(8);
        expect(tier2.metrics!.restoredMailCount).toBe(mailCountOnB);
        expect(tier2.metrics!.restoredCellCount).toBe(cellCountOnB);
        expect(tier2.metrics!.reconnectedHands).toEqual([...REMOTE_HANDS]);
        expect(u.liveLayout('hq-c')).toEqual(expectedLayoutFor('hq-c'));
        expect(u.liveViews('hq-c')).toEqual(Object.fromEntries(Object.entries(EXPECTED_VIEWS).sort(([a], [b]) => a.localeCompare(b))));
        expect(u.remoteHandEndpoints.get('HAND-17')).toBe('ssh://hq-c.sim');
        expect(u.remoteHandEndpoints.get('HAND-25')).toBe('ssh://hq-c.sim');

        // Global single-active-HQ invariant across the entire rehearsal timeline (zero split-brain!)
        expect(u.maxConcurrentActiveHqs()).toBe(1);
      });

      test(`seed ${seed} · policy YAML auto_promote.enabled=true authorizes tier-1 promotion without manual card`, async () => {
        const basePolicy = loadHqStandbyPolicy();
        const autoPolicy = { ...basePolicy, autoPromote: { ...basePolicy.autoPromote, enabled: true } };
        const buildSha = `build-auto-seed-${seed}`;
        const u = new SyntheticHqUniverse(seed, seededRandom(seed * 23), buildSha);
        const ports = u.ports();

        const rep = await replicateToStandby({ sourceHost: 'hq-a', targetHost: 'hq-b' }, autoPolicy, ports);
        expect(rep.ok).toBe(true);
        const lastHb = u.clockMs;
        u.clockMs += 5_000;
        const outageAtMs = u.hardCrashHost('hq-a');
        u.clockMs = lastHb + autoPolicy.silenceThresholdSec * 1000;

        const detected = detectHqSilence({ primaryHost: 'hq-a', lastHeartbeatAtMs: lastHb, nowMs: u.clockMs, tier: 'warm-standby' }, autoPolicy);
        expect(detected.action).toBe('auto-promote');

        const promoted = await promoteStandbyHq(
          {
            previousHqHost: 'hq-a', targetHost: 'hq-b', targetAddress: 'ssh://hq-b.sim',
            tier: 'warm-standby', generation: rep.generation!, outageAtMs,
            remoteHands: REMOTE_HANDS, dryRunFirst: engine === 'graph',
          },
          autoPolicy,
          ports,
        );
        expect(promoted.ok).toBe(true);
        expect(promoted.authorizedBy).toBe('policy:auto_promote');
        expect(promoted.metrics!.zeroDataLossAtSnapshot).toBe(true);
        expect(u.maxConcurrentActiveHqs()).toBe(1);
      });
    }
  });
}
