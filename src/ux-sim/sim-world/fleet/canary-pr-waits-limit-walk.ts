// CANARY-PR-WAITS-LIMIT (12-22 19:52): the gating canary of an install had finished its work on msb1. GitHub's shared limit refused the
// draft PR, a second host met the same refusal, and the install went out «not measured».
import { setSystemTime } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { harvestCanary, observeCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { git } from './spot-edge-conductor.js';

const limited = (retryAfterMs: number) => Object.assign(Error('PR open failed: API rate limit exceeded'), { retryAfterMs });

// refusals = how many times GitHub refuses the draft, then the closing call, before it answers.
// late = the observing canary's time ends during the last wait. busyMin = how long the work took before the draft; a second harvest asks
// for the same install at the end of the wait. firstHost = the draft fails on the first host after busyMin, and the work goes to another
// host; 'stolen' = another harvest has taken the install by then. denied = the closing call is refused for another reason.
export async function canary(refusals: { create: number; close: number; waitMs: number; late?: true; busyMin?: number; denied?: true; firstHost?: 'fails' | 'stolen' }) {
  const root = mkdtempSync(join(tmpdir(), 'canary-limit-'));
  try {
    const devices: CapsuleDevice[] = [];
    await capsule(root, 'implement', 'bash', '', { spot: false, ready: d => devices.push(d) });
    if (refusals.firstHost) await capsule(root, 'implement', 'bash', '', { spot: false, origin: devices[0]!.origin, ready: d => devices.push(d) });
    const d = devices[0]!, sha = git(d.hq, ['rev-parse', 'HEAD']).trim(), left = { ...refusals }, slept: number[] = [];
    for (const { hq } of devices) { git(hq, ['config', 'user.name', 'SimKit']); git(hq, ['config', 'user.email', 'sim@example.invalid']); }
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
    let branch = '', runs = 0, closed = 0, created = 0, clock = 0, again: unknown = null, second = false;
    const ports: Ports = {
      ...(refusals.firstHost ? { observe: async () => {} } : {}), // the observing ones run elsewhere
      sleep: async ms => {
        slept.push(ms);
        if (refusals.late) await Bun.sleep(ms);
        if (!clock) return;
        setSystemTime(clock += ms);
        if (second || slept.reduce((a, b) => a + b, 0) < refusals.waitMs) return;
        second = true;
        again = await harvestCanary(root, open.id, ports).catch(String);
      },
      facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: devices.map(({ host }) => ({ host, preemptible: false, source: 'ledger', roles: ['hand'],
        readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
        hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 8, note: null })) } as unknown as Ports['facts'],
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
      device: host => { const d = devices.find(x => x.host === host)!, first = !!refusals.firstHost && runs === 0; runs++; return { repo: d.hq,
        seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }),
          ...(refusals.late ? { exec: (argv, signal) => {
            const child = d.seams.exec!(argv, signal);
            if (!argv.at(-1)!.includes('eln --version')) setImmediate(() => child.stderr.emit('data', '[started] probe w-1\n'));
            return child;
          } } : {}) },
        gh: args => {
          if (args[1] === 'list') return '';
          if (args[1] === 'create') {
            if (first) {
              setSystemTime(clock = Date.now() + refusals.busyMin! * 60_000);
              const db = canaryLedger(root);
              try { if (refusals.firstHost === 'stolen') db.query('UPDATE installs SET started=started+1').run(); } finally { db.close(); }
              throw Error('PR open failed: the head is not there yet');
            }
            if (left.create-- > 0) {
              if (refusals.busyMin && !clock) setSystemTime(clock = Date.now() + refusals.busyMin * 60_000);
              throw limited(refusals.waitMs);
            }
            created++;
            branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/7';
          }
          if (refusals.denied) throw Error('PR close failed: Resource not accessible by personal access token (HTTP 403)');
          if (left.close-- > 0) throw limited(refusals.waitMs);
          closed++; return '';
        } }; },
    };
    if (refusals.late) {
      const policy = parse(readFileSync(new URL('../../../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8'));
      // The clock starts when work gets a slot; use an implement probe whose draft opens after that work.
      const row = await observeCanary(root, sha, d.host, 1, { ...ports, canaryPolicy: stringify({ ...policy, observe_min: 0.3,
        bulk_open: { ...policy.bulk_open, gates: { p1: false, p2: true, p3: false } } }) }, Promise.resolve());
      await Bun.sleep(refusals.waitMs + 2000); // the abandoned work wakes up
      return { stage: row.stage, reason: row.reason, detail: row.detail, rows: 1, runs, closed, created, again, waited: slept.reduce((a, b) => a + b, 0), remainingRefusals: left.create };
    }
    const harvest = await harvestCanary(root, open.id, ports).catch(String);
    if (refusals.firstHost === 'stolen') return { stage: '', reason: '', detail: harvest, rows: 0, runs, closed, created, again, waited: 0 };
    const db = canaryLedger(root);
    try {
      const all = db.query('SELECT row FROM results').values() as [string][], row = JSON.parse(all[0]![0]);
      return { stage: row.stage, reason: row.reason, detail: row.detail as string, rows: all.length, runs, closed, created, again, waited: slept.reduce((a, b) => a + b, 0) };
    } finally { db.close(); }
  } finally { setSystemTime(); rmSync(root, { recursive: true, force: true }); }
}
