import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { afterRail, type CanaryHost } from '../../../worker/fleet-canary.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { bulkHeld, queueCanary, canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { git, rig } from './spot-edge-conductor.js';

export async function canaryScene(root: string, mode: 'open' | 'fault' | 'short' | 'wrong' | 'drift' | 'race' | 'retry') {
  mkdirSync(root,{ recursive: true });
  const devices: CapsuleDevice[] = [];
  for (const i of [0,1,2]) {
    if (i === 2 && (mode === 'short' || mode === 'retry')) break;
    await capsule(root,i === 2 && mode === 'fault' ? 'repo' : 'implement','bash','',
      { origin: devices[0]?.origin, ready: d => devices.push(d) });
  }
  const sha = git(devices[0]!.hq,['rev-parse','HEAD']).trim();
  if (mode === 'wrong') git(devices[1]!.seams.policy!.placement.remoteRepo,['commit','--allow-empty','-qm','other version']);
  if (mode === 'drift') writeFileSync(join(devices[1]!.hq,'..','drift'),'');
  const hosts = devices.map(({host},i) => ({ host, preemptible: i === 2, source: 'ledger' as const, roles: ['hand' as const],
    readiness: { verdict: 'ready' as const, failed: [], at: new Date().toISOString() }, hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority: i, ncpu: 8, note: null }));
  const facts = { ...resourceFacts({ ledgerPath: join(root,'world'), policyFile: join(root,'policy') }), hosts };
  const cards: string[] = [], launched: string[] = [], closed: number[] = [];
  const device = (host: string): CanaryHost => {
    const d = devices.find(v => v.host === host)!;
    launched.push(host);
    const repo = d.hq;
    git(repo,['config','user.name','SimKit']); git(repo,['config','user.email','sim@example.invalid']);
    let branch = '';
    const head = () => git(d.origin,['rev-parse',branch]).trim();
    return { repo, seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch, head: head(), base: sha, crossRepository: false }) },
      gh(args) {
        if (args[1] === 'create' && args.includes('--draft')) {
          branch = args[args.indexOf('--head')+1]!;
          assert.match(branch,new RegExp('^canary/' + sha.slice(0,12) + '-[123]$'));
          assert.deepEqual(git(repo,['diff','--name-only',sha,head()]).trim().split('\n'),
            branch.endsWith('-1') ? ['.fleet-canary/probe.txt'] : ['.fleet-canary/probe.txt','.fleet-canary/probe.txt.test.js']);
          return 'https://sim.invalid/pull/' + (devices.indexOf(d)+1);
        }
        assert.equal(args[1],'close');
        closed.push(Number(args[2]));
        return '';
      } };
  };
  let refuse = mode === 'retry';
  const policy = loadIncidentPolicy().policy!;
  const install = () => railLedgerRun([], { stateRoot: root, host: 'controller', env: { ELANOUS_ACTOR: 'graph:rail' },
    railAllowed: () => true, readWorldFacts: () => facts, out: () => {}, installHost: async call => ({ ok: true, installedSha: call.sha }),
    afterInstall: id => afterRail(root,id,{ sleep: async () => {}, facts, device, incident: { stateRoot: root, policy: refuse ? { ...policy, clockMin: {} as typeof policy.clockMin } : policy,
      fanout: e => { cards.push(e.owner); } } }) }, { worldHosts: true, railDir: join(root,'rail'), pin: sha });
  if (refuse) {
    await assert.rejects(install(), /clock_min/);
    assert(bulkHeld(root));
    refuse = false;
  }
  assert.equal(await install(),0);
  assert.equal(await install(),0);
  const db = canaryLedger(root);
  const rows = (db.query('SELECT row FROM results').all() as { row: string }[]).map(r => JSON.parse(r.row));
  const factsSeen = db.query('SELECT fact FROM installs').values().flat();
  db.close();
  assert.deepEqual(factsSeen,[mode === 'open' || mode === 'race' ? 'fleet-canary-open' : 'fleet-bulk-hold'],JSON.stringify(rows));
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
  assert.equal(rows.filter(r => r.spot).length,1);
  assert.equal(rows.filter(r => r.stage === 'S10' && r.reason === 'ok' && r.sha && r.pr).length,mode === 'open' || mode === 'race' ? 3 : 2,JSON.stringify(rows));
  if (mode === 'wrong' || mode === 'drift') {
    const detail = rows.find(r => r.goal.startsWith('implement')).detail;
    assert.match(detail,mode === 'wrong' ? /launch refused: Error: head-mismatch/ : /^Error: head-mismatch$/);
    assert.deepEqual(closed.sort(),[1,3]);
    assert(bulkHeld(root));
    return rows;
  }
  assert.deepEqual(closed.sort(),[1,2,3]);
  for (const row of rows.filter(r => r.sha)) {
    const suffix = row.goal.slice(row.goal.indexOf('-') + 1);
    assert.equal(git(devices[0]!.origin,['rev-parse','canary/' + suffix]).trim(),row.sha);
    assert.equal(git(devices[0]!.origin,['show',row.sha + ':.fleet-canary/probe.txt']),suffix + '\n');
  }
  assert.equal(git(devices[0]!.origin,['rev-parse','main']).trim(),sha);
  if (mode === 'fault') {
    const row = rows.find(r => r.spot);
    assert.deepEqual([row.stage,row.reason,row.owner],['S2','host/workrepo-missing','GUARDIAN']);
    assert.deepEqual(cards,[row.owner]);
  } else assert.deepEqual(cards,[]);
  let claimed = '', locked = false;
  const repair = 'LAND-REPAIR-71';
  const r = rig(join(root,'loop-agents','fleet-conductor'),'QUEUED',() => false,{
    launch: (host,batch,goals) => {
      if (goals.some(g => g.id === 'QUEUED')) {
        const contender = canaryLedger(root);
        try {
          contender.exec('PRAGMA busy_timeout=0');
          try { contender.exec('BEGIN IMMEDIATE'); }
          catch (e) { locked = String(e).includes('locked'); }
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
  assert.deepEqual(r.launches.flatMap(l => l.goals.map(g => g.id)).sort(), mode === 'open' ? [repair,'QUEUED'] : [repair]);
  if (mode === 'race') {
    assert(claimed && bulkHeld(root));
    assert.equal(readLedger(d).goals.QUEUED!.status,'verified');
    await afterRail(root,claimed,{ facts: { ...facts, hosts: [] }, incident: { stateRoot: root, policy, fanout: e => cards.push(e.owner) } });
    assert.equal(cards.length,1);
    assert(bulkHeld(root));
    assert.equal(await install(),0);
    assert(!bulkHeld(root));
    assert.equal(launched.length,3);
    nodePlace(d);
    assert.deepEqual(r.launches.flatMap(l => l.goals.map(g => g.id)),[repair,'QUEUED']);
  }
  if (mode !== 'fault') assert(locked,'dispatch must exclude another SQLite writer');
  return rows;
}
