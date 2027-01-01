import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy } from '../kit/incident/index.js';
import { runGitCommand } from '../git-fs/runner.js';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../kit/stage-ledger/rail.js';
import { capsule, type CapsuleDevice } from '../ux-sim/sim-world/fleet/capsule-e2e-chain.js';
import { git } from '../ux-sim/sim-world/fleet/spot-edge-conductor.js';
import { harvestCanary, probeAfterHQ, type Ports } from './fleet-canary.js';
import { canaryLedger, fenceRailInstall } from './fleet-canary-ledger.js';
import { canaryProbeHeld } from './canary-probe-hold.js';
import { handCandidates } from '../kit/hand-spawn/placement.js';

const POLICY_PATH = new URL('../../graphs/policies/fleet-canary.yaml', import.meta.url);
const BASE_POLICY = readFileSync(POLICY_PATH, 'utf8');
const REPAIR_GATING_POLICY = BASE_POLICY.replace(
  'gates: { p1: true, p2: false, p3: false }',
  'gates: { p1: false, p2: true, p3: false }',
);

type CaseSetup = {
  root: string;
  requestId: string;
  installSha: string;
  device: CapsuleDevice;
  ports: Ports;
};

async function setupCanaryCase(
  name: string,
  options: {
    canaryPolicy?: string;
    onBeforeHarvest?: (ctx: {
      root: string;
      installSha: string;
      device: CapsuleDevice;
      branch: string;
      goal: string;
      suffix: string;
      file: string;
    }) => void;
    mutateRemoteResult?: (ctx: {
      device: CapsuleDevice;
      installSha: string;
      branch: string;
      goal: string;
      suffix: string;
      file: string;
      argv: readonly string[];
    }) => ReturnType<NonNullable<CapsuleDevice['seams']['exec']>> | undefined;
  },
): Promise<CaseSetup> {
  const root = mkdtempSync(join(tmpdir(), `canary-diag-${name}-`));
  mkdirSync(root, { recursive: true });
  const devices: CapsuleDevice[] = [];
  await capsule(root, 'implement', 'bash', '', { ready: d => devices.push(d) });
  const d = devices[0]!;
  git(d.hq, ['config', 'user.name', 'SimKit']);
  git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
  const installSha = git(d.hq, ['rev-parse', 'HEAD']).trim();
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
  const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
  const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'test' } });
  if (!opened.ok) throw Error(opened.reason);
  closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: installSha });

  const isRepair = options.canaryPolicy === REPAIR_GATING_POLICY;
  const n = isRepair ? 2 : 1;
  const suffix = `${installSha.slice(0, 12)}-${n}`;
  const branch = `canary/${suffix}`;
  const goal = `${isRepair ? 'repair' : 'implement'}-${suffix}`;
  const file = '.fleet-canary/probe.txt';

  options.onBeforeHarvest?.({ root, installSha, device: d, branch, goal, suffix, file });

  const makeHost = (host: string, priority: number) => ({
    host,
    preemptible: true,
    source: 'ledger' as const,
    roles: ['hand' as const],
    readiness: {
      verdict: 'ready' as const,
      failed: [],
      passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'],
      at: new Date().toISOString(),
    },
    hq: false,
    paid: false,
    paidApproved: false,
    health: 'healthy' as const,
    priority,
    ncpu: 8,
    note: null,
  });
  const hosts = isRepair ? [makeHost(d.host, 0), makeHost(`${d.host}-spare`, 1)] : [makeHost(d.host, 0)];
  const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts } as unknown as Ports['facts'];

  const ports: Ports = {
    observe: async () => {},
    sleep: async () => {},
    canaryPolicy: options.canaryPolicy,
    facts,
    incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
    device: () => ({
      repo: d.hq,
      seams: {
        ...d.seams,
        exec: (argv, signal) => {
          const override = options.mutateRemoteResult?.({ device: d, installSha, branch, goal, suffix, file, argv });
          if (override) return override;
          return d.seams.exec!(argv, signal);
        },
        readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: installSha, crossRepository: false }),
      },
      gh: args => {
        if (args[1] === 'list') return '';
        if (args[1] === 'create') return 'https://sim.invalid/pull/99';
        return '';
      },
    }),
  };

  return { root, requestId: opened.id, installSha, device: d, ports };
}

function readCanaryRow(root: string, installSha: string): { stage: string; reason: string; detail: string } {
  const db = canaryLedger(root);
  try {
    const raw = db.query("SELECT row FROM results WHERE installSha=? AND coalesce(json_extract(row, '$.observed'), 0)=0").get(installSha) as { row: string } | null;
    if (!raw) throw Error('missing canary result row');
    return JSON.parse(raw.row) as { stage: string; reason: string; detail: string };
  } finally {
    db.close();
  }
}

