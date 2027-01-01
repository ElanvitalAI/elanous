import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { parse, stringify } from 'yaml';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { armWaker, evaluateWaker, type SelfTimerDeps } from '../../../msg/self-timer-watch.js';
import { harvestCanary, observeCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function fakeRemoteProcess(opts: { waitMs?: number; silentMs?: number; workMs?: number; hang?: boolean; head?: string; branch?: string; goal?: string; original?: string }) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough; stdout: PassThrough; stderr: PassThrough;
    pid: number; killed: boolean; kill: () => boolean;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 99999;
  child.killed = false;
  child.kill = () => { child.killed = true; child.emit('close', null); return true; };

  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); timers.push(t); };
  child.once('close', () => { for (const t of timers) clearTimeout(t); });

  const startWork = () => {
    child.stderr.write(`[started] ${opts.goal ?? 'repair'} w-1\n`);
    if (opts.hang) return;
    after(opts.workMs ?? 200, () => {
      if (child.killed) return;
      const summary = `CAPSULE_SHIP ${opts.goal} branch=${opts.branch} head=${opts.head}${opts.original ? ` original=${opts.original}` : ''}`;
      child.stdout.write(JSON.stringify({ envelopes: [{ id: opts.goal, goal: 'probe', lane: 'lane:1', workerId: 'w-1', state: 'done', left: [], summary }] }) + '\n');
      child.stdout.end();
      child.stderr.end();
      child.emit('close', 0);
    });
  };

  if (opts.waitMs) {
    child.stderr.write(`slot wait on sim-host: limited by cpu (ram 8 · cpu 0 · llm —)\n`);
    after(opts.waitMs, () => { if (!child.killed) startWork(); });
  } else if (opts.silentMs) {
    after(opts.silentMs, () => { if (!child.killed) startWork(); });
  } else {
    after(20, () => { if (!child.killed) startWork(); });
  }
  return child;
}

function installed(root: string, sha: string) {
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
  const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
  const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
  if (!open.ok) throw Error(open.reason);
  closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
  return open.id;
}

