// CANARY-OBSERVE-LETS-GO (12-22 19:12): the gating canary had passed, but an observing one was still at work on minim5. It lived in
// the rail's runner, so the approved next install waited behind it («previous tick running»), and a finished one had no row yet.
import { expect } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { applyCanaryFact, harvestCanary, observeCanary, verifyCanary, type Ports } from '../../../worker/fleet-canary.js';
import { bulkHeld, canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { git } from './spot-edge-conductor.js';

const spawnShellProbe = (script: string, signal?: AbortSignal, arg0?: string) => spawn('sh', ['-c', script, ...(arg0 === undefined ? [] : [arg0])], {
  stdio: ['pipe', 'pipe', 'pipe'], signal,
});

const ready = (host: string) => ({ host, preemptible: false, source: 'ledger' as const, roles: ['hand' as const],
  readiness: { verdict: 'ready' as const, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
  hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority: 0, ncpu: 8, note: null });
const factsOf = (root: string, hosts: string[]) => ({ ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: hosts.map(ready) }) as Ports['facts'];
function installed(root: string, sha: string) {
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
  const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
  if (!open.ok) throw Error(open.reason);
  expect(closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha })).toBe(true);
  return open.id;
}
const goals = (root: string) => {
  const db = canaryLedger(root);
  try { return (db.query('SELECT row FROM results').values() as [string][]).map(([r]) => JSON.parse(r)).map(r => [r.goal.split('-').at(-1), r.stage, r.reason, !!r.observed]).sort(); }
  finally { db.close(); }
};