function hashBlob(repo: string, content: string): string {
  const r = runGitCommand(repo, ['hash-object', '-w', '--stdin'], { input: content });
  if (r.status !== 0) throw Error(`hash-object failed: ${r.stderr}`);
  return r.stdout.trim();
}

function commitWithProbe(repo: string, parent: string | null, files: Record<string, string>, message: string): string {
  git(repo, ['read-tree', '--empty']);
  if (parent) git(repo, ['read-tree', parent]);
  for (const [path, content] of Object.entries(files)) {
    const blob = hashBlob(repo, content);
    git(repo, ['update-index', '--add', '--cacheinfo', '100644', blob, path]);
  }
  const tree = git(repo, ['write-tree']).trim();
  const args = ['commit-tree', tree];
  if (parent) args.push('-p', parent);
  args.push('-m', message);
  return git(repo, args).trim();
}

test('a successful real probe holds hand placement until its verdict', async () => {
  const w = await setupCanaryCase('pass-hold', {});
  try {
    fenceRailInstall(w.root, w.requestId, w.installSha, 0);
    let checked = false;
    const device = w.ports.device!;
    await probeAfterHQ(w.root, w.requestId, w.installSha, { ...w.ports, device: host => {
      checked = true;
      expect(host).toBe(w.device.host);
      expect(canaryProbeHeld(w.root, host)).toBe(true);
      const during = handCandidates(w.ports.facts!.hosts, host, w.root);
      expect(during.eligible).toEqual([]);
      expect(during.refused).toContain(host + ' · canary probe hold');
      return device(host);
    } }, () => true, [w.device.host]);
    expect(checked).toBe(true);
    const db = canaryLedger(w.root);
    try {
      const saved = db.query<{ row: string }, [string]>('SELECT row FROM probes WHERE request=?').get(w.requestId);
      expect(saved).not.toBeNull();
      expect(JSON.parse(saved!.row)).toMatchObject({ host: w.device.host, stage: 'S10', reason: 'ok' });
    } finally { db.close(); }
    expect(canaryProbeHeld(w.root, w.device.host)).toBe(false);
    expect(handCandidates(w.ports.facts!.hosts, w.device.host, w.root).eligible).toEqual([w.device.host]);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}, 120_000);

test('existing-draft mismatch checks distinguish pending-parent-format, pending-parent, and verified-commit', async () => {
  // 1) existing-draft-pending-parent-format: repair canary finds a root commit (no 40-hex parent) on the existing branch.
  {
    let rootCommit = '';
    const s = await setupCanaryCase('draft-parent-fmt', {
      canaryPolicy: REPAIR_GATING_POLICY,
      onBeforeHarvest: ({ device, branch, goal, file }) => {
        rootCommit = commitWithProbe(device.hq, null, { [file]: 'orphan\n' }, `Fleet canary ${goal}`);
        git(device.hq, ['push', device.origin, `${rootCommit}:refs/heads/${branch}`]);
      },
    });
    try {
      await harvestCanary(s.root, s.requestId, s.ports);
      const row = readCanaryRow(s.root, s.installSha);
      expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
      expect(row.detail).toContain('[existing-draft-pending-parent-format]');
      expect(row.detail).toContain(`commit=${rootCommit}`);
      expect(row.detail).toContain('expectedParent=40-hex');
      expect(row.detail).toContain('observedParent=none');
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }

  // 2) existing-draft-pending-parent: repair canary finds a 40-hex parent that does not match the expected pending commit.
  {
    let badBase = '';
    let existing = '';
    let pendingBlob = '';
    const s = await setupCanaryCase('draft-pending-parent', {
      canaryPolicy: REPAIR_GATING_POLICY,
      onBeforeHarvest: ({ installSha, device, branch, goal, suffix, file }) => {
        pendingBlob = hashBlob(device.hq, 'pending\n');
        badBase = commitWithProbe(device.hq, installSha, { [file]: 'wrong-pending\n' }, `Fleet canary ${goal}`);
        existing = commitWithProbe(device.hq, badBase, { [file]: `${suffix}\n` }, `Fleet canary ${goal}`);
        git(device.hq, ['push', device.origin, `${existing}:refs/heads/${branch}`]);
      },
    });
    try {
      await harvestCanary(s.root, s.requestId, s.ports);
      const row = readCanaryRow(s.root, s.installSha);
      expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
      expect(row.detail).toContain('[existing-draft-pending-parent]');
      expect(row.detail).toContain(`commit=${badBase}`);
      expect(row.detail).toContain(`expectedParent=${s.installSha}`);
      expect(row.detail).toContain(`expectedBlob=${pendingBlob}`);
      expect(row.detail).toContain('observedTree=');
      expect(row.detail).toContain('expectedTree=');
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }

  // 3) existing-draft-verified-commit: implement canary finds an existing branch commit with wrong probe content.
  {
    let existing = '';
    let expectedBlob = '';
    let observedBlob = '';
    const s = await setupCanaryCase('draft-verified', {
      onBeforeHarvest: ({ installSha, device, branch, goal, suffix, file }) => {
        expectedBlob = hashBlob(device.hq, `${suffix}\n`);
        observedBlob = hashBlob(device.hq, 'stale-content\n');
        existing = commitWithProbe(device.hq, installSha, { [file]: 'stale-content\n' }, `Fleet canary ${goal}`);
        git(device.hq, ['push', device.origin, `${existing}:refs/heads/${branch}`]);
      },
    });
    try {
      await harvestCanary(s.root, s.requestId, s.ports);
      const row = readCanaryRow(s.root, s.installSha);
      expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
      expect(row.detail).toContain('[existing-draft-verified-commit]');
      expect(row.detail).toContain(`commit=${existing}`);
      expect(row.detail).toContain(`expectedParent=${s.installSha}`);
      expect(row.detail).toContain(`observedParent=${s.installSha}`);
      expect(row.detail).toContain(`expectedBlob=${expectedBlob}`);
      expect(row.detail).toContain(`observedBlob=${observedBlob}`);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }
}, 60_000);

test('harvested-head checks distinguish receipt-commit, probe-blob, parent, and changed-paths', async () => {
  const wrapReceipt = (goal: string, branch: string, head: string) => {
    const payload = JSON.stringify({
      envelopes: [{
        id: goal,
        goal,
        lane: '',
        workerId: null,
        state: 'done',
        left: [],
        summary: `CAPSULE_SHIP ${goal} branch=${branch} head=${head}`,
      }],
    });
    return spawn('sh', ['-c', 'printf %s "$OUT"'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, OUT: payload },
    });
  };
  const isWorkerLaunch = (argv: readonly string[]) => (argv.at(-1) ?? '').includes('fleet batch');

  // 1) harvested-receipt-commit: worker branch points to actualHead while receipt names wrongHead.
  {
    let actualHead = '';
    const wrongHead = 'deadbeef'.repeat(5);
    const s = await setupCanaryCase('harvest-receipt', {
      mutateRemoteResult: ({ device, installSha, goal, suffix, file, argv }) => {
        if (!isWorkerLaunch(argv)) return undefined;
        const workerRepo = device.seams.policy!.placement.remoteRepo;
        actualHead = commitWithProbe(workerRepo, installSha, { [file]: `${suffix}\n` }, `Fleet canary ${goal}`);
        const shipBranch = `canary-ship-${suffix}`;
        git(workerRepo, ['update-ref', `refs/heads/${shipBranch}`, actualHead]);
        return wrapReceipt(goal, shipBranch, wrongHead);
      },
    });
    try {
      await harvestCanary(s.root, s.requestId, s.ports);
      const row = readCanaryRow(s.root, s.installSha);
      expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
      expect(row.detail).toContain('[harvested-receipt-commit]');
      expect(row.detail).toContain(`expectedCommit=${wrongHead}`);
      expect(row.detail).toContain(`observedCommit=${actualHead}`);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }

  // 2) harvested-probe-blob: receipt matches head, parent is installSha, only probe file changed, but blob differs.
  {
    let head = '';
    let expectedBlob = '';
    let observedBlob = '';
    const s = await setupCanaryCase('harvest-blob', {
      mutateRemoteResult: ({ device, installSha, goal, suffix, file, argv }) => {
        if (!isWorkerLaunch(argv)) return undefined;
        const workerRepo = device.seams.policy!.placement.remoteRepo;
        expectedBlob = hashBlob(workerRepo, `${suffix}\n`);
        observedBlob = hashBlob(workerRepo, 'wrong-probe\n');
        head = commitWithProbe(workerRepo, installSha, { [file]: 'wrong-probe\n' }, `Fleet canary ${goal}`);
        const shipBranch = `canary-ship-${suffix}`;
        git(workerRepo, ['update-ref', `refs/heads/${shipBranch}`, head]);
        return wrapReceipt(goal, shipBranch, head);
      },
    });
    try {
      await harvestCanary(s.root, s.requestId, s.ports);
      const row = readCanaryRow(s.root, s.installSha);
      expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
      expect(row.detail).toContain('[harvested-probe-blob]');
      expect(row.detail).toContain(`commit=${head}`);
      expect(row.detail).toContain(`expectedBlob=${expectedBlob}`);
      expect(row.detail).toContain(`observedBlob=${observedBlob}`);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }

  // 3) harvested-parent: receipt & blob match, but commit parent is not installSha.
  {
    let head = '';
    let otherParent = '';
    const s = await setupCanaryCase('harvest-parent', {
      mutateRemoteResult: ({ device, installSha, goal, suffix, file, argv }) => {
        if (!isWorkerLaunch(argv)) return undefined;
        const workerRepo = device.seams.policy!.placement.remoteRepo;
        otherParent = commitWithProbe(workerRepo, installSha, { 'unrelated.txt': 'x\n' }, 'unrelated');
        head = commitWithProbe(workerRepo, otherParent, { [file]: `${suffix}\n` }, `Fleet canary ${goal}`);
        const shipBranch = `canary-ship-${suffix}`;
        git(workerRepo, ['update-ref', `refs/heads/${shipBranch}`, head]);
        return wrapReceipt(goal, shipBranch, head);
      },
    });
    try {
      await harvestCanary(s.root, s.requestId, s.ports);
      const row = readCanaryRow(s.root, s.installSha);
      expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
      expect(row.detail).toContain('[harvested-parent]');
      expect(row.detail).toContain(`commit=${head}`);
      expect(row.detail).toContain(`expectedParent=${s.installSha}`);
      expect(row.detail).toContain(`observedParent=${otherParent}`);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }

  // 4) harvested-changed-paths: receipt, blob, and parent match, but commit also modifies extra.txt.
  {
    let head = '';
    const s = await setupCanaryCase('harvest-paths', {
      mutateRemoteResult: ({ device, installSha, goal, suffix, file, argv }) => {
        if (!isWorkerLaunch(argv)) return undefined;
        const workerRepo = device.seams.policy!.placement.remoteRepo;
        head = commitWithProbe(workerRepo, installSha, { [file]: `${suffix}\n`, 'extra.txt': 'extra\n' }, `Fleet canary ${goal}`);
        const shipBranch = `canary-ship-${suffix}`;
        git(workerRepo, ['update-ref', `refs/heads/${shipBranch}`, head]);
        return wrapReceipt(goal, shipBranch, head);
      },
    });
    try {
      await harvestCanary(s.root, s.requestId, s.ports);
      const row = readCanaryRow(s.root, s.installSha);
      expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
      expect(row.detail).toContain('[harvested-changed-paths]');
      expect(row.detail).toContain(`commit=${head}`);
      expect(row.detail).toContain(`base=${s.installSha}`);
      expect(row.detail).toContain('expectedPaths=.fleet-canary/probe.txt');
      expect(row.detail).toContain('observedPaths=.fleet-canary/probe.txt,extra.txt');
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }
}, 60_000);

test('non-done worker summaries are preserved without claiming a local check and redact credentials', async () => {
  const s = await setupCanaryCase('nondone-envelope', {
    mutateRemoteResult: ({ goal, installSha, argv }) => {
      if (!(argv.at(-1) ?? '').includes('fleet batch')) return undefined;
      const payload = JSON.stringify({
        envelopes: [{
          id: goal,
          goal,
          lane: '',
          workerId: null,
          state: 'refused',
          refusal: 'head-mismatch',
          left: [],
          summary: `head-mismatch: minim5 did not receive commit ${installSha} from https://user:secret-pass@example.invalid/repo.git token ghp_abcdefghijklmnopqrstuvwxyz1234567890`,
        }],
      });
      return spawn('sh', ['-c', 'printf %s "$OUT"'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, OUT: payload },
      });
    },
  });
  try {
    await harvestCanary(s.root, s.requestId, s.ports);
    const row = readCanaryRow(s.root, s.installSha);
    expect([row.stage, row.reason]).toEqual(['S9', 'pr/head-mismatch']);
    expect(row.detail).toContain(`head-mismatch: minim5 did not receive commit ${s.installSha}`);
    expect(row.detail).not.toContain('secret-pass');
    expect(row.detail).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
    expect(row.detail).not.toContain('[existing-draft-');
    expect(row.detail).not.toContain('[harvested-');
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
}, 60_000);
