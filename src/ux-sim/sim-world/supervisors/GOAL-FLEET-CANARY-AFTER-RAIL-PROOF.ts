import { scene as railLandingScene } from './rail-landing-scene-fixture.js';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { railDesiredPin, railDesiredRollback, railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { readRailRows } from '../../../kit/stage-ledger/rail.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import { join } from 'node:path';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { harvestCanary } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { gateChangedFiles, resolveGateComparisonBase } from '../../../self-implement/seams.js';
import type { SimWorldRecorder, SimWorldScenario } from '../types.js';

// The server and its origin are real git repositories; only transport and external services are simulated.
async function newerServer(root: string, state: 'behind' | 'equal' | 'newer' | 'diverged' | 'missing' = 'newer') {
  mkdirSync(root, { recursive: true });
  let device!: CapsuleDevice;
  await capsule(root, 'implement', 'bash', '', { spot: false, ready: d => { device = d; } });
  const repo = device.seams.policy!.placement.remoteRepo;
  git(device.hq, ['config', 'user.name', 'SimKit']);
  git(device.hq, ['config', 'user.email', 'sim@example.invalid']);
  for (let i = 0; i < 3; i++) {
    writeFileSync(join(device.hq, `landed-${i}.ts`), `export const landed${i} = ${i};\n`);
    git(device.hq, ['add', `landed-${i}.ts`]);
    git(device.hq, ['commit', '-qm', `rail install ${i}`]);
  }
  git(device.hq, ['push', 'origin', 'main']);
  const installed = git(device.hq, ['rev-parse', 'HEAD']).trim();
  git(device.hq, ['fetch', '-q', 'origin']);
  const ref = 'refs/remotes/origin/main';
  if (state === 'equal' || state === 'newer') {
    git(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', 'origin', installed]);
    git(repo, ['checkout', '-q', '--detach', installed]);
  }
  if (state === 'newer' || state === 'diverged') {
    writeFileSync(join(repo, 'server-only.ts'), 'export const serverOnly = true;\n');
    git(repo, ['add', 'server-only.ts']);
    git(repo, ['commit', '-qm', 'server main changed']);
  }
  if (state === 'missing') git(repo, ['update-ref', '-d', ref]);
  else if (state !== 'behind') git(repo, ['update-ref', ref, git(repo, ['rev-parse', 'HEAD']).trim()]);
  const newer = state === 'missing' ? '(missing)' : git(repo, ['rev-parse', ref]).trim();
  if (state === 'behind') {
    const distance = git(device.hq, ['rev-list', '--count', `${newer}..${installed}`]).trim();
    if (distance !== '3') throw Error(`server expected three commits behind, observed ${distance}`);
  }
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
  const request = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
  const open = openRequest(io, { ...request, actor: { actor: request.actor, basis: 'sim' } });
  if (!open.ok) throw Error(open.reason);
  if (!closeRequest(io, { ...request, id: open.id }, { rc: 0, target: installed })) throw Error('verified install was not recorded');
  await harvestCanary(root, open.id, {
    sleep: async () => {},
    facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: [{
      host: device.host, preemptible: false, source: 'ledger', roles: ['hand'],
      readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
      hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 24, load1: 1, loadAt: new Date().toISOString(), note: null,
    }] } as never,
    incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
    device: () => ({ repo: device.hq, seams: device.seams, gh: args => args[1] === 'create' ? 'https://sim.invalid/pull/1' : '' }),
  });
  const db = canaryLedger(root);
  let reason: string | undefined, goal = '';
  try {
    const result = db.query<{ row: string; goal: string }, []>("SELECT goal, row FROM results WHERE goal LIKE 'implement-%'").get();
    reason = result ? JSON.parse(result.row).reason : undefined;
    goal = result?.goal ?? '';
  } finally { db.close(); }
  let files: string[] = [];
  try { files = git(device.hq, ['diff', '--name-only', installed, device.seams.policy!.ship.fetchRefPrefix + goal]).trim().split('\n').filter(Boolean); } catch { /* no worker result */ }
  // The canary's resulting diff alone does not reveal which files the body's gate compared.
  // Ask the production gate after the real dispatch has prepared the server's shared ref.
  const worktree = join(root, 'gate-check');
  git(repo, ['worktree', 'add', '-q', '--detach', worktree, installed]);
  let gateFiles: string[];
  try {
    mkdirSync(join(worktree, '.fleet-canary'), { recursive: true });
    writeFileSync(join(worktree, '.fleet-canary/probe.txt'), 'probe\n');
    gateFiles = gateChangedFiles(worktree, resolveGateComparisonBase(worktree).ref).files;
  } finally { git(repo, ['worktree', 'remove', '--force', worktree]); }
  return { main: git(repo, ['rev-parse', ref]).trim(), newer, installed, canary: reason ?? 'missing', files, gateFiles };
}


// A real harvest, with four independent host histories and an inverse load ranking.
async function fastestServer(root: string) {
  mkdirSync(root, { recursive: true });
  const devices: CapsuleDevice[] = [];
  for (let i = 0; i < 4; i++) await capsule(root, 'implement', 'bash', '', {
    spot: false, origin: devices[0]?.origin, ready: d => devices.push(d),
  });
  const sha = git(devices[0]!.hq, ['rev-parse', 'HEAD']).trim();
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
  const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
  const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
  if (!opened.ok) throw Error(opened.reason);
  if (!closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: sha })) throw Error('verified install was not recorded');
  const histories = [[25, 24, 26], [3, 2, 3], [15, 16, 15], [10, 11, 10]];
  const db = canaryLedger(root);
  try {
    let n = 0;
    for (const [i, times] of histories.entries()) {
      for (const minutes of times) db.query('INSERT INTO results VALUES (?,?,?)').run(String(++n).padStart(40, '0'), 'g', JSON.stringify({
        kind: 'fleet-canary', host: devices[i]!.host, stage: 'S10', reason: 'ok', ms: minutes * 60_000,
      }));
    }
  } finally { db.close(); }
  const used: string[] = [];
  await harvestCanary(root, opened.id, {
    sleep: async () => {}, observe: async () => {},
    facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: devices.map((d, i) => ({
      host: d.host, preemptible: false, source: 'ledger', roles: ['hand'],
      readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
      hq: false, paid: false, paidApproved: false, health: 'healthy', priority: i, ncpu: 24, load1: i + 1, loadAt: new Date().toISOString(), note: null,
    })) } as never,
    incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
    device: name => {
      used.push(name);
      const d = devices.find(x => x.host === name)!;
      return { repo: d.hq, seams: d.seams, gh: args => args[1] === 'create' ? 'https://sim.invalid/pull/1' : '' };
    },
  });
  const results = canaryLedger(root);
  try {
    const row = results.query<{ row: string }, [string]>("SELECT row FROM results WHERE installSha=? AND goal LIKE 'implement-%'").get(sha);
    const median = (times: number[]) => [...times].sort((a, b) => a - b)[1]!;
    const fastest = histories.map((times, i) => ({ host: devices[i]!.host, minutes: median(times) })).sort((a, b) => a.minutes - b.minutes)[0]!;
    const result = row ? JSON.parse(row.row) : null;
    return { expected: { host: fastest.host, reason: 'ok' }, observed: { host: used[0] ?? null, resultHost: result?.host ?? null, reason: result?.reason ?? null } };
  } finally { results.close(); }
}