export async function preflightWalk(parent: string, quick: boolean) {
  const root = mkdtempSync(join(parent, 'canary-preflight-')), sha = 'c'.repeat(40);
  try {
    const id = installed(root, sha), started: string[][] = [];
    const db = canaryLedger(root);
    try {
      db.query('INSERT INTO probes VALUES (?,?)').run(id, JSON.stringify({ kind: 'fleet-canary', installSha: sha, host: 'one', spot: false,
        goal: 'implement-' + sha.slice(0, 12) + '-1', stage: 'S10', reason: 'ok', owner: 'OP', sha: 'd'.repeat(40), pr: 1, ms: 1, detail: '' }));
    } finally { db.close(); }
    let broken = true;
    const ports: Ports = { sleep: async () => {}, facts: factsOf(root, ['one', 'two', 'three']),
      observe: async args => { if (broken && args[2] === '3') throw Error('spawn failed'); started.push(args);
        // The real door, for a probe that is over before the harvest looks at the old row again.
        if (quick && !broken) await observeCanary(root, args[0]!, args[1]!, Number(args[2]), { ...ports, device: () => { throw Error('host is gone'); } }); } };
    await harvestCanary(root, id, ports);
    expect(started.map(([, host, n]) => [host, n])).toEqual([['two', '2']]);
    expect(goals(root)).toEqual([['1', 'S10', 'ok', false], ['2', 'started', 'observe/started', true], ['3', 'late', 'observe/not-launched', true]]);
    broken = false;
    await harvestCanary(root, id, ports);
    expect(started.map(([, host, n]) => [host, n])).toEqual([['two', '2'], ['three', '3']]);
    expect(goals(root)).toEqual([['1', 'S10', 'ok', false], ['2', 'started', 'observe/started', true], ...(quick ? [['3', expect.any(String), expect.not.stringMatching('not-launched'), true]] : [['3', 'started', 'observe/started', true]])]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function harvestWalk(parent: string) {
  const root = mkdtempSync(join(parent, 'canary-lets-go-'));
  try {
    const devices: CapsuleDevice[] = [];
    for (let i = 0; i < 3; i++) await capsule(root, 'implement', 'bash', '', { spot: false, origin: devices[0]?.origin, ready: d => devices.push(d) });
    const sha = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
    const id = installed(root, sha);
    const closed: number[] = [], cards: string[] = [];
    let hung = '', closedChannel = false;
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const ledger = [{ timestamp: at(20), event: 'start' }, { timestamp: at(19), event: 'pipeline-node-entry', data: { node: 'implement' } },
      { timestamp: at(18), event: 'pipeline-node-entry', data: { node: 'gate' } }, { timestamp: at(17.5), event: 'graph-visit-budget' }].map(x => JSON.stringify(x)).join('\n');
    const ports: Ports = {
      sleep: async () => {}, facts: factsOf(root, devices.map(d => d.host)),
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: (e: { owner: string }) => { cards.push(e.owner); } },
      device: host => {
        const at = devices.findIndex(d => d.host === host), d = devices[at]!;
        git(d.hq, ['config', 'user.name', 'SimKit']); git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
        let branch = '';
        return { repo: d.hq, seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }),
          ...(host === hung ? { exec: (argv: readonly string[], signal?: AbortSignal) => {
            // The run ledger as the server has it while the gate runs.
            if (argv.at(-1)!.includes('/run-ledger')) return spawnShellProbe('cat >/dev/null; printf %s "$0"', undefined, ledger);
            if (argv.at(-1)!.includes('eln --version')) return d.seams.exec!(argv, signal);
            const child = spawnShellProbe('printf "[started] probe w-1\\n" >&2; cat >/dev/null', signal);
            child.on('close', () => { closedChannel = true; });
            return child;
          } } : {}) },
          gh: args => {
            if (args[1] === 'list') return '';
            if (args[1] === 'create') { branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/' + (at + 1); }
            closed.push(Number(args[2])); return '';
          } };
      },
    };
    const started: string[][] = [];
    expect(await harvestCanary(root, id, { ...ports, observe: async args => { started.push(args); } })).toBe(sha);
    expect(goals(root)).toEqual([['1', 'S10', 'ok', false], ['2', 'started', 'observe/started', true], ['3', 'started', 'observe/started', true]]);
    expect(applyCanaryFact(root, sha, verifyCanary(root, sha).open, ports).fact).toBe('fleet-canary-open');
    expect(started.map(([v, , n]) => [v, n]).sort()).toEqual([[sha, '2'], [sha, '3']]);

    // The door each of them goes through. The first ends by itself and has its row at once.
    const two = started.find(a => a[2] === '2')!, three = started.find(a => a[2] === '3')!;
    await observeCanary(root, two[0]!, two[1]!, 2, ports);
    expect(goals(root)).toEqual([['1', 'S10', 'ok', false], ['2', 'S10', 'ok', true], ['3', 'started', 'observe/started', true]]);
    const policy = parse(readFileSync(new URL('../../../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8'));
    expect(policy.observe_min).toBe(20);
    hung = three[1]!;
    closed.length = 0;
    // The gating probe is slow. The late one lets its host go at once, and only its row waits.
    let gated = () => {};
    const gate = new Promise<void>(resolve => { gated = resolve; });
    const late = observeCanary(root, three[0]!, hung, 3, { ...ports, canaryPolicy: stringify({ ...policy, observe_min: 0.05 }) }, gate);
    for (let i = 0; i < 200 && !closedChannel; i++) await Bun.sleep(100);
    expect([closedChannel, goals(root).length]).toEqual([true, 3]);
    gated();
    await late;
    expect(goals(root).at(-1)).toEqual(['3', 'late', 'observe/late', true]);
    const db = canaryLedger(root);
    try { // where it was when the time ended
      expect((db.query("SELECT json_extract(row,'$.trail') FROM results WHERE goal LIKE '%-3'").values() as [string][])[0]![0])
        .toMatch(/^1\.0 implement > 2\.0 gate \| last: graph-visit-budget, 1[78]\.\d min before the end$/);
    } finally { db.close(); }
    expect(closed).toEqual([devices.findIndex(d => d.host === hung) + 1]); // its own draft is closed
    expect(cards).toEqual(['OP']);
    expect(bulkHeld(root)).toBe(false);
    await expect(observeCanary(root, sha, hung, 1, ports)).rejects.toThrow('Not an observe probe');
  } finally { rmSync(root, { recursive: true, force: true }); }
}
