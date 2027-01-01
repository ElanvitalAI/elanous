import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { runCanaryRail } from './rail-graph-canary-nodes.js';
import { probeAfterHQ, testMark, type CanaryHost } from '../../../worker/fleet-canary.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { bulkHeld, queueCanary, canaryLedger, fenceRailInstall } from '../../../worker/fleet-canary-ledger.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { git, rig } from './spot-edge-conductor.js';
import { runFleetBatch, loadFleetBatchPolicy, liveBatchHost } from '../../../worker/fleet-batch.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';

export async function canaryScene(root: string, mode: 'spot' | 'open' | 'fault' | 'short' | 'wrong' | 'drift' | 'race' | 'foreign' | 'retry' | 'one' | 'infra' | 'fixed' | 'busy' | 'slow' | 'refusal',
  create?: (repo: string, number: number, ...args: Parameters<NonNullable<CanaryHost['gh']>>) => string,
  observePlacement?: { during(root: string, host: string): void; after(root: string, id: string): void }) {
  mkdirSync(root,{ recursive: true });
  const devices: CapsuleDevice[] = [];
  for (const i of [0,1,2]) {
    if (i === 2 && (mode === 'short' || mode === 'retry' || mode === 'fixed')) break;
    if (i === 1 && mode === 'one') break;
    await capsule(root,i === 2 && mode === 'fault' ? 'repo' : 'implement','bash','',
      { spot: mode === 'spot', origin: devices[0]?.origin, ready: d => devices.push(d) });
  }
  if (mode === 'refusal') writeFileSync(join(devices[0]!.origin, 'hooks', 'pre-receive'),
    '#!/bin/sh\necho "cannot lock ref https://demo-user:demo-password@example.invalid/ ghp_abcdefghijklmnopqrstuvwxyz1234567890" >&2\nexit 1\n', { mode: 0o755 });
  const allSpot = mode === 'spot';
  // FLEET-CANARY-ONE-PROBE: fault breaks an observe (repair) probe only — the gating implement probe passes, so bulk opens.
  const opens = mode === 'infra' || allSpot || mode === 'open' || mode === 'race' || mode === 'fault' || mode === 'one' || mode === 'fixed' || mode === 'busy' || mode === 'slow';
  const worker = devices[allSpot ? 2 : Math.min(1, devices.length - 1)]!.seams.policy!.placement.remoteRepo;
  const before = git(worker,['rev-parse','HEAD']).trim();
  if (allSpot || mode === 'wrong') {
    // Advance origin after cloning. The worker cannot start from this commit without fetching it.
    git(devices[0]!.hq,['commit','--allow-empty','-qm','rail install']);
    git(devices[0]!.hq,['push','origin','main']);
    writeFileSync(join(worker,'README.md'),'local edits');
  }
  const sha = git(devices[0]!.hq,['rev-parse','HEAD']).trim();
  // The gating probe goes to the host with the most room, so the scene breaks the host that takes it (the first one launched).
  let gate: CapsuleDevice | undefined;
  const breakGate = (d: CapsuleDevice) => {
    if (mode === 'wrong') {
      const repo = d.seams.policy!.placement.remoteRepo;
      assert.throws(() => git(repo,['cat-file','-e',sha]));
      git(repo,['config','url.' + join(root,'offline') + '.insteadOf',devices[0]!.origin]);
    }
    if (mode === 'drift') writeFileSync(join(d.hq,'..','drift'),'');
  };
  // short/retry: no host takes work → canary-short · fixed: two hosts and no spot (min_spot 1), as on 12-22 → a fixed server stands in · one: a single spot host is enough for the gating probe.
  const hosts = devices.map(({host},i) => ({ host, preemptible: allSpot || i === 2 || mode === 'one' || (mode === 'wrong' && i === 0), source: 'ledger' as const, roles: ['hand' as const],
    readiness: { verdict: mode === 'short' || mode === 'retry' ? 'not-ready' as const : 'ready' as const, failed: [], passed: ['base','work_tree','git_identity','eln_version','gh','codex'], at: new Date().toISOString() }, hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority: i, ncpu: 8, ...(mode === 'busy' ? { load1: 60 } : {}), note: null })); // busy: 12-23, every server above its cores
  const facts = { ...resourceFacts({ ledgerPath: join(root,'world'), policyFile: join(root,'policy') }), hosts };
  if (allSpot) {
    assert.notEqual(before,sha);
    assert.throws(() => git(worker,['cat-file','-e',sha]));
    const local = liveBatchHost(), spot = devices[2]!, policy = loadFleetBatchPolicy();
    const unexpected = async (): Promise<never> => { throw Error('unexpected launch'); };
    const direct = await runFleetBatch({ policy, host: local, hqHost: local.hostname, spotHost: name => hosts.some(h => h.host === name && h.preemptible),
      hqIdentity: 'hq', kind: 'child-harness', goals: [{ id: 'direct', goal: 'Implement the probe' }],
      remoteRoom: { slots: { [spot.host]: 1 }, skipped: [] },
      fleet: { spawn: unexpected, collect: unexpected, stop: unexpected },
      remote: liveBatchRemote(spot.origin,policy.goalTimeoutMin * 60_000,
        { ...spot.seams, exec: () => assert.fail('direct batch reached SSH') }, { repo: spot.hq, facts }) });
    const e = direct.envelopes[0]!;
    assert.deepEqual([e.state,e.stage,e.reason,e.owner],['refused','S1','place/spot-no-harvest','OP']);
    assert.match(e.summary,/SPOT-DIRECT-BATCH-NO-HARVEST/);
  }
  const cards: string[] = [], launched: string[] = [], closed: number[] = [];
  const postPush = mode === 'race' || mode === 'foreign';
  let interrupt = mode === 'open' || postPush;
  let earlyProbe = false;
  const device = (host: string): CanaryHost => {
    if (earlyProbe) observePlacement?.during(root, host);
    const d = devices.find(v => v.host === host)!;
    launched.push(host);
    if (!gate) breakGate(gate = d);
    if (interrupt && !postPush) throw Error('Interrupted before publication');
    const repo = d.hq;
    git(repo,['config','user.name','SimKit']); git(repo,['config','user.email','sim@example.invalid']);
    let branch = '';
    const head = () => git(d.origin,['rev-parse',branch]).trim();
    return { repo, seams: { ...d.seams,
      exec: (argv) => {
        if (mode === 'wrong' && d === gate && argv.at(-1)?.includes('base.bundle')) throw Error('head-mismatch');
        return d.seams.exec!(argv);
      },
      readPr: () => ({ state: 'OPEN', branch, head: head(), base: sha, crossRepository: false }) },
      gh(args, publication) {
        if (args[1] === 'list') return '';
        if (args[1] === 'create' && args.includes('--draft')) {
          branch = args[args.indexOf('--head')+1]!;
          assert.match(branch,new RegExp('^canary/' + sha.slice(0,12) + '-[123]$'));
          assert.deepEqual(git(repo,['diff','--name-only',sha,head()]).trim().split('\n'),
            branch.endsWith('-1') ? ['.fleet-canary/probe.txt'] : ['.fleet-canary/probe.txt','.fleet-canary/probe.txt.test.js']);
          if (interrupt && !branch.endsWith('-3')) throw Error('Interrupted after push');
          if (mode === 'infra' && launched.length === 1) throw Error('PR open failed');
          if (create) return create(repo, devices.indexOf(d)+1, args, publication);
          return 'https://sim.invalid/pull/' + (devices.indexOf(d)+1);
        }
        assert.equal(args[1],'close');
        closed.push(Number(args[2]));
        return '';
      } };
  };
  if (observePlacement) {
    const id = 'placement-proof';
    fenceRailInstall(root, id, sha, 0);
    earlyProbe = true;
    try { await probeAfterHQ(root, id, sha, { facts, device }, () => true); }
    finally { earlyProbe = false; }
    observePlacement.after(root, id);
  }
  let refuse = mode === 'retry';
  const policy = loadIncidentPolicy().policy!;
  // Observe probes finish after the gating decision (FLEET-CANARY-ONE-PROBE) — the scene waits for them before reading the ledger.
  const observing: Promise<void>[] = [];
  // slow: HQ and two servers are ready, but without room at the first look; the third is still installing until the canary has started.
  let room = mode !== 'slow', beforeSlow: boolean | undefined;
  const early = Object.create(facts, { hosts: { get: () => room ? hosts : [] } }) as typeof facts;
  const slowInstall = async () => { for (let i = 0; i < 100 && !launched.length; i++) await Bun.sleep(20); beforeSlow ??= launched.length > 0; }; // the first install only: a later one finds its canary done
  const install = async () => {
    const run = await runCanaryRail(root, out => railLedgerRun([], { stateRoot: root, host: 'controller', env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' },
      railAllowed: () => true, readWorldFacts: () => mode === 'infra' || mode === 'slow'
        ? { ...facts, hosts: [...hosts, { ...hosts[0]!, host: 'controller', hq: true }] } : facts,
      afterHQ: (dir,id,pin,over) => probeAfterHQ(dir,id,pin,{ facts: early, device, sleep: async () => { room = true; await Bun.sleep(5); } },over),
      out, installHost: async call => { if (mode === 'slow' && call.host === hosts[2]!.host) await slowInstall();
        const screenSha = call.sha; // The simulated machine built the screen for the installed revision.
        return { ok: true, installedSha: call.sha, screenSha }; },
    }, { worldHosts: true, railDir: join(root,'rail'), pin: sha }),
    { sleep: async () => {}, facts, device, observed: done => { observing.push(done); }, incident: { stateRoot: root, policy: refuse ? { ...policy, clockMin: {} as typeof policy.clockMin } : policy,
      fanout: e => { cards.push(e.owner); } } });
    assert.equal(run.path.includes('autopsy'), !opens, JSON.stringify(run.nodes.filter(n => ['canary-verify','bulk-gate'].includes(n.nodeId))));
    await Promise.all(observing.splice(0));
    return 0;
  };
  if (interrupt) {
    // Device errors are normally persisted as failures. Interrupt that write too.
    const ledger = canaryLedger(root);
    try {
      ledger.exec(`CREATE TRIGGER interrupt BEFORE INSERT ON results
        BEGIN SELECT RAISE(ABORT, 'Interrupted harvest'); END`);
      await assert.rejects(install(), /Interrupted harvest/);
      // Every server got one, and the gating canary, whose interruption reads as «no readable result», a second server (CANARY-UNREADABLE-TRIES-AGAIN).
      assert.equal(launched.length, hosts.length + 1);
      assert.deepEqual([...new Set(launched.splice(0))].sort(), hosts.map(h => h.host).sort());
      assert.equal(ledger.query('SELECT count(*) FROM results').values()[0]![0], 0);
      assert(!bulkHeld(root));
      ledger.exec('DROP TRIGGER interrupt');
      if (postPush) {
        const { origin, hq } = gate!;
        const branch = 'canary/' + sha.slice(0,12) + '-1';
        const pushed = git(origin,['rev-parse',branch]).trim();
        assert.equal(git(origin,['rev-parse',pushed + '^']).trim(),sha);
        assert.equal(closed.splice(0).length,1);
        if (mode === 'foreign') {
          // Same tree and subject, but based on another installation.
          const other = git(hq,['commit-tree',sha + '^{tree}','-p',sha,'-m','other install']).trim();
          const foreign = git(hq,['commit-tree',pushed + '^{tree}','-p',other,'-m','Fleet canary implement-' + branch.slice(7)]).trim();
          git(hq,['push','origin',foreign + ':refs/heads/foreign']);
          git(origin,['update-ref','refs/heads/' + branch,foreign,pushed]);
        }
        assert.deepEqual(ledger.query('SELECT started FROM installs').values(), [[0]]);
        // Simulate a killed owner. Only an expired claim may be reclaimed.
        ledger.query('UPDATE installs SET started=?').run(Number.MAX_SAFE_INTEGER);
        await assert.rejects(install(), /Canary harvest incomplete/);
        assert.equal(launched.length, 0);
        ledger.query('UPDATE installs SET started=?').run(Date.now() - 1);
      }
      interrupt = false;
    } finally { ledger.close(); }
  }
  if (refuse) {
    await assert.rejects(install(), /clock_min/);
    assert(!bulkHeld(root));
    refuse = false;
  }
  assert.equal(await install(),0);
  assert.equal(await install(),0);
  const db = canaryLedger(root);
  const rows = (db.query('SELECT row FROM results').all() as { row: string }[]).map(r => JSON.parse(r.row));
  const factsSeen = db.query('SELECT fact FROM installs').values().flat();
  db.close();
  assert.deepEqual(factsSeen,[opens ? 'fleet-canary-open' : 'fleet-canary-pending'],JSON.stringify(rows));
  if (mode === 'refusal') return rows;
  if (mode === 'infra') {
    // The failed preflight, the two observe probes, then the retry of the gating one. None goes back to the host that failed.
    assert.equal(launched.length,4);
    assert(!launched.slice(1).includes(launched[0]!));
    assert.deepEqual(rows.filter(r => !r.observed).map(r => [r.host,r.reason]),[[launched[3],'ok']]);
    assert(!bulkHeld(root));
    return rows;
  }
  if (mode === 'slow') {
    assert(beforeSlow, 'the canary waited for the slow server');
    assert.notEqual(launched[0], hosts[2]!.host);
    assert.deepEqual(rows.filter(r => !r.observed).map(r => [r.host,r.reason]),[[launched[0],'ok']]);
    assert(!bulkHeld(root));
    return rows;
  }
  if (mode === 'busy') {
    // Every host is above its cores: the gating probe runs and opens, the watching ones are not started.
    assert.deepEqual(rows.map(r => [r.goal.split('-')[0], r.reason]).sort(),[['implement','ok'],['repair','observe/not-measured'],['repair','observe/not-measured']]);
    assert.equal(launched.length,1);
    assert(!bulkHeld(root));
    return rows;
  }
  if (mode === 'one') {
    // One eligible host: the gating implement probe alone runs and opens · no observe probe is launched.
    assert.deepEqual(rows.map(r => [r.goal.split('-')[0], r.stage, r.reason, !!r.sha, !!r.pr]),[['implement','S10','ok',true,true]]);
    assert.deepEqual(launched,[hosts[0]!.host]);
    assert(!bulkHeld(root));
    return rows;
  }
  if (mode === 'fixed') {
    assert(rows.every(r => !r.spot));
    const gating = rows.find(r => r.goal.startsWith('implement'));
    assert.deepEqual([gating.stage,gating.reason],['S10','ok']);
    assert.match(gating.detail,/0 spot host\(s\), 1 wanted: a fixed server stood in/);
    assert(!bulkHeld(root));
    return rows;
  }
  if (mode === 'short' || mode === 'retry') {
    assert.deepEqual(rows.map(r => r.kind),['canary-short']);
    assert.equal(cards.length,1);
    assert.equal(launched.length,0);
    return rows;
  }
  assert.deepEqual(launched.sort(),hosts.map(h => h.host).sort());
  assert.equal(rows.length,3);
  assert.deepEqual(rows.map(r => r.goal.split('-')[0]).sort(),['implement','repair','repair']);
  assert(rows.every(r => r.installSha === sha && r.kind === 'fleet-canary'));
  assert.equal(rows.filter(r => r.spot).length,allSpot ? 3 : mode === 'wrong' ? 2 : 1);
  assert.equal(rows.filter(r => r.stage === 'S10' && r.reason === 'ok' && r.sha && r.pr).length,allSpot || mode === 'open' || mode === 'race' ? 3 : 2,JSON.stringify(rows));
  if (mode === 'wrong' || mode === 'drift' || mode === 'foreign') {
    const { detail, stage, reason, owner } = rows.find(r => r.goal.startsWith('implement'));
    assert.deepEqual([stage,reason,owner],mode === 'wrong' ? ['S3','launch/spot-refused','TC'] : ['S9','pr/head-mismatch','OP']);
    assert.match(detail,mode === 'wrong' ? /launch refused: Error: head-mismatch/ : /^Error: head-mismatch \[/);
    assert.deepEqual(closed.sort(),[1,2,3].filter(n => devices[n - 1] !== gate));
    assert(!bulkHeld(root));
    return rows;
  }
  if (allSpot) {
    assert.equal(git(worker,['rev-parse','HEAD']).trim(),before);
    assert.equal(readFileSync(join(worker,'README.md'),'utf8'),'local edits');
    assert.equal(git(worker,['diff','--name-only']).trim(),'README.md');
    assert.equal(git(worker,['rev-parse','--verify',sha + '^{commit}']).trim(),sha);
  }
  assert.deepEqual(closed.sort(),[1,2,3]);
  for (const row of rows.filter(r => r.sha)) {
    const suffix = row.goal.slice(row.goal.indexOf('-') + 1);
    assert.equal(git(devices[0]!.origin,['rev-parse','canary/' + suffix]).trim(),row.sha);
    assert.equal(git(devices[0]!.origin,['show',row.sha + ':.fleet-canary/probe.txt']),(suffix.endsWith('-3') ? testMark(suffix) : suffix) + '\n');
  }
  assert.equal(git(devices[0]!.origin,['rev-parse','main']).trim(),sha);
  if (mode === 'fault') {
    const row = rows.find(r => r.spot);
    assert.deepEqual([row.stage,row.reason,row.owner],['S2','host/workrepo-missing','GUARDIAN']);
    assert.deepEqual(cards,[row.owner]);
    assert(!bulkHeld(root),'an observe probe failure must not hold the fleet');
  } else assert.deepEqual(cards,[]);
  let claimed = '', registered = false;
  const repair = 'LAND-REPAIR-71';
  const r = rig(join(root,'loop-agents','fleet-conductor'),'QUEUED',() => false,{
    launch: (host,batch,goals) => {
      if (goals.some(g => g.id === 'QUEUED')) {
        // 3316f70f3f: SSH runs without the write lock; the dispatch leaves a row that a later install waits for.
        const contender = canaryLedger(root);
        try {
          contender.exec('PRAGMA busy_timeout=0');
          contender.exec('BEGIN IMMEDIATE');
          registered = !!contender.query('SELECT 1 FROM launching WHERE until>?').get(Date.now());
          contender.exec('ROLLBACK');
        } finally { contender.close(); }
      }
      r.launches.push({ host, batch, goals });
      return { ok: true, detail: 'launched' };
    },
    accountPin: () => {
      if (mode === 'race' && !claimed) {
        const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
        const req = { kind: 'rail', door: 'install', actor: 'graph:rail' };
        const b = openRequest(io,{ ...req, actor: { actor: req.actor, basis: 'sim' } });
        assert(b.ok);
        assert(closeRequest(io,{ ...req, id: b.id },{ rc: 0, target: 'b'.repeat(40) }));
        assert(queueCanary(root,b.id));
        claimed = b.id;
      }
      return { account: null, why: 'sim' };
    },
    prView: () => ({ state: 'OPEN', branch: 'sim/change', head: sha, isDraft: false, labels: ['delegates:fleet'], title: '[OP] repair' }) });
  r.hosts = launched;
  const d = r.d(new Date()), ledger = readLedger(d);
  for (const id of ['QUEUED',repair]) {
    const contract = simCellContract(id);
    ledger.goals[id] = { ...ledger.goals.QUEUED!, id, kind: id === repair ? 'land-repair' : 'implement', contract,
      goal: id + '\n\n' + contractDocumentBlock(contract) };
  }
  writeFileSync(join(d.dir,'ledger.json'),JSON.stringify(ledger));
  nodePlace(d);
  assert.deepEqual(r.launches.flatMap(l => l.goals.map(g => g.id)).sort(), [repair,'QUEUED']);
  if (mode === 'race') {
    assert(claimed && !bulkHeld(root));
    assert.equal(readLedger(d).goals.QUEUED!.status,'placed');
    await runCanaryRail(root, async out => { out(`rail-request=${claimed}`); return 0; },{ facts: { ...facts, hosts: [] }, incident: { stateRoot: root, policy, fanout: e => cards.push(e.owner) } });
    assert.equal(cards.length,1);
    assert(!bulkHeld(root));
    assert.equal(await install(),0);
    assert(!bulkHeld(root));
    assert.equal(launched.length,3);
    nodePlace(d);
    assert.deepEqual(r.launches.flatMap(l => l.goals.map(g => g.id)).sort(),[repair,'QUEUED']);
  }
  if (mode !== 'fault') assert(registered,'a dispatch must be registered while it runs and leave the database writable');
  const after = canaryLedger(root);
  try { assert.equal(after.query('SELECT 1 FROM launching').get(),null); } finally { after.close(); }
  return rows;
}