async function majoritySpotInstall(root: string, checkAfterInstall: (isolated: readonly { host: string; disposable?: boolean }[]) => void = () => {}) {
  mkdirSync(root, { recursive: true });
  try {
  let device!: CapsuleDevice;
  await capsule(root, 'implement', 'bash', '', { spot: false, ready: d => { device = d; } });
  const spots = ['spot-1', 'spot-2', 'spot-3', 'spot-4'];
  for (const host of spots) git(root, ['clone', '-q', device.origin, join(root, host)]);
  git(device.hq, ['config', 'user.name', 'SimKit']);
  git(device.hq, ['config', 'user.email', 'sim@example.invalid']);
  git(device.hq, ['commit', '--allow-empty', '-qm', 'new rail build']);
  git(device.hq, ['push', 'origin', 'main']);
  const sha = git(device.hq, ['rev-parse', 'HEAD']).trim();
  for (const host of spots) {
    let hasCommit = true;
    try { git(join(root, host), ['cat-file', '-e', `${sha}^{commit}`]); } catch { hasCommit = false; }
    if (hasCommit) throw Error(`${host} unexpectedly has the new source`);
  }
  const fixed = [device.host, 'fixed-2'];
  const hosts = ['controller', ...fixed, ...spots];
  const facts = resolveFacts({ policy: null, hqHost: 'controller', actors: hosts.map(host => ({
    id: `host:${host}`, kind: 'host' as const, host, declaredState: 'on' as const, state: 'on' as const, reason: null,
    meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy',
      ...(spots.includes(host) ? { paid: true, paidApproved: true, preemptible: true } : {}) },
  })) });
  const errors: string[] = [];
  let failFixed = false;
  const installHost = createRailInstallDevice('controller', undefined, {
    origin: async () => device.origin,
    run: async (host, argv) => {
      if (failFixed && fixed.includes(host)) throw new Error('synthetic host outage');
      const repo = spots.includes(host) ? join(root, host) : device.hq;
      if (argv[0] === 'git') {
        if (spots.includes(host) && argv.includes('fetch')) throw new Error('synthetic source transport outage');
        return git(repo, argv.slice(1).filter((_, i, args) => args[i - 1] !== '-C' && args[i] !== '-C'));
      }
      if (argv[0] === 'eln' && argv[1] === '--version') return `elanous ${git(repo, ['rev-parse', 'HEAD']).trim()}`;
      if (argv[0] === 'cat') return JSON.stringify({ commit: git(repo, ['rev-parse', 'HEAD']).trim() });
      if (argv[0] === 'sh' && argv[3] === 'verify-screen') return JSON.stringify({ commit: git(repo, ['rev-parse', 'HEAD']).trim() });
      return '';
    },
  });
  const run = (pin: string, failing: boolean) => {
    failFixed = failing;
    return railLedgerRun([], {
      stateRoot: root, host: 'controller', out: () => {}, err: line => errors.push(line), installedCommit: () => null,
      env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' }, railAllowed: () => true, readWorldFacts: () => facts,
      raiseIncident: () => 'sim', observeHostFailure: () => {}, installHost,
    }, { worldHosts: true, railDir: join(root, 'rail'), pin, rollbackOnFail: true });
  };
  const rc = await run(sha, false);
  if (rc !== 0) throw new Error(`install rc ${rc}: ${errors.join('; ')}`);
  const row = readRailRows(root).find(r => r.phase === 'result' && r.meta?.target === sha);
  const metadata = row?.meta;
  const installed = (metadata?.installedHosts as string[] | undefined) ?? [];
  const isolated = (metadata?.isolatedHosts as { host: string; disposable?: boolean }[] | undefined) ?? [];
  const db = canaryLedger(root);
  let queued: unknown;
  try { queued = db.query('SELECT installSha FROM events WHERE installSha=?').get(sha); } finally { db.close(); }
  if (!row?.id) throw Error('rail did not record the installation');
  await harvestCanary(root, row.id, {
    sleep: async () => {}, observe: async () => {}, facts,
    incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
    device: () => ({ repo: device.hq, seams: device.seams, gh: args => args[1] === 'create' ? 'https://sim.invalid/pull/1' : '' }),
  });
  const results = canaryLedger(root);
  let canary: { host?: string; reason?: string } | undefined;
  try {
    const result = results.query<{ row: string }, [string]>("SELECT row FROM results WHERE installSha=? AND goal LIKE 'implement-%'").get(sha);
    canary = result ? JSON.parse(result.row) : undefined;
  } finally { results.close(); }
  const firstPin = JSON.parse(readFileSync(join(root, 'rail', 'DESIRED.json'), 'utf8')).sha;
  const firstErrors = [...errors];
  checkAfterInstall(isolated);
  git(device.hq, ['commit', '--allow-empty', '-qm', 'next rail build']);
  git(device.hq, ['push', 'origin', 'main']);
  const next = git(device.hq, ['rev-parse', 'HEAD']).trim();
  const failureRc = await run(next, true);
  const lastPin = JSON.parse(readFileSync(join(root, 'rail', 'DESIRED.json'), 'utf8')).sha;
  return { rc, spots, errors: firstErrors, installed, isolated, queued: !!queued, canary, firstPin, sha, failureRc, lastPin };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function readDesiredSha(railDir: string): string | null {
  const file = join(railDir, 'DESIRED.json');
  if (!existsSync(file)) return null;
  return (JSON.parse(readFileSync(file, 'utf8')) as { sha?: string }).sha ?? null;
}

function latestCouncilState(stateRoot: string, sha: string): 'rolledBack' | 'writing' | null {
  const file = join(stateRoot, 'loops', 'rail-council.jsonl');
  if (!existsSync(file)) return null;
  const rows = readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as { writing?: string; rolledBack?: string });
  const last = rows.filter(r => r.writing === sha || r.rolledBack === sha).at(-1);
  if (!last) return null;
  return last.rolledBack === sha ? 'rolledBack' : 'writing';
}

