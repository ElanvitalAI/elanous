// CANARY-GATE-ON-IDLE-HOST (12-23 06:36): the gating canary went to msb1 at load 40-50, timed out after 22 minutes and started again on
// minih, and the next install waited for both.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { hostSeat } from '../../../kit/resource-facts/host-seat.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { aloneMs, harvestCanary, probeAfterHQ, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger, canaryReason, installedCanary } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { git } from './spot-edge-conductor.js';

const SHA = 'c'.repeat(40);

test('a failed host calculation releases the harvest lease for the same install', async () => {
  await scene([host('a', 1, 0)], async (root, id, ports) => {
    const facts = ports.facts!;
    const broken = { ...facts, get hosts(): typeof facts.hosts { throw Error('synthetic host calculation failure'); } };
    await expect(harvestCanary(root, id, { ...ports, facts: broken })).rejects.toThrow('synthetic host calculation failure');
    const db = canaryLedger(root);
    try {
      expect(db.query('SELECT started FROM installs WHERE installSha=?').get(SHA)).toEqual({ started: 0 });
      expect(db.query('SELECT row FROM results WHERE installSha=?').all(SHA)).toEqual([]);
    } finally { db.close(); }
    expect(await harvestCanary(root, id, ports)).toBe(SHA);
    const after = canaryLedger(root);
    try { expect(after.query('SELECT row FROM results WHERE installSha=?').get(SHA)).toBeDefined(); }
    finally { after.close(); }
  });
});
const host = (name: string, load1: number | null, priority: number, preemptible = false) => ({ host: name, preemptible, source: 'ledger' as const, roles: ['hand' as const],
  readiness: { verdict: 'ready' as const, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
  hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority, ncpu: 24, load1, loadAt: new Date().toISOString(), note: null });
async function scene(hosts: ReturnType<typeof host>[], run: (root: string, id: string, ports: Ports, gating: string[], observing: string[]) => Promise<void>, installedHosts?: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'canary-idle-'));
  try {
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    expect(closeRequest(io, { ...req, id: open.id }, { rc: 0, target: SHA, installedHosts })).toBe(true);
    const gating: string[] = [], observing: string[] = [];
    await run(root, open.id, { sleep: async () => {},
      facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts } as Ports['facts'],
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
      // The probe times out everywhere, as it did on msb1, so the harvest also has to pick a second host.
      device: name => { gating.push(name); throw Error('wall-clock limit'); },
      observe: async args => { observing.push(args[1]!); } }, gating, observing);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('the gating canary runs on the server with the most room and its second try on the next one, whatever their priority', async () => {
  await scene([host('busy', 45, 0), host('some', 10, 1), host('idle', 1, 2)], async (root, id, ports, gating, observing) => {
    await harvestCanary(root, id, ports);
    expect(gating).toEqual(['idle', 'some']);
    expect(observing).toEqual(['some']); // a full server runs no observing canary
  });
});

// 12-23 17:17: two of three canaries of a new build ran on servers that still had the build before it, and the ledger counted all three.
test('CANARY-ON-THE-NEW-BUILD: after the install a canary runs only on a server that got this build', async () => {
  const hosts = [host('old-idle', 1, 0), host('new', 10, 1), host('new-too', 12, 2)];
  await scene(hosts, async (root, id, ports, gating, observing) => {
    await harvestCanary(root, id, ports);
    expect(gating).toEqual(['new', 'new-too']);
    expect(observing).not.toContain('old-idle');
  }, ['new', 'new-too']);
  // A row that does not say which servers got it (written before this change) still gets its canary.
  await scene(hosts, async (root, id, ports, gating) => { await harvestCanary(root, id, ports); expect(gating[0]).toBe('old-idle'); });
});

test('MAIN-CHECK-SEAT: the server of the gating canary takes no new work while it runs, on the second try too, and opens afterwards', async () => {
  await scene([host('busy', 15, 0), host('some', 10, 1), host('idle', 1, 2)], async (root, id, ports) => {
    const seats: (string | null)[][] = [], all = () => ['busy', 'some', 'idle'].map(h => hostSeat(root, h));
    const fail = ports.device!;
    await harvestCanary(root, id, { ...ports, device: name => { seats.push(all()); return fail(name); } });
    expect(seats).toEqual([[null, null, 'canary'], [null, 'canary', null]]);
    expect(all()).toEqual([null, null, null]);
  });
});

test('a spot still gets one of the canaries, but not the gating one while a fixed server has more room', async () => {
  await scene([host('one', 1, 0), host('two', 2, 0), host('three', 3, 0), host('spot', 10, 0, true)], async (root, id, ports, gating, observing) => {
    await harvestCanary(root, id, ports);
    expect(gating).toEqual(['one', 'three']); // two and the spot already run one each
    expect(observing).toEqual(['two', 'spot']);
  });
});