function hostFact(host: string, opts: { ncpu: number; load1: number; memAvailGb: number }) {
  return {
    host, preemptible: false, source: 'ledger' as const, roles: ['hand' as const],
    readiness: { verdict: 'ready' as const, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
    hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority: 0,
    ncpu: opts.ncpu, load1: opts.load1, memAvailGb: opts.memAvailGb, note: null,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const root = ctx.universeRoot;
  const devices: CapsuleDevice[] = [];
  await capsule(root, 'implement', 'bash', '', { spot: false, ready: d => devices.push(d) });
  const d = devices[0]!;
  git(d.hq, ['config', 'user.name', 'SimKit']);
  git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
  const sha = git(d.hq, ['rev-parse', 'HEAD']).trim();
  const id = installed(root, sha);

  // 1. Zero-slot hosts are skipped; if no host has slots for observe probes, record not-measured.
  const baseFacts = resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') });
  const zeroSlotFacts = {
    ...baseFacts,
    hosts: [
      hostFact(d.host, { ncpu: 8, load1: 1, memAvailGb: 16 }),
      hostFact('busy-cpu-zero', { ncpu: 8, load1: 10, memAvailGb: 16 }),
      hostFact('empty-ncpu-zero', { ncpu: 0, load1: 0, memAvailGb: 16 }),
    ],
  } as unknown as Ports['facts'];
  const launchedObserve: string[][] = [];
  const cards: Array<{ owner: string; detail: string }> = [];
  let branch = '';
  const policyYaml = parse(readFileSync(new URL('../../../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8'));
  const shortObservePolicy = stringify({ ...policyYaml, observe_min: 0.05 }); // 3 s

  const makePorts = (execOverride?: (argv: readonly string[], signal?: AbortSignal) => unknown): Ports => ({
    sleep: async () => {},
    facts: zeroSlotFacts,
    canaryPolicy: shortObservePolicy,
    incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: (e: { owner: string; detail?: string }) => { cards.push({ owner: e.owner, detail: e.detail ?? '' }); } },
    device: host => ({
      repo: d.hq,
      seams: {
        ...d.seams,
        readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }),
        ...(execOverride ? { exec: execOverride as NonNullable<CapsuleDevice['seams']>['exec'] } : {}),
      },
      gh: args => {
        if (args[1] === 'list') return '';
        if (args[1] === 'create') { branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/1'; }
        return '';
      },
    }),
  });

  const preDb = canaryLedger(root);
  try {
    preDb.query('INSERT INTO probes VALUES (?,?)').run(id, JSON.stringify({
      kind: 'fleet-canary', installSha: sha, host: d.host, spot: false,
      goal: 'implement-' + sha.slice(0, 12) + '-1', stage: 'S10', reason: 'ok',
      owner: 'OP', sha, pr: 1, ms: 1, detail: '',
    }));
  } finally { preDb.close(); }

  await harvestCanary(root, id, { ...makePorts(), observe: async args => { launchedObserve.push(args); } });
  if (launchedObserve.length > 0) return fail('zero-slot-host-picked', launchedObserve);
  const db = canaryLedger(root);
  let rows: Array<{ goal: string; stage: string; reason: string; observed?: boolean }>;
  try {
    rows = (db.query('SELECT row FROM results WHERE installSha=?').values(sha) as [string][]).map(([r]) => JSON.parse(r));
  } finally { db.close(); }
  const obsRows = rows.filter(r => r.observed);
  if (obsRows.length !== 2 || !obsRows.every(r => r.reason === 'observe/not-measured')) {
    return fail('missing-not-measured-rows', rows);
  }

  // 2. Observing canary's time limit runs from when work gets a slot (not during slot wait).
  // Use a short slot wait (2.2s > 1.8s observe_min) followed by fast completion (0.2s) via real git + fake exec.
  const goal2 = 'repair-' + sha.slice(0, 12) + '-2';
  const waitPass = await observeCanary(root, sha, d.host, 2, makePorts((argv, signal) => {
    const cmd = argv.join(' ');
    if (cmd.includes('eln fleet batch')) {
      const worker = d.seams.policy!.placement.remoteRepo;
      const remoteBranch = 'sim/observe-wait-result';
      git(worker, ['fetch', d.origin, 'refs/heads/' + branch]);
      git(worker, ['checkout', '-B', remoteBranch, 'FETCH_HEAD']);
      const original = git(worker, ['rev-parse', 'HEAD']).trim();
      git(worker, ['config', 'user.name', 'SimKit']); git(worker, ['config', 'user.email', 'sim@example.invalid']);
      writeFileSync(join(worker, '.fleet-canary/probe.txt'), sha.slice(0, 12) + '-2\n');
      git(worker, ['add', '.fleet-canary/probe.txt']); git(worker, ['commit', '-m', 'Complete waiting simulated repair']);
      const head = git(worker, ['rev-parse', 'HEAD']).trim();
      const child = fakeRemoteProcess({ waitMs: 3500, workMs: 50, head, original, branch: remoteBranch, goal: goal2 });
      signal?.addEventListener('abort', () => child.kill(), { once: true });
      return child as unknown as ReturnType<NonNullable<NonNullable<CapsuleDevice['seams']>['exec']>>;
    }
    return d.seams.exec!(argv, signal);
  }), Promise.resolve());
  if (waitPass.stage !== 'S10' || waitPass.reason !== 'ok') return fail('slot-wait-did-not-complete', waitPass);

  // Start a fresh repair rather than resuming the completed waiting case.
  git(d.origin, ['update-ref', '-d', 'refs/heads/' + branch]);
  git(d.hq, ['update-ref', '-d', d.seams.policy!.ship.fetchRefPrefix + goal2]);

  // Preparation takes longer than the observation window before the remote slot is acquired.
  let prepFinished = false, workStarted = false, aborted = false;
  const prepResult = await observeCanary(root, sha, d.host, 2, makePorts((argv, signal) => {
    if (argv.join(' ').includes('eln --version')) {
      const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
      child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      const timer = setTimeout(() => { prepFinished = true; child.stdout.end('1.0\n'); child.stderr.end(); child.emit('close', 0); }, 3500);
      child.kill = () => { clearTimeout(timer); child.emit('close', null); return true; };
      signal?.addEventListener('abort', () => { aborted = true; child.kill(); }, { once: true });
      return child as unknown as ReturnType<NonNullable<NonNullable<CapsuleDevice['seams']>['exec']>>;
    }
    if (argv.join(' ').includes('eln fleet batch')) {
      workStarted = true;
      // The fake worker commits exactly the requested repair on the real draft base.
      const worker = d.seams.policy!.placement.remoteRepo;
      const remoteBranch = 'sim/observe-result';
      git(worker, ['fetch', d.origin, 'refs/heads/' + branch]);
      git(worker, ['checkout', '-B', remoteBranch, 'FETCH_HEAD']);
      const original = git(worker, ['rev-parse', 'HEAD']).trim();
      git(worker, ['config', 'user.name', 'SimKit']); git(worker, ['config', 'user.email', 'sim@example.invalid']);
      writeFileSync(join(worker, '.fleet-canary/probe.txt'), sha.slice(0, 12) + '-2\n');
      git(worker, ['add', '.fleet-canary/probe.txt']); git(worker, ['commit', '-m', 'Complete simulated repair']);
      const head = git(worker, ['rev-parse', 'HEAD']).trim();
      const child = fakeRemoteProcess({ workMs: 50, head, original, branch: remoteBranch, goal: 'repair-' + sha.slice(0, 12) + '-2' });
      signal?.addEventListener('abort', () => { aborted = true; child.kill(); }, { once: true });
      return child as unknown as ReturnType<NonNullable<NonNullable<CapsuleDevice['seams']>['exec']>>;
    }
    return d.seams.exec!(argv, signal);
  }), Promise.resolve());
  if (!prepFinished || !workStarted || aborted || prepResult.stage !== 'S10' || prepResult.reason !== 'ok')
    return fail('preparation-consumed-observe-window', { prepFinished, workStarted, aborted, prepResult });

  // The batch itself can be silent before acquiring a slot, without a slot-wait line.
  // Silence exceeds the 3s observation window; only the subsequent work is timed.
  // Do not resume the completed repair from the preceding check.
  git(d.origin, ['update-ref', '-d', 'refs/heads/' + branch]);
  git(d.hq, ['update-ref', '-d', d.seams.policy!.ship.fetchRefPrefix + goal2]);
  let silentBatchSpawned = false, silentAborted = false;
  const silentGoal = goal2;
  const silentResult = await observeCanary(root, sha, d.host, 2, makePorts((argv, signal) => {
    if (argv.join(' ').includes('eln fleet batch')) {
      silentBatchSpawned = true;
      const worker = d.seams.policy!.placement.remoteRepo;
      const remoteBranch = 'sim/observe-silent-result';
      git(worker, ['fetch', d.origin, 'refs/heads/' + branch]);
      git(worker, ['checkout', '-B', remoteBranch, 'FETCH_HEAD']);
      const original = git(worker, ['rev-parse', 'HEAD']).trim();
      git(worker, ['config', 'user.name', 'SimKit']); git(worker, ['config', 'user.email', 'sim@example.invalid']);
      writeFileSync(join(worker, '.fleet-canary/probe.txt'), sha.slice(0, 12) + '-2\n');
      git(worker, ['add', '.fleet-canary/probe.txt']); git(worker, ['commit', '-m', 'Complete silent simulated repair']);
      const head = git(worker, ['rev-parse', 'HEAD']).trim();
      const child = fakeRemoteProcess({ silentMs: 3500, workMs: 50, head, original, branch: remoteBranch, goal: silentGoal });
      signal?.addEventListener('abort', () => { silentAborted = true; child.kill(); }, { once: true });
      return child as unknown as ReturnType<NonNullable<NonNullable<CapsuleDevice['seams']>['exec']>>;
    }
    return d.seams.exec!(argv, signal);
  }), Promise.resolve());
  if (!silentBatchSpawned || silentAborted || silentResult.stage !== 'S10' || silentResult.reason !== 'ok')
    return fail('silent-before-start', { expected: 'batch spawned, not aborted, S10 ok', observed: { silentBatchSpawned, silentAborted, result: silentResult } });

  // 3. When observe/late is recorded, immediately notify the owner (OP).
  cards.length = 0;
  const goal3 = 'repair-' + sha.slice(0, 12) + '-3';
  const lateRow = await observeCanary(root, sha, d.host, 3, makePorts((argv, signal) => {
    const cmd = argv.join(' ');
    if (cmd.includes('eln fleet batch')) {
      const child = fakeRemoteProcess({ hang: true, goal: goal3 });
      signal?.addEventListener('abort', () => child.kill(), { once: true });
      return child as unknown as ReturnType<NonNullable<NonNullable<CapsuleDevice['seams']>['exec']>>;
    }
    return d.seams.exec!(argv, signal);
  }), Promise.resolve());
  if (lateRow.reason !== 'observe/late') return fail('expected-observe-late', lateRow);
  if (!cards.some(c => c.owner === 'OP' && c.detail.includes('observe/late'))) {
    return fail('observe-late-not-notified', { lateRow, cards });
  }

  // 4. An outcome watch re-arms before expiry so a result arriving just after the initial horizon still fires.
  let clock = Date.parse('2026-12-23T01:00:00Z');
  let cellDone = false;
  const ledger = new CommitmentLedger({ root: join(root, 'commitments'), now: () => new Date(clock) });
  const entry = ledger.add({ seat: 'OP', sessionId: 'canary', text: 'Watch canary result', evidence: 'rail' }).entry;
  const notices: string[] = [];
  const timerDeps: SelfTimerDeps = {
    root: join(root, 'wakers'),
    ledger,
    now: () => new Date(clock),
    probes: {
      prMerged: async () => false,
      reviewArrived: async () => false,
      mailReplied: async () => false,
      fileExists: async () => false,
      cellStatus: async () => ({ status: cellDone ? 'green' : 'yellow' }),
    },
    postNotice: async (_seat, body) => { notices.push(body); return notices.length; },
  };
  const { waker } = armWaker({ seat: 'OP', commitmentId: entry.id, condition: 'cell-status:CANARY-RESULT=green', withinMs: 20 * 60_000, autoClose: true }, timerDeps);
  clock += 19 * 60_000; // 1 minute before initial 20-min expiry
  const beforeExpiry = await evaluateWaker('OP', waker.id, timerDeps);
  clock += 2 * 60_000; // 21 minutes: past initial 20-min horizon, result arrives
  cellDone = true;
  const afterResult = await evaluateWaker('OP', waker.id, timerDeps);
  if (beforeExpiry.outcome !== 'pending' || afterResult.outcome !== 'fired' || ledger.get('OP', entry.id)?.status !== 'done') {
    return fail('outcome-watch-expired-before-result', { beforeExpiry, afterResult, commitment: ledger.get('OP', entry.id) });
  }

  ctx.recorder.event('canary-observe-clock-from-start', {
    notMeasured: obsRows.length,
    waitPassStage: waitPass.stage,
    lateNotified: cards.length,
    watchStatus: afterResult.outcome,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'CANARY-OBSERVE-CLOCK-FROM-START',
  title: 'Observe canary skips 0-slot hosts, starts clock at slot, alerts on observe/late, and outcome watch re-arms before expiry',
  run,
}];
