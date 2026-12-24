// Exercise the real harvest and probe paths with two local fake fleet devices.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { harvestCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-RETRY-KEEPS-HARVEST-LEASE',
  title: 'Canary retry retains its harvest lease',
  async run(ctx) {
    const realNow = Date.now;
    try {
      for (const mode of ['owned', 'stolen']) {
        const root = join(ctx.universeRoot, ctx.engine, mode); mkdirSync(root, { recursive: true });
        const devices: CapsuleDevice[] = [];
        await capsule(root, 'implement', 'bash', '', { ready: d => devices.push(d) });
        await capsule(root, 'implement', 'bash', '', { origin: devices[0]!.origin, ready: d => devices.push(d) });
        for (const d of devices) { git(d.hq, ['config', 'user.name', 'SimKit']); git(d.hq, ['config', 'user.email', 'sim@example.invalid']); }
        const sha = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
        const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
        const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
        const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
        if (!open.ok) throw Error(open.reason);
        closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
        let now = realNow(), oldUntil = 0, newUntil = 0, branch = '', calls = 0, second: Promise<unknown> | undefined;
        Date.now = () => now;
        const ports: Ports = {
          observe: async () => {}, sleep: async () => {},
          facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: devices.map(({ host }) => ({ host, preemptible: false, source: 'ledger', roles: ['hand'], readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() }, hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 8, note: null })) } as unknown as Ports['facts'],
          incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
          device: host => {
            const d = devices.find(x => x.host === host)!; const first = calls++ === 0;
            if (!first) {
              const db = canaryLedger(root);
              try { newUntil = (db.query('SELECT started FROM installs WHERE installSha=?').get(sha) as { started: number }).started; } finally { db.close(); }
              now = oldUntil + 1;
              second = harvestCanary(root, open.id, ports).catch(String);
            }
            return { repo: d.hq, seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }) },
              gh: args => {
                if (args[1] === 'list') return '';
                if (args[1] === 'create') {
                  if (first) {
                    const db = canaryLedger(root);
                    try {
                      oldUntil = (db.query('SELECT started FROM installs WHERE installSha=?').get(sha) as { started: number }).started;
                      now = oldUntil - 1000;
                      if (mode === 'stolen') db.query('UPDATE installs SET started=started+1 WHERE installSha=?').run(sha);
                    } finally { db.close(); }
                    throw Error('PR open failed: the head is not there yet');
                  }
                  branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/7';
                }
                return '';
              } };
          },
        };
        const harvest = await harvestCanary(root, open.id, ports).catch(String);
        const competing = await second;
        const db = canaryLedger(root);
        let rows: string[];
        try { rows = (db.query('SELECT row FROM results WHERE installSha=?').values(sha) as [string][]).map(r => r[0]); } finally { db.close(); }
        const evidence = { mode, calls, oldUntil, newUntil, competing, harvest, rows: rows.map(r => JSON.parse(r)) };
        ctx.recorder.event('harvest.retry', evidence);
        if (mode === 'owned' && !(calls === 2 && newUntil > oldUntil && typeof competing === 'string' && rows.length === 1 && JSON.parse(rows[0]!).reason === 'ok'))
          return simWorldFailure('owned retry must renew, exclude another harvest and record one success', JSON.stringify(evidence));
        if (mode === 'stolen' && !(calls === 1 && rows.length === 0 && typeof harvest === 'string' && harvest.includes('lease lost')))
          return simWorldFailure('stolen lease must not retry or record a result', JSON.stringify(evidence));
        Date.now = realNow;
      }
      return { ok: true };
    } finally { Date.now = realNow; }
  },
}];