export async function runRailAsksAfterRollbackProof(
  universeRoot: string,
  recorder?: Pick<SimWorldRecorder, 'event'>,
): Promise<{ readonly failures: string[]; readonly summary: Readonly<Record<string, unknown>> }> {
  const failures: string[] = [];
  const due = landingPolicy().spacing_min, t = 2 * due + 1;
  const secret = 'src/secret/codex-cli-mirror.ts';
  const check = (label: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed))
      failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };

  mkdirSync(universeRoot, { recursive: true });

  const runAuto = async () => {
    const autoSummary: Record<string, unknown> = {};
    const s = railLandingScene(0, true, universeRoot);
    try {
      const railDir = join(s.dir, 'seat', 'OP', 'rail');
      s.land(0); const initial = s.main();
      await s.tick(due);
      s.info.commit = initial; s.info.installedAt = new Date(Date.UTC(2026, 11, 19, 0, due)).toISOString();
      const before = s.calls.length;
      check('initial install count', 1, before);
      check('initial desired pin recorded', initial, readDesiredSha(railDir));
      s.land(due + 1, secret); const bad = s.main();
      await s.tick(t);
      const first = s.ledger.list({ status: 'open' })[0];
      if (!first) throw Error('expected first install card, observed none');
      s.ledger.decide(first.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + secret);
      await s.tick(t + 1, { hqFail: 'the checkout is dirty' });
      check('failed install did not write', before, s.calls.length);
      check('auto rollback restores DESIRED.json', initial, readDesiredSha(railDir));
      check('auto rollback records rolledBack in rail-council.jsonl', 'rolledBack', latestCouncilState(s.dir, bad));
      await s.tick(t + 3);
      const openAfterRollback = s.ledger.list({ status: 'open' }).map(c => c.id);
      check('rolled back newest green is not asked again', [], openAfterRollback);
      check('rolled back newest green is not reinstalled', before, s.calls.length);
      s.land(t + 4); const repair = s.main();
      await s.tick(t + 5);
      const cards = s.ledger.list({ status: 'open' });
      check('repair gets exactly one new card', 1, cards.length);
      let repairInstalled = false;
      if (cards[0]) {
        check('repair card differs from rolled back card', true, cards[0].id !== first.id);
        check('repair card names new green commit', true, cards[0].title.includes(repair.slice(0, 12)));
        check('repair card includes risky range', true, s.ledger.show(cards[0].id).scqa.c.includes(secret));
        check('no install before repair answer', before, s.calls.length);
        s.ledger.decide(cards[0].id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + secret);
        await s.tick(t + 6);
        const installedAfter = s.calls.slice(before).map(c => c.sha);
        check('approved repair installed', [repair], installedAfter);
        check('auto rollback repair updates DESIRED.json', repair, readDesiredSha(railDir));
        repairInstalled = installedAfter.length === 1 && installedAfter[0] === repair;
      }
      check('repair is a different commit', true, repair !== bad);
      Object.assign(autoSummary, {
        initialInstalled: before,
        failedWrites: s.calls.length > before && !repairInstalled ? s.calls.length - before : 0,
        councilStateAfterRollback: latestCouncilState(s.dir, bad),
        openAfterRollback: openAfterRollback.length,
        repairCards: cards.length,
        repairInstalled,
      });
    } finally {
      rmSync(s.dir, { recursive: true, force: true });
    }
    return autoSummary;
  };

  const runManual = async () => {
    const manualSummary: Record<string, unknown> = {};
    const s2 = railLandingScene(0, true, universeRoot);
    try {
      const railDir2 = join(s2.dir, 'seat', 'OP', 'rail');
      s2.land(0); const initial2 = s2.main();
      await s2.tick(due);
      s2.info.commit = initial2; s2.info.installedAt = new Date(Date.UTC(2026, 11, 19, 0, due)).toISOString();
      const before2 = s2.calls.length;
      check('manual path initial install count', 1, before2);
      s2.land(due + 1, secret); const bad2 = s2.main();
      await s2.tick(t);
      const first2 = s2.ledger.list({ status: 'open' })[0];
      if (!first2) throw Error('expected manual path install card, observed none');
      s2.ledger.decide(first2.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + secret);
      const cliDeps = { stateRoot: s2.dir, out: () => {}, err: () => {} };
      const pinRc = railDesiredPin(bad2, { dir: railDir2, by: 'OP' }, cliDeps);
      check('manual pin before rollback succeeds', 0, pinRc);
      check('manual pin sets DESIRED.json', bad2, readDesiredSha(railDir2));
      const rbRc = railDesiredRollback({ dir: railDir2, by: 'OP' }, cliDeps);
      check('manual rollback succeeds', 0, rbRc);
      check('manual rollback restores DESIRED.json', initial2, readDesiredSha(railDir2));
      check('manual rollback records rolledBack in rail-council.jsonl', 'rolledBack', latestCouncilState(s2.dir, bad2));
      const repeatRbRc = railDesiredRollback({ dir: railDir2, by: 'OP' }, cliDeps);
      check('repeated manual rollback stays idempotent', 0, repeatRbRc);
      check('repeated manual rollback keeps restored DESIRED.json', initial2, readDesiredSha(railDir2));
      check('repeated manual rollback preserves rolledBack record', 'rolledBack', latestCouncilState(s2.dir, bad2));
      const missingPrevRc = railDesiredRollback({ dir: join(s2.dir, 'empty-rail'), by: 'OP' }, cliDeps);
      check('manual rollback without prior pin fails cleanly', 2, missingPrevRc);
      await s2.tick(t + 3);
      const openAfterManual = s2.ledger.list({ status: 'open' }).map(c => c.id);
      check('manually rolled back newest green is not asked again', [], openAfterManual);
      check('manually rolled back newest green is not installed', before2, s2.calls.length);
      s2.land(t + 4); const repair2 = s2.main();
      await s2.tick(t + 5);
      const cards2 = s2.ledger.list({ status: 'open' });
      check('manual rollback repair gets exactly one new card', 1, cards2.length);
      let repair2Installed = false;
      if (cards2[0]) {
        check('manual repair card differs from rolled back card', true, cards2[0].id !== first2.id);
        check('manual repair card names new green commit', true, cards2[0].title.includes(repair2.slice(0, 12)));
        check('manual repair card includes risky range', true, s2.ledger.show(cards2[0].id).scqa.c.includes(secret));
        check('no install before manual repair answer', before2, s2.calls.length);
        s2.ledger.decide(cards2[0].id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + secret);
        await s2.tick(t + 6);
        const installedAfter2 = s2.calls.slice(before2).map(c => c.sha);
        check('approved manual repair installed', [repair2], installedAfter2);
        check('manual rollback repair updates DESIRED.json', repair2, readDesiredSha(railDir2));
        repair2Installed = installedAfter2.length === 1 && installedAfter2[0] === repair2;
      }
      check('manual repair is a different commit', true, repair2 !== bad2);
      Object.assign(manualSummary, {
        initialInstalled: before2,
        rollbackRc: rbRc,
        repeatRollbackRc: repeatRbRc,
        missingPrevRollbackRc: missingPrevRc,
        councilStateAfterRollback: latestCouncilState(s2.dir, bad2),
        openAfterRollback: openAfterManual.length,
        repairCards: cards2.length,
        repairInstalled: repair2Installed,
      });
    } finally {
      rmSync(s2.dir, { recursive: true, force: true });
    }
    return manualSummary;
  };

  // Path 1 (automatic rollback on install failure) and Path 2 (manual CLI rollback) run in isolated temp universes.
  const [autoSummary, manualSummary] = await Promise.all([runAuto(), runManual()]);

  const summary = {
    auto: autoSummary,
    manual: manualSummary,
    failures: failures.length,
  } as const;
  recorder?.event('rail-asks-after-rollback', summary);
  return { failures, summary };
}

