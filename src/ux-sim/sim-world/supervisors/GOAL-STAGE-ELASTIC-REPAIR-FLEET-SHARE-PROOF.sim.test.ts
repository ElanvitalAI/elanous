import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { join } from 'node:path';
import {
  hostBatchRoom, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger,
  type ConductorPorts, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';

test('RECOVERY leases local first, expands onto native spots with age and releases on harvest', () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-share-'));
  try {
    const dir = join(root, 'state', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-20T12:00:00Z');
    const policy = loadFleetConductorPolicy();
    const rule = policy.board.kinds.find(k => k.repairsPr)!;
    const goals: Ledger['goals'] = {};
    const prs = Array.from({ length: 12 }, (_, i) => i + 1);
    for (const pr of prs) {
      const id = rule.prefix + pr;
      goals[id] = { id, title: id, kind: rule.kind, priority: 'P0', version: 'sim', world: 'land',
        route: 'goal', goal: 'Repair the RED PR', why: '', done: '', status: 'verified',
        at: now.toISOString(), attempts: 0, triedHosts: [] }; // Source: #42710 fresh repair on the PR head, no prior launch
    }
    const write = (ledger: Ledger) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    write({ goals, batches: {}, pregates: {} });
    const runId = 'repair-sim';
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: runId, limited: {},
      paths: { local: { [rule.kind]: 'mission' }, spot: { [rule.kind]: 'capsule' } } }));
    const hosts = prs.map(n => `worker-${n}`);
    const local = hosts.at(-1)!;
    const launches: { host: string; pr: number }[] = [];
    const missions = new Map<string, number>();
    const head = (n: number) => n.toString(16).padStart(40, '0');
    const ports: Partial<ConductorPorts> = {
      hosts: () => hosts,
      preemptible: h => h !== local,
      missionAvailable: h => ({ door: h === hosts[0] ? 'none' : 'native', why: 'simulated capability' }),
      launchMission: (host, batch, _goal, _launch, pr) => {
        missions.set(batch, pr!);
        launches.push({ host, pr: pr! });
        return { ok: true, id: batch };
      },
      prView: pr => ({ state: 'OPEN', isDraft: false, title: 'fleet: repair', branch: 'fleet/' + pr,
        labels: [], head: head(launches.some(x => x.pr === pr) ? pr : 0) }),
      readMission: (_host, batch) => {
        const pr = missions.get(batch)!;
        const id = rule.prefix + pr;
        return { status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head(pr)}` };
      },
    };
    const d = { dir, now, runId, ports: ports as ConductorPorts, policy: { ...policy, yield: { ...policy.yield, capsuleShare: 0 } } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
    const decisions = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(e => e.kind === 'place-tick').map(e => e.repair);
    nodePlace(d);
    // Nothing else waits, so every host that can start one takes a repair; the share alone is six (IDLE-SEATS-TAKE-REPAIRS).
    expect(launches).toHaveLength(11);
    expect(launches[0]?.host).toBe(local);
    expect(launches.some(x => x.host === hosts[0])).toBeFalse();
    expect(decisions()).toMatchObject([{ depth: 12, active: 0, requested: 6, leased: 11, lent: 5 }]);

    // A new head rewrites the goal while the original batch still owns this PR.
    const ledger = readLedger(d);
    ledger.goals[rule.prefix + launches[0]!.pr]!.status = 'verified';
    write(ledger);
    now.setUTCMinutes(45);
    nodePlace(d);
    expect(launches).toHaveLength(11);   // each host is taken, and a PR that is being repaired is not repaired twice
    expect(decisions()[1]).toMatchObject({ oldestMin: 45, active: 11, leased: 0 });
    // Restore the live goal and harvest actual worker completions, then drain the tail.
    const live = readLedger(d);
    live.goals[rule.prefix + launches[0]!.pr]!.status = 'placed';
    write(live);
    expect(nodeHarvest(d).queued).toHaveLength(11);
    nodePlace(d);
    expect(launches).toHaveLength(12);
    expect(new Set(launches.map(x => x.pr)).size).toBe(12);
    expect(nodeHarvest(d).queued).toHaveLength(1);
    nodePlace(d);
    expect(decisions().at(-1)).toMatchObject({ depth: 0, active: 0, requested: 0, leased: 0 });
    const after = readLedger(d);
    expect(hosts.every(h => hostBatchRoom(d, after, h).placed === 0)).toBeTrue();
    // A fresh RED burst with a ledger override exercises the batch capsule port.
    const store = OpsValueStore.open(root)!;
    try { store.set('repair-stage.yaml#k_max', 2, 'TC', 'sim', null, now.toISOString()); }
    finally { store.close(); }
    write({ goals, batches: {}, pregates: {} });
    const capsules: number[] = [];
    nodePlace({ ...d, runId: 'batch', ports: { ...d.ports,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host, _id, rows) => {
        if (host === local) capsules.push(...rows.map(g => g.pr!));
        return { ok: true, detail: 'leased' };
      },
    } });
    expect(capsules.slice(0, 2)).toEqual(prs.slice(0, 2));
    expect(decisions().at(-1)).toMatchObject({ kMax: 2, requested: 2 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