test('CANARY-ON-FASTEST-HOST: the server that finished its last canaries first gets the gating one, not the one with the most room', async () => {
  await scene([host('idle', 1, 0), host('fast', 10, 1), host('new', 5, 2), host('fast-but-full', 45, 3)], async (root, id, ports, gating) => {
    const db = canaryLedger(root);
    let n = 0;
    const past = (name: string, minutes: number, more = {}) => db.query('INSERT INTO results VALUES (?,?,?)').run(String(++n).padStart(40, '0'), 'g', JSON.stringify({
      kind: 'fleet-canary', host: name, stage: 'S10', reason: 'ok', ms: minutes * 60_000, ...more }));
    try {
      past('fast', 40); // an old slow one no longer counts after three newer ones
      for (const m of [2, 3, 2]) past('fast', m);
      for (const m of [22, 21, 23]) past('idle', m, { stage: 'late', reason: 'observe/late' });
      past('fast-but-full', 1);
      past('idle', 1, { resumed: true }); past('idle', 1, { reason: 'harvest/receipt-unparsed' }); // neither says how fast it is
    } finally { db.close(); }
    await harvestCanary(root, id, ports);
    expect(gating).toEqual(['fast', 'new']);
  });
});

test('a server keeps its own record behind any number of newer canaries elsewhere, and two records count as their average', async () => {
  await scene([host('idle', 1, 0), host('fast', 10, 1), host('uneven', 5, 2)], async (root, id, ports, gating) => {
    const db = canaryLedger(root);
    let n = 0;
    const past = (name: string, minutes: number) => db.query('INSERT INTO results VALUES (?,?,?)').run(String(++n).padStart(40, '0'), 'g', JSON.stringify({
      kind: 'fleet-canary', host: name, stage: 'S10', reason: 'ok', ms: minutes * 60_000 }));
    try { past('fast', 6); past('uneven', 2); past('uneven', 30); for (let i = 0; i < 90; i++) past('idle', 20); } finally { db.close(); }
    await harvestCanary(root, id, ports);
    expect(gating).toEqual(['fast', 'uneven']);
  });
});

// Every server is full: the install still gets its gating canary (RAIL-CANARY-SHORT), and no observing one adds to the load.
test('when every server is full the gating canary still goes to one of them', async () => {
  await scene([host('a', 45, 0), host('b', 40, 1)], async (root, id, ports, gating, observing) => {
    await harvestCanary(root, id, ports);
    expect([gating, observing]).toEqual([['b', 'a'], []]);
  });
});

// 12-23 13:11: the canary's process was stopped, its result could not be read, and the rail recorded that without trying another server.
test('CANARY-UNREADABLE-TRIES-AGAIN: a result nobody can read is tried once more on another server', async () => {
  await scene([host('one', 1, 0), host('two', 2, 0)], async (root, id, ports, gating) => {
    await harvestCanary(root, id, { ...ports, device: name => { gating.push(name); throw Error('the body ended failed before receipt'); } });
    expect(gating).toEqual(['one', 'two']);
    const db = canaryLedger(root);
    try { expect(JSON.parse(db.query<{ row: string }, []>("SELECT row FROM results WHERE goal LIKE 'implement-%'").get()!.row)).toMatchObject({ host: 'two', reason: 'harvest/receipt-unparsed' }); }
    finally { db.close(); }
  });
});

test('the early canary, started before the install ends, picks its server the same way', async () => {
  await scene([host('busy', 45, 0), host('idle', 1, 2)], async (root, id, ports, gating) => {
    const db = canaryLedger(root);
    try { db.query('INSERT INTO installing (request, installSha) VALUES (?,?)').run(id, SHA); } finally { db.close(); }
    await probeAfterHQ(root, id, SHA, ports);
    expect(gating).toEqual(['idle']);
  });
});

test('after an early canary on a fixed server the spot gets one of the others', async () => {
  await scene([host('one', 1, 0), host('two', 2, 0), host('three', 3, 0), host('spot', 10, 0, true)], async (root, id, ports, gating, observing) => {
    const db = canaryLedger(root);
    try {
      db.query('INSERT INTO probes VALUES (?,?)').run(id, JSON.stringify({ kind: 'fleet-canary', installSha: SHA, host: 'one', spot: false,
        goal: 'implement-' + SHA.slice(0, 12) + '-1', stage: 'S10', reason: 'ok', owner: 'OP', sha: 'd'.repeat(40), pr: 1, ms: 1, detail: '' }));
    } finally { db.close(); }
    await harvestCanary(root, id, ports);
    expect([gating, observing]).toEqual([[], ['two', 'spot']]);
  });
});

