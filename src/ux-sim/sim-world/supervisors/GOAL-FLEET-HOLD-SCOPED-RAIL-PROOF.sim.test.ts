import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { bulkHeld, canaryLedger, fenceRailInstall, installingHost, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simCellContract } from '../fleet/cell-contract.js';

const roots: string[] = [];
function world() {
  const root = mkdtempSync('/tmp/scoped-rail-');
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root,{ recursive: true, force: true }); });
const sha = 'f'.repeat(40);

test('two installs leave a third host dispatchable, even under the final writer lock', async () => {
  const root = world(), id = 'SIM-READY';
  const r = rig(join(root,'loops','fleet'),id,() => false);
  r.hosts = ['sim-a','sim-b','sim-c'];
  const d = r.d(new Date()), l = readLedger(d), contract = simCellContract(id);
  Object.assign(l.goals[id]!, { contract, goal: id + '\n\n' + contractDocumentBlock(contract) });
  writeFileSync(join(d.dir,'ledger.json'), JSON.stringify(l));
  fenceRailInstall(root,'rail',sha,1);
  await installingHost(root,'rail','sim-a.local',() => installingHost(root,'rail','sim-b',async () => {
    expect(launchIfOpen(root,() => { throw Error('escaped'); },'sim-a',true)).toBe(false);
    expect(nodePlace(d).host).toBe('sim-c');
    expect(JSON.parse(readFileSync(join(d.dir,'events.jsonl'),'utf8').trim().split('\n').at(-1)!)).toMatchObject({placed:1});
  }));
  expect(launchIfOpen(root,() => {},'sim-b')).toBe(true);
  const db = canaryLedger(root);
  try {
    db.exec('UPDATE fences SET expires=0');
    expect(bulkHeld(root)).toBe(false);
    expect(db.query('SELECT * FROM installing').values()).toEqual([]);
  } finally { db.close(); }
});

test('HQ probe PR infrastructure failure reaches RECOVERY and retries elsewhere, one pass opens', async () => {
  const root = world();
  await canaryScene(root,'infra');
  expect(failures(root).map(r => r.line)).toEqual([expect.stringContaining('pr/open-failed')]);
},60000);

test('every idle tick explains the hold, WATCH fires once past 20m, only regression prevents timeout', () => {
  const root = world(), sent: string[] = [], db = canaryLedger(root);
  const r = rig(join(root,'loops','fleet'),'SIM-WAIT',() => false,{ mail: key => !!sent.push(key) });
  r.hosts = ['sim-free'];
  const now = Date.now();
  try {
    db.query("INSERT INTO installs VALUES (?,?,'fleet-bulk-hold','rail',1)").run(sha,new Date(now-16*60000).toISOString());
    db.query("INSERT INTO events VALUES ('rail',?,?)").run(sha,new Date(now).toISOString());
    db.query("INSERT INTO results VALUES (?,'probe',?)").run(sha,JSON.stringify({reason:'verify/focused-red'}));
    for (const min of [0,20,21,22]) nodePlace(r.d(new Date(now+min*60000)));
    const events = readFileSync(join(r.dir,'events.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(e => e.kind === 'place-tick').map(e => [e.placed,e.reason])).toEqual(Array(4).fill([0,'bulk-held']));
    expect(sent).toEqual(['fleet-place-stall:' + now]);
    db.query('UPDATE results SET row=?').run(JSON.stringify({reason:'pr/open-failed'}));
    expect(bulkHeld(root)).toBe(false);
    expect(db.query('SELECT installSha, reason FROM decisions').values()).toEqual([[sha,'Canary hold expired']]);
  } finally { db.close(); }
});

test('empty queue distinguishes admission room zero from no candidates', () => {
  const r = rig(join(world(),'loops','fleet'),'SIM-EMPTY',() => false);
  r.hosts = ['sim-idle'];
  writeFileSync(join(r.dir,'ledger.json'),'{}');
  const d = r.d(new Date());
  nodePlace(d);
  writeFileSync(join(r.dir,'candidates.json'),JSON.stringify({ run:d.runId, capacity:{room:0} }));
  nodePlace(d);
  const ticks = readFileSync(join(r.dir,'events.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(ticks.filter(e => e.kind === 'place-tick').map(e => e.reason)).toEqual(['no candidates','room 0']);
});