export async function runDeliveredSpotHarvestOrderProof(
  spotRoot: string,
  recorder?: Pick<SimWorldRecorder, 'event'>,
): Promise<{ readonly rows: unknown; readonly order: string[] }> {
  const rows = await canaryScene(spotRoot, 'spot');
  recorder?.event('spot', { rows });
  const db = canaryLedger(spotRoot);
  try {
    const order = (db.query('SELECT goal FROM results ORDER BY rowid').all() as { goal: string }[])
      .map(row => row.goal.split('-')[0] ?? '');
    return { rows, order };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-CANARY-AFTER-RAIL-PROOF', title: 'Verified rail installs gate board placement through remote fleet canaries',
  async run(ctx) {
    const runs = new Map<string, Promise<Awaited<ReturnType<typeof newerServer>>>>();
    const body = (state: 'behind' | 'equal' | 'newer' | 'diverged' | 'missing') => () => {
      let run = runs.get(state);
      if (!run) { run = newerServer(join(ctx.universeRoot, `body-${state}`), state); runs.set(state, run); }
      return run;
    };
    const cases = [
      // Diverged main: product gap, expected an own-file canary, observed ship/push-refused and no result files.
      ...(['behind', 'equal', 'newer', 'missing'] as const).map(state => ({
        part: `C1.1 body judged on its own files (${state})`, event: body(state),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: { canary: 'ok', files: ['.fleet-canary/probe.txt'] }, observed: { canary: r.canary, files: r.files } }),
      })),
      { part: 'U1.2 gate compares only the canary file after dispatch to the behind server', event: body('behind'),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: ['.fleet-canary/probe.txt'], observed: r.gateFiles }) },
      { part: 'U1.3 behind server advances main to the installed commit', event: body('behind'),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: r.installed, observed: r.main }) },
      { part: 'E1.1 retain newer main', event: body('newer'),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: r.newer, observed: r.main }) },
      { part: 'U1.1 judge the real canary on its own files', event: body('behind'),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: { canary: 'ok', files: ['.fleet-canary/probe.txt'] }, observed: { canary: r.canary, files: r.files } }) },
    ];
    const failures: string[] = [];
    try {
      const rollbackProof = await runRailAsksAfterRollbackProof(join(ctx.universeRoot, 'rail-asks-after-rollback'), ctx.recorder);
      failures.push(...rollbackProof.failures);
    } catch (error) {
      failures.push(`rollback scene: expected completed product execution, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
    }
    try {
      const { expected, observed } = await fastestServer(join(ctx.universeRoot, 'fastest'));
      if (observed.host !== expected.host || observed.resultHost !== expected.host || observed.reason !== expected.reason)
        failures.push(`fastest gating host: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    } catch (error) {
      failures.push(`fastest gating host: expected completed product execution, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
    }

    try {
      const spotRoot = join(ctx.universeRoot, 'majority-spots');
      let caught = false;
      try { await majoritySpotInstall(spotRoot, isolated => {
        const named = isolated.filter(x => x.disposable).map(x => x.host).sort();
        if (JSON.stringify(named) !== JSON.stringify(['spot-1', 'spot-2', 'spot-3', 'spot-4'])) throw new Error('spot check failed');
        throw new Error('synthetic check failure');
      }); }
      catch (error) { caught = error instanceof Error && error.message === 'synthetic check failure'; }
      if (!caught) failures.push('cleanup after thrown check: expected synthetic check failure');
      const r = await majoritySpotInstall(spotRoot);
      const check = (label: string, expected: unknown, observed: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(observed))
          failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };
      check('majority spots install succeeds', 0, r.rc);
      check('old spots are named and disposable', ['spot-1', 'spot-2', 'spot-3', 'spot-4'], r.isolated.filter(x => x.disposable).map(x => x.host).sort());
      check('old spots excluded from installed hosts', [], r.installed.filter(host => r.spots.includes(host)));
      check('old spots named in the verdict', ['spot-1', 'spot-2', 'spot-3', 'spot-4'], r.spots.filter(host => r.errors.some(line => line.includes(host))));
      check('successful build keeps its pin', r.sha, r.firstPin);
      check('successful build queues its canary', true, r.queued);
      check('canary runs on an installed non-spot', true, !!r.canary?.host && r.installed.includes(r.canary.host) && !r.spots.includes(r.canary.host));
      check('canary succeeds', 'ok', r.canary?.reason);
      check('majority remaining failure fails the install', 1, r.failureRc);
      check('majority remaining failure restores the prior pin', r.sha, r.lastPin);
    } catch (error) {
      failures.push(`majority spots: expected completed product execution, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
    }

    for (const row of cases) {
      try {
        const { expected, observed } = row.expect(await row.event());
        if (JSON.stringify(expected) !== JSON.stringify(observed))
          failures.push(`${row.part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      } catch (error) {
        failures.push(`${row.part}: expected completed product execution, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
      }
    }
    for (const mode of ['spot','wrong','open','fault','short'] as const) {
      try {
        if (mode === 'spot') {
          const { order } = await runDeliveredSpotHarvestOrderProof(join(ctx.universeRoot, mode), ctx.recorder);
          if (JSON.stringify(order) !== JSON.stringify(['implement', 'repair', 'repair']))
            failures.push(`canary harvest order: expected ["implement","repair","repair"], observed ${JSON.stringify(order)}`);
        } else {
          ctx.recorder.event(mode,{ rows: await canaryScene(join(ctx.universeRoot,mode),mode) });
        }
      }
      catch (error) { failures.push(`${mode}: expected existing scene to pass, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`); }
    }
    if (failures.length) throw Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