test('while the observing canaries are at work, the second try of the gating one goes to a server that runs none and passes there', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-idle-live-'));
  try {
    const devices: CapsuleDevice[] = [];
    for (let i = 0; i < 4; i++) await capsule(root, 'implement', 'bash', '', { spot: false, origin: devices[0]?.origin, ready: d => devices.push(d) });
    const sha = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
    const used: number[] = [], working = new Set<number>(), shared: number[] = [];
    let observed = Promise.resolve();
    const policy = parse(readFileSync(new URL('../../../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8'));
    await harvestCanary(root, open.id, { sleep: async () => {},
      facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: devices.map((d, i) => host(d.host, i + 1, 0)) } as Ports['facts'],
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
      canaryPolicy: stringify({ ...policy, observe_min: 0.3 }), observed: done => { observed = done; },
      device: name => {
        const at = devices.findIndex(d => d.host === name), d = devices[at]!;
        if (working.has(at)) shared.push(at);
        used.push(at);
        if (at === 0) throw Error('wall-clock limit');
        git(d.hq, ['config', 'user.name', 'SimKit']); git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
        let branch = '';
        // Servers 1 and 2 run the observing canaries, which stay at work until they are late.
        const slow = at < 3 && !working.has(at);
        if (slow) working.add(at);
        return { repo: d.hq, seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }),
          ...(slow ? { exec: (_argv: readonly string[], signal?: AbortSignal) => {
            const child = spawn('sh', ['-c', 'cat >/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'], signal });
            child.on('close', () => { working.delete(at); });
            return child;
          } } : {}) },
          gh: args => {
            if (args[1] === 'create') { branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/' + (at + 1); }
            return '';
          } };
      } });
    expect([used, shared]).toEqual([[0, 1, 2, 3], []]);
    const db = canaryLedger(root);
    try {
      const row = (db.query('SELECT row FROM results').values() as [string][]).map(([r]) => JSON.parse(r)).find(r => r.goal.endsWith('-1'));
      expect([row.host, row.stage, row.reason]).toEqual([devices[3]!.host, 'S10', 'ok']);
    } finally { db.close(); }
    await observed;
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300_000);

// 12-23: one gating canary ran 38 minutes and the next over 20, and the installs the fleet was waiting for could not start.
test('CANARY-GIVES-WAY: a gating canary at work ends when the next install is due, stops its server\'s work and is not tried again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-gives-way-'));
  try {
    const devices: CapsuleDevice[] = [];
    for (let i = 0; i < 2; i++) await capsule(root, 'implement', 'bash', '', { spot: false, origin: devices[0]?.origin, ready: d => devices.push(d) });
    const sha = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
    const used: string[] = [];
    let atWork = false, stopped = () => {};
    const ended = new Promise<void>(resolve => { stopped = resolve; });
    await harvestCanary(root, open.id, { sleep: async () => {},
      facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: devices.map((d, i) => host(d.host, i + 1, 0)) } as Ports['facts'],
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
      observe: async () => {}, nextDue: () => atWork,
      device: name => {
        used.push(name);
        const d = devices.find(x => x.host === name)!;
        return { repo: d.hq, seams: { ...d.seams, exec: (_argv: readonly string[], signal?: AbortSignal) => {
          const child = spawn('sh', ['-c', 'cat >/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'], signal });
          child.on('error', () => {}); child.on('close', () => stopped());
          atWork = true;
          return child;
        } }, gh: () => '' };
      } });
    await ended;
    expect(used).toEqual([devices[0]!.host]);
    expect(installedCanary(root, sha)).toBe('not-green'); // never counted as a pass
    expect(canaryReason(root, sha)).toMatchObject({ cause: 'environment' }); // so the next build is not held for an unknown reason
    const db = canaryLedger(root);
    try {
      expect(JSON.parse((db.query("SELECT row FROM results WHERE goal LIKE '%-1'").values() as [string][])[0]![0])).toMatchObject({ stage: 'unmeasured', reason: 'canary/next-install-due' });
      expect(db.query('SELECT * FROM pending').all()).toEqual([]); // no incident
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

// 12-23: a canary of a6d5a2508294 ran on a server the rail had passed by, and it ended after 4 minutes because ordinary work is held for only 1.
test('CANARY-ON-THE-NEW-BUILD: a server the rail passed by takes no canary, and the hold of ordinary work does not shorten one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-new-build-'));
  try {
    const devices: CapsuleDevice[] = [];
    for (let i = 0; i < 2; i++) await capsule(root, 'implement', 'bash', '', { spot: false, origin: devices[0]?.origin, ready: d => devices.push(d) });
    const sha = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
    for (const [key, value] of [['rail-install.yaml#leave_out', devices[0]!.host], ['fleet-canary.yaml#bulk_open.hold_min', '1']] as const)
      expect((await setOpsValue({ key, value, by: 'OP', why: 'sim' }, { stateRoot: root })).ok).toBe(true);
    expect(aloneMs(root)).toBe(8 * 60_000);
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
    const used: string[] = [];
    await harvestCanary(root, open.id, { sleep: async () => {},
      facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: devices.map((d, i) => host(d.host, i + 1, 0)) } as Ports['facts'],
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} }, observe: async () => {},
      device: name => { used.push(name); throw Error('stop here'); } });
    expect([...new Set(used)]).toEqual([devices[1]!.host]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
