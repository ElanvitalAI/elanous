import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { runCanaryRail } from './rail-graph-canary-nodes.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';

const railFile = join(import.meta.dir, '../../../../graphs/ops/rail.yaml');
const source = oldFormText(readFileSync(railFile, 'utf8'), railFile);

test('regular rail and rail.now share the install → canary edge', () => {
  const graph = parse(source);
  expect(graph.loop.trigger.condition.max_wait_min).toBe(120);
  expect(graph.loop.trigger.condition).toMatchObject({
    when: { event: { match: { topic: 'rail.now' } } },
    on_max_wait: 'fire',
  });
  expect(graph.edges.find((e: { from: string }) => e.from === 'install').map.ok).toBe('canary');
});

test('the graph holds a short fleet once per installed SHA and detects a removed canary', async () => {
  const root = mkdtempSync(join(tmpdir(),'rail-graph-'));
  try {
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
    const install = async (out: (line: string) => void) => {
      const request = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
      const row = openRequest(io, { ...request, actor: { actor: request.actor, basis: 'sim' } });
      if (!row.ok) throw Error(row.reason);
      expect(closeRequest(io, { ...request, id: row.id }, { rc: 0, target: 'a'.repeat(40) })).toBe(true);
      out(`rail-request=${row.id}`);
      return 0;
    };
    const owners: string[] = [];
    const ports = { facts: { ...resourceFacts({ ledgerPath: join(root,'world'), policyFile: join(root,'policy') }), hosts: [] },
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: (e: { owner: string }) => { owners.push(e.owner); } } };
    for (let i = 0; i < 2; i++) {
      const run = await runCanaryRail(root, install, ports);
      expect(run.path.slice(5,8)).toEqual(['bulk-gate','bulk-hold','autopsy']);
      expect(run.unitCalls?.find(c => c.node === 'autopsy')?.steps).toBe(2);
    }
    const db = canaryLedger(root);
    try {
      expect(db.query('SELECT installSha, fact FROM installs').values()).toEqual([['a'.repeat(40),'fleet-canary-pending']]);
      expect(db.query('SELECT count(*) FROM results').values()).toEqual([[1]]);
      expect(db.query('SELECT count(*) FROM events').values()).toEqual([[2]]);
    } finally { db.close(); }
    expect(owners).toHaveLength(1);
    const mutant = parse(source);
    mutant.nodes = mutant.nodes.filter((n: { node_id: string }) => n.node_id !== 'canary');
    mutant.edges = mutant.edges.filter((e: { from: string }) => e.from !== 'canary');
    mutant.edges.find((e: { from: string }) => e.from === 'install').map.ok = 'canary-verify';
    await expect(runCanaryRail(root, install, ports, stringify(mutant))).rejects.toThrow(/canary/);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
